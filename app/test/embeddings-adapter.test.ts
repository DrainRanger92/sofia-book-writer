/**
 * OpenAI-совместимый адаптер эмбеддингов (specs/011-sofia-desk, T-011).
 *
 * Сеть не нужна: `fetch` инъектируется фейком. Проверяются URL/тело/заголовок
 * Authorization, порядок векторов по `index`, пустой запрос без сети, таймаут,
 * HTTP/сетевые/невалидные ответы, выключенный провайдер и гигиена логов — в
 * логах нет текста, URL, ключа и тела ответа провайдера.
 */
import { describe, expect, it } from "vitest";
import {
  createEmbeddingsAdapter,
  type EmbeddingsConfig,
} from "../src/adapters/embeddings.js";
import type { FetchLike } from "../src/adapters/http.js";
import { EmbeddingError } from "../src/ports/embeddings.js";
import { createRecordingLogger, type LogEntry } from "./helpers/http.js";

const KEY = "unit-test-embeddings-key";
const BASE_URL = "https://embeddings.example/v1";
const MODEL = "test-embed-model";
const INPUT_SECRET = "СЕКРЕТНЫЙ-ТЕКСТ-ДЛЯ-ЭМБЕДДИНГА";

function config(overrides: Partial<EmbeddingsConfig> = {}): EmbeddingsConfig {
  return {
    embeddingsProvider: "openai-compatible",
    embeddingsBaseUrl: BASE_URL,
    embeddingsApiKey: KEY,
    embeddingsModel: MODEL,
    embeddingsTimeoutMs: 500,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("adapters/embeddings: OpenAI-совместимый /embeddings", () => {
  it("отправляет model/input, Bearer-ключ и возвращает векторы в порядке index", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({
        model: "server-alias",
        data: [
          { embedding: [0.5, 0.5], index: 1 },
          { embedding: [0.1, 0.2], index: 0 },
        ],
      });
    };
    const logs: LogEntry[] = [];
    const adapter = createEmbeddingsAdapter({
      config: config(),
      fetch,
      logger: createRecordingLogger(logs),
    });

    const result = await adapter.embed(["первый", INPUT_SECRET]);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE_URL}/embeddings`);
    expect(calls[0]?.init.method).toBe("POST");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      model: MODEL,
      input: ["первый", INPUT_SECRET],
    });
    expect(result).toEqual({
      model: MODEL,
      vectors: [
        [0.1, 0.2],
        [0.5, 0.5],
      ],
    });
    expect(logs).toEqual([]);
    expect(adapter.model).toBe(MODEL);
  });

  it("без ключа не шлёт Authorization, а пустой список не ходит в сеть", async () => {
    const calls: RequestInit[] = [];
    const fetch: FetchLike = async (_url, init) => {
      calls.push(init);
      return jsonResponse({ data: [{ embedding: [1, 0] }] });
    };
    const adapter = createEmbeddingsAdapter({
      config: config({ embeddingsApiKey: undefined }),
      fetch,
      logger: createRecordingLogger(),
    });

    const empty = await adapter.embed([]);
    expect(empty).toEqual({ model: MODEL, vectors: [] });
    expect(calls).toHaveLength(0);

    const result = await adapter.embed(["текст"]);
    expect(result.vectors).toEqual([[1, 0]]);
    expect(calls).toHaveLength(1);
    const headers = calls[0]?.headers as Record<string, string>;
    expect(headers["authorization"]).toBeUndefined();
  });

  it("таймаут даёт EmbeddingError(timeout) и не пишет текст, ключ и URL в лог", async () => {
    const fetch: FetchLike = () => new Promise<Response>(() => undefined);
    const logs: LogEntry[] = [];
    const adapter = createEmbeddingsAdapter({
      config: config({ embeddingsTimeoutMs: 10 }),
      fetch,
      logger: createRecordingLogger(logs),
    });

    await expect(adapter.embed([INPUT_SECRET])).rejects.toMatchObject({
      name: "EmbeddingError",
      reason: "timeout",
    });
    const dump = JSON.stringify(logs);
    expect(dump).toContain('"reason":"timeout"');
    for (const forbidden of [INPUT_SECRET, KEY, BASE_URL, "embeddings.example"]) {
      expect(dump).not.toContain(forbidden);
    }
  });

  it("HTTP-ошибка даёт http-<status> без чтения/логирования тела и секретов", async () => {
    const fetch: FetchLike = async () =>
      new Response(`провайдер ответил: ${INPUT_SECRET} ${KEY}`, {
        status: 401,
        headers: { "content-type": "text/plain" },
      });
    const logs: LogEntry[] = [];
    const adapter = createEmbeddingsAdapter({
      config: config(),
      fetch,
      logger: createRecordingLogger(logs),
    });

    await expect(adapter.embed([INPUT_SECRET])).rejects.toMatchObject({
      name: "EmbeddingError",
      reason: "http-401",
      status: 401,
    });
    const dump = JSON.stringify(logs);
    expect(dump).toContain('"reason":"http-401"');
    expect(dump).toContain('"httpStatus":401');
    for (const forbidden of [INPUT_SECRET, KEY, BASE_URL]) {
      expect(dump).not.toContain(forbidden);
    }
  });

  it("сетевая ошибка и невалидный ответ деградируют без утечек", async () => {
    const networkLogs: LogEntry[] = [];
    const network = createEmbeddingsAdapter({
      config: config(),
      fetch: async () => {
        throw new Error(`сбой сети ${INPUT_SECRET} ${KEY}`);
      },
      logger: createRecordingLogger(networkLogs),
    });
    await expect(network.embed([INPUT_SECRET])).rejects.toMatchObject({
      name: "EmbeddingError",
      reason: "network-error",
    });
    expect(JSON.stringify(networkLogs)).toContain('"reason":"network-error"');
    expect(JSON.stringify(networkLogs)).not.toContain(INPUT_SECRET);
    expect(JSON.stringify(networkLogs)).not.toContain(KEY);

    for (const body of [
      { data: [{ embedding: [1, 0] }] }, // меньше векторов, чем текстов
      { data: [{ embedding: ["x", 1] }, { embedding: [0, 1] }] },
      { data: [] },
      { nope: true },
    ]) {
      const logs: LogEntry[] = [];
      const adapter = createEmbeddingsAdapter({
        config: config(),
        fetch: async () => jsonResponse(body),
        logger: createRecordingLogger(logs),
      });
      await expect(adapter.embed(["один", INPUT_SECRET])).rejects.toMatchObject({
        name: "EmbeddingError",
        reason: "invalid-response",
      });
      expect(JSON.stringify(logs)).toContain('"reason":"invalid-response"');
      expect(JSON.stringify(logs)).not.toContain(INPUT_SECRET);
    }

    const invalidJsonLogs: LogEntry[] = [];
    const invalidJson = createEmbeddingsAdapter({
      config: config(),
      fetch: async () =>
        new Response(`не json ${INPUT_SECRET}`, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      logger: createRecordingLogger(invalidJsonLogs),
    });
    await expect(invalidJson.embed([INPUT_SECRET])).rejects.toMatchObject({
      name: "EmbeddingError",
      reason: "invalid-response",
    });
    expect(JSON.stringify(invalidJsonLogs)).not.toContain(INPUT_SECRET);
  });

  it("выключенный провайдер и неполный конфиг не создают рабочий адаптер", () => {
    expect(() =>
      createEmbeddingsAdapter({
        config: config({ embeddingsProvider: "disabled" }),
        fetch: async () => jsonResponse({}),
        logger: createRecordingLogger(),
      }),
    ).toThrow(EmbeddingError);
    try {
      createEmbeddingsAdapter({
        config: config({ embeddingsProvider: "disabled" }),
        fetch: async () => jsonResponse({}),
        logger: createRecordingLogger(),
      });
    } catch (error) {
      expect((error as EmbeddingError).reason).toBe("disabled");
    }

    expect(() =>
      createEmbeddingsAdapter({
        config: config({ embeddingsBaseUrl: undefined }),
        fetch: async () => jsonResponse({}),
        logger: createRecordingLogger(),
      }),
    ).toThrow("EMBEDDINGS_BASE_URL");
    expect(() =>
      createEmbeddingsAdapter({
        config: config({ embeddingsModel: undefined }),
        fetch: async () => jsonResponse({}),
        logger: createRecordingLogger(),
      }),
    ).toThrow("EMBEDDINGS_MODEL");
  });
});
