/**
 * API поиска «Стола» (specs/011-sofia-desk/plan.md §2.9, T-028):
 * `GET /api/search?q=…`.
 *
 * Тонкая обёртка над общим `ApiClient`: путь, query и ключ кэша поиска живут
 * здесь, а оверлей не собирает URL вручную. Типы запроса/ответа берутся из
 * общих контрактов (`@contracts`); владелец не передаётся — сервер берёт его
 * из проверенной подписи `initData`. Клиент не фильтрует и не сортирует
 * выдачу: группы и порядок приходят с сервера.
 */
import type { SearchResponse } from "@contracts";
import type { ApiClient, RequestOptions } from "./client";

export const SEARCH_PATH = "/api/search";

/** Префикс кэша поиска: `["search"]`. */
export const SEARCH_QUERY_KEY = ["search"] as const;

/** Ключ выдачи конкретного запроса: `["search", q]`. */
export const searchQueryKey = (q: string) => ["search", q] as const;

/** `GET /api/search?q=…`; пустой запрос не уходит (оверлей его не шлёт). */
export function searchPath(q: string): string {
  return `${SEARCH_PATH}?q=${encodeURIComponent(q)}`;
}

export interface SearchApi {
  /** Прямой и семантический поиск по листам, главам и книгам владельца. */
  search(q: string, options?: RequestOptions): Promise<SearchResponse>;
}

export function createSearchApi(client: ApiClient): SearchApi {
  return {
    search: (q, options = {}) =>
      client.get<SearchResponse>(searchPath(q), options),
  };
}
