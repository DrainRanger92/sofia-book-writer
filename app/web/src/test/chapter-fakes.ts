/**
 * Фейковый сервер главы для компонентных тестов оверлея главы и ручной
 * правки (specs/011-sofia-desk, T-024).
 *
 * Сеть не используется: `ApiClient` получает `fetchImpl` этого сервера.
 * Повторяет семантику HTTP-слоя `GET /api/chapters/:chapterId` и
 * `PATCH /api/chapters/:chapterId/text`: CAS по `expectedText` и
 * `expectedUpdatedAt` (`409 chapter_changed`), область `chapter`/`paragraph`,
 * удаление пустого абзаца, допустимый пустой текст главы, `400` для
 * отсутствующего абзаца, `Idempotency-Key`, а также `GET /api/session`.
 * Ошибки, задержки и внешние изменения задаются полями сервера.
 */
import {
  CHAPTER_TEXT_CHANGED_MESSAGE,
  CHAPTER_TEXT_PARAGRAPH_MISSING_MESSAGE,
} from "../../../src/api/contracts.js";
import { apiError, jsonResponse, type Deferred } from "./fakes";

export const CHAPTER_BOOK_ID = "11111111-1111-4111-8111-111111111111";
export const CHAPTER_ID = "22222222-2222-4222-8222-222222222222";
export const OTHER_CHAPTER_ID = "33333333-3333-4333-8333-333333333333";
export const CHAPTER_TITLE = "Глава первая";
export const CHAPTER_BOOK_TITLE = "Тихая книга";
export const CHAPTER_UPDATED_AT = "2026-02-14T10:00:00.000Z";
export const CHAPTER_TEXT =
  "Первый абзац главы с поездом.\n\nВторой абзац главы про веранду.";

export interface RecordedChapterCall {
  method: string;
  url: string;
  path: string;
  headers: Headers;
  body: string | null;
}

export interface TestChapterState {
  id: string;
  bookId: string;
  title: string;
  position: number;
  text: string;
  wordCount: number;
  updatedAt: string;
}

export interface TestBookState {
  id: string;
  title: string;
  isActive: boolean;
  createdAt: string;
}

export function countChapterWords(text: string): number {
  if (text.trim() === "") {
    return 0;
  }
  return text
    .split(/\s+/u)
    .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

export function splitChapterParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/u)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "");
}

export interface ChapterFakeOptions {
  readonly bookTitle?: string | undefined;
  readonly chapterTitle?: string | undefined;
  readonly chapterText?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly activeChapterId?: string | null | undefined;
}

export class ChapterFakeServer {
  book: TestBookState;
  chapter: TestChapterState;
  activeChapterId: string | null;
  calls: RecordedChapterCall[] = [];
  /** Ошибка/задержка `GET /api/chapters/:chapterId`. */
  getError: Response | null = null;
  getGate: Deferred<void> | null = null;
  /** Ошибка/задержка/сетевой сбой `PATCH /api/chapters/:chapterId/text`. */
  editError: Response | null = null;
  editGate: Deferred<void> | null = null;
  editFailOnce = false;
  private replays = new Map<
    string,
    { signature: string; body: Record<string, unknown> }
  >();

  constructor(options: ChapterFakeOptions = {}) {
    const text = options.chapterText ?? CHAPTER_TEXT;
    this.book = {
      id: CHAPTER_BOOK_ID,
      title: options.bookTitle ?? CHAPTER_BOOK_TITLE,
      isActive: true,
      createdAt: "2026-02-14T09:00:00.000Z",
    };
    this.chapter = {
      id: CHAPTER_ID,
      bookId: CHAPTER_BOOK_ID,
      title: options.chapterTitle ?? CHAPTER_TITLE,
      position: 0,
      text,
      wordCount: countChapterWords(text),
      updatedAt: options.updatedAt ?? CHAPTER_UPDATED_AT,
    };
    this.activeChapterId =
      options.activeChapterId === undefined
        ? CHAPTER_ID
        : options.activeChapterId;
  }

  callsTo(path: string, method?: string): RecordedChapterCall[] {
    return this.calls.filter(
      (call) =>
        call.path === path && (method === undefined || call.method === method),
    );
  }

  /** Меняет главу «на другом устройстве» для проверки CAS/`409`. */
  externalEdit(
    overrides: Partial<
      Pick<TestChapterState, "title" | "text" | "updatedAt" | "position">
    >,
  ): TestChapterState {
    const next: TestChapterState = {
      ...this.chapter,
      ...overrides,
    };
    this.chapter = {
      ...next,
      wordCount: countChapterWords(next.text),
    };
    return { ...this.chapter };
  }

  private chapterBody(): Record<string, unknown> {
    return {
      book: { ...this.book },
      chapter: {
        id: this.chapter.id,
        title: this.chapter.title,
        position: this.chapter.position,
        text: this.chapter.text,
        wordCount: this.chapter.wordCount,
        updatedAt: this.chapter.updatedAt,
      },
      activeChapterId: this.activeChapterId,
    };
  }

  private sessionBody(): Record<string, unknown> {
    const active =
      this.activeChapterId === this.chapter.id
        ? {
            activeBook: { id: this.book.id, title: this.book.title },
            activeChapter: {
              id: this.chapter.id,
              title: this.chapter.title,
              position: this.chapter.position,
            },
          }
        : {
            activeBook: { id: this.book.id, title: this.book.title },
            activeChapter: null,
          };
    return {
      ...active,
      botUsername: "sofia_test_bot",
    };
  }

  private async editChapter(
    chapterId: string,
    headers: Headers,
    rawBody: string | null,
  ): Promise<Response> {
    if (this.editGate) {
      await this.editGate.promise;
    }
    const key = headers.get("Idempotency-Key");
    const signature = `${chapterId}:${rawBody ?? ""}`;
    if (key !== null) {
      const replay = this.replays.get(key);
      if (replay && replay.signature === signature) {
        return jsonResponse(replay.body);
      }
    }
    if (this.editError) {
      return this.editError;
    }
    if (this.editFailOnce) {
      this.editFailOnce = false;
      throw new TypeError("Failed to fetch");
    }
    if (key === null || key.trim() === "") {
      return apiError(
        400,
        "validation_error",
        "Не передан ключ идемпотентности.",
      );
    }
    if (chapterId !== this.chapter.id) {
      return apiError(404, "not_found", "Не найдено.");
    }
    let parsed: unknown;
    try {
      parsed = rawBody === null ? undefined : (JSON.parse(rawBody) as unknown);
    } catch {
      parsed = undefined;
    }
    if (typeof parsed !== "object" || parsed === null) {
      return apiError(400, "validation_error", "Некорректный запрос.");
    }
    const input = parsed as Record<string, unknown>;
    const expectedText = input["expectedText"];
    const expectedUpdatedAt = input["expectedUpdatedAt"];
    const scope = input["scope"];
    if (
      typeof expectedText !== "string" ||
      typeof expectedUpdatedAt !== "string" ||
      Number.isNaN(Date.parse(expectedUpdatedAt)) ||
      (scope !== "chapter" && scope !== "paragraph")
    ) {
      return apiError(400, "validation_error", "Некорректный запрос.");
    }
    if (scope === "chapter" && typeof input["text"] !== "string") {
      return apiError(400, "validation_error", "Некорректный запрос.");
    }
    if (
      scope === "paragraph" &&
      (typeof input["paragraphIndex"] !== "number" ||
        !Number.isInteger(input["paragraphIndex"]) ||
        (input["paragraphIndex"] as number) < 0 ||
        typeof input["paragraphText"] !== "string")
    ) {
      return apiError(400, "validation_error", "Некорректный запрос.");
    }
    if (
      this.chapter.text !== expectedText ||
      Date.parse(this.chapter.updatedAt) !== Date.parse(expectedUpdatedAt)
    ) {
      return apiError(409, "chapter_changed", CHAPTER_TEXT_CHANGED_MESSAGE);
    }
    let nextText: string;
    if (scope === "chapter") {
      nextText = input["text"] as string;
    } else {
      const paragraphIndex = input["paragraphIndex"] as number;
      const paragraphText = input["paragraphText"] as string;
      const paragraphs = splitChapterParagraphs(this.chapter.text);
      if (paragraphIndex < 0 || paragraphIndex >= paragraphs.length) {
        return apiError(
          400,
          "validation_error",
          CHAPTER_TEXT_PARAGRAPH_MISSING_MESSAGE,
        );
      }
      const replacement = paragraphText.trim();
      if (replacement === "") {
        paragraphs.splice(paragraphIndex, 1);
      } else {
        paragraphs[paragraphIndex] = replacement;
      }
      nextText = paragraphs.join("\n\n");
    }
    const updatedAt = new Date(
      Date.parse(this.chapter.updatedAt) + 1_000,
    ).toISOString();
    this.chapter = {
      ...this.chapter,
      text: nextText,
      wordCount: countChapterWords(nextText),
      updatedAt,
    };
    const body = this.chapterBody();
    this.replays.set(key, { signature, body });
    return jsonResponse(body);
  }

  private async route(
    method: string,
    path: string,
    headers: Headers,
    body: string | null,
  ): Promise<Response> {
    if (method === "GET" && path === "/api/session") {
      return jsonResponse(this.sessionBody());
    }
    const chapterMatch = /^\/api\/chapters\/([^/]+)$/u.exec(path);
    if (chapterMatch && method === "GET") {
      if (this.getGate) {
        await this.getGate.promise;
      }
      if (this.getError) {
        return this.getError;
      }
      const chapterId = decodeURIComponent(chapterMatch[1] ?? "");
      if (chapterId !== this.chapter.id) {
        return apiError(404, "not_found", "Не найдено.");
      }
      return jsonResponse(this.chapterBody());
    }
    const textMatch = /^\/api\/chapters\/([^/]+)\/text$/u.exec(path);
    if (textMatch && method === "PATCH") {
      const chapterId = decodeURIComponent(textMatch[1] ?? "");
      return this.editChapter(chapterId, headers, body);
    }
    return apiError(404, "not_found", "Не найдено.");
  }

  fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    const parsed = new URL(url, "http://chapter.test");
    const path = parsed.pathname;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    const body = typeof init?.body === "string" ? init.body : null;
    this.calls.push({ method, url, path, headers, body });
    return this.route(method, path, headers, body);
  };
}
