/**
 * API чанковой записи и текстовых заметок «Стола» (specs/011-sofia-desk/
 * plan.md §2.5, T-012; T-020).
 *
 * Тонкая обёртка над общим `ApiClient` и `createOfflineApi`:
 * - сессия записи, восстановление, повтор чанка, закрытие части/сессии и
 *   заметка идут через JSON-клиент с `Idempotency-Key` на каждой логической
 *   попытке;
 * - загрузка сырого аудио чанка использует существующий `AudioUploader`
 *   (`createOfflineApi().uploadRecordingChunk`) с заголовками
 *   `X-Recording-Part`/`X-Chunk-Index`/`X-Chunk-Duration-Sec`.
 *
 * Типы запросов и ответов берутся из общих контрактов (`import type`, без
 * серверного кода). Тексты, аудио и ключи не логируются.
 */
import type {
  NoteResponse,
  RecordingChunkResponse,
  RecordingFinishResponse,
  RecordingPartFinishResponse,
  RecordingResponse,
} from "@contracts";
import {
  IDEMPOTENCY_HEADER,
  type ApiClient,
  type ApiRequestOptions,
  type RequestOptions,
} from "./client";
import { DICTATION_PATH } from "./dictation";
import {
  createOfflineApi,
  recordingChunksPath,
  type RecordingChunkUploadInput,
} from "./offline";
import type { AudioUploader } from "./upload";

/** `POST /api/dictation/recordings`: новая сессия записи. */
export const RECORDINGS_PATH = `${DICTATION_PATH}/recordings`;

/** `POST /api/dictation/notes`: текстовая заметка без ИИ. */
export const RECORDING_NOTES_PATH = `${DICTATION_PATH}/notes`;

/** `GET /api/dictation/recordings/:id`: состояние сессии и распознанный текст. */
export function recordingPath(recordingId: string): string {
  return `${RECORDINGS_PATH}/${encodeURIComponent(recordingId)}`;
}

/** `POST .../parts/:partIndex/chunks/:chunkIndex/retry`: повтор ASR чанка. */
export function recordingChunkRetryPath(
  recordingId: string,
  partIndex: number,
  chunkIndex: number,
): string {
  return `${recordingPath(recordingId)}/parts/${String(partIndex)}/chunks/${String(chunkIndex)}/retry`;
}

/** `POST .../parts/:partIndex/finish`: закрытие части записи. */
export function recordingPartFinishPath(
  recordingId: string,
  partIndex: number,
): string {
  return `${recordingPath(recordingId)}/parts/${String(partIndex)}/finish`;
}

/** `POST .../recordings/:id/finish`: завершение сессии записи. */
export function recordingFinishPath(recordingId: string): string {
  return `${recordingPath(recordingId)}/finish`;
}

export interface RecordingPartFinishInput {
  durationSec?: number | undefined;
}

export interface RecordingsApi {
  /** `POST /api/dictation/recordings` с обязательным `Idempotency-Key`. */
  create(
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<RecordingResponse>;
  /** `GET /api/dictation/recordings/:id`: только владелец, чужая — `404`. */
  get(recordingId: string, options?: RequestOptions): Promise<RecordingResponse>;
  /** `POST .../chunks`: сырое аудио чанка и `Idempotency-Key`. */
  uploadChunk(
    input: RecordingChunkUploadInput,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<RecordingChunkResponse>;
  /** `POST .../parts/:part/chunks/:chunk/retry`: повтор по сохранённому аудио. */
  retryChunk(
    recordingId: string,
    partIndex: number,
    chunkIndex: number,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<RecordingChunkResponse>;
  /** `POST .../parts/:part/finish`: закрывает часть и ставит лист в формат. */
  finishPart(
    recordingId: string,
    partIndex: number,
    input: RecordingPartFinishInput,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<RecordingPartFinishResponse>;
  /** `POST .../finish`: идемпотентно завершает сессию записи. */
  finish(
    recordingId: string,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<RecordingFinishResponse>;
  /** `POST /api/dictation/notes`: текстовый лист без LLM/ASR. */
  note(
    text: string,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<NoteResponse>;
}

export interface CreateRecordingsApiOptions {
  /** Загрузчик аудио; по умолчанию общий XHR-загрузчик с `initData`. */
  uploader?: AudioUploader | undefined;
}

type PostOptions = Omit<ApiRequestOptions, "method" | "body">;

function idempotentOptions(
  options: RequestOptions | undefined,
  idempotencyKey: string,
): PostOptions {
  return {
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
    headers: { [IDEMPOTENCY_HEADER]: idempotencyKey },
  };
}

export function createRecordingsApi(
  client: ApiClient,
  options: CreateRecordingsApiOptions = {},
): RecordingsApi {
  const offline = createOfflineApi(client, {
    ...(options.uploader === undefined ? {} : { uploader: options.uploader }),
  });
  return {
    create: (idempotencyKey, requestOptions = {}) =>
      client.post<RecordingResponse>(
        RECORDINGS_PATH,
        {},
        idempotentOptions(requestOptions, idempotencyKey),
      ),
    get: (recordingId, requestOptions = {}) =>
      client.get<RecordingResponse>(recordingPath(recordingId), requestOptions),
    uploadChunk: (input, idempotencyKey, requestOptions = {}) =>
      offline.uploadRecordingChunk(input, idempotencyKey, requestOptions),
    retryChunk: (
      recordingId,
      partIndex,
      chunkIndex,
      idempotencyKey,
      requestOptions = {},
    ) =>
      client.post<RecordingChunkResponse>(
        recordingChunkRetryPath(recordingId, partIndex, chunkIndex),
        {},
        idempotentOptions(requestOptions, idempotencyKey),
      ),
    finishPart: (
      recordingId,
      partIndex,
      input,
      idempotencyKey,
      requestOptions = {},
    ) =>
      client.post<RecordingPartFinishResponse>(
        recordingPartFinishPath(recordingId, partIndex),
        input.durationSec === undefined
          ? {}
          : { durationSec: input.durationSec },
        idempotentOptions(requestOptions, idempotencyKey),
      ),
    finish: (recordingId, idempotencyKey, requestOptions = {}) =>
      client.post<RecordingFinishResponse>(
        recordingFinishPath(recordingId),
        {},
        idempotentOptions(requestOptions, idempotencyKey),
      ),
    note: (text, idempotencyKey, requestOptions = {}) =>
      offline.note(text, idempotencyKey, requestOptions),
  };
}

/** Экспорт заголовков пути чанка для тестов и UI без дублирования строк. */
export { recordingChunksPath };
