/**
 * OpenAI-совместимый адаптер эмбеддингов (specs/011-sofia-desk, T-011).
 *
 * Единственный внешний вызов — `POST {EMBEDDINGS_BASE_URL}/embeddings` с телом
 * `{ model, input }`; транспорт и таймаут — общий `adapters/http.ts`, новых
 * зависимостей и сетевых импортов нет. Ключ уходит только заголовком
 * `Authorization: Bearer …` при непустом `EMBEDDINGS_API_KEY`; в лог попадают
 * только провайдер, модель, операция, статус/причина, число текстов и время —
 * без текстов, URL, тела ответа и ключа.
 *
 * Любой сбой (таймаут, сеть, не-2xx, невалидный ответ, выключенный провайдер)
 * превращается в `EmbeddingError` с машинной причиной: поиск деградирует до
 * прямого, очередь индексации повторяет задачу и оставляет запись актуальной
 * или отсутствующей.
 */
import { z } from "zod";
import type { EmbeddingsProvider } from "../config.js";
import type { Logger } from "../logging.js";
import {
  EmbeddingError,
  type EmbeddingPort,
  type EmbeddingResult,
} from "../ports/embeddings.js";
import {
  fetchWithTimeout,
  httpFailureForStatus,
  readJsonPayload,
} from "./http.js";
import type { FetchLike } from "./http.js";

/** Часть конфига, нужная адаптеру эмбеддингов. */
export interface EmbeddingsConfig {
  embeddingsProvider: EmbeddingsProvider;
  embeddingsBaseUrl: string | undefined;
  embeddingsApiKey: string | undefined;
  embeddingsModel: string | undefined;
  embeddingsTimeoutMs: number;
}

export interface EmbeddingsAdapterDeps {
  config: EmbeddingsConfig;
  /** Инъекция `fetch`: в приложении — глобальный, в тестах — фейк. */
  fetch: FetchLike;
  logger: Logger;
  /** Часы для длительности в логах; в тестах — управляемые. */
  now?: () => number;
}

const OPENAI_EMBEDDINGS_PROVIDER = "openai-compatible";

const embeddingResponseSchema = z.object({
  data: z
    .array(
      z.object({
        embedding: z.array(z.number()).min(1),
        index: z.number().int().nonnegative().optional(),
      }),
    )
    .min(1),
  model: z.string().min(1).optional(),
});

function isFiniteVector(vector: readonly number[]): boolean {
  return vector.length > 0 && vector.every((value) => Number.isFinite(value));
}

/**
 * Создаёт адаптер для `EMBEDDINGS_PROVIDER=openai-compatible`. Без base URL
 * или модели адаптер не создаётся как рабочий: исключение называет только
 * имена переменных; секреты не печатаются.
 */
export function createEmbeddingsAdapter(
  deps: EmbeddingsAdapterDeps,
): EmbeddingPort {
  const { config, fetch, logger } = deps;
  const now = deps.now ?? (() => Date.now());

  if (config.embeddingsProvider === "disabled") {
    throw new EmbeddingError("disabled");
  }
  const rawBaseUrl = config.embeddingsBaseUrl;
  const model = config.embeddingsModel;
  if (rawBaseUrl === undefined || model === undefined) {
    throw new Error(
      "адаптер эмбеддингов не настроен: нужны EMBEDDINGS_BASE_URL и EMBEDDINGS_MODEL",
    );
  }
  const baseUrl = rawBaseUrl.replace(/\/+$/u, "");
  const endpoint = `${baseUrl}/embeddings`;
  const apiKey = config.embeddingsApiKey;
  const timeoutMs = config.embeddingsTimeoutMs;

  function logFailure(
    reason: string,
    inputCount: number,
    startedAt: number,
    status?: number,
  ): void {
    const fields: Record<string, unknown> = {
      provider: OPENAI_EMBEDDINGS_PROVIDER,
      model,
      operation: "embed",
      status: "failed",
      reason,
      inputCount,
      elapsedMs: Math.max(0, now() - startedAt),
    };
    if (status !== undefined) {
      fields["httpStatus"] = status;
    }
    logger.warn("эмбеддинги: запрос не выполнен", fields);
  }

  function parseVectors(
    payload: unknown,
    inputCount: number,
  ): number[][] | null {
    const parsed = embeddingResponseSchema.safeParse(payload);
    if (!parsed.success) {
      return null;
    }
    const items = parsed.data.data;
    if (items.length !== inputCount) {
      return null;
    }
    const withIndexes = items.some((item) => item.index !== undefined);
    let ordered = items;
    if (withIndexes) {
      if (items.some((item) => item.index === undefined)) {
        return null;
      }
      const byIndex = new Map<number, number[]>();
      for (const item of items) {
        const index = item.index;
        if (
          index === undefined ||
          index < 0 ||
          index >= inputCount ||
          byIndex.has(index) ||
          !isFiniteVector(item.embedding)
        ) {
          return null;
        }
        byIndex.set(index, item.embedding);
      }
      ordered = [];
      for (let index = 0; index < inputCount; index += 1) {
        const vector = byIndex.get(index);
        if (vector === undefined) {
          return null;
        }
        ordered.push({ embedding: vector });
      }
    }
    const vectors = ordered.map((item) => item.embedding);
    if (vectors.some((vector) => !isFiniteVector(vector))) {
      return null;
    }
    return vectors;
  }

  return {
    model,
    async embed(texts): Promise<EmbeddingResult> {
      if (texts.length === 0) {
        return { model, vectors: [] };
      }
      const startedAt = now();
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (apiKey !== undefined) {
        headers["authorization"] = `Bearer ${apiKey}`;
      }
      const outcome = await fetchWithTimeout(
        fetch,
        endpoint,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ model, input: texts }),
        },
        timeoutMs,
      );
      if (outcome.kind === "timeout") {
        logFailure("timeout", texts.length, startedAt);
        throw new EmbeddingError("timeout");
      }
      if (outcome.kind === "network-error") {
        logFailure("network-error", texts.length, startedAt);
        throw new EmbeddingError("network-error");
      }
      const response = outcome.response;
      const failure = httpFailureForStatus(response.status);
      if (failure !== null) {
        const reason = `http-${response.status}` as const;
        logFailure(reason, texts.length, startedAt, response.status);
        throw new EmbeddingError(reason, response.status);
      }
      const payload = await readJsonPayload(response);
      const vectors =
        payload.kind === "body"
          ? parseVectors(payload.payload, texts.length)
          : null;
      if (vectors === null) {
        logFailure("invalid-response", texts.length, startedAt, response.status);
        throw new EmbeddingError("invalid-response", response.status);
      }
      return { model, vectors };
    },
  };
}
