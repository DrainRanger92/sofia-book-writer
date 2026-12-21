/**
 * Чанковая запись, живая расшифровка и текстовые заметки
 * (specs/011-sofia-desk, T-012).
 *
 * Бизнес-логики здесь нет: владелец приходит из проверенной подписи `initData`
 * (`context.author()`), сессии/чанки/ASR/склейку/`finish`/заметки выполняет
 * `RecordingService`. HTTP-слой проверяет заголовки до чтения тела, маппит
 * результаты в DTO контрактов и отдаёт русские ошибки:
 * `transcription_failed` (502), `part_too_long` (400), `audio_unavailable`
 * (409), `404 not_found` для чужих/неизвестных сессий/чанков и
 * `400 validation_error` с текстом «Напишите текст» для пустой заметки.
 *
 * В access-лог попадает только шаблон маршрута; аудио, расшифровка и текст
 * заметок не логируются.
 */
import {
  AUDIO_MIME_MESSAGE,
  NOTE_TEXT_REQUIRED_MESSAGE,
  RECORDING_PART_TOO_LONG_MESSAGE,
  RECORDING_TRANSCRIPTION_FAILED_MESSAGE,
  noteRequestSchema,
  recordingChunkDurationHeaderSchema,
  recordingChunkIndexHeaderSchema,
  recordingChunkIndexParamSchema,
  recordingIdParamSchema,
  recordingPartFinishRequestSchema,
  recordingPartHeaderSchema,
  recordingPartIndexParamSchema,
  type ApiRecording,
  type ApiRecordingChunk,
  type ApiRecordingPart,
  type NoteResponse,
  type RecordingChunkResponse,
  type RecordingFinishResponse,
  type RecordingPartFinishRequest,
  type RecordingPartFinishResponse,
  type RecordingResponse,
} from "../../../api/contracts.js";
import { normalizeAudioMimeType } from "../../../domain/audio.js";
import type { DictationText } from "../../../domain/dictation-texts.js";
import {
  AUDIO_UNAVAILABLE_MESSAGE,
  ApiError,
  NOT_FOUND_MESSAGE,
  TMA_UNAVAILABLE_MESSAGE,
} from "../errors.js";
import { toApiDictationTextDetail } from "../dto.js";
import type { ApiRequestContext, ApiResponse, ApiRoute } from "../router.js";
import { parseApiInput } from "../validation.js";
import { audioIntakeError } from "../audio-upload.js";
import type {
  RecordingChunkOutcome,
  RecordingChunkView,
  RecordingPartView,
  RecordingService,
  RecordingView,
} from "../../../services/recordings.js";

export interface RecordingHandlersDeps {
  /** Сервис записи; без базы/провайдеров его нет — маршруты отвечают 503. */
  recordings: RecordingService | undefined;
}

function toApiChunk(chunk: RecordingChunkView): ApiRecordingChunk {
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

function toApiPart(part: RecordingPartView): ApiRecordingPart {
  return {
    partIndex: part.partIndex,
    textId: part.textId,
    title: part.title,
    rawText: part.rawText,
    durationSec: part.durationSec,
    closed: part.closed,
    chunks: part.chunks.map((chunk) => toApiChunk(chunk)),
  };
}

function toApiRecording(
  view: RecordingView,
  options: { includeChunks: boolean },
): ApiRecording {
  return {
    id: view.id,
    status: view.status,
    partIndex: view.partIndex,
    parts: view.parts.map((part) => toApiPart(part)),
    ...(options.includeChunks
      ? { chunks: view.chunks.map((chunk) => toApiChunk(chunk)) }
      : {}),
  };
}

function chunkResponseBody(outcome: {
  chunk: RecordingChunkView;
  part: RecordingPartView;
  text: DictationText;
}): RecordingChunkResponse {
  return {
    chunk: toApiChunk(outcome.chunk),
    part: toApiPart(outcome.part),
    text: toApiDictationTextDetail(outcome.text, null),
  };
}

/** Модуль записи и заметок в таблице маршрутов API. */
export function createRecordingRoutes({
  recordings,
}: RecordingHandlersDeps): ApiRoute[] {
  function requireService(): RecordingService {
    if (recordings === undefined) {
      throw new ApiError(503, "tma_unavailable", TMA_UNAVAILABLE_MESSAGE);
    }
    return recordings;
  }

  return [
    {
      method: "POST",
      pattern: "/api/dictation/recordings",
      handler: (context) => createSession(requireService(), context),
    },
    {
      method: "GET",
      pattern: "/api/dictation/recordings/:id",
      handler: (context) => getSession(requireService(), context),
    },
    {
      method: "POST",
      pattern: "/api/dictation/recordings/:id/chunks",
      handler: (context) => uploadChunk(requireService(), context),
    },
    {
      method: "POST",
      pattern:
        "/api/dictation/recordings/:id/parts/:partIndex/chunks/:chunkIndex/retry",
      handler: (context) => retryChunk(requireService(), context),
    },
    {
      method: "POST",
      pattern: "/api/dictation/recordings/:id/parts/:partIndex/finish",
      handler: (context) => finishPart(requireService(), context),
    },
    {
      method: "POST",
      pattern: "/api/dictation/recordings/:id/finish",
      handler: (context) => finishSession(requireService(), context),
    },
    {
      method: "POST",
      pattern: "/api/dictation/notes",
      handler: (context) => createNote(requireService(), context),
    },
  ];
}

function notFound(): ApiError {
  return new ApiError(404, "not_found", NOT_FOUND_MESSAGE);
}

/** Невалидный UUID сессии трактуется как «не найдено» (как чужая сессия). */
function parseSessionIdOrNotFound(raw: string | undefined): string {
  const parsed = recordingIdParamSchema.safeParse(raw);
  if (!parsed.success) {
    throw notFound();
  }
  return parsed.data;
}

function mapChunkOutcome(outcome: RecordingChunkOutcome): ApiResponse {
  switch (outcome.kind) {
    case "ok":
      return { status: 200, body: chunkResponseBody(outcome) };
    case "not-found":
      throw notFound();
    case "transcription-failed":
      throw new ApiError(
        502,
        "transcription_failed",
        RECORDING_TRANSCRIPTION_FAILED_MESSAGE,
      );
    case "audio-unavailable":
      throw new ApiError(409, "audio_unavailable", AUDIO_UNAVAILABLE_MESSAGE);
    case "audio-rejected":
      throw audioIntakeError(outcome.reason.kind);
    case "part-too-long":
      throw new ApiError(
        400,
        "part_too_long",
        RECORDING_PART_TOO_LONG_MESSAGE,
      );
  }
}

function headerValue(
  context: ApiRequestContext,
  name: string,
): string | undefined {
  const header = context.request.headers[name];
  return Array.isArray(header) ? undefined : header;
}

async function createSession(
  service: RecordingService,
  context: ApiRequestContext,
): Promise<ApiResponse> {
  const author = await context.author();
  const view = await service.createSession(author.id);
  const body: RecordingResponse = {
    recording: toApiRecording(view, { includeChunks: false }),
  };
  return { status: 201, body };
}

async function getSession(
  service: RecordingService,
  context: ApiRequestContext,
): Promise<ApiResponse> {
  const sessionId = parseSessionIdOrNotFound(context.params["id"]);
  const author = await context.author();
  const view = await service.getSession(author.id, sessionId);
  if (view === null) {
    throw notFound();
  }
  const body: RecordingResponse = {
    recording: toApiRecording(view, { includeChunks: true }),
  };
  return { status: 200, body };
}

/**
 * `POST /api/dictation/recordings/:id/chunks`: заголовки части/чанка/длительности
 * и MIME проверяются до чтения 20 МБ тела; при отказе тело дренируется, чтобы
 * клиент получил ответ, а не сброс соединения.
 */
async function uploadChunk(
  service: RecordingService,
  context: ApiRequestContext,
): Promise<ApiResponse> {
  const sessionId = parseSessionIdOrNotFound(context.params["id"]);
  let partIndex: number;
  let chunkIndex: number;
  let durationSec: number;
  let mimeType: string;
  try {
    partIndex = parseApiInput(
      recordingPartHeaderSchema,
      headerValue(context, "x-recording-part"),
    );
    chunkIndex = parseApiInput(
      recordingChunkIndexHeaderSchema,
      headerValue(context, "x-chunk-index"),
    );
    durationSec = parseApiInput(
      recordingChunkDurationHeaderSchema,
      headerValue(context, "x-chunk-duration-sec"),
    );
    const normalized = normalizeAudioMimeType(
      headerValue(context, "content-type"),
    );
    if (normalized === null) {
      throw new ApiError(400, "validation_error", AUDIO_MIME_MESSAGE);
    }
    mimeType = normalized;
  } catch (error) {
    context.request.resume();
    throw error;
  }

  const author = await context.author();
  const body = await context.audioBody();
  const outcome = await service.uploadChunk(author.id, sessionId, {
    partIndex,
    chunkIndex,
    durationSec,
    upload: {
      data: body.data,
      mimeType,
      durationSec,
      uploadMs: body.receivedMs,
    },
  });
  return mapChunkOutcome(outcome);
}

async function retryChunk(
  service: RecordingService,
  context: ApiRequestContext,
): Promise<ApiResponse> {
  const sessionId = parseSessionIdOrNotFound(context.params["id"]);
  const partIndex = parseApiInput(
    recordingPartIndexParamSchema,
    context.params["partIndex"],
  );
  const chunkIndex = parseApiInput(
    recordingChunkIndexParamSchema,
    context.params["chunkIndex"],
  );
  const author = await context.author();
  const outcome = await service.retryChunk(
    author.id,
    sessionId,
    partIndex,
    chunkIndex,
  );
  return mapChunkOutcome(outcome);
}

async function finishPart(
  service: RecordingService,
  context: ApiRequestContext,
): Promise<ApiResponse> {
  const sessionId = parseSessionIdOrNotFound(context.params["id"]);
  let partIndex: number;
  try {
    partIndex = parseApiInput(
      recordingPartIndexParamSchema,
      context.params["partIndex"],
    );
  } catch (error) {
    context.request.resume();
    throw error;
  }
  const author = await context.author();
  const rawBody = await context.optionalJsonBody();
  const input: RecordingPartFinishRequest =
    rawBody === undefined
      ? {}
      : parseApiInput(recordingPartFinishRequestSchema, rawBody);
  const outcome = await service.finishPart(
    author.id,
    sessionId,
    partIndex,
    input.durationSec === undefined ? {} : { durationSec: input.durationSec },
  );
  switch (outcome.kind) {
    case "ok":
      return {
        status: 200,
        body: {
          part: toApiPart(outcome.part),
          text: toApiDictationTextDetail(outcome.text, null),
          recording: toApiRecording(outcome.recording, { includeChunks: true }),
        } satisfies RecordingPartFinishResponse,
      };
    case "not-found":
      throw notFound();
    case "part-too-long":
      throw new ApiError(
        400,
        "part_too_long",
        RECORDING_PART_TOO_LONG_MESSAGE,
      );
  }
}

async function finishSession(
  service: RecordingService,
  context: ApiRequestContext,
): Promise<ApiResponse> {
  const sessionId = parseSessionIdOrNotFound(context.params["id"]);
  const author = await context.author();
  const outcome = await service.finishSession(author.id, sessionId);
  if (outcome.kind === "not-found") {
    throw notFound();
  }
  const body: RecordingFinishResponse = {
    recording: toApiRecording(outcome.recording, { includeChunks: true }),
  };
  return { status: 200, body };
}

async function createNote(
  service: RecordingService,
  context: ApiRequestContext,
): Promise<ApiResponse> {
  const input = parseApiInput(noteRequestSchema, await context.jsonBody());
  const author = await context.author();
  const outcome = await service.createNote(author.id, input.text);
  if (outcome.kind === "empty") {
    throw new ApiError(400, "validation_error", NOTE_TEXT_REQUIRED_MESSAGE);
  }
  const body: NoteResponse = {
    text: toApiDictationTextDetail(outcome.text, null),
  };
  return { status: 200, body };
}
