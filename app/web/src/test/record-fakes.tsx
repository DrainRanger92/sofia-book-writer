/**
 * Фейковые API/MediaRecorder/офлайн-очередь для тестов шторки записи «Стола»
 * (T-020). Сеть, микрофон и разрешения не используются: HTTP-клиент получает
 * управляемый `fetch`, аудио — `FakeUploader`, `MediaRecorder` — `FakeMediaRecorder`,
 * очередь — `InMemoryOutboxStorage`.
 */
import { render, type RenderResult } from "@testing-library/react";
import { vi, type Mock } from "vitest";
import type {
  ApiRecording,
  ApiRecordingChunk,
  ApiRecordingPart,
  DictationTextDetail,
  DictationTextListItem,
  RecordingChunkResponse,
} from "@contracts";
import { ApiClient, ApiError } from "../api/client";
import { ApiClientProvider } from "../api/context";
import {
  createRecordingsApi,
  type RecordingsApi,
} from "../api/recordings";
import { RecordSheet } from "../desk/RecordSheet";
import {
  clampSegmentDuration,
  createSegmentRecorder,
  type SegmentRecorder,
} from "../media/segments";
import {
  createMicrophoneSession,
  type MicrophoneSession,
} from "../media/microphoneSession";
import type { MediaRecorderConstructorLike } from "../media/recorder";
import {
  InMemoryOutboxStorage,
} from "../offline/outbox";
import { createOutboxQueue, type OutboxQueue } from "../offline/outbox-queue";
import { TelegramProvider } from "../telegram/context";
import type { TelegramContext } from "../telegram/adapter";
import {
  FakeMediaRecorder,
  FakeStream,
  FakeTrack,
  FakeUploader,
  type UploaderCall,
} from "./dictation-fakes";
import {
  apiError,
  deferred,
  fakeTelegram,
  jsonResponse,
  TEST_INIT_DATA,
  type Deferred,
} from "./fakes";

export const RECORDING_ID = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1";
export const RECORDING_TEXT_ID = "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2";
export const RECORDING_CHUNK_ID = "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3";
export const RECORDING_OWNER_SCOPE = "v1-test-record-owner";
export const RECORDING_FIXED_ISO = "2026-03-12T10:00:00.000Z";

/** Детерминированный UUID листа части: у частей разные textId. */
export function recordingTextId(partIndex: number): string {
  const suffix = String(Math.max(0, Math.trunc(partIndex))).padStart(12, "0");
  return `b2b2b2b2-b2b2-4b2b-8b2b-${suffix}`;
}

export function makeTextDetail(
  rawText: string,
  overrides: Partial<DictationTextDetail> = {},
): DictationTextDetail {
  return {
    id: RECORDING_TEXT_ID,
    title: null,
    state: "draft",
    formatStatus: "idle",
    rawText,
    formattedText: null,
    target: null,
    createdAt: RECORDING_FIXED_ISO,
    updatedAt: RECORDING_FIXED_ISO,
    ...overrides,
  };
}

export function makeChunk(
  options: {
    partIndex?: number;
    chunkIndex?: number;
    durationSec?: number;
    status?: ApiRecordingChunk["status"];
    transcript?: string | null;
  } = {},
): ApiRecordingChunk {
  const durationSec = clampSegmentDuration(options.durationSec ?? 25);
  const status = options.status ?? "recognized";
  return {
    id: RECORDING_CHUNK_ID,
    partIndex: options.partIndex ?? 1,
    chunkIndex: options.chunkIndex ?? 0,
    durationSec,
    status,
    transcript:
      options.transcript === undefined
        ? status === "recognized"
          ? "текст"
          : null
        : options.transcript,
    errorCode: status === "failed" ? "transcription_failed" : null,
  };
}

export function makePart(
  options: {
    partIndex?: number;
    textId?: string;
    rawText?: string;
    durationSec?: number;
    closed?: boolean;
    title?: string | null;
    chunks?: ApiRecordingChunk[];
  } = {},
): ApiRecordingPart {
  return {
    partIndex: options.partIndex ?? 1,
    textId: options.textId ?? recordingTextId(options.partIndex ?? 1),
    title: options.title ?? null,
    rawText: options.rawText ?? "",
    durationSec: options.durationSec ?? 0,
    closed: options.closed ?? false,
    chunks: options.chunks ?? [],
  };
}

export function makeRecording(
  overrides: Partial<ApiRecording> = {},
): ApiRecording {
  return {
    id: RECORDING_ID,
    status: "recording",
    partIndex: 1,
    parts: [],
    chunks: [],
    ...overrides,
  };
}

export function makeChunkResponse(options: {
  partIndex?: number;
  chunkIndex?: number;
  durationSec?: number;
  rawText: string;
  transcript?: string;
  closed?: boolean;
  title?: string | null;
  createdAt?: string;
}): RecordingChunkResponse {
  const partIndex = options.partIndex ?? 1;
  const chunkIndex = options.chunkIndex ?? 0;
  const durationSec = clampSegmentDuration(options.durationSec ?? 25);
  const chunk = makeChunk({
    partIndex,
    chunkIndex,
    durationSec,
    status: "recognized",
    transcript: options.transcript ?? options.rawText,
  });
  const part = makePart({
    partIndex,
    rawText: options.rawText,
    durationSec,
    closed: options.closed ?? false,
    title: options.title ?? null,
    chunks: [chunk],
  });
  return {
    chunk,
    part,
    text: makeTextDetail(options.rawText, {
      id: recordingTextId(partIndex),
      ...(options.title === undefined ? {} : { title: options.title }),
      ...(options.createdAt === undefined
        ? {}
        : { createdAt: options.createdAt, updatedAt: options.createdAt }),
    }),
  };
}

export interface RecordedHttpCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly body: string | null;
}

/** Управляемый сервер записи/заметок для `ApiClient` (без сети). */
export class FakeRecordingsServer {
  readonly calls: RecordedHttpCall[] = [];
  readonly texts: DictationTextDetail[] = [];
  nowIso: () => string = () => new Date().toISOString();
  recording: ApiRecording = makeRecording();
  createError: Response | null = null;
  getError: Response | null = null;
  getGate: Deferred<void> | null = null;
  getRecording: ((id: string) => Promise<Response> | Response) | null = null;
  finishPartError: Response | null = null;
  finishError: Response | null = null;
  retryError: Response | null = null;
  retryGate: Deferred<void> | null = null;
  retryResponse: RecordingChunkResponse | null = null;
  noteError: Response | null = null;
  noteGate: Deferred<void> | null = null;
  notesCreated: Array<{ text: string; idempotencyKey: string | null }> = [];

  callsMatching(
    method: string,
    pattern: RegExp,
  ): RecordedHttpCall[] {
    return this.calls.filter(
      (call) => call.method === method && pattern.test(call.url),
    );
  }

  updateFromChunkResponse(response: RecordingChunkResponse): void {
    const parts = [...this.recording.parts];
    const index = parts.findIndex(
      (part) => part.partIndex === response.part.partIndex,
    );
    if (index >= 0) {
      parts[index] = { ...response.part };
    } else {
      parts.push({ ...response.part });
    }
    parts.sort((a, b) => a.partIndex - b.partIndex);
    const chunks = new Map<string, ApiRecordingChunk>();
    for (const chunk of this.recording.chunks ?? []) {
      chunks.set(`${chunk.partIndex}:${chunk.chunkIndex}`, chunk);
    }
    for (const chunk of response.part.chunks ?? []) {
      chunks.set(`${chunk.partIndex}:${chunk.chunkIndex}`, chunk);
    }
    this.recording = {
      ...this.recording,
      parts,
      chunks: [...chunks.values()].sort(
        (a, b) =>
          a.partIndex - b.partIndex || a.chunkIndex - b.chunkIndex,
      ),
    };
  }

  recordText(text: DictationTextDetail): void {
    const index = this.texts.findIndex((item) => item.id === text.id);
    if (index >= 0) {
      this.texts[index] = text;
    } else {
      this.texts.push(text);
    }
  }

  fetch = async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ): Promise<Response> => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const body = typeof init.body === "string" ? init.body : null;
    this.calls.push({ method, url, headers, body });

    if (method === "POST" && url === "/api/dictation/recordings") {
      if (this.createError) {
        return this.createError;
      }
      return jsonResponse(
        {
          recording: makeRecording({
            id: RECORDING_ID,
            status: "recording",
            partIndex: 1,
            parts: [],
            chunks: [],
          }),
        },
        201,
      );
    }

    const getMatch = /^\/api\/dictation\/recordings\/([^/]+)$/.exec(url);
    if (getMatch && method === "GET") {
      if (this.getGate) {
        await this.getGate.promise;
      }
      if (this.getError) {
        return this.getError;
      }
      if (this.getRecording) {
        return this.getRecording(getMatch[1] ?? "");
      }
      if ((getMatch[1] ?? "") !== this.recording.id) {
        return apiError(404, "not_found", "Не найдено.");
      }
      return jsonResponse({ recording: this.recording });
    }

    const retryMatch =
      /^\/api\/dictation\/recordings\/([^/]+)\/parts\/(\d+)\/chunks\/(\d+)\/retry$/.exec(
        url,
      );
    if (retryMatch && method === "POST") {
      if (this.retryGate) {
        await this.retryGate.promise;
      }
      if (this.retryError) {
        return this.retryError;
      }
      return jsonResponse(
        this.retryResponse ??
          makeChunkResponse({
            rawText: "Повтор распознан.",
            partIndex: Number(retryMatch[2]),
            chunkIndex: Number(retryMatch[3]),
          }),
      );
    }

    const partFinishMatch =
      /^\/api\/dictation\/recordings\/([^/]+)\/parts\/(\d+)\/finish$/.exec(url);
    if (partFinishMatch && method === "POST") {
      if (this.finishPartError) {
        return this.finishPartError;
      }
      const partIndex = Number(partFinishMatch[2]);
      let requestedDuration: number | undefined;
      if (body !== null) {
        try {
          const parsed = JSON.parse(body) as { durationSec?: unknown };
          if (typeof parsed.durationSec === "number") {
            requestedDuration = parsed.durationSec;
          }
        } catch {
          requestedDuration = undefined;
        }
      }
      const existing = this.recording.parts.find(
        (part) => part.partIndex === partIndex,
      );
      const durationSec =
        requestedDuration ?? existing?.durationSec ?? 0;
      // Сервер ставит заголовок «Запись · часть N» закрываемой части на
      // границе 3600 с (авто-разбиение); следующая часть начинается без него.
      const autoTitle = durationSec === 3600;
      const title = autoTitle
        ? `Запись · часть ${partIndex}`
        : (existing?.title ?? null);
      const rawText = existing?.rawText ?? "";
      const timestamp = this.nowIso();
      const text = makeTextDetail(rawText, {
        id: existing?.textId ?? recordingTextId(partIndex),
        title,
        state: "draft",
        formatStatus: rawText.trim() === "" ? "idle" : "queued",
        createdAt: this.texts.find(
          (item) => item.id === (existing?.textId ?? recordingTextId(partIndex)),
        )?.createdAt ?? timestamp,
        updatedAt: timestamp,
      });
      this.recordText(text);
      const part = makePart({
        partIndex,
        textId: text.id,
        rawText,
        title,
        durationSec,
        closed: true,
        chunks: existing?.chunks ?? [],
      });
      const parts = this.recording.parts.map((item) =>
        item.partIndex === partIndex ? part : item,
      );
      if (!parts.some((item) => item.partIndex === partIndex)) {
        parts.push(part);
      }
      parts.sort((left, right) => left.partIndex - right.partIndex);
      this.recording = { ...this.recording, parts };
      return jsonResponse({ part, text, recording: this.recording });
    }

    const finishMatch =
      /^\/api\/dictation\/recordings\/([^/]+)\/finish$/.exec(url);
    if (finishMatch && method === "POST") {
      if (this.finishError) {
        return this.finishError;
      }
      this.recording = { ...this.recording, status: "finished" };
      return jsonResponse({ recording: this.recording });
    }

    const textsMatch = /^\/api\/dictation\/texts(?:\?.*)?$/.exec(url);
    if (textsMatch && method === "GET") {
      const items: DictationTextListItem[] = [...this.texts]
        .sort((left, right) =>
          right.createdAt.localeCompare(left.createdAt) ||
          right.id.localeCompare(left.id),
        )
        .map((text) => ({
          id: text.id,
          title: text.title,
          state: text.state,
          formatStatus: text.formatStatus,
          preview: [...text.rawText].slice(0, 200).join(""),
          hasFormatted:
            text.formattedText !== null && text.formattedText.trim() !== "",
          target: text.target,
          createdAt: text.createdAt,
          updatedAt: text.updatedAt,
        }));
      return jsonResponse({ items });
    }

    if (method === "POST" && url === "/api/dictation/notes") {
      let text = "";
      if (body !== null) {
        try {
          const parsed = JSON.parse(body) as { text?: unknown };
          if (typeof parsed.text === "string") {
            text = parsed.text;
          }
        } catch {
          text = "";
        }
      }
      this.notesCreated.push({
        text,
        idempotencyKey: headers.get("Idempotency-Key"),
      });
      if (this.noteGate) {
        await this.noteGate.promise;
      }
      if (this.noteError) {
        return this.noteError;
      }
      const timestamp = this.nowIso();
      const detail = makeTextDetail(text, {
        id: recordingTextId(this.texts.length + 1),
        state: "draft",
        formatStatus: "ready",
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      this.recordText(detail);
      return jsonResponse({ text: detail });
    }

    return apiError(404, "not_found", "Не найдено.");
  };
}

export interface FakeMediaHarness {
  readonly recorder: SegmentRecorder;
  readonly microphone: MicrophoneSession;
  readonly constraints: Array<{ audio: { channelCount: number } }>;
  readonly streams: FakeStream[];
  instances(): FakeMediaRecorder[];
}

export interface FakeMediaHarnessOptions {
  /** Управляемый отказ доступа к микрофону: `true` — отклонить запрос. */
  readonly denyMicrophone?: (() => boolean) | undefined;
}

export function createFakeMediaHarness(
  options: FakeMediaHarnessOptions = {},
): FakeMediaHarness {
  FakeMediaRecorder.reset();
  const constraints: Array<{ audio: { channelCount: number } }> = [];
  const streams: FakeStream[] = [];
  const mediaDevices = {
    getUserMedia: async (request: {
      audio: { channelCount: number };
    }): Promise<FakeStream> => {
      constraints.push(request);
      if (options.denyMicrophone?.() === true) {
        throw new Error("NotAllowedError");
      }
      const stream = new FakeStream([new FakeTrack()]);
      streams.push(stream);
      return stream;
    },
  };
  const microphone = createMicrophoneSession({ mediaDevices });
  return {
    recorder: createSegmentRecorder({
      microphone,
      recorderCtor: FakeMediaRecorder as unknown as MediaRecorderConstructorLike,
      isTypeSupported: FakeMediaRecorder.isTypeSupported,
    }),
    microphone,
    constraints,
    streams,
    instances: () => FakeMediaRecorder.instances,
  };
}

export interface RecordSheetTestDeps {
  readonly server: FakeRecordingsServer;
  readonly client: ApiClient;
  readonly uploader: FakeUploader;
  readonly api: RecordingsApi;
  readonly media: FakeMediaHarness;
  readonly recorder: SegmentRecorder;
  readonly outboxStorage?: InMemoryOutboxStorage | undefined;
  readonly outbox?: OutboxQueue | undefined;
  readonly ownerScope: string;
  readonly initData: string;
  readonly onFinished: Mock;
}

export interface CreateDepsOptions {
  readonly ownerScope?: string | undefined;
  readonly initData?: string | undefined;
  readonly withOutbox?: boolean | undefined;
  /** Управляемый отказ микрофона (повтор запрашивает доступ снова). */
  readonly denyMicrophone?: (() => boolean) | undefined;
  /** Обёртка `fetchImpl` для дополнительных маршрутов (сессия, книги, лента). */
  readonly wrapFetch?: ((next: typeof fetch) => typeof fetch) | undefined;
}

export async function createRecordSheetTestDeps(
  options: CreateDepsOptions = {},
): Promise<RecordSheetTestDeps> {
  const ownerScope = options.ownerScope ?? RECORDING_OWNER_SCOPE;
  const initData = options.initData ?? TEST_INIT_DATA;
  const server = new FakeRecordingsServer();
  const baseFetch = server.fetch as unknown as typeof fetch;
  const fetchImpl =
    options.wrapFetch === undefined ? baseFetch : options.wrapFetch(baseFetch);
  const client = new ApiClient({
    getInitData: () => initData,
    fetchImpl,
  });
  const uploader = new FakeUploader();
  const api = createRecordingsApi(client, { uploader });
  const media = createFakeMediaHarness({
    denyMicrophone: options.denyMicrophone,
  });
  const withOutbox = options.withOutbox !== false;
  const outboxStorage = withOutbox ? new InMemoryOutboxStorage() : undefined;
  const outbox =
    outboxStorage === undefined
      ? undefined
      : await createOutboxQueue({ ownerScope, storage: outboxStorage });
  const onFinished = vi.fn();
  return {
    server,
    client,
    uploader,
    api,
    media,
    recorder: media.recorder,
    outboxStorage,
    outbox,
    ownerScope,
    initData,
    onFinished,
  };
}

export interface RenderRecordSheetOptions {
  readonly onFinished?: (() => void) | undefined;
  readonly ownerScope?: string | null | undefined;
}

export function renderRecordSheet(
  deps: RecordSheetTestDeps,
  options: RenderRecordSheetOptions = {},
): RenderResult {
  const ownerScope =
    options.ownerScope === undefined
      ? deps.ownerScope
      : options.ownerScope;
  const base = fakeTelegram(deps.initData);
  const telegram: TelegramContext = {
    ...base,
    ...(ownerScope === null ? {} : { ownerScope }),
  };
  const props = {
    recordings: deps.api,
    recorder: deps.recorder,
    ...(deps.outbox === undefined ? {} : { outbox: deps.outbox }),
    ownerScope,
    onFinished: options.onFinished ?? deps.onFinished,
  };
  return render(
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={deps.client}>
        <RecordSheet {...props} />
      </ApiClientProvider>
    </TelegramProvider>,
  );
}

export interface LastUploadMeta {
  readonly path: string;
  readonly partIndex: number;
  readonly chunkIndex: number;
  readonly durationSec: number;
  readonly idempotencyKey: string;
  readonly contentType: string;
  readonly audioSize: number;
}

export function lastUploadCall(uploader: FakeUploader): UploaderCall {
  return uploader.last();
}

export function lastUploadMeta(uploader: FakeUploader): LastUploadMeta {
  const request = uploader.last().request;
  const headers = request.headers ?? {};
  return {
    path: request.path ?? "",
    partIndex: Number(headers["X-Recording-Part"]),
    chunkIndex: Number(headers["X-Chunk-Index"]),
    durationSec: Number(headers["X-Chunk-Duration-Sec"]),
    idempotencyKey: request.idempotencyKey ?? "",
    contentType: request.contentType,
    audioSize: request.audio.size,
  };
}

export function succeedLastUpload(
  deps: RecordSheetTestDeps,
  options: {
    rawText: string;
    durationSec?: number;
    title?: string | null;
    createdAt?: string;
  },
): void {
  const meta = lastUploadMeta(deps.uploader);
  const response = makeChunkResponse({
    partIndex: meta.partIndex,
    chunkIndex: meta.chunkIndex,
    durationSec: options.durationSec ?? meta.durationSec,
    rawText: options.rawText,
    ...(options.title === undefined ? {} : { title: options.title }),
    ...(options.createdAt === undefined
      ? {}
      : { createdAt: options.createdAt }),
  });
  deps.server.updateFromChunkResponse(response);
  deps.uploader.succeed(response);
}

export function failLastUpload(deps: RecordSheetTestDeps, error: unknown): void {
  deps.uploader.fail(error);
}

export function networkChunkError(): ApiError {
  return new ApiError(
    0,
    "network_error",
    "Нет соединения с сервером. Проверьте сеть.",
  );
}

export function asrChunkError(): ApiError {
  return new ApiError(
    502,
    "transcription_failed",
    "Не удалось расшифровать аудио.",
  );
}

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export { deferred };
