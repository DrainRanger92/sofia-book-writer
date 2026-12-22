/**
 * Фейковый сервер поиска «Стола» для `SearchOverlay.test.tsx` (T-028).
 *
 * Сеть не используется: `ApiClient` получает `fetchImpl` этого сервера.
 * Повторяет `GET /api/search?q=…` (ответы/ошибки/задержки по запросу и
 * отслеживание отмены `AbortSignal`), а остальные маршруты «Стола» (сессия,
 * листы, книги, структуры, глава) делегирует `DeskActionFakeServer`; для
 * открытия главы по id добавлен `GET /api/chapters/:chapterId`.
 */
import type {
  ChapterTextResponse,
  SearchResponse,
} from "@contracts";
import { DeskActionFakeServer } from "./desk-actions-fakes";
import type { Deferred } from "./fakes";
import { apiError, jsonResponse } from "./fakes";

export interface SearchCall {
  readonly method: string;
  readonly url: string;
  readonly path: string;
  /** `q` из query-строки (без `q` — `null`). */
  readonly q: string | null;
  readonly headers: Headers;
  readonly signal: AbortSignal | null | undefined;
  aborted: boolean;
}

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

async function waitForGate(
  gate: Deferred<void>,
  signal: AbortSignal | null | undefined,
): Promise<void> {
  if (signal?.aborted) {
    throw abortError();
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    gate.promise.then(
      () => {
        if (settled) {
          return;
        }
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        resolve();
      },
      (error: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function emptySearchResponse(query: string): SearchResponse {
  return {
    query,
    groups: { sheets: [], chapters: [], books: [] },
  };
}

export class SearchFakeServer {
  readonly base: DeskActionFakeServer;
  readonly searchCalls: SearchCall[] = [];
  readonly searchGates = new Map<string, Deferred<void>>();
  readonly searchResponses = new Map<
    string,
    Response | (() => Response | Promise<Response>)
  >();
  searchHandler:
    | ((
        q: string,
        call: SearchCall,
      ) => Response | Promise<Response> | undefined)
    | null = null;
  defaultSearch: (q: string) => SearchResponse = emptySearchResponse;
  chapterErrors = new Map<string, Response>();

  constructor(
    options: ConstructorParameters<typeof DeskActionFakeServer>[0] = {},
  ) {
    this.base = new DeskActionFakeServer(options);
  }

  get books() {
    return this.base.books;
  }

  get chaptersByBook() {
    return this.base.chaptersByBook;
  }

  addBookWithChapters(
    ...args: Parameters<DeskActionFakeServer["addBookWithChapters"]>
  ): void {
    this.base.addBookWithChapters(...args);
  }

  addSheet(
    ...args: Parameters<DeskActionFakeServer["addSheet"]>
  ): ReturnType<DeskActionFakeServer["addSheet"]> {
    return this.base.addSheet(...args);
  }

  callsToPath(path: string, method?: string) {
    return this.base.callsToPath(path, method);
  }

  private async handleSearch(
    parsed: URL,
    init: RequestInit | undefined,
  ): Promise<Response> {
    const q = parsed.searchParams.get("q");
    const signal = init?.signal;
    const call: SearchCall = {
      method: init?.method ?? "GET",
      url: `${parsed.pathname}${parsed.search}`,
      path: parsed.pathname,
      q,
      headers: new Headers(init?.headers),
      signal,
      aborted: signal?.aborted === true,
    };
    if (signal) {
      signal.addEventListener(
        "abort",
        () => {
          call.aborted = true;
        },
        { once: true },
      );
    }
    this.searchCalls.push(call);

    const gate = this.searchGates.get(q ?? "");
    if (gate) {
      await waitForGate(gate, signal);
    }
    if (signal?.aborted) {
      throw abortError();
    }
    if (this.searchHandler) {
      const handled = await this.searchHandler(q ?? "", call);
      if (handled !== undefined) {
        return handled;
      }
    }
    const configured = this.searchResponses.get(q ?? "");
    if (configured !== undefined) {
      return typeof configured === "function"
        ? configured()
        : configured;
    }
    return jsonResponse(this.defaultSearch(q ?? ""));
  }

  private handleChapterText(path: string): Response {
    const chapterId = decodeURIComponent(
      /^\/api\/chapters\/([^/]+)$/u.exec(path)?.[1] ?? "",
    );
    const configured = this.chapterErrors.get(chapterId);
    if (configured) {
      return configured;
    }
    for (const [bookId, chapters] of this.chaptersByBook) {
      const chapter = chapters.find((entry) => entry.id === chapterId);
      if (!chapter) {
        continue;
      }
      const book = this.books.find((entry) => entry.id === bookId);
      if (!book) {
        break;
      }
      const body: ChapterTextResponse = {
        book: {
          ...book,
          isActive: book.id === this.base.activeBookId,
        },
        chapter: {
          id: chapter.id,
          title: chapter.title,
          position: chapter.position,
          text: chapter.text,
          wordCount: chapter.wordCount,
          updatedAt: chapter.updatedAt,
        },
        activeChapterId:
          this.base.activeChapterByBook.get(bookId) ?? null,
      };
      return jsonResponse(body);
    }
    return apiError(404, "not_found", "Не найдено.");
  }

  fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const parsed = new URL(String(input), "http://search.test");
    const method = init?.method ?? "GET";

    if (parsed.pathname === "/api/search" && method === "GET") {
      return this.handleSearch(parsed, init);
    }
    if (/^\/api\/chapters\/[^/]+$/u.test(parsed.pathname) && method === "GET") {
      return this.handleChapterText(parsed.pathname);
    }
    return this.base.fetch(input, init);
  };
}
