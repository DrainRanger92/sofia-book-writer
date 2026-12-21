/**
 * HTTP-контракт чанковой записи, живой расшифровки, `finish` и текстовых
 * заметок (specs/011-sofia-desk, T-012).
 *
 * Тесты идут через настоящий сервер на `pg-mem`, подписанный `initData`,
 * фейковые ASR и аудиохранилище в памяти: сеть, токены и `.env` не нужны.
 * Проверяются сессия и её владелец, загрузка чанков с лимитами заголовков,
 * идемпотентность и отсутствие дублей, out-of-order склейка текста, `failed`
 * и повтор ASR по сохранённому аудио, закрытие части/сессии и `FormattingQueue`,
 * текстовые заметки без ИИ, скрытие незакрытых частей из «Листов» и отсутствие
 * утечек аудио/текста в логи.
 */
import { randomUUID } from "node:crypto";
import type { Transcript } from "../src/ports/asr.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  NOTE_TEXT_REQUIRED_MESSAGE,
  RECORDING_CHUNK_DURATION_MESSAGE,
  RECORDING_PART_MESSAGE,
  RECORDING_PART_TOO_LONG_MESSAGE,
  RECORDING_TRANSCRIPTION_FAILED_MESSAGE,
  dictationTextsListResponseSchema,
  noteResponseSchema,
  recordingChunkResponseSchema,
  recordingFinishResponseSchema,
  recordingPartFinishResponseSchema,
  recordingResponseSchema,
} from "../src/api/contracts.js";
import type { LogEntry } from "./helpers/http.js";
import {
  TEST_PUBLIC_URL,
  buildSignedInitData,
} from "./helpers/init-data.js";
import {
  createRecordingLogger,
  startTestServer,
  testConfig,
  type TestServer,
} from "./helpers/http.js";
import {
  createDictationTextService,
  type DictationTextService,
} from "../src/services/dictation-texts.js";
import { createMemoryAudioStorage } from "./helpers/audio.js";
import { createFakeAsr } from "./helpers/dictation.js";
import { createTestRecordings } from "./helpers/recordings.js";
import { createTestApp, type TestApp } from "./helpers/services.js";

const ALICE = 950_001;
const BOB = 950_002;
const AUDIO_SECRET = "СЕКРЕТНОЕ-АУДИО-ЧАНКА";
const TRANSCRIPT_SECRET = "СЕКРЕТНЫЙ-ТРАНСКРИПТ";
const NOTE_SECRET = "СЕКРЕТНАЯ-ЗАМЕТКА-АВТОРА";

let currentAuthDate = 0;

function initDataFor(telegramId: number): string {
  return buildSignedInitData({
    authDate: currentAuthDate,
    userId: telegramId,
    firstName: "София",
    username: "sofia",
  });
}

function authHeaders(telegramId = ALICE): Record<string, string> {
  return {
    "x-telegram-init-data": initDataFor(telegramId),
    origin: TEST_PUBLIC_URL,
  };
}

function errorCodeOf(body: unknown): string | undefined {
  return (body as { error?: { code?: string } } | null)?.error?.code;
}

function errorMessageOf(body: unknown): string | undefined {
  return (body as { error?: { message?: string } } | null)?.error?.message;
}

const AUDIO_BYTES = new TextEncoder().encode(AUDIO_SECRET);

describe("HTTP API чанковой записи и заметок (T-012)", () => {
  let app: TestApp;
  let current: Date;
  let serviceLogs: LogEntry[];
  let servers: TestServer[];
  let storage: ReturnType<typeof createMemoryAudioStorage>;
  let asrBehavior: (input: { durationSec: number; data: Uint8Array }) => Promise<Transcript>;
  let asrCalls: number;
  let wakeCount: number;
  let recordingsService: ReturnType<typeof createTestRecordings>["service"];
  let dictationTextsService: DictationTextService;

  beforeEach(async () => {
    current = new Date("2026-12-20T10:00:00.000Z");
    currentAuthDate = Math.floor(current.getTime() / 1000);
    app = await createTestApp();
    serviceLogs = [];
    servers = [];
    storage = createMemoryAudioStorage();
    asrBehavior = async () => ({ text: TRANSCRIPT_SECRET, model: "fake-asr" });
    asrCalls = 0;
    wakeCount = 0;
    const logger = createRecordingLogger(serviceLogs);
    const asr = createFakeAsr(async (input) => {
      asrCalls += 1;
      return asrBehavior({
        durationSec: input.durationSec,
        data: input.data,
      });
    });
    const recordings = createTestRecordings({
      app,
      logger,
      asr,
      storage,
      now: () => current,
      onFormatRequested: () => {
        wakeCount += 1;
      },
    });
    recordingsService = recordings.service;
    dictationTextsService = createDictationTextService({
      texts: app.repositories.dictationTexts,
      chapters: app.chapters,
      logger,
    });
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await server.close();
    }
    await app.close();
  });

  async function start(
    service: typeof recordingsService = recordingsService,
  ): Promise<TestServer> {
    const server = await startTestServer({
      app,
      config: testConfig(),
      now: () => current.getTime(),
      recordings: service,
      dictationTexts: dictationTextsService,
    });
    servers.push(server);
    return server;
  }

  async function createSession(
    server: TestServer,
    telegramId = ALICE,
  ): Promise<string> {
    const response = await fetch(`${server.baseUrl}/api/dictation/recordings`, {
      method: "POST",
      headers: {
        ...authHeaders(telegramId),
        "idempotency-key": randomUUID(),
      },
    });
    expect(response.status).toBe(201);
    const body = recordingResponseSchema.parse(await response.json());
    expect(body.recording.status).toBe("recording");
    expect(body.recording.partIndex).toBe(1);
    expect(body.recording.parts).toEqual([]);
    return body.recording.id;
  }

  interface ChunkOptions {
    sessionId: string;
    partIndex?: number;
    chunkIndex?: number;
    durationSec?: number;
    mimeType?: string;
    data?: Uint8Array;
    key?: string;
    telegramId?: number;
    omitHeaders?: string[];
  }

  function uploadChunk(
    server: TestServer,
    options: ChunkOptions,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      ...authHeaders(options.telegramId ?? ALICE),
      "idempotency-key": options.key ?? randomUUID(),
      "content-type": options.mimeType ?? "audio/webm;codecs=opus",
      "x-recording-part": String(options.partIndex ?? 1),
      "x-chunk-index": String(options.chunkIndex ?? 0),
      "x-chunk-duration-sec": String(options.durationSec ?? 25),
    };
    for (const name of options.omitHeaders ?? []) {
      delete headers[name];
    }
    return fetch(
      `${server.baseUrl}/api/dictation/recordings/${options.sessionId}/chunks`,
      {
        method: "POST",
        headers,
        body: options.data ?? AUDIO_BYTES,
      },
    );
  }

  function getJson(
    server: TestServer,
    path: string,
    telegramId = ALICE,
  ): Promise<Response> {
    return fetch(`${server.baseUrl}${path}`, {
      headers: authHeaders(telegramId),
    });
  }

  function postAction(
    server: TestServer,
    path: string,
    options: {
      telegramId?: number;
      key?: string;
      body?: unknown;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      ...authHeaders(options.telegramId ?? ALICE),
    };
    if (options.key !== undefined) {
      headers["idempotency-key"] = options.key;
    }
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    return fetch(`${server.baseUrl}${path}`, {
      method: "POST",
      headers,
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    });
  }

  async function listTexts(
    server: TestServer,
    telegramId = ALICE,
  ): Promise<{ id: string; preview: string; formatStatus: string; target: unknown }[]> {
    const response = await getJson(server, "/api/dictation/texts", telegramId);
    expect(response.status).toBe(200);
    return dictationTextsListResponseSchema.parse(await response.json()).items;
  }

  it("создаёт сессию и отдаёт состояние только владельцу; чужая/неизвестная — 404", async () => {
    const server = await start();
    const response = await fetch(`${server.baseUrl}/api/dictation/recordings`, {
      method: "POST",
      headers: {
        ...authHeaders(ALICE),
        "idempotency-key": randomUUID(),
      },
    });
    expect(response.status).toBe(201);
    const created = recordingResponseSchema.parse(await response.json());
    expect(created.recording).toMatchObject({
      status: "recording",
      partIndex: 1,
      parts: [],
    });
    expect(created.recording.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
    );

    const own = await getJson(
      server,
      `/api/dictation/recordings/${created.recording.id}`,
    );
    expect(own.status).toBe(200);
    const ownBody = recordingResponseSchema.parse(await own.json());
    expect(ownBody.recording).toMatchObject({
      id: created.recording.id,
      status: "recording",
      partIndex: 1,
      parts: [],
      chunks: [],
    });

    const foreign = await getJson(
      server,
      `/api/dictation/recordings/${created.recording.id}`,
      BOB,
    );
    expect(foreign.status).toBe(404);
    expect(errorCodeOf(await foreign.json())).toBe("not_found");

    const unknown = await getJson(
      server,
      `/api/dictation/recordings/${randomUUID()}`,
    );
    expect(unknown.status).toBe(404);
    expect(errorCodeOf(await unknown.json())).toBe("not_found");

    const invalid = await getJson(server, "/api/dictation/recordings/not-uuid");
    expect(invalid.status).toBe(404);

    // Без Idempotency-Key сессия не создаётся и автор не появляется.
    const noKey = await fetch(`${server.baseUrl}/api/dictation/recordings`, {
      method: "POST",
      headers: authHeaders(ALICE),
    });
    expect(noKey.status).toBe(400);
    expect(errorCodeOf(await noKey.json())).toBe("validation_error");

    const serialized = JSON.stringify([serviceLogs, server.logs]);
    expect(serialized).not.toContain(initDataFor(ALICE));
    expect(serialized).not.toContain(initDataFor(BOB));
    expect(serialized).not.toContain("ownerId");
  });

  it("загружает чанки, склеивает out-of-order и не создаёт дублей при повторе", async () => {
    const server = await start();
    const sessionId = await createSession(server);
    asrBehavior = async (input) => {
      const marker = Buffer.from(input.data).toString("utf8");
      const map: Record<string, string> = {
        "audio-0": "Первый фрагмент",
        "audio-1": "Второй фрагмент",
        "audio-2": "Третий фрагмент",
      };
      return { text: map[marker] ?? "Пусто", model: "fake-asr" };
    };
    const bytesOf = (marker: string): Uint8Array =>
      new TextEncoder().encode(marker);

    const thirdKey = randomUUID();
    const third = await uploadChunk(server, {
      sessionId,
      chunkIndex: 2,
      durationSec: 30,
      data: bytesOf("audio-2"),
      key: thirdKey,
    });
    expect(third.status).toBe(200);
    const thirdRaw = await third.json();
    const thirdBody = recordingChunkResponseSchema.parse(thirdRaw);
    expect(thirdBody.chunk).toMatchObject({
      partIndex: 1,
      chunkIndex: 2,
      durationSec: 30,
      status: "recognized",
      transcript: "Третий фрагмент",
    });
    expect(thirdBody.part).toMatchObject({
      partIndex: 1,
      rawText: "Третий фрагмент",
      durationSec: 30,
      closed: false,
    });
    expect(thirdBody.text).toMatchObject({
      rawText: "Третий фрагмент",
      state: "draft",
      formatStatus: "idle",
      target: null,
    });

    // Незакрытая часть не попадает в активную ленту «Листы» и недоступна как лист.
    expect(await listTexts(server)).toEqual([]);
    const hiddenDetail = await getJson(
      server,
      `/api/dictation/texts/${thirdBody.text.id}`,
    );
    expect(hiddenDetail.status).toBe(404);

    const first = await uploadChunk(server, {
      sessionId,
      chunkIndex: 0,
      durationSec: 20,
      data: bytesOf("audio-0"),
    });
    expect(first.status).toBe(200);
    const firstBody = recordingChunkResponseSchema.parse(await first.json());
    expect(firstBody.text.rawText).toBe("Первый фрагмент Третий фрагмент");

    const second = await uploadChunk(server, {
      sessionId,
      chunkIndex: 1,
      durationSec: 25,
      data: bytesOf("audio-1"),
      key: randomUUID(),
    });
    expect(second.status).toBe(200);
    const secondBody = recordingChunkResponseSchema.parse(await second.json());
    expect(secondBody.part.rawText).toBe(
      "Первый фрагмент Второй фрагмент Третий фрагмент",
    );
    expect(secondBody.text.rawText).toBe(
      "Первый фрагмент Второй фрагмент Третий фрагмент",
    );
    expect(secondBody.part.durationSec).toBe(75);
    expect(asrCalls).toBe(3);
    expect(storage.files.size).toBe(3);

    // Повтор того же (part, chunkIndex) с новым ключом не создаёт дубль.
    const duplicate = await uploadChunk(server, {
      sessionId,
      chunkIndex: 1,
      durationSec: 25,
      data: bytesOf("audio-1"),
    });
    expect(duplicate.status).toBe(200);
    const duplicateBody = recordingChunkResponseSchema.parse(
      await duplicate.json(),
    );
    expect(duplicateBody.chunk.id).toBe(secondBody.chunk.id);
    expect(duplicateBody.text.rawText).toBe(secondBody.text.rawText);
    expect(asrCalls).toBe(3);
    expect(storage.files.size).toBe(3);

    // Повтор с тем же Idempotency-Key возвращает сохранённый ответ.
    const replayed = await uploadChunk(server, {
      sessionId,
      chunkIndex: 2,
      durationSec: 30,
      data: bytesOf("audio-2"),
      key: thirdKey,
    });
    expect(replayed.status).toBe(200);
    expect(await replayed.json()).toEqual(thirdRaw);
    expect(asrCalls).toBe(3);
    expect(storage.files.size).toBe(3);

    const recording = await getJson(
      server,
      `/api/dictation/recordings/${sessionId}`,
    );
    expect(recording.status).toBe(200);
    const state = recordingResponseSchema.parse(await recording.json());
    expect(state.recording.partIndex).toBe(1);
    expect(state.recording.chunks?.map((chunk) => chunk.chunkIndex)).toEqual([
      0, 1, 2,
    ]);
    expect(state.recording.parts).toHaveLength(1);
    expect(state.recording.parts[0]?.rawText).toBe(
      "Первый фрагмент Второй фрагмент Третий фрагмент",
    );
    expect(state.recording.parts[0]?.chunks?.map((chunk) => chunk.chunkIndex)).toEqual([
      0, 1, 2,
    ]);
  });

  it("параллельный дубль чанка не оставляет файл и строку audio_files", async () => {
    const author = await app.authors.ensureAuthor({
      telegramId: ALICE,
      username: "sofia",
      firstName: "София",
    });
    let firstFindWait: (() => void) | null = null;
    let barrierArmed = true;
    let resolveRecognized!: () => void;
    const recognized = new Promise<void>((resolve) => {
      resolveRecognized = resolve;
    });
    const baseChunks = app.repositories.recordingChunks;
    const chunks = {
      ...baseChunks,
      async find(
        ownerId: string,
        sessionId: string,
        partIndex: number,
        chunkIndex: number,
      ) {
        const found = await baseChunks.find(
          ownerId,
          sessionId,
          partIndex,
          chunkIndex,
        );
        if (barrierArmed && found === null) {
          if (firstFindWait === null) {
            await new Promise<void>((resolve) => {
              firstFindWait = resolve;
            });
          } else {
            barrierArmed = false;
            const release = firstFindWait;
            firstFindWait = null;
            release();
          }
        }
        return found;
      },
      async create(...args: Parameters<typeof baseChunks.create>) {
        const created = await baseChunks.create(...args);
        if (created === null) {
          await recognized;
        }
        return created;
      },
      async updateResult(...args: Parameters<typeof baseChunks.updateResult>) {
        const updated = await baseChunks.updateResult(...args);
        if (updated?.status === "recognized") {
          resolveRecognized();
        }
        return updated;
      },
    };
    const custom = createTestRecordings({
      app,
      logger: createRecordingLogger(),
      asr: createFakeAsr(async () => ({
        text: "Параллельный текст",
        model: "fake-asr",
      })),
      storage,
      chunks,
      now: () => current,
    });
    const session = await custom.service.createSession(author.id);
    const upload = () =>
      custom.service.uploadChunk(author.id, session.id, {
        partIndex: 1,
        chunkIndex: 0,
        durationSec: 20,
        upload: {
          data: new TextEncoder().encode("audio"),
          mimeType: "audio/webm",
          durationSec: 20,
          uploadMs: 5,
        },
      });

    const [first, second] = await Promise.all([upload(), upload()]);
    if (first.kind !== "ok" || second.kind !== "ok") {
      throw new Error(
        `ожидались ok, получено ${first.kind}/${second.kind}`,
      );
    }
    expect(second.chunk.id).toBe(first.chunk.id);
    const audioRows = await app.database.pool.query<{ n: number }>(
      "select count(*)::int as n from audio_files where author_id = $1",
      [author.id],
    );
    expect(audioRows.rows[0]?.n).toBe(1);
    const chunkRows = await app.database.pool.query<{ n: number }>(
      "select count(*)::int as n from recording_chunks where session_id = $1",
      [session.id],
    );
    expect(chunkRows.rows[0]?.n).toBe(1);
    expect(storage.files.size).toBe(1);
  });

  it("при ошибке ASR чанк failed с аудио, ответ 502 transcription_failed; retry дописывает текст", async () => {
    const server = await start();
    const sessionId = await createSession(server);
    let failNext = true;
    asrBehavior = async (input) => {
      if (failNext) {
        failNext = false;
        throw new Error("provider down");
      }
      const marker = Buffer.from(input.data).toString("utf8");
      return {
        text: marker === "audio-0" ? "Нулевой" : "Второй",
        model: "fake-asr",
      };
    };

    const failed = await uploadChunk(server, {
      sessionId,
      chunkIndex: 1,
      durationSec: 25,
      data: new TextEncoder().encode("audio-1"),
    });
    expect(failed.status).toBe(502);
    const failedBody = (await failed.json()) as {
      error: { code: string; message: string };
    };
    expect(failedBody.error.code).toBe("transcription_failed");
    expect(failedBody.error.message).toBe(RECORDING_TRANSCRIPTION_FAILED_MESSAGE);

    const afterFailure = recordingResponseSchema.parse(
      await (
        await getJson(server, `/api/dictation/recordings/${sessionId}`)
      ).json(),
    );
    expect(afterFailure.recording.chunks).toHaveLength(1);
    expect(afterFailure.recording.chunks?.[0]).toMatchObject({
      chunkIndex: 1,
      status: "failed",
      errorCode: "transcription_failed",
      transcript: null,
    });
    expect(afterFailure.recording.parts[0]?.rawText).toBe("");
    expect(storage.files.size).toBe(1);

    const zero = await uploadChunk(server, {
      sessionId,
      chunkIndex: 0,
      durationSec: 25,
      data: new TextEncoder().encode("audio-0"),
    });
    expect(zero.status).toBe(200);
    const zeroBody = recordingChunkResponseSchema.parse(await zero.json());
    expect(zeroBody.part.rawText).toBe("Нулевой");

    const retry = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/1/chunks/1/retry`,
      { key: randomUUID() },
    );
    expect(retry.status).toBe(200);
    const retryBody = recordingChunkResponseSchema.parse(await retry.json());
    expect(retryBody.chunk).toMatchObject({
      chunkIndex: 1,
      status: "recognized",
      transcript: "Второй",
      errorCode: null,
    });
    expect(retryBody.text.rawText).toBe("Нулевой Второй");
    expect(storage.files.size).toBe(2);
    expect(asrCalls).toBe(3);

    // Повтор retry по уже распознанному чанку не вызывает ASR снова.
    const retryAgain = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/1/chunks/1/retry`,
      { key: randomUUID() },
    );
    expect(retryAgain.status).toBe(200);
    const retryAgainBody = recordingChunkResponseSchema.parse(
      await retryAgain.json(),
    );
    expect(retryAgainBody.text.rawText).toBe("Нулевой Второй");
    expect(asrCalls).toBe(3);

    const missing = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/1/chunks/5/retry`,
      { key: randomUUID() },
    );
    expect(missing.status).toBe(404);
  });

  it("finish части и сессии закрывает части, ставит непустые в очередь и идемпотентен", async () => {
    const server = await start();
    const sessionId = await createSession(server);
    asrBehavior = async (input) => ({
      text: Buffer.from(input.data).toString("utf8"),
      model: "fake-asr",
    });
    const first = await uploadChunk(server, {
      sessionId,
      partIndex: 1,
      chunkIndex: 0,
      data: new TextEncoder().encode("Текст части один"),
    });
    expect(first.status).toBe(200);
    const firstBody = recordingChunkResponseSchema.parse(await first.json());
    expect(await listTexts(server)).toEqual([]);

    const finishPart = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/1/finish`,
      { key: randomUUID() },
    );
    expect(finishPart.status).toBe(200);
    const finishBody = recordingPartFinishResponseSchema.parse(
      await finishPart.json(),
    );
    expect(finishBody.text).toMatchObject({
      state: "draft",
      formatStatus: "queued",
      rawText: "Текст части один",
    });
    expect(finishBody.part.closed).toBe(true);
    expect(finishBody.recording.status).toBe("recording");
    expect(wakeCount).toBe(1);

    const finishPartAgain = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/1/finish`,
      { key: randomUUID() },
    );
    expect(finishPartAgain.status).toBe(200);
    const finishPartAgainBody = recordingPartFinishResponseSchema.parse(
      await finishPartAgain.json(),
    );
    expect(finishPartAgainBody.text.formatStatus).toBe("queued");
    expect(wakeCount).toBe(1);

    const listed = await listTexts(server);
    expect(listed).toEqual([
      expect.objectContaining({
        id: firstBody.text.id,
        preview: "Текст части один",
        formatStatus: "queued",
      }),
    ]);

    const second = await uploadChunk(server, {
      sessionId,
      partIndex: 2,
      chunkIndex: 0,
      data: new TextEncoder().encode("Текст части два"),
    });
    expect(second.status).toBe(200);
    expect(await listTexts(server)).toHaveLength(1);

    const finishSession = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/finish`,
      { key: randomUUID() },
    );
    expect(finishSession.status).toBe(200);
    const finished = recordingFinishResponseSchema.parse(
      await finishSession.json(),
    );
    expect(finished.recording.status).toBe("finished");
    expect(finished.recording.parts).toHaveLength(2);
    expect(finished.recording.parts.map((part) => part.closed)).toEqual([
      true,
      true,
    ]);
    expect(finished.recording.parts.map((part) => part.rawText)).toEqual([
      "Текст части один",
      "Текст части два",
    ]);
    expect(wakeCount).toBe(2);
    expect(await listTexts(server)).toHaveLength(2);

    const finishSessionAgain = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/finish`,
      { key: randomUUID() },
    );
    expect(finishSessionAgain.status).toBe(200);
    const finishAgainBody = recordingFinishResponseSchema.parse(
      await finishSessionAgain.json(),
    );
    expect(finishAgainBody.recording.status).toBe("finished");
    expect(finishAgainBody.recording.parts).toEqual(finished.recording.parts);
    expect(wakeCount).toBe(2);

    const missingPart = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/9/finish`,
      { key: randomUUID() },
    );
    expect(missingPart.status).toBe(404);
  });

  it("пустая часть закрывается, но не ставится в форматирование; слишком длинная — part_too_long", async () => {
    const server = await start();
    const sessionId = await createSession(server);
    asrBehavior = async () => ({ text: "   ", model: "fake-asr" });
    const empty = await uploadChunk(server, {
      sessionId,
      partIndex: 1,
      chunkIndex: 0,
    });
    expect(empty.status).toBe(200);
    const finishPart = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/1/finish`,
      { key: randomUUID() },
    );
    expect(finishPart.status).toBe(200);
    const body = recordingPartFinishResponseSchema.parse(
      await finishPart.json(),
    );
    expect(body.text.state).toBe("draft");
    expect(body.text.formatStatus).toBe("idle");
    expect(wakeCount).toBe(0);

    asrBehavior = async () => ({ text: "Длинная часть", model: "fake-asr" });
    await uploadChunk(server, {
      sessionId,
      partIndex: 2,
      chunkIndex: 0,
      data: new TextEncoder().encode("audio-long"),
    });
    const tooLong = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/2/finish`,
      { key: randomUUID(), body: { durationSec: 3601 } },
    );
    expect(tooLong.status).toBe(400);
    const tooLongBody = await tooLong.json();
    expect(errorCodeOf(tooLongBody)).toBe("part_too_long");
    expect(errorMessageOf(tooLongBody)).toBe(RECORDING_PART_TOO_LONG_MESSAGE);
  });

  it("текстовые заметки создают готовый лист без ИИ, видны в лентах и идемпотентны", async () => {
    const server = await start();
    const key = randomUUID();
    const response = await fetch(`${server.baseUrl}/api/dictation/notes`, {
      method: "POST",
      headers: {
        ...authHeaders(ALICE),
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: JSON.stringify({ text: NOTE_SECRET }),
    });
    expect(response.status).toBe(200);
    const body = noteResponseSchema.parse(await response.json());
    expect(body.text).toMatchObject({
      title: null,
      state: "draft",
      formatStatus: "ready",
      rawText: NOTE_SECRET,
      formattedText: null,
      target: null,
    });
    expect(asrCalls).toBe(0);
    expect(storage.files.size).toBe(0);

    const list = await listTexts(server);
    expect(list).toEqual([
      expect.objectContaining({
        id: body.text.id,
        title: null,
        preview: NOTE_SECRET,
        formatStatus: "ready",
        target: null,
      }),
    ]);

    const repeat = await fetch(`${server.baseUrl}/api/dictation/notes`, {
      method: "POST",
      headers: {
        ...authHeaders(ALICE),
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: JSON.stringify({ text: NOTE_SECRET }),
    });
    expect(repeat.status).toBe(200);
    const repeatBody = noteResponseSchema.parse(await repeat.json());
    expect(repeatBody.text.id).toBe(body.text.id);
    expect(await listTexts(server)).toHaveLength(1);

    for (const text of ["", "   \n\t", "  "]) {
      const bad = await fetch(`${server.baseUrl}/api/dictation/notes`, {
        method: "POST",
        headers: {
          ...authHeaders(ALICE),
          "content-type": "application/json",
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ text }),
      });
      expect(bad.status).toBe(400);
      const badBody = await bad.json();
      expect(errorCodeOf(badBody)).toBe("validation_error");
      expect(errorMessageOf(badBody)).toBe(NOTE_TEXT_REQUIRED_MESSAGE);
    }
    const missing = await fetch(`${server.baseUrl}/api/dictation/notes`, {
      method: "POST",
      headers: {
        ...authHeaders(ALICE),
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify({}),
    });
    expect(missing.status).toBe(400);
    expect(errorMessageOf(await missing.json())).toBe(NOTE_TEXT_REQUIRED_MESSAGE);
    expect(await listTexts(server)).toHaveLength(1);
    expect(asrCalls).toBe(0);
  });

  it("граница части 3600/3601: чанк и finish отклоняют превышение, авто-разбиение ставит заголовок и начинает часть N+1", async () => {
    const server = await start();
    const sessionId = await createSession(server);
    asrBehavior = async (input) => ({
      text: `фрагмент ${Buffer.from(input.data).toString("utf8")}`,
      model: "fake-asr",
    });
    const bytesOf = (value: string): Uint8Array =>
      new TextEncoder().encode(value);

    for (let index = 0; index < 30; index += 1) {
      const response = await uploadChunk(server, {
        sessionId,
        partIndex: 1,
        chunkIndex: index,
        durationSec: 120,
        data: bytesOf(`c${index}`),
      });
      expect(response.status, `chunk ${index}`).toBe(200);
    }
    expect(asrCalls).toBe(30);
    expect(storage.files.size).toBe(30);

    const over = await uploadChunk(server, {
      sessionId,
      partIndex: 1,
      chunkIndex: 30,
      durationSec: 1,
      data: bytesOf("over"),
    });
    expect(over.status).toBe(400);
    const overBody = await over.json();
    expect(errorCodeOf(overBody)).toBe("part_too_long");
    expect(errorMessageOf(overBody)).toBe(RECORDING_PART_TOO_LONG_MESSAGE);
    expect(asrCalls).toBe(30);
    expect(storage.files.size).toBe(30);

    const finishOver = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/1/finish`,
      { key: randomUUID(), body: { durationSec: 3601 } },
    );
    expect(finishOver.status).toBe(400);
    const finishOverBody = await finishOver.json();
    expect(errorCodeOf(finishOverBody)).toBe("part_too_long");
    expect(errorMessageOf(finishOverBody)).toBe(
      RECORDING_PART_TOO_LONG_MESSAGE,
    );
    expect(await listTexts(server)).toEqual([]);

    const finish = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/1/finish`,
      { key: randomUUID(), body: { durationSec: 3600 } },
    );
    expect(finish.status).toBe(200);
    const finishBody = recordingPartFinishResponseSchema.parse(
      await finish.json(),
    );
    expect(finishBody.part).toMatchObject({
      partIndex: 1,
      title: "Запись · часть 1",
      durationSec: 3600,
      closed: true,
    });
    expect(finishBody.text).toMatchObject({
      title: "Запись · часть 1",
      state: "draft",
      formatStatus: "queued",
    });
    expect(finishBody.recording.partIndex).toBe(2);
    expect(wakeCount).toBe(1);

    // Повтор finish идемпотентен: тот же лист, без второго уведомления очереди.
    const finishRepeat = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/1/finish`,
      { key: randomUUID() },
    );
    expect(finishRepeat.status).toBe(200);
    const finishRepeatBody = recordingPartFinishResponseSchema.parse(
      await finishRepeat.json(),
    );
    expect(finishRepeatBody.text.id).toBe(finishBody.text.id);
    expect(finishRepeatBody.text.title).toBe("Запись · часть 1");
    expect(finishRepeatBody.text.formatStatus).toBe("queued");
    expect(wakeCount).toBe(1);

    // Новая часть N+1 начинается без заголовка и со своим листом/чанками.
    const next = await uploadChunk(server, {
      sessionId,
      partIndex: 2,
      chunkIndex: 0,
      durationSec: 25,
      data: bytesOf("next"),
    });
    expect(next.status).toBe(200);
    const nextBody = recordingChunkResponseSchema.parse(await next.json());
    expect(nextBody.chunk).toMatchObject({
      partIndex: 2,
      chunkIndex: 0,
      status: "recognized",
    });
    expect(nextBody.part).toMatchObject({
      partIndex: 2,
      title: null,
      rawText: "фрагмент next",
      closed: false,
    });
    expect(nextBody.text.id).not.toBe(finishBody.text.id);
    expect(nextBody.text.title).toBeNull();
    expect(nextBody.part.chunks?.map((chunk) => chunk.chunkIndex)).toEqual([0]);

    const state = recordingResponseSchema.parse(
      await (
        await getJson(server, `/api/dictation/recordings/${sessionId}`)
      ).json(),
    );
    expect(state.recording.partIndex).toBe(2);
    expect(state.recording.parts.map((part) => part.partIndex)).toEqual([1, 2]);
    expect(state.recording.parts.map((part) => part.title)).toEqual([
      "Запись · часть 1",
      null,
    ]);
    expect(state.recording.parts[0]?.chunks).toHaveLength(30);
    expect(state.recording.parts[1]?.chunks?.map((chunk) => chunk.chunkIndex)).toEqual([
      0,
    ]);

    const listed = await listTexts(server);
    expect(listed).toEqual([
      expect.objectContaining({
        id: finishBody.text.id,
        title: "Запись · часть 1",
        formatStatus: "queued",
      }),
    ]);

    const serialized = JSON.stringify([serviceLogs, server.logs]);
    for (const forbidden of [
      "фрагмент c0",
      "фрагмент next",
      AUDIO_SECRET,
      TRANSCRIPT_SECRET,
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("закрывает предыдущую часть при старте следующей: заголовок и очередь без ручного finish", async () => {
    const server = await start();
    const sessionId = await createSession(server);
    asrBehavior = async (input) => ({
      text: `текст ${Buffer.from(input.data).toString("utf8")}`,
      model: "fake-asr",
    });
    const bytesOf = (value: string): Uint8Array =>
      new TextEncoder().encode(value);

    const first = await uploadChunk(server, {
      sessionId,
      partIndex: 1,
      chunkIndex: 0,
      durationSec: 30,
      data: bytesOf("раз"),
    });
    expect(first.status).toBe(200);
    expect(await listTexts(server)).toEqual([]);

    const second = await uploadChunk(server, {
      sessionId,
      partIndex: 2,
      chunkIndex: 0,
      durationSec: 25,
      data: bytesOf("два"),
    });
    expect(second.status).toBe(200);
    const secondBody = recordingChunkResponseSchema.parse(
      await second.json(),
    );
    expect(secondBody.part).toMatchObject({
      partIndex: 2,
      title: null,
      rawText: "текст два",
    });
    expect(secondBody.text.title).toBeNull();

    const state = recordingResponseSchema.parse(
      await (
        await getJson(server, `/api/dictation/recordings/${sessionId}`)
      ).json(),
    );
    expect(state.recording.parts).toHaveLength(2);
    expect(state.recording.parts[0]).toMatchObject({
      partIndex: 1,
      title: "Запись · часть 1",
      rawText: "текст раз",
      closed: true,
    });
    expect(state.recording.parts[1]).toMatchObject({
      partIndex: 2,
      title: null,
      closed: false,
    });
    expect(wakeCount).toBe(1);
    expect(await listTexts(server)).toEqual([
      expect.objectContaining({
        title: "Запись · часть 1",
        formatStatus: "queued",
        preview: "текст раз",
      }),
    ]);

    // Короткая часть, закрытая вручную, остаётся без заголовка.
    const shortFinish = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/2/finish`,
      { key: randomUUID() },
    );
    expect(shortFinish.status).toBe(200);
    const shortBody = recordingPartFinishResponseSchema.parse(
      await shortFinish.json(),
    );
    expect(shortBody.part.title).toBeNull();
    expect(shortBody.text.title).toBeNull();
    expect(shortBody.text.formatStatus).toBe("queued");
    expect(wakeCount).toBe(2);
  });

  it("продолжает сессию с распознанным текстом, продлевает expires_at и не продолжает истёкшую", async () => {
    const server = await start();
    const author = await app.authors.ensureAuthor({
      telegramId: ALICE,
      username: "sofia",
      firstName: "София",
    });
    const sessionId = await createSession(server);
    asrBehavior = async (input) => ({
      text: `расшифровка ${Buffer.from(input.data).toString("utf8")}`,
      model: "fake-asr",
    });
    const bytesOf = (value: string): Uint8Array =>
      new TextEncoder().encode(value);

    const created = await app.repositories.recordingSessions.findById(
      author.id,
      sessionId,
    );
    expect(created?.expiresAt.getTime()).toBe(
      current.getTime() + 24 * 60 * 60 * 1000,
    );

    const first = await uploadChunk(server, {
      sessionId,
      partIndex: 1,
      chunkIndex: 0,
      durationSec: 25,
      data: bytesOf("a"),
    });
    expect(first.status).toBe(200);
    const firstBody = recordingChunkResponseSchema.parse(await first.json());

    current = new Date(current.getTime() + 10 * 60 * 60 * 1000);
    currentAuthDate = Math.floor(current.getTime() / 1000);
    const second = await uploadChunk(server, {
      sessionId,
      partIndex: 1,
      chunkIndex: 1,
      durationSec: 25,
      data: bytesOf("b"),
    });
    expect(second.status).toBe(200);
    const secondBody = recordingChunkResponseSchema.parse(await second.json());
    expect(secondBody.text.rawText).toBe("расшифровка a расшифровка b");

    const afterActivity = await app.repositories.recordingSessions.findById(
      author.id,
      sessionId,
    );
    expect(afterActivity?.expiresAt.getTime()).toBe(
      current.getTime() + 24 * 60 * 60 * 1000,
    );

    // После перезагрузки/сворачивания GET отдаёт сессию, части и текст.
    const restored = await getJson(
      server,
      `/api/dictation/recordings/${sessionId}`,
    );
    expect(restored.status).toBe(200);
    const restoredBody = recordingResponseSchema.parse(await restored.json());
    expect(restoredBody.recording).toMatchObject({
      id: sessionId,
      status: "recording",
      partIndex: 1,
    });
    expect(restoredBody.recording.parts[0]).toMatchObject({
      textId: firstBody.text.id,
      rawText: "расшифровка a расшифровка b",
      closed: false,
    });
    expect(
      restoredBody.recording.parts[0]?.chunks?.map((chunk) => chunk.transcript),
    ).toEqual(["расшифровка a", "расшифровка b"]);

    // Продолжение после восстановления дописывает распознанный текст.
    const third = await uploadChunk(server, {
      sessionId,
      partIndex: 1,
      chunkIndex: 2,
      durationSec: 25,
      data: bytesOf("c"),
    });
    expect(third.status).toBe(200);
    const thirdBody = recordingChunkResponseSchema.parse(await third.json());
    expect(thirdBody.text.rawText).toBe(
      "расшифровка a расшифровка b расшифровка c",
    );
    const afterThird = await app.repositories.recordingSessions.findById(
      author.id,
      sessionId,
    );
    expect(afterThird?.expiresAt.getTime()).toBe(
      current.getTime() + 24 * 60 * 60 * 1000,
    );

    // Ровно через 24 ч после последней активности сессия истекла.
    current = new Date(afterThird?.expiresAt.getTime() ?? current.getTime());
    currentAuthDate = Math.floor(current.getTime() / 1000);
    const asrBeforeExpiry = asrCalls;
    const filesBeforeExpiry = storage.files.size;

    const expiredGet = await getJson(
      server,
      `/api/dictation/recordings/${sessionId}`,
    );
    expect(expiredGet.status).toBe(200);
    const expiredState = recordingResponseSchema.parse(
      await expiredGet.json(),
    );
    expect(expiredState.recording.status).toBe("expired");
    expect(expiredState.recording.parts[0]?.rawText).toBe(
      "расшифровка a расшифровка b расшифровка c",
    );

    const expiredRow = await app.repositories.recordingSessions.findById(
      author.id,
      sessionId,
    );
    expect(expiredRow?.status).toBe("expired");
    expect(expiredRow?.expiresAt.getTime()).toBe(
      afterThird?.expiresAt.getTime(),
    );

    const chunkAfterExpiry = await uploadChunk(server, {
      sessionId,
      partIndex: 1,
      chunkIndex: 3,
      durationSec: 25,
      data: bytesOf("d"),
    });
    expect(chunkAfterExpiry.status).toBe(404);
    expect(errorCodeOf(await chunkAfterExpiry.json())).toBe("not_found");
    expect(asrCalls).toBe(asrBeforeExpiry);
    expect(storage.files.size).toBe(filesBeforeExpiry);

    const finishPartAfterExpiry = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/parts/1/finish`,
      { key: randomUUID() },
    );
    expect(finishPartAfterExpiry.status).toBe(404);
    const finishAfterExpiry = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/finish`,
      { key: randomUUID() },
    );
    expect(finishAfterExpiry.status).toBe(404);
    expect(await listTexts(server)).toEqual([]);

    const serialized = JSON.stringify([serviceLogs, server.logs]);
    expect(serialized).not.toContain("расшифровка a");
  });

  it("ограничивает extensions expires_at 24 часами и сохраняет частичный текст при ошибке ASR", async () => {
    const customLogs: LogEntry[] = [];
    const customLogger = createRecordingLogger(customLogs);
    let calls = 0;
    const custom = createTestRecordings({
      app,
      logger: customLogger,
      storage,
      now: () => current,
      sessionTtlHours: 72,
      asr: createFakeAsr(async (input) => {
        calls += 1;
        if (Buffer.from(input.data).toString("utf8") === "fail") {
          throw new Error("ASR упал");
        }
        return {
          text: `частично ${Buffer.from(input.data).toString("utf8")}`,
          model: "fake-asr",
        };
      }),
    });
    const server = await start(custom.service);

    const sessionId = await createSession(server);
    const author = await app.authors.ensureAuthor({
      telegramId: ALICE,
      username: "sofia",
      firstName: "София",
    });
    const created = await app.repositories.recordingSessions.findById(
      author.id,
      sessionId,
    );
    expect(created?.expiresAt.getTime()).toBe(
      current.getTime() + 24 * 60 * 60 * 1000,
    );

    current = new Date(current.getTime() + 60 * 60 * 1000);
    currentAuthDate = Math.floor(current.getTime() / 1000);
    const okChunk = await uploadChunk(server, {
      sessionId,
      partIndex: 1,
      chunkIndex: 0,
      durationSec: 25,
      data: new TextEncoder().encode("OK-SECRET"),
    });
    expect(okChunk.status).toBe(200);
    const touched = await app.repositories.recordingSessions.findById(
      author.id,
      sessionId,
    );
    expect(touched?.expiresAt.getTime()).toBe(
      current.getTime() + 24 * 60 * 60 * 1000,
    );

    const failedChunk = await uploadChunk(server, {
      sessionId,
      partIndex: 1,
      chunkIndex: 1,
      durationSec: 25,
      data: new TextEncoder().encode("fail"),
    });
    expect(failedChunk.status).toBe(502);
    expect(calls).toBe(2);

    // Частично распознанный текст не теряется при ошибке и finish сессии.
    const finish = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/finish`,
      { key: randomUUID() },
    );
    expect(finish.status).toBe(200);
    const finishBody = recordingFinishResponseSchema.parse(
      await finish.json(),
    );
    expect(finishBody.recording.status).toBe("finished");
    expect(finishBody.recording.parts[0]?.rawText).toBe(
      "частично OK-SECRET",
    );
    expect(await listTexts(server)).toEqual([
      expect.objectContaining({
        preview: "частично OK-SECRET",
        formatStatus: "queued",
      }),
    ]);
    const serialized = JSON.stringify([customLogs, serviceLogs, server.logs]);
    expect(serialized).not.toContain("частично OK-SECRET");
    expect(serialized).not.toContain("OK-SECRET");
  });

  it("проверяет лимиты заголовков чанка, изоляцию владельца и не логирует аудио/текст", async () => {
    const server = await start();
    const sessionId = await createSession(server);
    const asrBefore = asrCalls;

    const invalidCases: Array<{ options: Partial<ChunkOptions>; message: string }> = [
      { options: { partIndex: 0 }, message: RECORDING_PART_MESSAGE },
      { options: { partIndex: 97 }, message: RECORDING_PART_MESSAGE },
      { options: { chunkIndex: -1 }, message: "Номер чанка" },
      { options: { durationSec: 0 }, message: RECORDING_CHUNK_DURATION_MESSAGE },
      { options: { durationSec: 121 }, message: RECORDING_CHUNK_DURATION_MESSAGE },
      { options: { omitHeaders: ["x-recording-part"] }, message: RECORDING_PART_MESSAGE },
      { options: { omitHeaders: ["x-chunk-index"] }, message: "Номер чанка" },
      {
        options: { omitHeaders: ["x-chunk-duration-sec"] },
        message: RECORDING_CHUNK_DURATION_MESSAGE,
      },
      { options: { mimeType: "audio/mpeg" }, message: "audio/webm" },
    ];
    for (const testCase of invalidCases) {
      const response = await uploadChunk(server, {
        sessionId,
        ...testCase.options,
      });
      expect(response.status, JSON.stringify(testCase.options)).toBe(400);
      const body = await response.json();
      expect(errorCodeOf(body), JSON.stringify(testCase.options)).toBe(
        "validation_error",
      );
      const message = errorMessageOf(body) ?? "";
      expect(message, JSON.stringify(testCase.options)).toContain(
        testCase.message,
      );
    }
    expect(asrCalls).toBe(asrBefore);
    expect(storage.files.size).toBe(0);

    // Чужая сессия не принимает чанк и не раскрывается.
    const foreignChunk = await uploadChunk(server, {
      sessionId,
      data: new TextEncoder().encode("чужой-чанк"),
      telegramId: BOB,
    });
    expect(foreignChunk.status).toBe(404);
    expect(storage.files.size).toBe(0);

    asrBehavior = async () => ({ text: TRANSCRIPT_SECRET, model: "fake-asr" });
    const ownChunk = await uploadChunk(server, {
      sessionId,
      partIndex: 1,
      chunkIndex: 0,
    });
    expect(ownChunk.status).toBe(200);
    const ownBody = recordingChunkResponseSchema.parse(await ownChunk.json());

    for (const [path, method] of [
      [`/api/dictation/recordings/${sessionId}`, "GET"],
      [`/api/dictation/recordings/${sessionId}/parts/1/chunks/0/retry`, "POST"],
      [`/api/dictation/recordings/${sessionId}/parts/1/finish`, "POST"],
      [`/api/dictation/recordings/${sessionId}/finish`, "POST"],
    ] as const) {
      const response =
        method === "GET"
          ? await getJson(server, path, BOB)
          : await postAction(server, path, {
              telegramId: BOB,
              key: randomUUID(),
            });
      expect(response.status, path).toBe(404);
    }

    const note = await fetch(`${server.baseUrl}/api/dictation/notes`, {
      method: "POST",
      headers: {
        ...authHeaders(ALICE),
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify({ text: NOTE_SECRET }),
    });
    expect(note.status).toBe(200);
    const noteBody = noteResponseSchema.parse(await note.json());

    const finish = await postAction(
      server,
      `/api/dictation/recordings/${sessionId}/finish`,
      { key: randomUUID() },
    );
    expect(finish.status).toBe(200);

    const serialized = JSON.stringify([serviceLogs, server.logs]);
    for (const forbidden of [
      AUDIO_SECRET,
      TRANSCRIPT_SECRET,
      NOTE_SECRET,
      initDataFor(ALICE),
      initDataFor(BOB),
      "ownerId",
    ]) {
      expect(serialized, forbidden).not.toContain(forbidden);
    }
    void ownBody;
    void noteBody;
    const accessLogs = server.logs.filter(
      (entry) => entry.message === "http-запрос",
    );
    expect(accessLogs.length).toBeGreaterThan(0);
    for (const entry of accessLogs) {
      expect(entry.fields["route"]).not.toContain(sessionId);
    }
  });
});
