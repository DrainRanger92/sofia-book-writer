/**
 * API-вызовы офлайн-очереди «Стола» (specs/011-sofia-desk/plan.md §2.12,
 * T-015).
 *
 * Тонкий слой поверх общего `ApiClient` (или `AudioUploader` для чанка
 * записи): пути, методы и обязательный `Idempotency-Key` собраны здесь, а
 * движок синхронизации не склеивает URL и заголовки вручную. Все изменяющие
 * маршруты идемпотентны по ключу из записи очереди: повтор после сетевой
 * ошибки/таймаута возвращает сохранённый ответ и не создаёт дублей
 * листов/абзацев/глав/чанков.
 *
 * Типы запросов и ответов берутся из общих контрактов (`import type`, без
 * серверного кода). Тексты и аудио не логируются.
 */
import type {
  AttachSheetResponse,
  AttachmentRequest,
  ChapterStructureResponse,
  ChapterTextEditRequest,
  ChapterTextEditResponse,
  ChapterToSheetResponse,
  ChapterTextResponse,
  DictationTextDetailResponse,
  DictationTextEditRequest,
  DictationTextEditResponse,
  MoveChapterRequest,
  MoveChapterToBookResponse,
  NoteResponse,
  RecordingChunkResponse,
  UndoOperationResponse,
} from "@contracts";
import { operationUndoPath } from "./attachments";
import {
  chapterMovePath,
  chapterMoveToBookPath,
  chapterPath,
  chapterToSheetPath,
} from "./chapters";
import {
  IDEMPOTENCY_HEADER,
  type ApiClient,
  type RequestOptions,
} from "./client";
import { DICTATION_PATH, dictationTextDetailPath } from "./dictation";
import { audioUploader, type AudioUploader } from "./upload";

/** `POST /api/attachments`: прикрепление листа к главе/новой главе/книге. */
export const ATTACHMENTS_PATH = "/api/attachments";

/** `POST /api/dictation/notes`: текстовая заметка без ИИ. */
export const NOTES_PATH = `${DICTATION_PATH}/notes`;

/** Заголовки загрузки чанка записи (как в контракте `recording*HeaderSchema`). */
export const RECORDING_PART_HEADER = "X-Recording-Part";
export const RECORDING_CHUNK_INDEX_HEADER = "X-Chunk-Index";
export const RECORDING_CHUNK_DURATION_HEADER = "X-Chunk-Duration-Sec";

/** `PATCH /api/chapters/:chapterId/text`: ручная правка главы/абзаца. */
export function chapterTextEditPath(chapterId: string): string {
  return `${chapterPath(chapterId)}/text`;
}

export { chapterMoveToBookPath, chapterToSheetPath } from "./chapters";

/** `PATCH /api/dictation/texts/:textId/text`: ручная правка листа. */
export function sheetTextEditPath(textId: string): string {
  return `${dictationTextDetailPath(textId)}/text`;
}

/** `POST /api/dictation/recordings/:id/chunks`: загрузка чанка записи. */
export function recordingChunksPath(recordingId: string): string {
  return `${DICTATION_PATH}/recordings/${encodeURIComponent(recordingId)}/chunks`;
}

export interface RecordingChunkUploadInput {
  recordingId: string;
  partIndex: number;
  chunkIndex: number;
  durationSec: number;
  contentType: string;
  audio: Blob;
}

export interface OfflineApi {
  /** `POST /api/dictation/notes`: текстовая заметка. */
  note(
    text: string,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<NoteResponse>;
  /** `PATCH /api/chapters/:chapterId/text`: ручная правка главы или абзаца. */
  editChapterText(
    chapterId: string,
    input: ChapterTextEditRequest,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<ChapterTextEditResponse>;
  /** `PATCH /api/dictation/texts/:textId/text`: ручная правка листа. */
  editSheetText(
    textId: string,
    input: DictationTextEditRequest,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<DictationTextEditResponse>;
  /** `POST /api/attachments`: прикрепление листа. */
  attach(
    input: AttachmentRequest,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<AttachSheetResponse>;
  /** `POST /api/chapters/:chapterId/to-sheet`: возврат главы листом. */
  chapterToSheet(
    chapterId: string,
    removeChapter: boolean,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<ChapterToSheetResponse>;
  /** `POST /api/chapters/:chapterId/move-to-book`: перенос главы в книгу. */
  moveChapterToBook(
    chapterId: string,
    targetBookId: string,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<MoveChapterToBookResponse>;
  /** `POST /api/chapters/:chapterId/move`: «выше» или «ниже». */
  moveChapter(
    chapterId: string,
    direction: MoveChapterRequest["direction"],
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<ChapterStructureResponse>;
  /** `POST /api/operations/:operationId/undo`: откат операции владельца. */
  undoOperation(
    operationId: string,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<UndoOperationResponse>;
  /** `POST /api/dictation/recordings/:id/chunks`: сырое аудио чанка. */
  uploadRecordingChunk(
    input: RecordingChunkUploadInput,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<RecordingChunkResponse>;
  /** `GET /api/chapters/:chapterId`: актуальная версия главы для повтора CAS. */
  chapter(chapterId: string, options?: RequestOptions): Promise<ChapterTextResponse>;
  /** `GET /api/dictation/texts/:textId`: актуальная версия листа для повтора CAS. */
  sheet(textId: string, options?: RequestOptions): Promise<DictationTextDetailResponse>;
}

export interface CreateOfflineApiOptions {
  /** Загрузчик аудио; по умолчанию общий XHR-загрузчик с `initData`. */
  uploader?: AudioUploader | undefined;
}

function idempotentHeaders(
  idempotencyKey: string,
): { [IDEMPOTENCY_HEADER]: string } {
  return { [IDEMPOTENCY_HEADER]: idempotencyKey };
}

export function createOfflineApi(
  client: ApiClient,
  options: CreateOfflineApiOptions = {},
): OfflineApi {
  const uploader = options.uploader ?? audioUploader;
  return {
    note: (text, idempotencyKey, requestOptions = {}) =>
      client.post<NoteResponse>(
        NOTES_PATH,
        { text },
        {
          ...requestOptions,
          headers: idempotentHeaders(idempotencyKey),
        },
      ),
    editChapterText: (chapterId, input, idempotencyKey, requestOptions = {}) =>
      client.patch<ChapterTextEditResponse>(
        chapterTextEditPath(chapterId),
        input,
        {
          ...requestOptions,
          headers: idempotentHeaders(idempotencyKey),
        },
      ),
    editSheetText: (textId, input, idempotencyKey, requestOptions = {}) =>
      client.patch<DictationTextEditResponse>(
        sheetTextEditPath(textId),
        input,
        {
          ...requestOptions,
          headers: idempotentHeaders(idempotencyKey),
        },
      ),
    attach: (input, idempotencyKey, requestOptions = {}) =>
      client.post<AttachSheetResponse>(ATTACHMENTS_PATH, input, {
        ...requestOptions,
        headers: idempotentHeaders(idempotencyKey),
      }),
    chapterToSheet: (chapterId, removeChapter, idempotencyKey, requestOptions = {}) =>
      client.post<ChapterToSheetResponse>(
        chapterToSheetPath(chapterId),
        { removeChapter },
        {
          ...requestOptions,
          headers: idempotentHeaders(idempotencyKey),
        },
      ),
    moveChapterToBook: (chapterId, targetBookId, idempotencyKey, requestOptions = {}) =>
      client.post<MoveChapterToBookResponse>(
        chapterMoveToBookPath(chapterId),
        { targetBookId },
        {
          ...requestOptions,
          headers: idempotentHeaders(idempotencyKey),
        },
      ),
    moveChapter: (chapterId, direction, idempotencyKey, requestOptions = {}) =>
      client.post<ChapterStructureResponse>(
        chapterMovePath(chapterId),
        { direction },
        {
          ...requestOptions,
          headers: idempotentHeaders(idempotencyKey),
        },
      ),
    uploadRecordingChunk: (input, idempotencyKey, requestOptions = {}) => {
      const handle = uploader.upload<RecordingChunkResponse>({
        path: recordingChunksPath(input.recordingId),
        audio: input.audio,
        contentType: input.contentType,
        durationSec: input.durationSec,
        idempotencyKey,
        headers: {
          [RECORDING_PART_HEADER]: String(input.partIndex),
          [RECORDING_CHUNK_INDEX_HEADER]: String(input.chunkIndex),
          [RECORDING_CHUNK_DURATION_HEADER]: String(input.durationSec),
        },
        ...(requestOptions.signal === undefined
          ? {}
          : { signal: requestOptions.signal }),
      });
      return handle.promise;
    },
    undoOperation: (operationId, idempotencyKey, requestOptions = {}) =>
      client.post<UndoOperationResponse>(
        operationUndoPath(operationId),
        undefined,
        {
          ...requestOptions,
          headers: idempotentHeaders(idempotencyKey),
        },
      ),
    chapter: (chapterId, requestOptions = {}) =>
      client.get<ChapterTextResponse>(chapterPath(chapterId), requestOptions),
    sheet: (textId, requestOptions = {}) =>
      client.get<DictationTextDetailResponse>(
        dictationTextDetailPath(textId),
        requestOptions,
      ),
  };
}
