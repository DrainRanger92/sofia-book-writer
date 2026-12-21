/**
 * Порт эмбеддингов для семантического слоя поиска (specs/011-sofia-desk,
 * T-011).
 *
 * Сервисы поиска и индексации работают только через этот контракт: они не
 * знают про HTTP, OpenAI-совместимый провайдер, URL и ключ. Реализация —
 * `adapters/embeddings.ts` (OpenAI-совместимый `POST /embeddings` через общий
 * HTTP-хелпер), в тестах — фейковый порт без сети.
 *
 * Ошибка провайдера — `EmbeddingError` с машинной причиной (`timeout`,
 * `network-error`, `http-<status>`, `invalid-response`, `disabled`): вызывающий
 * код логирует только причину и не печатает текст, URL или ключ. Любой сбой
 * семантического слоя деградирует до прямого поиска и не блокирует сохранение.
 */

/** Машинные причины недоступности эмбеддингов (без текста и секретов). */
export type EmbeddingFailureReason =
  | "disabled"
  | "timeout"
  | "network-error"
  | "invalid-response"
  | `http-${number}`;

/** Ошибка порта эмбеддингов: только код причины и HTTP-статус, без деталей. */
export class EmbeddingError extends Error {
  override readonly name = "EmbeddingError";

  constructor(
    readonly reason: EmbeddingFailureReason,
    readonly status?: number,
  ) {
    super(`эмбеддинги недоступны: ${reason}`);
  }
}

export interface EmbeddingResult {
  /** Модель, которой посчитаны векторы: по ней сверяются записи в БД. */
  model: string;
  /** Векторы в порядке переданных текстов. */
  vectors: number[][];
}

/**
 * Контракт эмбеддингов. `model` — настроенная модель провайдера: индексатор
 * сравнивает её с сохранённой моделью, чтобы пересчитать устаревшие векторы.
 */
export interface EmbeddingPort {
  readonly model: string;
  /** Считает по одному вектору на каждый текст; пустой список — без сети. */
  embed(texts: readonly string[]): Promise<EmbeddingResult>;
}
