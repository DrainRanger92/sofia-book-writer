import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, IDEMPOTENCY_HEADER } from "./client";
import {
  RECORDINGS_PATH,
  createRecordingsApi,
  recordingChunkRetryPath,
  recordingFinishPath,
  recordingPath,
  recordingPartFinishPath,
} from "./recordings";
import { jsonResponse } from "../test/fakes";
import { FakeUploader } from "../test/dictation-fakes";

interface FetchCall {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
}

const RECORDING_ID = "11111111-1111-4111-8111-111111111111";
const KEY = "22222222-2222-4222-8222-222222222222";

function makeClient(): { client: ApiClient; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const client = new ApiClient({
    getInitData: () => "test-init-data",
    fetchImpl: async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? init.body : null,
      });
      return jsonResponse({});
    },
  });
  return { client, calls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("api/recordings: сессии, чанки и заметки с Idempotency-Key", () => {
  it("создаёт и восстанавливает сессию по контрактным путям", async () => {
    const { client, calls } = makeClient();
    const api = createRecordingsApi(client);

    await api.create(KEY);
    await api.get(RECORDING_ID);

    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      url: RECORDINGS_PATH,
      method: "POST",
      body: "{}",
    });
    expect(calls[0]?.headers.get(IDEMPOTENCY_HEADER)).toBe(KEY);
    expect(calls[0]?.headers.get("X-Telegram-Init-Data")).toBe("test-init-data");
    expect(calls[1]).toMatchObject({
      url: recordingPath(RECORDING_ID),
      method: "GET",
    });
    expect(calls[1]?.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
  });

  it("повторяет чанк и закрывает часть/сессию с ключами и телом длительности", async () => {
    const { client, calls } = makeClient();
    const api = createRecordingsApi(client);

    await api.retryChunk(RECORDING_ID, 2, 5, KEY);
    await api.finishPart(RECORDING_ID, 2, { durationSec: 42 }, KEY);
    await api.finishPart(RECORDING_ID, 2, {}, KEY);
    await api.finish(RECORDING_ID, KEY);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["POST", recordingChunkRetryPath(RECORDING_ID, 2, 5)],
      ["POST", recordingPartFinishPath(RECORDING_ID, 2)],
      ["POST", recordingPartFinishPath(RECORDING_ID, 2)],
      ["POST", recordingFinishPath(RECORDING_ID)],
    ]);
    expect(calls[0]?.url).toBe(
      `/api/dictation/recordings/${RECORDING_ID}/parts/2/chunks/5/retry`,
    );
    expect(calls[1]?.url).toBe(
      `/api/dictation/recordings/${RECORDING_ID}/parts/2/finish`,
    );
    expect(calls[1]?.body).toBe(JSON.stringify({ durationSec: 42 }));
    expect(calls[2]?.body).toBe("{}");
    expect(calls[3]?.url).toBe(
      `/api/dictation/recordings/${RECORDING_ID}/finish`,
    );
    for (const call of calls) {
      expect(call.headers.get(IDEMPOTENCY_HEADER)).toBe(KEY);
    }
  });

  it("отправляет чанк через загрузчик с порядковыми заголовками и ключом", async () => {
    const { client } = makeClient();
    const uploader = new FakeUploader();
    const api = createRecordingsApi(client, { uploader });
    const audio = new Blob(["voice"], { type: "audio/webm" });

    const pending = api.uploadChunk(
      {
        recordingId: RECORDING_ID,
        partIndex: 1,
        chunkIndex: 3,
        durationSec: 25,
        contentType: "audio/webm;codecs=opus",
        audio,
      },
      KEY,
    );
    expect(uploader.calls).toHaveLength(1);
    const request = uploader.last().request;
    expect(request.path).toBe(
      `/api/dictation/recordings/${RECORDING_ID}/chunks`,
    );
    expect(request.idempotencyKey).toBe(KEY);
    expect(request.durationSec).toBe(25);
    expect(request.contentType).toBe("audio/webm;codecs=opus");
    expect(request.audio).toBe(audio);
    expect(request.headers).toEqual({
      "X-Recording-Part": "1",
      "X-Chunk-Index": "3",
      "X-Chunk-Duration-Sec": "25",
    });
    uploader.succeed({});
    await expect(pending).resolves.toEqual({});
  });

  it("создаёт текстовую заметку POST /api/dictation/notes без аудио", async () => {
    const { client, calls } = makeClient();
    const api = createRecordingsApi(client);

    await api.note("Заметка без ИИ", KEY);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: "/api/dictation/notes",
      method: "POST",
      body: JSON.stringify({ text: "Заметка без ИИ" }),
    });
    expect(calls[0]?.headers.get(IDEMPOTENCY_HEADER)).toBe(KEY);
  });

  it("не использует innerHTML в исходниках API и медиа", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    for (const file of [
      join(import.meta.dirname, "recordings.ts"),
      join(import.meta.dirname, "../media/segments.ts"),
      join(import.meta.dirname, "../desk/RecordSheet.tsx"),
      join(import.meta.dirname, "../desk/record-uploads.ts"),
      join(import.meta.dirname, "../desk/record-session.ts"),
    ]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(
        /innerHTML|dangerouslySetInnerHTML|outerHTML/,
      );
    }
  });
});
