/**
 * Семантическая часть гибридного поиска (specs/011-sofia-desk, T-011).
 *
 * Запрос эмбеддится через `EmbeddingPort`, векторы владельца читаются из
 * `semantic_embeddings`; близость считается косинусной функцией домена, порог
 * и top-N заданы там же. Модуль не знает HTTP и не логирует текст запроса,
 * эмбеддинги и ключ: ошибка пробрасывается вызывающему `SearchService`, который
 * логирует только код причины и возвращает прямой результат.
 */
import {
  SEMANTIC_SEARCH_TIMEOUT_MS,
  SEMANTIC_SIMILARITY_THRESHOLD,
  cosineSimilarity,
  type SemanticEntityType,
} from "../domain/search.js";
import { EmbeddingError, type EmbeddingPort } from "../ports/embeddings.js";
import type { SemanticEmbeddingRepository } from "../ports/repositories.js";

export interface SemanticSearchDeps {
  embeddings: SemanticEmbeddingRepository;
  provider: EmbeddingPort;
  /** Таймаут запроса эмбеддинга; по умолчанию `SEMANTIC_SEARCH_TIMEOUT_MS`. */
  timeoutMs?: number;
}

export interface SemanticSearchMatch {
  entityType: SemanticEntityType;
  entityId: string;
  similarity: number;
}

function isFiniteVector(vector: readonly number[]): boolean {
  return (
    vector.length > 0 &&
    vector.every((value) => typeof value === "number" && Number.isFinite(value))
  );
}

function compareCodePoints(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

function failureReason(error: unknown): string {
  if (error instanceof EmbeddingError) {
    return error.reason;
  }
  if (error instanceof Error) {
    return error.name;
  }
  return "UnknownError";
}

/**
 * Гонка с таймером: зависший провайдер не задерживает поиск дольше бюджета.
 * Таймер `unref`, чтобы не удерживать процесс при завершении.
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new EmbeddingError("timeout"));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Возвращает совпадения владельца, отсортированные по убыванию косинусной
 * близости (при равенстве — тип и id для детерминированного порядка). Ошибки
 * провайдера/БД пробрасываются: вызывающий код деградирует до прямого поиска.
 */
export async function findSemanticMatches(
  deps: SemanticSearchDeps,
  ownerId: string,
  query: string,
): Promise<SemanticSearchMatch[]> {
  const timeoutMs = deps.timeoutMs ?? SEMANTIC_SEARCH_TIMEOUT_MS;
  const embedded = await withTimeout(deps.provider.embed([query]), timeoutMs);
  if (embedded.vectors.length !== 1) {
    throw new EmbeddingError("invalid-response");
  }
  const queryVector = embedded.vectors[0];
  if (queryVector === undefined || !isFiniteVector(queryVector)) {
    throw new EmbeddingError("invalid-response");
  }
  const rows = await deps.embeddings.listByOwner(ownerId);
  const matches: SemanticSearchMatch[] = [];
  for (const row of rows) {
    if (row.model !== embedded.model) {
      continue;
    }
    const similarity = cosineSimilarity(queryVector, row.vector);
    if (similarity === null || similarity < SEMANTIC_SIMILARITY_THRESHOLD) {
      continue;
    }
    matches.push({
      entityType: row.entityType,
      entityId: row.entityId,
      similarity,
    });
  }
  matches.sort(
    (left, right) =>
      right.similarity - left.similarity ||
      compareCodePoints(left.entityType, right.entityType) ||
      compareCodePoints(left.entityId, right.entityId),
  );
  return matches;
}

/** Код причины для лога деградации без текста ошибки и запроса. */
export function semanticFailureReason(error: unknown): string {
  return failureReason(error);
}
