/**
 * Очередь сегментов записи и её отправка (specs/011-sofia-desk/plan.md §2.5,
 * T-020).
 *
 * Завершённый сегмент сначала попадает в локальную офлайн-очередь
 * (`OutboxQueue`, вид `audioChunk`, с Blob и `Idempotency-Key`), а затем
 * отправляется на `POST /api/dictation/recordings/:id/chunks` с заголовками
 * части/чанка/длительности. Успешная отправка удаляет запись из очереди и
 * отдаёт распознанный текст части наружу; ошибка сети/ASR оставляет запись и
 * Blob в очереди, увеличивая число попыток и код ошибки, чтобы UI показал
 * «Повторить» без потери сегмента.
 *
 * Особенности:
 * - порядок отправки — `partIndex → chunkIndex` (`sortOutboxRecordsForSend`),
 *   повторы с тем же `Idempotency-Key` не создают дублей аудио/текста;
 * - ошибка ASR (`transcription_failed`) означает, что сервер уже сохранил
 *   чанк как `failed`; следующий повтор идёт на `.../retry` по сохранённому
 *   аудио (без повторной загрузки), для чего в payload ставится `serverChunk`;
 * - ошибка `queue.list/remove/update` не роняет экран: возвращается русское
 *   сообщение, запись остаётся доступной для повтора;
 * - аудио и текст не логируются.
 */
import type { RecordingChunkResponse } from "@contracts";
import { ApiError } from "../api/client";
import type { RecordingChunkUploadInput } from "../api/offline";
import { newIdempotencyKey } from "../lib/uuid";
import {
  OutboxPayloadError,
  parseAudioChunkPayload,
  sortOutboxRecordsForSend,
  type AudioChunkPayload,
} from "../offline/operations";
import type { OutboxQueue, OutboxQueueItemInput } from "../offline/outbox-queue";
import type { OutboxPayload, OutboxRecord } from "../offline/outbox";
import { clampSegmentDuration } from "../media/segments";

export const CHUNK_SEND_FAILED_MESSAGE =
  "Не удалось отправить сегмент. Попробуйте ещё раз.";
export const CHUNK_QUEUE_SAVE_FAILED_MESSAGE =
  "Не удалось сохранить сегмент. Попробуйте ещё раз.";
export const CHUNK_QUEUE_READ_FAILED_MESSAGE =
  "Не удалось прочитать очередь. Попробуйте ещё раз.";

export interface ChunkErrorInfo {
  readonly code: string;
  readonly message: string;
}

export interface QueueAudioChunkInput {
  readonly recordingId: string;
  readonly partIndex: number;
  readonly chunkIndex: number;
  readonly durationSec: number;
  readonly contentType?: string | undefined;
  readonly blob: Blob;
}

export interface FlushRecordingChunksOptions {
  readonly queue: OutboxQueue;
  readonly recordingId: string;
  readonly uploadChunk: (
    input: RecordingChunkUploadInput,
    idempotencyKey: string,
  ) => Promise<RecordingChunkResponse>;
  readonly retryChunk: (
    recordingId: string,
    partIndex: number,
    chunkIndex: number,
    idempotencyKey: string,
  ) => Promise<RecordingChunkResponse>;
  /** Вызывается после каждого успешного чанка с текстом и длительностью части. */
  readonly onText?: (
    partIndex: number,
    rawText: string,
    durationSec: number,
  ) => void;
  readonly newKey?: (() => string) | undefined;
}

export interface FlushRecordingChunksResult {
  readonly ok: boolean;
  readonly pending: number;
  readonly error?: ChunkErrorInfo | undefined;
}

export function isChunkServerFailedPayload(payload: OutboxPayload): boolean {
  return payload["serverChunk"] === true;
}

/**
 * Добавляет завершённый сегмент в очередь. Ключ идемпотентности создаётся
 * один раз на сегмент и переиспользуется при сетевых повторах.
 */
export function enqueueAudioChunk(
  queue: OutboxQueue,
  input: QueueAudioChunkInput,
): Promise<OutboxRecord> {
  const payload: OutboxPayload = {
    recordingId: input.recordingId,
    partIndex: input.partIndex,
    chunkIndex: input.chunkIndex,
    durationSec: clampSegmentDuration(input.durationSec),
    ...(input.contentType === undefined || input.contentType.trim() === ""
      ? {}
      : { contentType: input.contentType }),
  };
  const item: OutboxQueueItemInput = {
    kind: "audioChunk",
    payload,
    blob: input.blob,
    idempotencyKey: newIdempotencyKey(),
  };
  return queue.add(item);
}

export interface QueuedRecordingChunksSummary {
  readonly count: number;
  readonly maxChunkIndexByPart: ReadonlyMap<number, number>;
}

/** Сводка ожидающих отправки чанков сессии: число и максимальные индексы. */
export async function summarizeQueuedRecordingChunks(
  queue: OutboxQueue,
  recordingId: string,
): Promise<QueuedRecordingChunksSummary> {
  const records = await queue.list();
  let count = 0;
  const maxChunkIndexByPart = new Map<number, number>();
  for (const record of records) {
    if (record.kind !== "audioChunk") {
      continue;
    }
    let payload: AudioChunkPayload;
    try {
      payload = parseAudioChunkPayload(record.payload);
    } catch {
      continue;
    }
    if (payload.recordingId !== recordingId) {
      continue;
    }
    count += 1;
    const previous = maxChunkIndexByPart.get(payload.partIndex) ?? -1;
    if (payload.chunkIndex > previous) {
      maxChunkIndexByPart.set(payload.partIndex, payload.chunkIndex);
    }
  }
  return { count, maxChunkIndexByPart };
}

function normalizeChunkError(error: unknown): ChunkErrorInfo {
  if (error instanceof OutboxPayloadError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof ApiError) {
    return {
      code: error.code.trim() === "" ? "network_error" : error.code,
      message:
        error.message.trim() === "" ? CHUNK_SEND_FAILED_MESSAGE : error.message,
    };
  }
  if (error instanceof Error && error.message.trim() !== "") {
    return { code: "send_failed", message: error.message };
  }
  return { code: "send_failed", message: CHUNK_SEND_FAILED_MESSAGE };
}

function payloadRecordingId(record: OutboxRecord): string | null {
  const value = record.payload["recordingId"];
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

async function pendingCount(
  queue: OutboxQueue,
  recordingId: string,
): Promise<number> {
  try {
    const records = await queue.list();
    return records.filter(
      (record) =>
        record.kind === "audioChunk" &&
        payloadRecordingId(record) === recordingId,
    ).length;
  } catch {
    return 1;
  }
}

/**
 * Отправляет все ожидающие чанки сессии по порядку. Останавливается на
 * первой ошибке, чтобы не терять порядок и не обходить упавший сегмент:
 * запись остаётся в очереди, а UI получает русское сообщение для повтора.
 */
export async function flushRecordingChunks(
  options: FlushRecordingChunksOptions,
): Promise<FlushRecordingChunksResult> {
  const { queue, recordingId, uploadChunk, retryChunk, onText } = options;
  const newKey = options.newKey ?? newIdempotencyKey;

  let records: OutboxRecord[];
  try {
    records = await queue.list();
  } catch (error) {
    return {
      ok: false,
      pending: 1,
      error: { code: "storage_unavailable", message: normalizeChunkError(error).message },
    };
  }

  const forSession = records.filter(
    (record) =>
      record.kind === "audioChunk" &&
      payloadRecordingId(record) === recordingId,
  );
  if (forSession.length === 0) {
    return { ok: true, pending: 0 };
  }
  const ordered = sortOutboxRecordsForSend(forSession);

  for (const record of ordered) {
    let payload: AudioChunkPayload;
    try {
      payload = parseAudioChunkPayload(record.payload);
      if (payload.recordingId !== recordingId) {
        continue;
      }
    } catch (error) {
      const info = normalizeChunkError(error);
      await safeUpdateRecord(queue, record, {
        attempts: record.attempts + 1,
        status: "failed",
        nextAttemptAt: null,
        errorCode: info.code,
      });
      return {
        ok: false,
        pending: await pendingCount(queue, recordingId),
        error: info,
      };
    }

    if (record.blob === undefined && !isChunkServerFailedPayload(record.payload)) {
      const info: ChunkErrorInfo = {
        code: "invalid_payload",
        message: "У чанка записи нет аудио.",
      };
      await safeUpdateRecord(queue, record, {
        attempts: record.attempts + 1,
        status: "failed",
        nextAttemptAt: null,
        errorCode: info.code,
      });
      return {
        ok: false,
        pending: await pendingCount(queue, recordingId),
        error: info,
      };
    }

    let response: RecordingChunkResponse;
    try {
      if (isChunkServerFailedPayload(record.payload)) {
        // Сервер уже сохранил чанк как failed: повторяем ASR по его аудио.
        response = await retryChunk(
          recordingId,
          payload.partIndex,
          payload.chunkIndex,
          newKey(),
        );
      } else {
        const contentType =
          payload.contentType ??
          (record.blob !== undefined && record.blob.type.trim() !== ""
            ? record.blob.type
            : "audio/webm");
        response = await uploadChunk(
          {
            recordingId,
            partIndex: payload.partIndex,
            chunkIndex: payload.chunkIndex,
            durationSec: payload.durationSec,
            contentType,
            audio: record.blob as Blob,
          },
          record.idempotencyKey,
        );
      }
    } catch (error) {
      const info = normalizeChunkError(error);
      const serverHasChunk =
        info.code === "transcription_failed" ||
        isChunkServerFailedPayload(record.payload);
      await safeUpdateRecord(queue, record, {
        attempts: record.attempts + 1,
        status: "pending",
        nextAttemptAt: null,
        errorCode: info.code,
        ...(serverHasChunk
          ? { payload: { ...record.payload, serverChunk: true } }
          : {}),
      });
      return {
        ok: false,
        pending: await pendingCount(queue, recordingId),
        error: info,
      };
    }

    try {
      await queue.remove(record.id);
    } catch (error) {
      return {
        ok: false,
        pending: await pendingCount(queue, recordingId),
        error: {
          code: "storage_unavailable",
          message: normalizeChunkError(error).message,
        },
      };
    }
    onText?.(
      response.part.partIndex,
      response.part.rawText,
      response.part.durationSec,
    );
  }

  return { ok: true, pending: 0 };
}

async function safeUpdateRecord(
  queue: OutboxQueue,
  record: OutboxRecord,
  patch: Parameters<OutboxQueue["update"]>[1],
): Promise<void> {
  try {
    await queue.update(record.id, patch);
  } catch {
    // Сбой обновления очереди не должен скрывать исходную ошибку отправки:
    // запись с Blob остаётся в очереди и может быть повторена.
  }
}
