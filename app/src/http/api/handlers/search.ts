/**
 * Прямой поиск «Стола» (specs/011-sofia-desk, T-010): `GET /api/search?q=…`.
 *
 * Бизнес-логики здесь нет: `q` проверяется `zod`-схемой контракта, владелец
 * берётся только из проверенной подписи `initData` (`context.author()`), а
 * поиск выполняет `SearchService`. Любой сбой БД/сервиса превращается в
 * существующий `503 tma_unavailable` без деталей; текст запроса и найденные
 * сущности в лог не попадают (access-лог пишет только шаблон `/api/search`).
 */
import {
  searchQuerySchema,
  type SearchResponse,
} from "../../../api/contracts.js";
import type { SearchService } from "../../../services/search.js";
import {
  ApiError,
  TMA_UNAVAILABLE_MESSAGE,
} from "../errors.js";
import type { ApiRequestContext, ApiResponse, ApiRoute } from "../router.js";
import { parseApiInput } from "../validation.js";

export interface SearchHandlersDeps {
  /** Сервис поиска; без базы данных его нет — маршрут отвечает 503. */
  search: SearchService | undefined;
}

/** Модуль поиска в таблице маршрутов API. */
export function createSearchRoutes({ search }: SearchHandlersDeps): ApiRoute[] {
  function requireService(): SearchService {
    if (search === undefined) {
      throw new ApiError(503, "tma_unavailable", TMA_UNAVAILABLE_MESSAGE);
    }
    return search;
  }

  return [
    {
      method: "GET",
      pattern: "/api/search",
      handler: (context) => searchHandler(requireService(), context),
    },
  ];
}

async function searchHandler(
  service: SearchService,
  context: ApiRequestContext,
): Promise<{ status: number; body: SearchResponse }> {
  const input = parseApiInput(searchQuerySchema, {
    q: context.url.searchParams.get("q") ?? undefined,
  });
  try {
    const author = await context.author();
    const result: SearchResponse = await service.search(author.id, input.q);
    return { status: 200, body: result };
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    // Сбой БД не раскрывает SQL, id и текст запроса: только существующий 503.
    throw new ApiError(503, "tma_unavailable", TMA_UNAVAILABLE_MESSAGE);
  }
}
