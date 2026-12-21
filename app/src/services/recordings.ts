/**
 * Чанковая запись и живая расшифровка (specs/011-sofia-desk, T-012, T-013).
 *
 * Сценарий: сессия записи → самостоятельные чанки (сырое аудио с TTL в
 * `audio_files` через `AudioStoragePort`) → ASR существующим `AsrPort` →
 * пересборка текста части из всех `recognized`-чанков в порядке `chunk_index`
 * → закрытие части/сессии (`FormattingQueue` для непустого голосового листа) и
 * текстовые заметки без ИИ. Потолок части — 3600 с: авто-разбиение ставит
 * заголовок «Запись · часть N» закрываемой части (включая первую) и начинает
 * N+1 без заголовка; сессия живёт 24 ч с последней активности и не
 * продолжается после истечения.
 *
 * Инварианты:
 * - владелец — первый аргумент каждого метода: чужая сессия/часть/чанк дают
 *   `not-found` без раскрытия данных;
 * - аудио и текст никогда не попадают в логи: только id, номера части/чанка,
 *   длины, статусы, длительности и причина ошибки;
 * - повтор `(part_index, chunk_index)` не создаёт второе аудио/текст и не
 *   запускает ASR заново: возвращается сохранённый результат;
 * - текст части пересобирается из recognized-чанков каждый раз заново, поэтому
 *   out-of-order загрузка и повторы не теряют порядок и не дублируют текст;
 * - ошибка ASR сохраняет чанк `failed` с аудио; повтор идёт по сохранённому
 *   файлу без повторной загрузки;
 * - незакрытая часть живёт в `dictation_texts` (`state='draft'`,
 *   `format_status='idle'`) и скрыта из активной ленты/поиска до `finish`.
 */
import { MAX_VOICE_DURATION_SEC, audioExpiresAt } from "../domain/audio.js";
import { concatenateRecognizedTranscripts } from "../domain/dictation.js";
import type { DictationText } from "../domain/dictation-texts.js";
import type { Logger } from "../logging.js";
import type { AsrPort } from "../ports/asr.js";
import type { AudioStoragePort } from "../ports/audio.js";
import type {
  AudioFileRepository,
  DictationTextRepository,
  RecordingChunk,
  RecordingChunkRepository,
  RecordingSession,
  RecordingSessionRepository,
  RecordingSessionStatus,
} from "../ports/repositories.js";
import type { AudioUnavailableReason, AudioService } from "./audio.js";
import type { AudioIntakeRejection } from "./dictation.js";
import type { AudioUploadInput, IntakeService } from "./intake.js";

/** TTL сессии записи по умолчанию и потолок продления активности: 24 часа. */
export const RECORDING_SESSION_TTL_HOURS = 24;

/** Максимальный номер части записи (совпадает с контрактом `1…96`). */
export const RECORDING_MAX_PART_INDEX = 96;

/** Код ошибки чанка при сбое ASR. */
export const TRANSCRIPTION_FAILED_CODE = "transcription_failed";

/**
 * Заголовок части, автоматически закрытой при достижении потолка 3600 с.
 * Первая часть тоже получает номер: «Запись · часть 1».
 */
export function recordingPartTitle(partIndex: number): string {
  return `Запись · часть ${partIndex}`;
}

export interface RecordingChunkView {
  id: string;
  partIndex: number;
  chunkIndex: number;
  durationSec: number;
  status: RecordingChunk["status"];
  transcript: string | null;
  errorCode: string | null;
}

export interface RecordingPartView {
  partIndex: number;
  textId: string;
  title: string | null;
  rawText: string;
  durationSec: number;
  closed: boolean;
  chunks: RecordingChunkView[];
}

export interface RecordingView {
  id: string;
  status: RecordingSessionStatus;
  partIndex: number;
  parts: RecordingPartView[];
  chunks: RecordingChunkView[];
}

export interface RecordingChunkInput {
  partIndex: number;
  chunkIndex: number;
  durationSec: number;
  upload: AudioUploadInput;
}

export type RecordingChunkOutcome =
  | {
      kind: "ok";
      chunk: RecordingChunkView;
      part: RecordingPartView;
      text: DictationText;
    }
  | { kind: "not-found" }
  | { kind: "transcription-failed" }
  | { kind: "audio-unavailable"; reason: AudioUnavailableReason }
  | { kind: "audio-rejected"; reason: AudioIntakeRejection }
  | { kind: "part-too-long" };

export type RecordingPartFinishOutcome =
  | {
      kind: "ok";
      part: RecordingPartView;
      text: DictationText;
      recording: RecordingView;
    }
  | { kind: "not-found" }
  | { kind: "part-too-long" };

export type RecordingFinishOutcome =
  | { kind: "ok"; recording: RecordingView }
  | { kind: "not-found" };

export type RecordingNoteOutcome =
  | { kind: "ok"; text: DictationText }
  | { kind: "empty" };

export interface RecordingServiceDeps {
  sessions: RecordingSessionRepository;
  chunks: RecordingChunkRepository;
  texts: DictationTextRepository;
  intake: IntakeService;
  audio: AudioService;
  storage: AudioStoragePort;
  /** Реестр `audio_files`: удаление строки неиспользованного аудио чанка. */
  audioFiles: Pick<AudioFileRepository, "deleteUnused">;
  asr: AsrPort;
  logger: Logger;
  /** TTL аудио чанка в часах (`AUDIO_TTL_HOURS`, по умолчанию 24). */
  audioTtlHours?: number;
  /** TTL сессии записи в часах; по умолчанию `audioTtlHours`/24. */
  sessionTtlHours?: number;
  now?: () => Date;
  /** Уведомление существующей `FormattingQueue` о новой задаче. */
  onFormatRequested?: () => void;
}

export interface RecordingService {
  createSession(ownerId: string): Promise<RecordingView>;
  getSession(ownerId: string, sessionId: string): Promise<RecordingView | null>;
  uploadChunk(
    ownerId: string,
    sessionId: string,
    input: RecordingChunkInput,
  ): Promise<RecordingChunkOutcome>;
  retryChunk(
    ownerId: string,
    sessionId: string,
    partIndex: number,
    chunkIndex: number,
  ): Promise<RecordingChunkOutcome>;
  finishPart(
    ownerId: string,
    sessionId: string,
    partIndex: number,
    input?: { durationSec?: number },
  ): Promise<RecordingPartFinishOutcome>;
  finishSession(
    ownerId: string,
    sessionId: string,
  ): Promise<RecordingFinishOutcome>;
  createNote(ownerId: string, text: string): Promise<RecordingNoteOutcome>;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

function toChunkView(chunk: RecordingChunk): RecordingChunkView {
  return {
    id: chunk.id,
    partIndex: chunk.partIndex,
    chunkIndex: chunk.chunkIndex,
    durationSec: chunk.durationSec,
    status: chunk.status,
    transcript: chunk.transcript,
    errorCode: chunk.errorCode,
  };
}

function partDuration(chunks: readonly RecordingChunk[]): number {
  return chunks.reduce((total, chunk) => total + chunk.durationSec, 0);
}

export function createRecordingService(
  deps: RecordingServiceDeps,
): RecordingService {
  const {
    sessions,
    chunks,
    texts,
    intake,
    audio,
    storage,
    audioFiles,
    asr,
    logger,
  } = deps;
  const now = deps.now ?? (() => new Date());
  const audioTtlHours = deps.audioTtlHours ?? 24;
  // Сессия живёт 24 ч с последней активности; TTL никогда не превышает 24 ч.
  const sessionTtlHours = Math.max(
    0,
    Math.min(deps.sessionTtlHours ?? audioTtlHours, RECORDING_SESSION_TTL_HOURS),
  );
  /** Сериализует создание листа одной части в процессе. */
  const partSheetLocks = new Map<string, Promise<string>>();

  /** Сессия истекла по `expires_at` (граница включительная, как у аудио). */
  function sessionExpiredAt(session: RecordingSession, at: Date): boolean {
    return session.expiresAt.getTime() <= at.getTime();
  }

  async function markSessionExpired(
    ownerId: string,
    session: RecordingSession,
    at: Date,
  ): Promise<void> {
    if (session.status !== "recording") {
      return;
    }
    try {
      await sessions.expire(ownerId, session.id, at);
    } catch (error) {
      logger.warn("не удалось пометить сессию записи истёкшей", {
        status: "expire_failed",
        sessionId: session.id,
        reason: errorName(error),
      });
    }
  }

  /**
   * Возвращает активную/завершённую сессию владельца, если срок не истёк.
   * Истёкшая сессия при обращении не продолжается: помечается `expired` и
   * даёт `null` (HTTP-слой отвечает `404`), а финализацию выполняет retention.
   */
  async function findLiveSession(
    ownerId: string,
    sessionId: string,
    at: Date,
  ): Promise<RecordingSession | null> {
    const session = await sessions.findById(ownerId, sessionId);
    if (session === null) {
      return null;
    }
    if (session.status === "expired" || sessionExpiredAt(session, at)) {
      await markSessionExpired(ownerId, session, at);
      return null;
    }
    return session;
  }

  /** Продлевает `expires_at` активностью, но не дальше 24 ч от активности. */
  async function touchSession(
    ownerId: string,
    session: RecordingSession,
    at: Date,
  ): Promise<RecordingSession> {
    const touched = await sessions.touch(
      ownerId,
      session.id,
      at,
      audioExpiresAt(at, sessionTtlHours),
    );
    return touched ?? session;
  }

  function notifyFormatQueue(): void {
    if (deps.onFormatRequested === undefined) {
      return;
    }
    try {
      deps.onFormatRequested();
    } catch (error) {
      logger.warn("не удалось уведомить очередь форматирования", {
        status: "format_notify_failed",
        reason: errorName(error),
      });
    }
  }

  /**
   * Убирает аудио, которое не пригодилось (дубль чанка или сбой создания
   * листа): сначала файл через порт, затем строку `audio_files`, чтобы не
   * оставлять сироту до TTL-очистки. Сбой уборки не ломает ответ: строка/файл
   * останутся под TTL-retention, причина пишется без пути и содержимого.
   */
  async function discardSavedAudio(
    ownerId: string,
    audioFile: { id: string; path: string },
  ): Promise<void> {
    try {
      await storage.remove(audioFile.path);
      await audioFiles.deleteUnused(ownerId, audioFile.id);
    } catch (error) {
      logger.warn("не удалось удалить неиспользованное аудио чанка", {
        status: "audio_discard_failed",
        audioFileId: audioFile.id,
        reason: errorName(error),
      });
    }
  }

  function partClosed(
    session: RecordingSession,
    sheet: DictationText | null,
  ): boolean {
    return (
      session.status !== "recording" ||
      (sheet !== null && sheet.formatStatus !== "idle")
    );
  }

  function buildPartView(
    session: RecordingSession,
    partIndex: number,
    partChunks: readonly RecordingChunk[],
    sheet: DictationText | null,
  ): RecordingPartView {
    const chunkViews = partChunks.map((chunk) => toChunkView(chunk));
    return {
      partIndex,
      textId: sheet?.id ?? partChunks.find((c) => c.textId !== null)?.textId ?? "",
      title: sheet?.title ?? null,
      rawText: sheet?.rawText ?? "",
      durationSec: partDuration(partChunks),
      closed: partClosed(session, sheet),
      chunks: chunkViews,
    };
  }

  async function buildRecordingView(
    ownerId: string,
    session: RecordingSession,
  ): Promise<RecordingView> {
    const allChunks = await chunks.listBySession(ownerId, session.id);
    const byPart = new Map<number, RecordingChunk[]>();
    for (const chunk of allChunks) {
      const list = byPart.get(chunk.partIndex);
      if (list === undefined) {
        byPart.set(chunk.partIndex, [chunk]);
      } else {
        list.push(chunk);
      }
    }
    const partIndexes = [...byPart.keys()].sort((a, b) => a - b);
    const parts: RecordingPartView[] = [];
    for (const partIndex of partIndexes) {
      const partChunks = byPart.get(partIndex) ?? [];
      const textId = partChunks.find((c) => c.textId !== null)?.textId ?? null;
      const sheet =
        textId === null ? null : await texts.findById(ownerId, textId);
      parts.push(buildPartView(session, partIndex, partChunks, sheet));
    }
    const maxPart = partIndexes.length === 0 ? 0 : Math.max(...partIndexes);
    const lastPart = parts[parts.length - 1];
    const nextPart =
      session.status === "recording" &&
      lastPart !== undefined &&
      lastPart.closed &&
      maxPart < RECORDING_MAX_PART_INDEX;
    const partIndex = maxPart === 0 ? 1 : nextPart ? maxPart + 1 : maxPart;
    return {
      id: session.id,
      status: session.status,
      partIndex,
      parts,
      chunks: allChunks.map((chunk) => toChunkView(chunk)),
    };
  }

  async function sessionPartOutcome(
    ownerId: string,
    session: RecordingSession,
    partIndex: number,
    chunk: RecordingChunk,
  ): Promise<RecordingChunkOutcome> {
    if (chunk.status !== "recognized") {
      return { kind: "transcription-failed" };
    }
    const partChunks = await chunks.listByPart(ownerId, session.id, partIndex);
    const textId = chunk.textId ??
      partChunks.find((item) => item.textId !== null)?.textId ?? null;
    const sheet = textId === null ? null : await texts.findById(ownerId, textId);
    if (sheet === null) {
      return { kind: "not-found" };
    }
    return {
      kind: "ok",
      chunk: toChunkView(chunk),
      part: buildPartView(session, partIndex, partChunks, sheet),
      text: sheet,
    };
  }

  async function ensurePartSheet(
    ownerId: string,
    sessionId: string,
    partIndex: number,
  ): Promise<DictationText> {
    const existingChunks = await chunks.listByPart(ownerId, sessionId, partIndex);
    const existingTextId =
      existingChunks.find((chunk) => chunk.textId !== null)?.textId ?? null;
    if (existingTextId !== null) {
      const existing = await texts.findById(ownerId, existingTextId);
      if (existing !== null) {
        return existing;
      }
    }
    const lockKey = `${ownerId}:${sessionId}:${partIndex}`;
    const pending = partSheetLocks.get(lockKey);
    if (pending !== undefined) {
      const textId = await pending;
      const found = await texts.findById(ownerId, textId);
      if (found !== null) {
        return found;
      }
    }
    const work = (async (): Promise<string> => {
      const again = await chunks.listByPart(ownerId, sessionId, partIndex);
      const againId =
        again.find((chunk) => chunk.textId !== null)?.textId ?? null;
      if (againId !== null) {
        return againId;
      }
      const created = await texts.create(ownerId, {
        rawText: "",
        title: null,
        targetBookId: null,
        targetChapterId: null,
        state: "draft",
        formatStatus: "idle",
        createdAt: now(),
      });
      logger.info("лист части записи создан", {
        status: "part_created",
        sessionId,
        partIndex,
        textId: created.id,
      });
      return created.id;
    })();
    partSheetLocks.set(lockKey, work);
    let createdId: string;
    try {
      createdId = await work;
    } finally {
      if (partSheetLocks.get(lockKey) === work) {
        partSheetLocks.delete(lockKey);
      }
    }
    const sheet = await texts.findById(ownerId, createdId);
    if (sheet === null) {
      throw new Error("лист части записи не найден после создания");
    }
    return sheet;
  }

  async function rebuildPartText(
    ownerId: string,
    sessionId: string,
    partIndex: number,
    sheetId: string,
    updatedAt: Date,
    currentSheet?: DictationText,
  ): Promise<DictationText | null> {
    const partChunks = await chunks.listByPart(ownerId, sessionId, partIndex);
    const rawText = concatenateRecognizedTranscripts(partChunks);
    const current =
      currentSheet ?? (await texts.findById(ownerId, sheetId));
    if (current !== null && current.rawText === rawText) {
      return current;
    }
    const updated = await texts.updateRawText(
      ownerId,
      sheetId,
      rawText,
      updatedAt,
    );
    if (updated !== null) {
      return updated;
    }
    return texts.findById(ownerId, sheetId);
  }

  /**
   * Закрывает часть-лист: пересобирает распознанный текст только у ещё
   * открытой (`format_status='idle'`) части, при авто-разбиении ставит
   * заголовок «Запись · часть N», переводит в `draft` и ставит непустой лист в
   * существующую `FormattingQueue`. Закрытую часть повторно не меняет.
   */
  async function finalizePartSheet(
    ownerId: string,
    session: RecordingSession,
    partIndex: number,
    partChunks: readonly RecordingChunk[],
    options: { at: Date; autoTitle: boolean },
  ): Promise<DictationText | null> {
    const textId =
      partChunks.find((chunk) => chunk.textId !== null)?.textId ?? null;
    if (textId === null) {
      return null;
    }
    let sheet = await texts.findById(ownerId, textId);
    if (
      sheet === null ||
      sheet.deletedAt !== null ||
      sheet.confirmedAt !== null
    ) {
      return null;
    }
    if (sheet.formatStatus !== "idle") {
      if (options.autoTitle && sheet.title !== recordingPartTitle(partIndex)) {
        const renamed = await texts.renameTitle(
          ownerId,
          textId,
          recordingPartTitle(partIndex),
          options.at,
        );
        if (renamed !== null) {
          return renamed;
        }
      }
      return sheet;
    }
    const rebuilt = await rebuildPartText(
      ownerId,
      session.id,
      partIndex,
      textId,
      options.at,
      sheet,
    );
    if (rebuilt !== null) {
      sheet = rebuilt;
    }
    if (options.autoTitle && sheet.title !== recordingPartTitle(partIndex)) {
      const renamed = await texts.renameTitle(
        ownerId,
        textId,
        recordingPartTitle(partIndex),
        options.at,
      );
      if (renamed !== null) {
        sheet = renamed;
      }
    }
    if (sheet.state !== "draft") {
      const drafted = await texts.markDraft(ownerId, textId, options.at);
      if (drafted !== null) {
        sheet = drafted;
      }
    }
    if (sheet.formatStatus === "idle" && sheet.rawText.trim() !== "") {
      const requested = await texts.requestFormat(
        ownerId,
        textId,
        options.at,
      );
      if (requested !== null) {
        sheet = requested;
        if (requested.formatStatus === "queued") {
          notifyFormatQueue();
        }
      }
    }
    return sheet;
  }

  /**
   * При старте новой части автоматически закрывает предыдущие незакрытые
   * части сессии: они получают заголовок «Запись · часть N» и финализируются.
   */
  async function autoClosePreviousParts(
    ownerId: string,
    session: RecordingSession,
    targetPartIndex: number,
    at: Date,
  ): Promise<void> {
    const allChunks = await chunks.listBySession(ownerId, session.id);
    const byPart = new Map<number, RecordingChunk[]>();
    for (const chunk of allChunks) {
      if (chunk.partIndex >= targetPartIndex) {
        continue;
      }
      const list = byPart.get(chunk.partIndex);
      if (list === undefined) {
        byPart.set(chunk.partIndex, [chunk]);
      } else {
        list.push(chunk);
      }
    }
    const partIndexes = [...byPart.keys()].sort((a, b) => a - b);
    for (const partIndex of partIndexes) {
      const partChunks = byPart.get(partIndex) ?? [];
      const textId =
        partChunks.find((chunk) => chunk.textId !== null)?.textId ?? null;
      if (textId === null) {
        continue;
      }
      const existing = await texts.findById(ownerId, textId);
      if (
        existing === null ||
        existing.deletedAt !== null ||
        existing.confirmedAt !== null ||
        existing.formatStatus !== "idle"
      ) {
        continue;
      }
      const sheet = await finalizePartSheet(
        ownerId,
        session,
        partIndex,
        partChunks,
        { at, autoTitle: true },
      );
      if (sheet !== null) {
        logger.info("предыдущая часть записи закрыта автоматически", {
          status: "part_auto_closed",
          sessionId: session.id,
          partIndex,
          textId,
          formatStatus: sheet.formatStatus,
          durationSec: partDuration(partChunks),
        });
      }
    }
  }

  async function transcribeChunk(input: {
    ownerId: string;
    sessionId: string;
    partIndex: number;
    chunk: RecordingChunk;
    data: Uint8Array;
    mimeType: string;
  }): Promise<RecordingChunkOutcome> {
    const { ownerId, sessionId, partIndex, chunk, data, mimeType } = input;
    let transcript: string | null = null;
    let failed = false;
    try {
      const result = await asr.transcribe({
        data,
        mimeType,
        durationSec: chunk.durationSec,
      });
      transcript = result.text;
    } catch (error) {
      failed = true;
      logger.warn("расшифровка чанка записи не удалась", {
        status: TRANSCRIPTION_FAILED_CODE,
        sessionId,
        partIndex,
        chunkIndex: chunk.chunkIndex,
        durationSec: chunk.durationSec,
        reason: errorName(error),
      });
    }
    const updatedAt = now();
    if (failed) {
      const failedChunk = await chunks.updateResult(
        ownerId,
        chunk.id,
        "failed",
        null,
        TRANSCRIPTION_FAILED_CODE,
        updatedAt,
      );
      const current = failedChunk ?? chunk;
      logger.warn("чанк записи сохранён как failed", {
        status: "failed",
        sessionId,
        partIndex,
        chunkIndex: chunk.chunkIndex,
        chunkId: chunk.id,
      });
      void current;
      return { kind: "transcription-failed" };
    }
    const recognized = await chunks.updateResult(
      ownerId,
      chunk.id,
      "recognized",
      transcript ?? "",
      null,
      updatedAt,
    );
    const recognizedChunk = recognized ?? {
      ...chunk,
      status: "recognized" as const,
      transcript: transcript ?? "",
      errorCode: null,
      updatedAt,
    };
    const sheetId = chunk.textId;
    if (sheetId === null) {
      return { kind: "not-found" };
    }
    const sheet = await rebuildPartText(
      ownerId,
      sessionId,
      partIndex,
      sheetId,
      updatedAt,
    );
    if (sheet === null) {
      return { kind: "not-found" };
    }
    const session = await sessions.findById(ownerId, sessionId);
    if (session === null) {
      return { kind: "not-found" };
    }
    const partChunks = await chunks.listByPart(ownerId, sessionId, partIndex);
    logger.info("чанк записи распознан", {
      status: "recognized",
      sessionId,
      partIndex,
      chunkIndex: recognizedChunk.chunkIndex,
      chunkId: recognizedChunk.id,
      chars: (transcript ?? "").length,
    });
    return {
      kind: "ok",
      chunk: toChunkView(recognizedChunk),
      part: buildPartView(session, partIndex, partChunks, sheet),
      text: sheet,
    };
  }

  async function createSession(ownerId: string): Promise<RecordingView> {
    const createdAt = now();
    const session = await sessions.create(ownerId, {
      createdAt,
      expiresAt: audioExpiresAt(createdAt, sessionTtlHours),
    });
    logger.info("сессия записи создана", {
      status: "recording_created",
      sessionId: session.id,
    });
    return buildRecordingView(ownerId, session);
  }

  async function getSession(
    ownerId: string,
    sessionId: string,
  ): Promise<RecordingView | null> {
    const at = now();
    const session = await sessions.findById(ownerId, sessionId);
    if (session === null) {
      return null;
    }
    if (
      session.status === "recording" &&
      sessionExpiredAt(session, at)
    ) {
      // Обращение к истёкшей сессии не продлевает срок и не открывает её для
      // продолжения: статус становится `expired`, а финализацию делает retention.
      await markSessionExpired(ownerId, session, at);
      const expired =
        (await sessions.findById(ownerId, sessionId)) ?? {
          ...session,
          status: "expired" as const,
        };
      return buildRecordingView(ownerId, expired);
    }
    return buildRecordingView(ownerId, session);
  }

  async function uploadChunk(
    ownerId: string,
    sessionId: string,
    input: RecordingChunkInput,
  ): Promise<RecordingChunkOutcome> {
    const at = now();
    const session = await findLiveSession(ownerId, sessionId, at);
    if (session === null || session.status !== "recording") {
      return { kind: "not-found" };
    }
    const existing = await chunks.find(
      ownerId,
      sessionId,
      input.partIndex,
      input.chunkIndex,
    );
    if (existing !== null) {
      logger.info("повтор чанка записи: возвращён сохранённый результат", {
        status: "duplicate_chunk",
        sessionId,
        partIndex: input.partIndex,
        chunkIndex: input.chunkIndex,
        chunkStatus: existing.status,
      });
      return sessionPartOutcome(ownerId, session, input.partIndex, existing);
    }
    const existingPartChunks = await chunks.listByPart(
      ownerId,
      sessionId,
      input.partIndex,
    );
    if (
      partDuration(existingPartChunks) + input.durationSec >
      MAX_VOICE_DURATION_SEC
    ) {
      logger.warn("чанк записи отклонён: часть слишком длинная", {
        status: "part_too_long",
        sessionId,
        partIndex: input.partIndex,
        durationSec: input.durationSec,
      });
      return { kind: "part-too-long" };
    }
    const existingPartTextId =
      existingPartChunks.find((chunk) => chunk.textId !== null)?.textId ?? null;
    if (existingPartTextId !== null) {
      const existingSheet = await texts.findById(ownerId, existingPartTextId);
      if (
        existingSheet !== null &&
        existingSheet.deletedAt === null &&
        existingSheet.confirmedAt === null &&
        existingSheet.formatStatus !== "idle"
      ) {
        logger.warn("чанк записи отклонён: часть уже закрыта", {
          status: "part_already_closed",
          sessionId,
          partIndex: input.partIndex,
          chunkIndex: input.chunkIndex,
          formatStatus: existingSheet.formatStatus,
        });
        return { kind: "not-found" };
      }
    }
    const saved = await intake.handleAudioUpload(
      { id: ownerId },
      input.upload,
    );
    if (saved.kind !== "audio-saved") {
      return { kind: "audio-rejected", reason: saved };
    }
    const chunkAt = now();
    let sheet: DictationText;
    try {
      // Если клиент начал следующую часть, предыдущая незакрытая часть
      // автоматически закрывается с заголовком «Запись · часть N».
      await autoClosePreviousParts(ownerId, session, input.partIndex, chunkAt);
      sheet = await ensurePartSheet(ownerId, sessionId, input.partIndex);
    } catch (error) {
      logger.error("не удалось создать лист части записи", {
        status: "part_create_failed",
        sessionId,
        partIndex: input.partIndex,
        reason: errorName(error),
      });
      await discardSavedAudio(ownerId, saved.audioFile);
      throw error;
    }
    const created = await chunks.create(ownerId, {
      sessionId,
      partIndex: input.partIndex,
      chunkIndex: input.chunkIndex,
      durationSec: input.durationSec,
      audioFileId: saved.audioFile.id,
      textId: sheet.id,
      status: "uploaded",
      createdAt: chunkAt,
      updatedAt: chunkAt,
    });
    if (created === null) {
      // Параллельный дубль занял координаты: сохранённые файл и строка
      // `audio_files` больше не нужны.
      await discardSavedAudio(ownerId, saved.audioFile);
      const concurrent = await chunks.find(
        ownerId,
        sessionId,
        input.partIndex,
        input.chunkIndex,
      );
      if (concurrent === null) {
        return { kind: "not-found" };
      }
      return sessionPartOutcome(ownerId, session, input.partIndex, concurrent);
    }
    await touchSession(ownerId, session, chunkAt);
    logger.info("чанк записи сохранён", {
      status: "chunk_saved",
      sessionId,
      partIndex: input.partIndex,
      chunkIndex: input.chunkIndex,
      durationSec: input.durationSec,
      sizeBytes: saved.audioFile.sizeBytes,
      mimeType: saved.audioFile.mimeType,
    });
    return transcribeChunk({
      ownerId,
      sessionId,
      partIndex: input.partIndex,
      chunk: created,
      data: input.upload.data,
      mimeType: saved.audioFile.mimeType ?? input.upload.mimeType,
    });
  }

  async function retryChunk(
    ownerId: string,
    sessionId: string,
    partIndex: number,
    chunkIndex: number,
  ): Promise<RecordingChunkOutcome> {
    const at = now();
    let session = await findLiveSession(ownerId, sessionId, at);
    if (session === null) {
      return { kind: "not-found" };
    }
    const chunk = await chunks.find(
      ownerId,
      sessionId,
      partIndex,
      chunkIndex,
    );
    if (chunk === null) {
      return { kind: "not-found" };
    }
    if (chunk.status === "recognized") {
      return sessionPartOutcome(ownerId, session, partIndex, chunk);
    }
    if (session.status === "recording") {
      session = await touchSession(ownerId, session, at);
    }
    if (chunk.audioFileId === null) {
      return { kind: "audio-unavailable", reason: "missing" };
    }
    const lookup = await audio.getForTranscription(ownerId, chunk.audioFileId);
    if (lookup.kind === "unavailable") {
      return { kind: "audio-unavailable", reason: lookup.reason };
    }
    const file = lookup.file;
    let data: Uint8Array;
    try {
      data = await storage.read(file.path);
    } catch (error) {
      logger.warn("повтор ASR чанка: аудио недоступно для чтения", {
        status: "audio_unavailable",
        sessionId,
        partIndex,
        chunkIndex,
        reason: errorName(error),
      });
      return { kind: "audio-unavailable", reason: "missing" };
    }
    logger.info("повтор расшифровки чанка записи", {
      status: "retry",
      sessionId,
      partIndex,
      chunkIndex,
      durationSec: chunk.durationSec,
      sizeBytes: data.byteLength,
    });
    return transcribeChunk({
      ownerId,
      sessionId,
      partIndex,
      chunk,
      data,
      mimeType: file.mimeType ?? "audio/ogg",
    });
  }

  async function finishPart(
    ownerId: string,
    sessionId: string,
    partIndex: number,
    input: { durationSec?: number } = {},
  ): Promise<RecordingPartFinishOutcome> {
    const at = now();
    let session = await findLiveSession(ownerId, sessionId, at);
    if (session === null) {
      return { kind: "not-found" };
    }
    const partChunks = await chunks.listByPart(ownerId, sessionId, partIndex);
    const textId =
      partChunks.find((chunk) => chunk.textId !== null)?.textId ?? null;
    if (textId === null) {
      return { kind: "not-found" };
    }
    const chunkDuration = partDuration(partChunks);
    const effectiveDuration = Math.max(chunkDuration, input.durationSec ?? 0);
    if (
      chunkDuration > MAX_VOICE_DURATION_SEC ||
      effectiveDuration > MAX_VOICE_DURATION_SEC
    ) {
      logger.warn("закрытие части записи отклонено: слишком длинная", {
        status: "part_too_long",
        sessionId,
        partIndex,
        durationSec: input.durationSec ?? chunkDuration,
      });
      return { kind: "part-too-long" };
    }
    if (session.status === "recording") {
      session = await touchSession(ownerId, session, at);
    }
    const autoSplit = effectiveDuration === MAX_VOICE_DURATION_SEC;
    const finishedAt = now();
    const sheet = await finalizePartSheet(
      ownerId,
      session,
      partIndex,
      partChunks,
      { at: finishedAt, autoTitle: autoSplit },
    );
    if (sheet === null) {
      return { kind: "not-found" };
    }
    if (sheet.formatStatus === "queued") {
      logger.info("часть записи закрыта и поставлена в форматирование", {
        status: "part_finished",
        sessionId,
        partIndex,
        textId,
        formatStatus: sheet.formatStatus,
        durationSec: effectiveDuration,
        autoSplit,
      });
    } else {
      logger.info("часть записи закрыта", {
        status: "part_finished",
        sessionId,
        partIndex,
        textId,
        formatStatus: sheet.formatStatus,
        durationSec: effectiveDuration,
        autoSplit,
      });
    }
    const updatedChunks = await chunks.listByPart(ownerId, sessionId, partIndex);
    const recording = await buildRecordingView(ownerId, session);
    const part = buildPartView(session, partIndex, updatedChunks, sheet);
    return { kind: "ok", part, text: sheet, recording };
  }

  async function finishSession(
    ownerId: string,
    sessionId: string,
  ): Promise<RecordingFinishOutcome> {
    const at = now();
    const session = await findLiveSession(ownerId, sessionId, at);
    if (session === null) {
      return { kind: "not-found" };
    }
    if (session.status === "finished") {
      logger.info("повтор завершения сессии записи", {
        status: "recording_finish_repeat",
        sessionId,
      });
      return {
        kind: "ok",
        recording: await buildRecordingView(ownerId, session),
      };
    }
    const allChunks = await chunks.listBySession(ownerId, sessionId);
    const partIndexes = [
      ...new Set(allChunks.map((chunk) => chunk.partIndex)),
    ].sort((a, b) => a - b);
    const finishedAt = now();
    for (const partIndex of partIndexes) {
      const partChunks = allChunks.filter(
        (chunk) => chunk.partIndex === partIndex,
      );
      const textId =
        partChunks.find((chunk) => chunk.textId !== null)?.textId ?? null;
      if (textId === null) {
        continue;
      }
      const before = await texts.findById(ownerId, textId);
      if (
        before === null ||
        before.deletedAt !== null ||
        before.confirmedAt !== null ||
        before.formatStatus !== "idle"
      ) {
        continue;
      }
      const autoSplit = partDuration(partChunks) === MAX_VOICE_DURATION_SEC;
      const sheet = await finalizePartSheet(
        ownerId,
        session,
        partIndex,
        partChunks,
        { at: finishedAt, autoTitle: autoSplit },
      );
      if (sheet === null) {
        continue;
      }
      logger.info("незакрытая часть записи закрыта при завершении сессии", {
        status: "part_finished_on_session_finish",
        sessionId,
        partIndex,
        textId,
        formatStatus: sheet.formatStatus,
        durationSec: partDuration(partChunks),
      });
    }
    const finished = await sessions.finish(ownerId, sessionId, finishedAt);
    if (finished === null) {
      return { kind: "not-found" };
    }
    logger.info("сессия записи завершена", {
      status: "recording_finished",
      sessionId,
      parts: partIndexes.length,
    });
    return {
      kind: "ok",
      recording: await buildRecordingView(ownerId, finished),
    };
  }

  async function createNote(
    ownerId: string,
    text: string,
  ): Promise<RecordingNoteOutcome> {
    if (text.trim() === "") {
      return { kind: "empty" };
    }
    const created = await texts.create(ownerId, {
      rawText: text,
      title: null,
      targetBookId: null,
      targetChapterId: null,
      state: "draft",
      formatStatus: "ready",
      formattedText: null,
      createdAt: now(),
    });
    logger.info("текстовая заметка сохранена листом", {
      status: "note_created",
      textId: created.id,
      chars: text.length,
    });
    return { kind: "ok", text: created };
  }

  return {
    createSession,
    getSession,
    uploadChunk,
    retryChunk,
    finishPart,
    finishSession,
    createNote,
  };
}
