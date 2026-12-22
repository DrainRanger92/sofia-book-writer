/**
 * Операции офлайн-очереди «Стола»: разбор payload, порядок отправки,
 * извлечение текста для конфликта и отправитель поверх `OfflineApi`
 * (specs/011-sofia-desk/plan.md §2.10, T-015).
 *
 * Формат `payload` записи фиксирован здесь и проверяется до сетевого вызова,
 * чтобы повреждённая запись не уходила на сервер и не терялась: движок
 * переводит её в `conflict` с кодом `invalid_payload`. Для каждого вида
 * записи используется сохранённый `record.idempotencyKey`; повтор после
 * сетевой ошибки/5xx/таймаута идёт с тем же ключом и не создаёт дублей.
 *
 * Секреты, `initData`, аудио и текст в логи не пишутся: события и ошибки
 * содержат только id/вид/статус/машинный код и русское сообщение.
 */
import type {
  AttachmentRequest,
  AttachmentTarget,
  ChapterTextEditRequest,
  DictationTextEditRequest,
} from "@contracts";
import type { OfflineApi } from "../api/offline";
import type { OutboxKind, OutboxPayload, OutboxRecord } from "./outbox";

/** Локальная ошибка формата payload: запись остаётся в очереди как конфликт. */
export class OutboxPayloadError extends Error {
  override readonly name = "OutboxPayloadError";
  readonly code = "invalid_payload";

  constructor(message: string) {
    super(message);
  }
}

export const OUTBOX_INVALID_PAYLOAD_MESSAGE =
  "Запись очереди повреждена. Текст сохранён, повторите отправку или скопируйте его.";

export interface TextNotePayload {
  text: string;
}

export type ChapterTextEditPayload =
  | {
      chapterId: string;
      scope: "chapter";
      expectedText: string;
      expectedUpdatedAt: string;
      text: string;
    }
  | {
      chapterId: string;
      scope: "paragraph";
      expectedText: string;
      expectedUpdatedAt: string;
      paragraphIndex: number;
      paragraphText: string;
    };

export interface SheetTextEditPayload {
  textId: string;
  variant: "raw" | "formatted";
  expectedText: string;
  expectedUpdatedAt: string;
  text: string;
}

export interface AttachPayload {
  textId: string;
  variant: "raw" | "formatted";
  target: AttachmentTarget;
}

export interface ChapterToSheetPayload {
  chapterId: string;
  removeChapter: boolean;
}

export type MoveChapterPayload =
  | { chapterId: string; targetBookId: string }
  | { chapterId: string; direction: "up" | "down" };

export interface AudioChunkPayload {
  recordingId: string;
  partIndex: number;
  chunkIndex: number;
  durationSec: number;
  contentType?: string | undefined;
}

export interface OperationUndoPayload {
  operationId: string;
}

/** Контекст отправки: сигнал отмены при смене владельца/остановке движка. */
export interface OutboxSendContext {
  signal?: AbortSignal | undefined;
}

/**
 * Отправитель записи очереди. Реализация по умолчанию —
 * `createOfflineOutboxSender`; тесты и нативная оболочка могут подменить его
 * целиком, не поднимая сеть.
 */
export interface OutboxSender {
  send(record: OutboxRecord, context?: OutboxSendContext): Promise<unknown>;
  /**
   * Актуальная версия payload для явного повтора конфликта CAS: читает
   * текущий текст/время сущности и возвращает обновлённый `expectedText`/
   * `expectedUpdatedAt`. `null` — для этого вида записи обновлять нечего.
   */
  refreshConflictPayload?(
    record: OutboxRecord,
    context?: OutboxSendContext,
  ): Promise<OutboxPayload | null>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(message: string): never {
  throw new OutboxPayloadError(message);
}

function requireString(
  source: Record<string, unknown>,
  key: string,
  message: string,
): string {
  const value = source[key];
  if (typeof value !== "string") {
    invalid(message);
  }
  return value;
}

function requireNonEmptyString(
  source: Record<string, unknown>,
  key: string,
  message: string,
): string {
  const value = requireString(source, key, message);
  if (value.trim() === "") {
    invalid(message);
  }
  return value;
}

function requireInteger(
  source: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  message: string,
): number {
  const value = source[key];
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    invalid(message);
  }
  return value;
}

function requireVariant(
  source: Record<string, unknown>,
): "raw" | "formatted" {
  const value = source["variant"];
  if (value !== "raw" && value !== "formatted") {
    invalid("Укажите вариант листа: raw или formatted.");
  }
  return value;
}

function parseTarget(value: unknown): AttachmentTarget {
  if (!isObject(value)) {
    invalid("Укажите, куда прикрепить лист.");
  }
  const kind = value["kind"];
  if (kind === "chapter") {
    const chapterId = requireNonEmptyString(
      value,
      "chapterId",
      "Укажите главу для прикрепления.",
    );
    return { kind: "chapter", chapterId };
  }
  if (kind === "newChapter") {
    const bookId = requireNonEmptyString(
      value,
      "bookId",
      "Укажите книгу для новой главы.",
    );
    const title = optionalString(value, "title");
    return title === undefined
      ? { kind: "newChapter", bookId }
      : { kind: "newChapter", bookId, title };
  }
  if (kind === "newBook") {
    const bookTitle = optionalString(value, "bookTitle");
    const chapterTitle = optionalString(value, "chapterTitle");
    return {
      kind: "newBook",
      ...(bookTitle === undefined ? {} : { bookTitle }),
      ...(chapterTitle === undefined ? {} : { chapterTitle }),
    };
  }
  invalid("Укажите, куда прикрепить лист.");
}

function optionalString(
  source: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = source[key];
  return typeof value === "string" ? value : undefined;
}

function asPayload(payload: OutboxPayload): Record<string, unknown> {
  if (!isObject(payload)) {
    invalid(OUTBOX_INVALID_PAYLOAD_MESSAGE);
  }
  return payload;
}

export function parseTextNotePayload(payload: OutboxPayload): TextNotePayload {
  const source = asPayload(payload);
  const text = requireString(source, "text", "В заметке нет текста.");
  return { text };
}

export function parseChapterTextEditPayload(
  payload: OutboxPayload,
): ChapterTextEditPayload {
  const source = asPayload(payload);
  const chapterId = requireNonEmptyString(
    source,
    "chapterId",
    "У правки главы нет идентификатора главы.",
  );
  const expectedText = requireString(
    source,
    "expectedText",
    "У правки главы нет ожидаемого текста.",
  );
  const expectedUpdatedAt = requireNonEmptyString(
    source,
    "expectedUpdatedAt",
    "У правки главы нет времени изменения.",
  );
  const scope = source["scope"];
  if (scope === "chapter") {
    const text = requireString(source, "text", "Текст главы должен быть строкой.");
    return { chapterId, scope, expectedText, expectedUpdatedAt, text };
  }
  if (scope === "paragraph") {
    const paragraphIndex = requireInteger(
      source,
      "paragraphIndex",
      0,
      Number.MAX_SAFE_INTEGER,
      "Номер абзаца для правки — целое число от 0.",
    );
    const paragraphText = requireString(
      source,
      "paragraphText",
      "Текст абзаца должен быть строкой.",
    );
    return {
      chapterId,
      scope,
      expectedText,
      expectedUpdatedAt,
      paragraphIndex,
      paragraphText,
    };
  }
  invalid("Укажите, что изменить: главу или абзац.");
}

export function chapterTextEditRequest(
  payload: ChapterTextEditPayload,
): ChapterTextEditRequest {
  if (payload.scope === "chapter") {
    return {
      scope: "chapter",
      expectedText: payload.expectedText,
      expectedUpdatedAt: payload.expectedUpdatedAt,
      text: payload.text,
    };
  }
  return {
    scope: "paragraph",
    expectedText: payload.expectedText,
    expectedUpdatedAt: payload.expectedUpdatedAt,
    paragraphIndex: payload.paragraphIndex,
    paragraphText: payload.paragraphText,
  };
}

export function parseSheetTextEditPayload(
  payload: OutboxPayload,
): SheetTextEditPayload {
  const source = asPayload(payload);
  return {
    textId: requireNonEmptyString(
      source,
      "textId",
      "У правки листа нет идентификатора листа.",
    ),
    variant: requireVariant(source),
    expectedText: requireString(
      source,
      "expectedText",
      "У правки листа нет ожидаемого текста.",
    ),
    expectedUpdatedAt: requireNonEmptyString(
      source,
      "expectedUpdatedAt",
      "У правки листа нет времени изменения.",
    ),
    text: requireString(source, "text", "Текст листа должен быть строкой."),
  };
}

export function sheetTextEditRequest(
  payload: SheetTextEditPayload,
): DictationTextEditRequest {
  return {
    variant: payload.variant,
    text: payload.text,
    expectedText: payload.expectedText,
    expectedUpdatedAt: payload.expectedUpdatedAt,
  };
}

export function parseAttachPayload(payload: OutboxPayload): AttachPayload {
  const source = asPayload(payload);
  return {
    textId: requireNonEmptyString(
      source,
      "textId",
      "У прикрепления нет идентификатора листа.",
    ),
    variant: requireVariant(source),
    target: parseTarget(source["target"]),
  };
}

export function attachRequest(payload: AttachPayload): AttachmentRequest {
  return {
    textId: payload.textId,
    variant: payload.variant,
    target: payload.target,
  };
}

export function parseChapterToSheetPayload(
  payload: OutboxPayload,
): ChapterToSheetPayload {
  const source = asPayload(payload);
  const chapterId = requireNonEmptyString(
    source,
    "chapterId",
    "У возврата главы нет идентификатора главы.",
  );
  const removeChapter = source["removeChapter"];
  if (typeof removeChapter !== "boolean") {
    invalid("Укажите, удалять ли главу после возврата в листы.");
  }
  return { chapterId, removeChapter };
}

export function parseMoveChapterPayload(
  payload: OutboxPayload,
): MoveChapterPayload {
  const source = asPayload(payload);
  const chapterId = requireNonEmptyString(
    source,
    "chapterId",
    "У переноса главы нет идентификатора главы.",
  );
  const targetBookId = source["targetBookId"];
  if (typeof targetBookId === "string" && targetBookId.trim() !== "") {
    return { chapterId, targetBookId };
  }
  const direction = source["direction"];
  if (direction === "up" || direction === "down") {
    return { chapterId, direction };
  }
  invalid("Укажите целевую книгу или направление переноса главы.");
}

export function parseOperationUndoPayload(
  payload: OutboxPayload,
): OperationUndoPayload {
  const source = asPayload(payload);
  return {
    operationId: requireNonEmptyString(
      source,
      "operationId",
      "У отмены операции нет идентификатора операции.",
    ),
  };
}

export function parseAudioChunkPayload(
  payload: OutboxPayload,
): AudioChunkPayload {
  const source = asPayload(payload);
  const recordingId = requireNonEmptyString(
    source,
    "recordingId",
    "У чанка записи нет идентификатора сессии.",
  );
  const partIndex = requireInteger(
    source,
    "partIndex",
    1,
    96,
    "Номер части записи — целое число от 1 до 96.",
  );
  const chunkIndex = requireInteger(
    source,
    "chunkIndex",
    0,
    Number.MAX_SAFE_INTEGER,
    "Номер чанка должен быть целым числом от 0.",
  );
  const durationSec = requireInteger(
    source,
    "durationSec",
    1,
    120,
    "Длительность чанка — целое число от 1 до 120 секунд.",
  );
  const rawContentType = source["contentType"];
  if (rawContentType !== undefined && typeof rawContentType !== "string") {
    invalid("Тип аудио чанка должен быть строкой.");
  }
  const contentType =
    typeof rawContentType === "string" && rawContentType.trim() !== ""
      ? rawContentType
      : undefined;
  return {
    recordingId,
    partIndex,
    chunkIndex,
    durationSec,
    ...(contentType === undefined ? {} : { contentType }),
  };
}

/**
 * Текст записи для действия «Скопировать текст»: заметки и ручные правки
 * хранят введённый текст в `payload.text` или `payload.paragraphText`.
 * Для записей без текста (чанк/перенос) возвращает `null`.
 */
export function extractOutboxText(record: OutboxRecord): string | null {
  const payload = record.payload;
  if (!isObject(payload)) {
    return null;
  }
  const text = payload["text"];
  if (typeof text === "string" && text.trim() !== "") {
    return text;
  }
  const paragraphText = payload["paragraphText"];
  if (typeof paragraphText === "string" && paragraphText.trim() !== "") {
    return paragraphText;
  }
  return null;
}

function compareFifo(a: OutboxRecord, b: OutboxRecord): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? -1 : 1;
}

function chunkOrder(record: OutboxRecord): {
  partIndex: number;
  chunkIndex: number;
} {
  const payload = isObject(record.payload) ? record.payload : {};
  const part = payload["partIndex"];
  const chunk = payload["chunkIndex"];
  return {
    partIndex:
      typeof part === "number" && Number.isFinite(part)
        ? part
        : Number.MAX_SAFE_INTEGER,
    chunkIndex:
      typeof chunk === "number" && Number.isFinite(chunk)
        ? chunk
        : Number.MAX_SAFE_INTEGER,
  };
}

function compareChunks(a: OutboxRecord, b: OutboxRecord): number {
  const left = chunkOrder(a);
  const right = chunkOrder(b);
  if (left.partIndex !== right.partIndex) {
    return left.partIndex - right.partIndex;
  }
  if (left.chunkIndex !== right.chunkIndex) {
    return left.chunkIndex - right.chunkIndex;
  }
  return compareFifo(a, b);
}

/**
 * Порядок отправки: общая очередь FIFO по `createdAt`/`id`, а записи
 * `audioChunk` на своих местах упорядочены по `partIndex → chunkIndex`.
 * Алгоритм сохраняет относительный порядок остальных записей и даёт
 * детерминированный линейный порядок без циклов.
 */
export function sortOutboxRecordsForSend(
  records: readonly OutboxRecord[],
): OutboxRecord[] {
  const ordered = [...records].sort(compareFifo);
  const chunkSlots: number[] = [];
  const chunks: OutboxRecord[] = [];
  for (const [index, record] of ordered.entries()) {
    if (record.kind === "audioChunk") {
      chunkSlots.push(index);
      chunks.push(record);
    }
  }
  if (chunks.length > 1) {
    chunks.sort(compareChunks);
    for (const [index, slot] of chunkSlots.entries()) {
      const chunk = chunks[index];
      if (chunk !== undefined) {
        ordered[slot] = chunk;
      }
    }
  }
  return ordered;
}

function optionsOf(context: OutboxSendContext): {
  signal?: AbortSignal;
} {
  return context.signal === undefined ? {} : { signal: context.signal };
}

/** Отправитель записей очереди поверх `OfflineApi` с сохранёнными ключами. */
export function createOfflineOutboxSender(api: OfflineApi): OutboxSender {
  return {
    async send(record, context = {}) {
      const options = optionsOf(context);
      const key = record.idempotencyKey;
      switch (record.kind) {
        case "textNote": {
          const payload = parseTextNotePayload(record.payload);
          return api.note(payload.text, key, options);
        }
        case "chapterTextEdit": {
          const payload = parseChapterTextEditPayload(record.payload);
          return api.editChapterText(
            payload.chapterId,
            chapterTextEditRequest(payload),
            key,
            options,
          );
        }
        case "sheetTextEdit": {
          const payload = parseSheetTextEditPayload(record.payload);
          return api.editSheetText(
            payload.textId,
            sheetTextEditRequest(payload),
            key,
            options,
          );
        }
        case "attach": {
          const payload = parseAttachPayload(record.payload);
          return api.attach(attachRequest(payload), key, options);
        }
        case "chapterToSheet": {
          const payload = parseChapterToSheetPayload(record.payload);
          return api.chapterToSheet(
            payload.chapterId,
            payload.removeChapter,
            key,
            options,
          );
        }
        case "moveChapter": {
          const payload = parseMoveChapterPayload(record.payload);
          if ("targetBookId" in payload) {
            return api.moveChapterToBook(
              payload.chapterId,
              payload.targetBookId,
              key,
              options,
            );
          }
          return api.moveChapter(
            payload.chapterId,
            payload.direction,
            key,
            options,
          );
        }
        case "operationUndo": {
          const payload = parseOperationUndoPayload(record.payload);
          return api.undoOperation(payload.operationId, key, options);
        }
        case "audioChunk": {
          const payload = parseAudioChunkPayload(record.payload);
          if (record.blob === undefined) {
            invalid("У чанка записи нет аудио.");
          }
          const contentType =
            payload.contentType ??
            (record.blob.type.trim() === "" ? "audio/webm" : record.blob.type);
          return api.uploadRecordingChunk(
            {
              recordingId: payload.recordingId,
              partIndex: payload.partIndex,
              chunkIndex: payload.chunkIndex,
              durationSec: payload.durationSec,
              contentType,
              audio: record.blob,
            },
            key,
            options,
          );
        }
      }
    },
    async refreshConflictPayload(record, context = {}) {
      const options = optionsOf(context);
      if (record.kind === "chapterTextEdit") {
        const payload = parseChapterTextEditPayload(record.payload);
        const fresh = await api.chapter(payload.chapterId, options);
        return {
          ...record.payload,
          expectedText: fresh.chapter.text,
          expectedUpdatedAt: fresh.chapter.updatedAt,
        };
      }
      if (record.kind === "sheetTextEdit") {
        const payload = parseSheetTextEditPayload(record.payload);
        const fresh = await api.sheet(payload.textId, options);
        const currentText =
          payload.variant === "raw"
            ? fresh.text.rawText
            : (fresh.text.formattedText ?? "");
        return {
          ...record.payload,
          expectedText: currentText,
          expectedUpdatedAt: fresh.text.updatedAt,
        };
      }
      return null;
    },
  };
}

/** Список всех видов записей, которые умеет отправлять отправитель по умолчанию. */
export const OFFLINE_SENDER_KINDS: readonly OutboxKind[] = [
  "audioChunk",
  "textNote",
  "chapterTextEdit",
  "sheetTextEdit",
  "attach",
  "chapterToSheet",
  "moveChapter",
  "operationUndo",
];
