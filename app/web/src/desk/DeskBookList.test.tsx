import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, IDEMPOTENCY_HEADER } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient, queryKeys } from "../api/query";
import { PATHS } from "../paths";
import { TelegramProvider } from "../telegram/context";
import type { TelegramContext } from "../telegram/adapter";
import { LampProvider } from "../theme/context";
import { apiError, deferred, fakeTelegramWithBack, jsonResponse } from "../test/fakes";
import {
  DESK_CLOUD_ARIA_LABEL,
  DESK_CLOUD_CREATE_ARIA_LABEL,
  DESK_CLOUD_CREATE_LABEL,
  DESK_CLOUD_EMPTY_META,
  DESK_CLOUD_EMPTY_TITLE,
  DESK_CLOUD_LABEL,
} from "./BookCloud";
import {
  DESK_BOOKLIST_COLLAPSE,
  DESK_BOOKLIST_LOADING,
  DESK_BOOKLIST_TITLE,
  DESK_BOOK_ADD_BOOK,
  DESK_BOOK_ADD_CHAPTER,
  DESK_BOOK_CHAPTERS_LOADING,
  DESK_BOOK_EMPTY_META,
  DESK_LONG_PRESS_MS,
  chapterReorderHandleLabel,
} from "./BookList";
import {
  BOOK_RENAME_INPUT_LABEL,
  CHAPTER_RENAME_INPUT_LABEL,
  bookRenameLabel,
  chapterRenameLabel,
} from "./InlineRename";
import { DeskScreen } from "./DeskScreen";
import { DESK_PATH } from "./paths";

const BOOK_A = "11111111-1111-4111-8111-111111111111";
const BOOK_B = "22222222-2222-4222-8222-222222222222";
const BOOK_C = "33333333-3333-4333-8333-333333333333";
const TEST_INIT_DATA = "test-init-data-secret";
const OWNER_SECRET = "owner-secret-123";
const SCOPED_SECRET = "v1-owner-scope-secret";

const idFor = (index: number): string =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const BOOK_REQUIRED = "Введите название книги.";
const BOOK_TOO_LONG = "Название книги длиннее 200 символов.";
const CHAPTER_REQUIRED = "Введите название главы.";
const CHAPTER_TOO_LONG = "Название главы длиннее 200 символов.";
const CHAPTER_SINGLE_LINE = "Название главы должно быть в одну строку.";
const UNAVAILABLE = "Сервис временно недоступен.";
const NOT_FOUND_MESSAGE = "Не найдено.";

interface TestBook {
  id: string;
  title: string;
  createdAt: string;
}

interface TestChapter {
  id: string;
  title: string;
  position: number;
  wordCount: number;
  text: string;
  updatedAt: string;
}

interface RecordedCall {
  method: string;
  url: string;
  headers: Headers;
  body: unknown;
}

interface SeedBook {
  id: string;
  title: string;
  isActive?: boolean;
  chapters?: ReadonlyArray<{ title: string; wordCount?: number }>;
  activeChapterIndex?: number | null;
}

const noContent = (): Response =>
  ({ ok: true, status: 204, text: async () => "" }) as Response;

function parseBookTitle(raw: unknown): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof raw !== "string") {
    return { ok: false, message: BOOK_REQUIRED };
  }
  const value = raw.trim();
  if (value === "") {
    return { ok: false, message: BOOK_REQUIRED };
  }
  if ([...value].length > 200) {
    return { ok: false, message: BOOK_TOO_LONG };
  }
  return { ok: true, value };
}

function parseChapterTitle(raw: unknown): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof raw !== "string") {
    return { ok: false, message: CHAPTER_REQUIRED };
  }
  if (/[\r\n]/u.test(raw)) {
    return { ok: false, message: CHAPTER_SINGLE_LINE };
  }
  const value = raw.trim();
  if (value === "") {
    return { ok: false, message: CHAPTER_REQUIRED };
  }
  if ([...value].length > 200) {
    return { ok: false, message: CHAPTER_TOO_LONG };
  }
  return { ok: true, value };
}

/** Фейковый сервер книг/глав и сессии «Стола» (без сети и владельца). */
class FakeDeskServer {
  books: TestBook[] = [];
  activeBookId: string | null = null;
  readonly chaptersByBook = new Map<string, TestChapter[]>();
  readonly activeChapterByBook = new Map<string, string | null>();
  readonly calls: RecordedCall[] = [];
  before: ((call: RecordedCall) => Promise<void> | void) | null = null;
  override:
    | ((call: RecordedCall) => Promise<Response | undefined> | Response | undefined)
    | null = null;
  private nextBookId = 100;
  private nextChapterId = 0;

  constructor(seedBooks: ReadonlyArray<SeedBook> = []) {
    for (const seed of seedBooks) {
      this.books.push({
        id: seed.id,
        title: seed.title,
        createdAt: "2026-02-14T10:00:00.000Z",
      });
      if (seed.isActive) {
        this.activeBookId = seed.id;
      }
      const chapters = (seed.chapters ?? []).map((chapter, index) => {
        this.nextChapterId += 1;
        return {
          id: idFor(this.nextChapterId),
          title: chapter.title,
          position: index,
          wordCount: chapter.wordCount ?? 0,
          text: "",
          updatedAt: "2026-02-14T10:00:00.000Z",
        };
      });
      this.chaptersByBook.set(seed.id, chapters);
      const activeIndex = seed.activeChapterIndex;
      this.activeChapterByBook.set(
        seed.id,
        activeIndex === null || activeIndex === undefined
          ? null
          : (chapters[activeIndex]?.id ?? null),
      );
    }
  }

  chaptersOf(bookId: string): TestChapter[] {
    return (this.chaptersByBook.get(bookId) ?? []).map((chapter) => ({
      ...chapter,
    }));
  }

  removeBookSilently(bookId: string): void {
    this.books = this.books.filter((book) => book.id !== bookId);
    this.chaptersByBook.delete(bookId);
    this.activeChapterByBook.delete(bookId);
    if (this.activeBookId === bookId) {
      this.activeBookId = null;
    }
  }

  callsTo(method: string, url: string | RegExp): RecordedCall[] {
    return this.calls.filter(
      (call) =>
        call.method === method &&
        (typeof url === "string" ? call.url === url : url.test(call.url)),
    );
  }

  private bookDto(book: TestBook) {
    return {
      ...book,
      isActive: book.id === this.activeBookId,
    };
  }

  private structure(bookId: string) {
    const book = this.books.find((entry) => entry.id === bookId);
    if (!book) {
      return null;
    }
    const chapters = this.chaptersByBook.get(bookId) ?? [];
    return {
      book: this.bookDto(book),
      activeChapterId: this.activeChapterByBook.get(bookId) ?? null,
      chapters: chapters.map((chapter) => ({
        id: chapter.id,
        title: chapter.title,
        position: chapter.position,
        wordCount: chapter.wordCount,
      })),
      totalWords: chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0),
    };
  }

  private findChapter(chapterId: string): { bookId: string; index: number; chapter: TestChapter } | null {
    for (const [bookId, chapters] of this.chaptersByBook) {
      const index = chapters.findIndex((chapter) => chapter.id === chapterId);
      const chapter = chapters[index];
      if (chapter) {
        return { bookId, index, chapter };
      }
    }
    return null;
  }

  private sessionBody() {
    const activeBook = this.books.find((book) => book.id === this.activeBookId) ?? null;
    let activeChapter: { id: string; title: string; position: number } | null = null;
    if (activeBook) {
      const chapterId = this.activeChapterByBook.get(activeBook.id) ?? null;
      const chapter = (this.chaptersByBook.get(activeBook.id) ?? []).find(
        (entry) => entry.id === chapterId,
      );
      if (chapter) {
        activeChapter = {
          id: chapter.id,
          title: chapter.title,
          position: chapter.position,
        };
      }
    }
    return {
      activeBook: activeBook
        ? { id: activeBook.id, title: activeBook.title }
        : null,
      activeChapter,
      botUsername: "sofia_test_bot",
      ownerId: OWNER_SECRET,
    };
  }

  private route(method: string, url: string, body: unknown): Response {
    const path = url.split("?")[0] ?? url;

    if (method === "GET" && path === "/api/session") {
      return jsonResponse(this.sessionBody());
    }
    if (method === "GET" && path.startsWith("/api/dictation/texts")) {
      return jsonResponse({ items: [] });
    }
    if (method === "GET" && path === "/api/books") {
      return jsonResponse({
        books: this.books.map((book) => this.bookDto(book)),
        activeBookId: this.activeBookId,
      });
    }
    if (method === "POST" && path === "/api/books") {
      const parsed = parseBookTitle((body as { title?: unknown } | undefined)?.title);
      if (!parsed.ok) {
        return apiError(400, "validation_error", parsed.message);
      }
      const book: TestBook = {
        id: idFor(this.nextBookId++),
        title: parsed.value,
        createdAt: "2026-02-15T10:00:00.000Z",
      };
      this.books.push(book);
      this.activeBookId = book.id;
      this.chaptersByBook.set(book.id, []);
      this.activeChapterByBook.set(book.id, null);
      return jsonResponse({ book: this.bookDto(book), activeBookId: book.id }, 201);
    }

    const activateBookMatch = /^\/api\/books\/([^/]+)\/activate$/u.exec(path);
    if (method === "POST" && activateBookMatch) {
      const bookId = decodeURIComponent(activateBookMatch[1] ?? "");
      const book = this.books.find((entry) => entry.id === bookId);
      if (!book) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      this.activeBookId = book.id;
      return jsonResponse({ book: this.bookDto(book), activeBookId: book.id });
    }

    const chaptersMatch = /^\/api\/books\/([^/]+)\/chapters$/u.exec(path);
    if (chaptersMatch) {
      const bookId = decodeURIComponent(chaptersMatch[1] ?? "");
      const structure = this.structure(bookId);
      if (!structure) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      if (method === "GET") {
        return jsonResponse(structure);
      }
      if (method === "POST") {
        const parsed = parseChapterTitle(
          (body as { title?: unknown } | undefined)?.title,
        );
        if (!parsed.ok) {
          return apiError(400, "validation_error", parsed.message);
        }
        const chapters = this.chaptersByBook.get(bookId) ?? [];
        this.nextChapterId += 1;
        const chapter: TestChapter = {
          id: idFor(this.nextChapterId),
          title: parsed.value,
          position: chapters.length,
          wordCount: 0,
          text: "",
          updatedAt: "2026-02-14T10:00:00.000Z",
        };
        chapters.push(chapter);
        this.chaptersByBook.set(bookId, chapters);
        this.activeChapterByBook.set(bookId, chapter.id);
        return jsonResponse(
          {
            structure: this.structure(bookId),
            chapter: { ...chapter },
          },
          201,
        );
      }
    }

    const bookMatch = /^\/api\/books\/([^/]+)$/u.exec(path);
    if (bookMatch) {
      const bookId = decodeURIComponent(bookMatch[1] ?? "");
      const index = this.books.findIndex((entry) => entry.id === bookId);
      const book = this.books[index];
      if (!book) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      if (method === "PATCH") {
        const parsed = parseBookTitle(
          (body as { title?: unknown } | undefined)?.title,
        );
        if (!parsed.ok) {
          return apiError(400, "validation_error", parsed.message);
        }
        const updated = { ...book, title: parsed.value };
        this.books[index] = updated;
        return jsonResponse({ book: this.bookDto(updated) });
      }
      if (method === "DELETE") {
        this.removeBookSilently(bookId);
        return noContent();
      }
    }

    const moveChapterMatch = /^\/api\/chapters\/([^/]+)\/move$/u.exec(path);
    if (method === "POST" && moveChapterMatch) {
      const chapterId = decodeURIComponent(moveChapterMatch[1] ?? "");
      const found = this.findChapter(chapterId);
      if (!found) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      const direction = (body as { direction?: unknown } | undefined)?.direction;
      if (direction !== "up" && direction !== "down") {
        return apiError(400, "validation_error", "Направление перестановки — up или down.");
      }
      const chapters = this.chaptersByBook.get(found.bookId) ?? [];
      const target = direction === "up" ? found.index - 1 : found.index + 1;
      if (target >= 0 && target < chapters.length) {
        const current = chapters[found.index];
        const neighbour = chapters[target];
        if (current && neighbour) {
          chapters[found.index] = neighbour;
          chapters[target] = current;
          chapters.forEach((chapter, index) => {
            chapter.position = index;
          });
        }
      }
      return jsonResponse({ structure: this.structure(found.bookId) });
    }

    const activateChapterMatch = /^\/api\/chapters\/([^/]+)\/activate$/u.exec(path);
    if (method === "POST" && activateChapterMatch) {
      const chapterId = decodeURIComponent(activateChapterMatch[1] ?? "");
      const found = this.findChapter(chapterId);
      if (!found) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      this.activeChapterByBook.set(found.bookId, chapterId);
      return jsonResponse({
        structure: this.structure(found.bookId),
        activeChapterId: chapterId,
      });
    }

    const chapterMatch = /^\/api\/chapters\/([^/]+)$/u.exec(path);
    if (chapterMatch) {
      const chapterId = decodeURIComponent(chapterMatch[1] ?? "");
      const found = this.findChapter(chapterId);
      if (!found) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      if (method === "GET") {
        const book = this.books.find((entry) => entry.id === found.bookId);
        if (!book) {
          return apiError(404, "not_found", NOT_FOUND_MESSAGE);
        }
        return jsonResponse({
          book: this.bookDto(book),
          chapter: {
            id: found.chapter.id,
            title: found.chapter.title,
            position: found.chapter.position,
            text: found.chapter.text,
            wordCount: found.chapter.wordCount,
            updatedAt: found.chapter.updatedAt,
          },
          activeChapterId: this.activeChapterByBook.get(found.bookId) ?? null,
        });
      }
      if (method === "PATCH") {
        const parsed = parseChapterTitle(
          (body as { title?: unknown } | undefined)?.title,
        );
        if (!parsed.ok) {
          return apiError(400, "validation_error", parsed.message);
        }
        found.chapter.title = parsed.value;
        return jsonResponse({ structure: this.structure(found.bookId) });
      }
      if (method === "DELETE") {
        const chapters = this.chaptersByBook.get(found.bookId) ?? [];
        chapters.splice(found.index, 1);
        chapters.forEach((chapter, index) => {
          chapter.position = index;
        });
        this.chaptersByBook.set(found.bookId, chapters);
        if (this.activeChapterByBook.get(found.bookId) === chapterId) {
          this.activeChapterByBook.set(found.bookId, null);
        }
        return noContent();
      }
    }

    return apiError(404, "not_found", NOT_FOUND_MESSAGE);
  }

  async fetchImpl(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    let body: unknown;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = undefined;
      }
    }
    const call: RecordedCall = { method, url, headers, body };
    this.calls.push(call);
    if (this.before) {
      await this.before(call);
    }
    if (this.override) {
      const overridden = await this.override(call);
      if (overridden !== undefined) {
        return overridden;
      }
    }
    return this.route(method, url, body);
  }
}

function makeClient(server: FakeDeskServer): ApiClient {
  return new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: (input, init) => server.fetchImpl(input, init),
  });
}

function renderDesk(
  server: FakeDeskServer,
  options: {
    readonly queryClient?: ReturnType<typeof createAppQueryClient>;
    readonly telegram?: TelegramContext;
  } = {},
) {
  const queryClient = options.queryClient ?? createAppQueryClient();
  const router = createMemoryRouter(
    [
      { path: DESK_PATH, element: <DeskScreen /> },
      { path: PATHS.home, element: <div data-testid="chapter-route">Глава</div> },
    ],
    { initialEntries: [DESK_PATH] },
  );
  const telegram =
    options.telegram ??
    ({
      ...fakeTelegramWithBack(TEST_INIT_DATA),
      ownerScope: SCOPED_SECRET,
    } as TelegramContext);
  const result = render(
    <LampProvider>
      <TelegramProvider context={telegram}>
        <ApiClientProvider client={makeClient(server)}>
          <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </ApiClientProvider>
      </TelegramProvider>
    </LampProvider>,
  );
  return { ...result, router, queryClient };
}

function listElement(): HTMLElement {
  const list = document.getElementById("booklist");
  if (!list) {
    throw new Error("Список #booklist не найден.");
  }
  return list;
}

async function openBookList(): Promise<HTMLElement> {
  const cloud = await screen.findByRole("button", { name: DESK_CLOUD_ARIA_LABEL });
  fireEvent.click(cloud);
  const list = listElement();
  expect(list).not.toHaveAttribute("hidden");
  return list;
}

async function findBookCard(title: string): Promise<HTMLElement> {
  const list = listElement();
  const titleNode = await within(list).findByText(title, {
    selector: ".desk-book__title",
  });
  const card = titleNode.closest(".desk-book");
  if (!(card instanceof HTMLElement)) {
    throw new Error(`Карточка книги «${title}» не найдена.`);
  }
  return card;
}

function bookHead(card: HTMLElement): HTMLElement {
  const head = card.querySelector<HTMLElement>(".desk-book__head");
  if (!head) {
    throw new Error("Заголовок карточки книги не найден.");
  }
  return head;
}

function chapterButton(card: HTMLElement, title: string): HTMLElement {
  const buttons = Array.from(
    card.querySelectorAll<HTMLElement>(".desk-book__chapter"),
  );
  const found = buttons.find(
    (button) =>
      button.querySelector(".desk-book__chapter-title")?.textContent === title,
  );
  if (!found) {
    throw new Error(`Строка главы «${title}» не найдена.`);
  }
  return found;
}

function pointerDown(target: Element, x = 20, y = 20): void {
  fireEvent.pointerDown(target, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: x,
    clientY: y,
  });
}

function mockRect(
  element: Element,
  rect: { left: number; top: number; width: number; height: number },
): void {
  const full: DOMRect = {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => ({}),
  };
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(full);
}

/** Начинает drag указателем мыши (смещение >8 px). */
function beginPointerDrag(source: HTMLElement): void {
  mockRect(source, { left: 0, top: 400, width: 200, height: 44 });
  pointerDown(source, 20, 20);
  fireEvent.pointerMove(window, {
    pointerId: 1,
    clientX: 40,
    clientY: 20,
  });
  expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
}

/** Завершает drag на элементе с заданным прямоугольником и точкой. */
function dropPointerOn(
  target: Element,
  rect: { left: number; top: number; width: number; height: number },
  point?: { readonly x: number; readonly y: number },
): void {
  mockRect(target, rect);
  const x = point?.x ?? rect.left + rect.width / 2;
  const y = point?.y ?? rect.top + rect.height / 2;
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

function dragToTrash(source: HTMLElement): void {
  beginPointerDrag(source);
  const trash = document.querySelector<HTMLElement>(
    '[data-desk-drag-layer] [data-drop="trash"]',
  );
  expect(trash).not.toBeNull();
  dropPointerOn(trash!, { left: 200, top: 300, width: 86, height: 96 });
}

async function advanceFakeTimers(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(0);
    });
  }
}

function finishFakeTimers(): void {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("DeskBookList: облачко книги и пустое состояние", () => {
  it("показывает стопку из 3 бумажек с активной книгой и метой, затем список с главами и «＋ Новая…» без лишних кнопок", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Моя первая книга",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 1 },
          { title: "Поединок", wordCount: 4 },
        ],
        activeChapterIndex: 0,
      },
      { id: BOOK_B, title: "Вторая книга" },
    ]);
    renderDesk(server);

    const cloud = await screen.findByRole("button", { name: DESK_CLOUD_ARIA_LABEL });
    expect(cloud).toHaveClass("desk-cloud");
    expect(cloud).toHaveAttribute("aria-expanded", "false");
    expect(cloud).toHaveAttribute("aria-controls", "booklist");
    expect(cloud).toHaveAttribute("data-drop", "cloud");
    expect(document.querySelectorAll(".desk-cloud__paper")).toHaveLength(3);
    expect(screen.getByText(DESK_CLOUD_LABEL)).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(".desk-cloud__title")).toHaveTextContent(
        "Моя первая книга",
      );
      expect(document.querySelector(".desk-cloud__meta")).toHaveTextContent(
        "2 главы · 5 слов",
      );
    });
    expect(listElement()).toHaveAttribute("hidden");

    fireEvent.click(cloud);
    const list = listElement();
    expect(cloud).toHaveAttribute("aria-expanded", "true");
    expect(list).not.toHaveAttribute("hidden");
    const head = list.querySelector(".desk-booklist__head");
    expect(head).toHaveClass("desk-booklist__head");
    expect(within(list).getByText(DESK_BOOKLIST_TITLE)).toBeInTheDocument();
    expect(
      within(list).getByRole("button", { name: DESK_BOOKLIST_COLLAPSE }),
    ).toBeInTheDocument();

    const cardA = await findBookCard("Моя первая книга");
    const cardB = await findBookCard("Вторая книга");
    expect(cardA.querySelector(".desk-book__meta")).toHaveTextContent(
      "2 главы · 5 слов",
    );
    expect(cardB.querySelector(".desk-book__meta")).toHaveTextContent(
      DESK_BOOK_EMPTY_META,
    );
    expect(bookHead(cardA)).toHaveAttribute("aria-expanded", "true");
    expect(bookHead(cardB)).toHaveAttribute("aria-expanded", "false");
    expect(cardA.querySelector(".desk-book__chev")).toHaveClass(
      "desk-book__chev--open",
    );
    expect(cardA.querySelector(".desk-book__chev")).toHaveTextContent("▾");

    const firstChapter = chapterButton(cardA, "Начало");
    const secondChapter = chapterButton(cardA, "Поединок");
    expect(firstChapter).toHaveClass("desk-book__chapter", "long-press-target");
    expect(firstChapter).toHaveAccessibleName("1. Начало");
    expect(firstChapter.querySelector(".desk-book__chapter-name")).toHaveTextContent(
      "1. Начало",
    );
    expect(within(firstChapter).getByText("1 слово")).toBeInTheDocument();
    expect(within(firstChapter).getByText("›")).toBeInTheDocument();
    expect(secondChapter).toHaveAccessibleName("2. Поединок");
    expect(secondChapter.querySelector(".desk-book__chapter-name")).toHaveTextContent(
      "2. Поединок",
    );
    expect(within(secondChapter).getByText("4 слова")).toBeInTheDocument();
    // Ручка `⋮⋮` — отдельная кнопка вне кнопки-тела строки главы.
    const handle = screen.getByRole("button", {
      name: chapterReorderHandleLabel("Начало"),
    });
    expect(handle).toHaveAttribute("type", "button");
    expect(handle).toHaveAttribute("data-drag-handle", "chapter");
    expect(firstChapter.contains(handle)).toBe(false);
    expect(firstChapter.querySelector(".desk-book__grip")).toBeNull();
    expect(handle.closest("button")).toBe(handle);
    const grip = handle.querySelector(".desk-book__grip");
    expect(grip?.tagName.toLowerCase()).toBe("svg");
    expect(grip).toHaveAttribute("data-icon", "drag_indicator");
    expect(grip?.querySelectorAll("circle")).toHaveLength(6);
    expect(
      screen.getByRole("button", {
        name: chapterReorderHandleLabel("Поединок"),
      }),
    ).toHaveAttribute("data-drag-handle", "chapter");
    // У книг ручек и `drag_indicator` нет.
    expect(bookHead(cardA).querySelector("[data-drag-handle]")).toBeNull();
    expect(bookHead(cardA).querySelector(".desk-book__grip")).toBeNull();
    expect(bookHead(cardB).querySelector("[data-drag-handle]")).toBeNull();
    expect(cloud.querySelector("[data-drag-handle]")).toBeNull();
    expect(cloud.querySelector('[data-icon="drag_indicator"]')).toBeNull();
    expect(list.querySelectorAll("[data-drag-handle]")).toHaveLength(2);

    expect(
      within(cardA).getByRole("button", { name: DESK_BOOK_ADD_CHAPTER }),
    ).toBeInTheDocument();
    expect(
      within(cardB).queryByRole("button", { name: DESK_BOOK_ADD_CHAPTER }),
    ).toBeNull();
    const addBook = within(list).getByRole("button", { name: DESK_BOOK_ADD_BOOK });
    expect(
      cardB.compareDocumentPosition(addBook) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    for (const forbidden of ["Выбрать", "Активная", "Редактировать", "⋯", "Открыть"]) {
      expect(within(list).queryByRole("button", { name: forbidden })).toBeNull();
    }

    fireEvent.click(cloud);
    expect(cloud).toHaveAttribute("aria-expanded", "false");
    expect(list).toHaveAttribute("hidden");
    fireEvent.click(cloud);
    fireEvent.click(
      within(list).getByRole("button", { name: DESK_BOOKLIST_COLLAPSE }),
    );
    expect(cloud).toHaveAttribute("aria-expanded", "false");
    expect(list).toHaveAttribute("hidden");
  });

  it("склоняет мету книг и глав по-русски: 1 глава/1 слово, 2 главы/2 слова, 5 глав/5 слов", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Одна глава",
        isActive: true,
        chapters: [{ title: "Глава", wordCount: 1 }],
      },
      {
        id: BOOK_B,
        title: "Две главы",
        chapters: [
          { title: "Первая", wordCount: 1 },
          { title: "Вторая", wordCount: 1 },
        ],
      },
      {
        id: BOOK_C,
        title: "Пять глав",
        chapters: [
          { title: "Г1", wordCount: 1 },
          { title: "Г2", wordCount: 1 },
          { title: "Г3", wordCount: 1 },
          { title: "Г4", wordCount: 1 },
          { title: "Г5", wordCount: 1 },
        ],
      },
    ]);
    renderDesk(server);
    await screen.findByRole("button", { name: DESK_CLOUD_ARIA_LABEL });
    await waitFor(() => {
      expect(document.querySelector(".desk-cloud__meta")).toHaveTextContent(
        "1 глава · 1 слово",
      );
    });
    await openBookList();
    await findBookCard("Одна глава");
    const cardB = await findBookCard("Две главы");
    const cardC = await findBookCard("Пять глав");
    expect(await within(cardB).findByText("2 главы · 2 слова")).toBeInTheDocument();
    expect(await within(cardC).findByText("5 глав · 5 слов")).toBeInTheDocument();
    fireEvent.click(bookHead(cardB));
    fireEvent.click(bookHead(cardC));
    expect(await within(cardB).findAllByText("1 слово")).toHaveLength(2);
    expect(within(cardC).getAllByText("1 слово")).toHaveLength(5);
    expect(listElement()).not.toHaveAttribute("hidden");
  });

  it("без книг показывает пунктирное облачко «Книга», «＋ создать книгу» и открывает форму создания", async () => {
    const server = new FakeDeskServer();
    renderDesk(server);
    const cloud = await screen.findByRole("button", {
      name: DESK_CLOUD_CREATE_ARIA_LABEL,
    });
    expect(cloud).toHaveClass("desk-cloud", "desk-cloud--empty");
    expect(cloud).toHaveAttribute("data-drop", "newbook");
    expect(within(cloud).getByText(DESK_CLOUD_EMPTY_TITLE)).toBeInTheDocument();
    expect(within(cloud).getByText(DESK_CLOUD_EMPTY_META)).toBeInTheDocument();
    expect(within(cloud).getByText(DESK_CLOUD_CREATE_LABEL)).toBeInTheDocument();
    expect(cloud.querySelectorAll(".desk-cloud__paper")).toHaveLength(1);
    expect(listElement()).toHaveAttribute("hidden");

    fireEvent.click(cloud);
    const dialog = await screen.findByRole("dialog", { name: "Новая книга" });
    const input = within(dialog).getByLabelText("Название книги");
    expect(input).toHaveFocus();
    expect(within(dialog).getByRole("button", { name: "Создать" })).toBeInTheDocument();
  });

  it("показывает загрузку GET /api/books, затем карточки после ответа", async () => {
    const server = new FakeDeskServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
    ]);
    const gate = deferred<void>();
    let gated = false;
    server.before = async (call) => {
      if (call.method === "GET" && call.url === "/api/books" && !gated) {
        gated = true;
        await gate.promise;
      }
    };
    renderDesk(server);
    const cloud = await screen.findByRole("button", { name: DESK_CLOUD_ARIA_LABEL });
    fireEvent.click(cloud);
    expect(
      await within(listElement()).findByText(DESK_BOOKLIST_LOADING),
    ).toBeInTheDocument();
    gate.resolve();
    await findBookCard("Первая книга");
    expect(within(listElement()).queryByText(DESK_BOOKLIST_LOADING)).toBeNull();
  });

  it("показывает ошибку GET /api/books с повтором и загружает список после повтора", async () => {
    const server = new FakeDeskServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
    ]);
    let fail = true;
    server.override = (call) => {
      if (call.method === "GET" && call.url === "/api/books" && fail) {
        fail = false;
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      return undefined;
    };
    renderDesk(server);
    const cloud = await screen.findByRole("button", { name: DESK_CLOUD_ARIA_LABEL });
    fireEvent.click(cloud);
    const alert = await within(listElement()).findByRole("alert");
    expect(alert).toHaveTextContent(UNAVAILABLE);
    const before = server.callsTo("GET", "/api/books").length;
    fireEvent.click(within(alert).getByRole("button", { name: "Повторить" }));
    await findBookCard("Первая книга");
    expect(server.callsTo("GET", "/api/books").length).toBeGreaterThan(before);
    expect(within(listElement()).queryByRole("alert")).toBeNull();
  });

  it("показывает ошибку структуры с повтором и 404 без повтора при раскрытой книге", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Книга с главой",
        isActive: true,
        chapters: [{ title: "Глава", wordCount: 2 }],
      },
    ]);
    const structGate = deferred<void>();
    let firstStructure = true;
    server.before = async (call) => {
      if (
        call.method === "GET" &&
        call.url === `/api/books/${BOOK_A}/chapters` &&
        firstStructure
      ) {
        firstStructure = false;
        await structGate.promise;
      }
    };
    let structHandled = false;
    server.override = (call) => {
      if (
        call.method === "GET" &&
        call.url === `/api/books/${BOOK_A}/chapters` &&
        !firstStructure &&
        !structHandled
      ) {
        structHandled = true;
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      return undefined;
    };
    const firstRender = renderDesk(server);
    await openBookList();
    const card = await findBookCard("Книга с главой");
    expect(
      await within(card).findByText(DESK_BOOK_CHAPTERS_LOADING),
    ).toBeInTheDocument();
    structGate.resolve();
    const alert = await within(card).findByRole("alert");
    expect(alert).toHaveTextContent(UNAVAILABLE);
    fireEvent.click(within(alert).getByRole("button", { name: "Повторить" }));
    expect(
      await within(card).findByRole("button", { name: "1. Глава" }),
    ).toBeInTheDocument();
    expect(within(card).queryByRole("alert")).toBeNull();
    firstRender.unmount();

    // Отдельный рендер: 404 структуры даёт «Не найдено.» без кнопки повтора.
    const server404 = new FakeDeskServer([
      { id: BOOK_A, title: "Потерянная книга", isActive: true },
    ]);
    server404.override = (call) =>
      call.method === "GET" && call.url === `/api/books/${BOOK_A}/chapters`
        ? apiError(404, "not_found", NOT_FOUND_MESSAGE)
        : undefined;
    renderDesk(server404);
    await openBookList();
    const lost = await findBookCard("Потерянная книга");
    const lostAlert = await within(lost).findByRole("alert");
    expect(lostAlert).toHaveTextContent(NOT_FOUND_MESSAGE);
    expect(
      within(lostAlert).queryByRole("button", { name: "Повторить" }),
    ).toBeNull();
  });
});

describe("DeskBookList: раскрытие, действия и активация", () => {
  it("долгое нажатие 520 мс без смещения не открывает шторку, короткий тап раскрывает/сворачивает", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 2 }],
        activeChapterIndex: 0,
      },
    ]);
    renderDesk(server);
    await openBookList();
    const card = await findBookCard("Повесть");
    const head = bookHead(card);
    expect(head).toHaveClass("desk-book__head", "long-press-target");
    await within(card).findByRole("button", { name: "1. Начало" });

    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(within(card).queryByRole("button", { name: "1. Начало" })).toBeNull();
    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "true");

    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(head, {
        button: 0,
        isPrimary: true,
        pointerId: 1,
        pointerType: "touch",
        clientX: 20,
        clientY: 20,
      });
      await advanceFakeTimers(DESK_LONG_PRESS_MS - 1);
      expect(screen.queryByRole("dialog")).toBeNull();
      await advanceFakeTimers(1);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
      fireEvent.pointerUp(head, { pointerId: 1, pointerType: "touch" });
    } finally {
      finishFakeTimers();
    }
  });

  it("контекстное меню, Shift+F10, «Меню» и долгий Enter/Space не открывают шторку; короткие клавиши сохраняют основное действие и фокус", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 2 }],
        activeChapterIndex: 0,
      },
    ]);
    renderDesk(server);
    await openBookList();
    const card = await findBookCard("Повесть");
    const head = bookHead(card);
    await within(card).findByRole("button", { name: "1. Начало" });

    head.focus();
    expect(fireEvent.contextMenu(head, { button: 2 })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(head).toHaveFocus();
    expect(fireEvent.keyDown(head, { key: "F10", shiftKey: true })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fireEvent.keyDown(head, { key: "ContextMenu" })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();

    // Короткий Enter сворачивает книгу без шторки действий.
    fireEvent.keyDown(head, { key: "Enter" });
    fireEvent.keyUp(head, { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(head).toHaveAttribute("aria-expanded", "false");
    fireEvent.keyDown(head, { key: " " });
    fireEvent.keyUp(head, { key: " " });
    expect(head).toHaveAttribute("aria-expanded", "true");

    // Долгий Enter не открывает шторку и не меняет раскрытие до отпускания.
    vi.useFakeTimers();
    try {
      fireEvent.keyDown(head, { key: "Enter" });
      await advanceFakeTimers(DESK_LONG_PRESS_MS);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(head).toHaveAttribute("aria-expanded", "true");
      fireEvent.keyUp(head, { key: "Enter" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(head).toHaveAttribute("aria-expanded", "false");
    } finally {
      finishFakeTimers();
    }
  });

  it("ручка главы переставляет только внутри своей книги и не переносит/не удаляет/не отправляет", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Первая книга",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 2 },
          { title: "Конец", wordCount: 3 },
        ],
        activeChapterIndex: 0,
      },
      {
        id: BOOK_B,
        title: "Вторая книга",
        chapters: [{ title: "Чужая глава", wordCount: 1 }],
      },
    ]);
    const { queryClient } = renderDesk(server);
    await openBookList();
    const cardA = await findBookCard("Первая книга");
    const cardB = await findBookCard("Вторая книга");
    fireEvent.click(bookHead(cardB));
    const foreignChapter = await within(cardB).findByRole("button", {
      name: "1. Чужая глава",
    });
    const first = chapterButton(cardA, "Начало");
    const last = chapterButton(cardA, "Конец");
    const firstHandle = screen.getByRole("button", {
      name: chapterReorderHandleLabel("Начало"),
    });
    const firstId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    expect(firstHandle).not.toBe(first);
    // Бросок ручки на главу чужой книги отменяется без переноса и подсветки.
    beginPointerDrag(firstHandle);
    expect(
      document.querySelector('[data-desk-drag-layer] [data-drop="trash"]'),
    ).toBeNull();
    expect(
      document.querySelector('[data-desk-drag-layer] [data-drop="send"]'),
    ).toBeNull();
    mockRect(foreignChapter, { left: 0, top: 200, width: 300, height: 44 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 222 });
    expect(foreignChapter).not.toHaveClass("over");
    expect(foreignChapter).not.toHaveClass("ins-before");
    expect(foreignChapter).not.toHaveClass("ins-after");
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: 222 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(
      server.calls.filter((call) => call.method !== "GET"),
    ).toHaveLength(0);
    expect(
      server.chaptersOf(BOOK_A).map((chapter) => chapter.title),
    ).toEqual(["Начало", "Конец"]);
    expect(
      server.chaptersOf(BOOK_B).map((chapter) => chapter.title),
    ).toEqual(["Чужая глава"]);

    // Ручка показывает индикатор вставки после последней главы своей книги
    // и переставляет порядок существующим POST /move. Ghost — строка главы,
    // а не плитка ручки с точками.
    beginPointerDrag(firstHandle);
    const handleGhost = document.querySelector<HTMLElement>(
      "[data-desk-drag-layer] .drag-ghost",
    );
    expect(handleGhost).toHaveTextContent("Начало");
    expect(handleGhost?.querySelector('[data-icon="drag_indicator"]')).toBeNull();
    mockRect(last, { left: 0, top: 300, width: 300, height: 44 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 340 });
    expect(last).toHaveClass("over", "ins-after");
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: 340 });
    await screen.findByText("Глава опущена ниже");
    expect(last).not.toHaveClass("over");
    expect(last).not.toHaveClass("ins-after");
    expect(
      server.callsTo("POST", `/api/chapters/${firstId}/move`),
    ).toHaveLength(1);
    expect(
      server.chaptersOf(BOOK_A).map((chapter) => chapter.title),
    ).toEqual(["Конец", "Начало"]);
    expect(
      queryClient
        .getQueryData<{ chapters: { id: string }[] }>(
          queryKeys.structure(BOOK_A),
        )
        ?.chapters.map((chapter) => chapter.id),
    ).toEqual(server.chaptersOf(BOOK_A).map((chapter) => chapter.id));
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.callsTo("DELETE", `/api/chapters/${firstId}`)).toHaveLength(0);
    expect(
      server.callsTo(
        "POST",
        `/api/chapters/${firstId}/move-to-book`,
      ),
    ).toHaveLength(0);
  });

  it("drag строки главы за тело не меняет порядок и не показывает ins-before/ins-after, а контекстное меню шторку не открывает", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 2 },
          { title: "Конец", wordCount: 3 },
        ],
        activeChapterIndex: 0,
      },
    ]);
    const { queryClient } = renderDesk(server);
    await openBookList();
    const card = await findBookCard("Повесть");
    const first = chapterButton(card, "Начало");
    const last = chapterButton(card, "Конец");
    const beforeStructure = JSON.stringify(
      queryClient.getQueryData(queryKeys.structure(BOOK_A)),
    );

    expect(fireEvent.contextMenu(first, { button: 2 })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      server.callsTo(
        "POST",
        `/api/chapters/${server.chaptersOf(BOOK_A)[0]?.id ?? ""}/move`,
      ),
    ).toHaveLength(0);

    // Тело главы переносит (книга/листы/чат/корзина), но не переставляет:
    // бросок на строку своей книги не подсвечивает цель и не шлёт move.
    beginPointerDrag(first);
    mockRect(last, { left: 0, top: 320, width: 300, height: 44 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 340 });
    expect(last).not.toHaveClass("over");
    expect(last).not.toHaveClass("ins-before");
    expect(last).not.toHaveClass("ins-after");
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: 340 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      server.calls.filter((call) => call.url.endsWith("/move")),
    ).toHaveLength(0);
    expect(screen.queryByText("Глава опущена ниже")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      JSON.stringify(queryClient.getQueryData(queryKeys.structure(BOOK_A))),
    ).toBe(beforeStructure);
    expect(
      server.chaptersOf(BOOK_A).map((chapter) => chapter.title),
    ).toEqual(["Начало", "Конец"]);
    expect(
      within(card).getByRole("button", { name: "1. Начало" }),
    ).toBeInTheDocument();
    expect(
      within(card).getByRole("button", { name: "2. Конец" }),
    ).toBeInTheDocument();
  });

  it("книга (шапка и облачко) бросается только в корзину и «В чат», а чужие зоны игнорируются", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Первая книга",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 2 },
          { title: "Конец", wordCount: 3 },
        ],
        activeChapterIndex: 0,
      },
      {
        id: BOOK_B,
        title: "Вторая книга",
        chapters: [{ title: "Чужая глава", wordCount: 1 }],
      },
    ]);
    const { queryClient } = renderDesk(server);
    await openBookList();
    const cardA = await findBookCard("Первая книга");
    const cardB = await findBookCard("Вторая книга");
    fireEvent.click(bookHead(cardB));
    const foreignChapter = await within(cardB).findByRole("button", {
      name: "1. Чужая глава",
    });
    const headA = bookHead(cardA);
    const chapterA = chapterButton(cardA, "Начало");
    const cloud = screen.getByRole("button", { name: DESK_CLOUD_ARIA_LABEL });
    const addBook = screen.getByRole("button", { name: DESK_BOOK_ADD_BOOK });
    const tray = document.getElementById("tray")!;
    expect(cloud).toHaveAttribute("data-drag", "book");
    expect(cloud).toHaveAttribute("data-id", BOOK_A);
    expect(cloud).toHaveClass("desk-cloud", "long-press-target");
    expect(headA).toHaveAttribute("data-drag", "book");

    const beforeBooks = JSON.stringify(
      queryClient.getQueryData(queryKeys.books),
    );
    const beforeStructure = JSON.stringify(
      queryClient.getQueryData(queryKeys.structure(BOOK_A)),
    );
    // Цели для книги, кроме корзины и «В чат», не подсвечиваются.
    const foreignTargets: ReadonlyArray<{
      readonly element: HTMLElement;
      readonly rect: { left: number; top: number; width: number; height: number };
      readonly x: number;
      readonly y: number;
    }> = [
      {
        element: bookHead(cardB),
        rect: { left: 0, top: 200, width: 300, height: 52 },
        x: 150,
        y: 220,
      },
      {
        element: foreignChapter,
        rect: { left: 0, top: 300, width: 300, height: 44 },
        x: 150,
        y: 320,
      },
      {
        element: chapterA,
        rect: { left: 0, top: 360, width: 300, height: 44 },
        x: 150,
        y: 380,
      },
      {
        element: cloud,
        rect: { left: 0, top: 20, width: 300, height: 96 },
        x: 150,
        y: 60,
      },
      {
        element: addBook,
        rect: { left: 0, top: 440, width: 300, height: 44 },
        x: 150,
        y: 460,
      },
      {
        element: tray,
        rect: { left: 0, top: 500, width: 300, height: 80 },
        x: 150,
        y: 540,
      },
    ];
    beginPointerDrag(headA);
    for (const target of foreignTargets) {
      mockRect(target.element, target.rect);
      fireEvent.pointerMove(window, {
        pointerId: 1,
        clientX: target.x,
        clientY: target.y,
      });
      expect(target.element).not.toHaveClass("over");
      expect(target.element).not.toHaveClass("ins-before");
      expect(target.element).not.toHaveClass("ins-after");
    }
    fireEvent.pointerUp(window, {
      pointerId: 1,
      clientX: 150,
      clientY: 540,
    });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("group")).toBeNull();
    expect(
      server.calls.filter((call) => call.method !== "GET"),
    ).toHaveLength(0);
    expect(JSON.stringify(queryClient.getQueryData(queryKeys.books))).toBe(
      beforeBooks,
    );
    expect(
      JSON.stringify(queryClient.getQueryData(queryKeys.structure(BOOK_A))),
    ).toBe(beforeStructure);

    // Облачко активной книги — тоже drag-источник книги: бросок в корзину
    // открывает подтверждение удаления, а отмена ничего не удаляет.
    dragToTrash(cloud);
    const confirm = await screen.findByRole("group", {
      name: "Удалить «Первая книга»?",
    });
    fireEvent.click(within(confirm).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("group")).toBeNull();
    expect(server.callsTo("DELETE", `/api/books/${BOOK_A}`)).toHaveLength(0);
    expect(server.books).toHaveLength(2);
  });

  it("короткий Enter/Space по строке главы открывает оверлей главы и активирует только главу активной книги", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 2 }],
        activeChapterIndex: 0,
      },
    ]);
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    const { router } = renderDesk(server);
    await openBookList();
    const card = await findBookCard("Повесть");
    const button = chapterButton(card, "Начало");
    button.focus();
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyUp(button, { key: "Enter" });
    const dialog = await screen.findByRole("dialog", { name: "Начало" });
    expect(
      await within(dialog).findByText(
        "Глава пока пустая. Нажмите «Править текст», чтобы написать.",
      ),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(DESK_PATH);
    expect(server.callsTo("POST", `/api/books/${BOOK_A}/activate`)).toHaveLength(0);
    expect(server.callsTo("POST", `/api/chapters/${chapterId}/activate`)).toHaveLength(1);
    expect(server.callsTo("GET", `/api/chapters/${chapterId}`)).toHaveLength(1);
  });

  it("открытие главы неактивной книги активирует книгу, затем главу, обновляет session/structure/chapter и открывает оверлей главы на /desk", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Первая книга",
        isActive: true,
        chapters: [{ title: "Глава А", wordCount: 1 }],
        activeChapterIndex: 0,
      },
      {
        id: BOOK_B,
        title: "Вторая книга",
        chapters: [{ title: "Глава Б", wordCount: 5 }],
      },
    ]);
    const chapterB = server.chaptersOf(BOOK_B)[0]?.id ?? "";
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(queryKeys.chapter(chapterB), { stale: true });
    const first = renderDesk(server, { queryClient });
    const { router } = first;
    await openBookList();
    const cardB = await findBookCard("Вторая книга");
    fireEvent.click(bookHead(cardB));
    await within(cardB).findByRole("button", { name: "1. Глава Б" });
    const buttonB = chapterButton(cardB, "Глава Б");
    fireEvent.click(buttonB);

    const dialog = await screen.findByRole("dialog", { name: "Глава Б" });
    expect(
      await within(dialog).findByText(
        "Глава пока пустая. Нажмите «Править текст», чтобы написать.",
      ),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(DESK_PATH);

    const bookActivate = server.callsTo("POST", `/api/books/${BOOK_B}/activate`);
    const chapterActivate = server.callsTo(
      "POST",
      `/api/chapters/${chapterB}/activate`,
    );
    expect(bookActivate).toHaveLength(1);
    expect(chapterActivate).toHaveLength(1);
    expect(server.calls.indexOf(bookActivate[0]!)).toBeLessThan(
      server.calls.indexOf(chapterActivate[0]!),
    );
    expect(server.callsTo("GET", `/api/chapters/${chapterB}`)).toHaveLength(1);

    await waitFor(() => {
      const session = queryClient.getQueryData<{
        activeBook: { id: string; title: string } | null;
        activeChapter: { id: string; title: string } | null;
      }>(queryKeys.session);
      expect(session?.activeBook).toEqual({ id: BOOK_B, title: "Вторая книга" });
      expect(session?.activeChapter).toMatchObject({
        id: chapterB,
        title: "Глава Б",
      });
    });
    const structureB = queryClient.getQueryData<{
      book: { isActive: boolean };
      activeChapterId: string | null;
    }>(queryKeys.structure(BOOK_B));
    expect(structureB?.book.isActive).toBe(true);
    expect(structureB?.activeChapterId).toBe(chapterB);
    expect(queryClient.getQueryData(queryKeys.chapter(chapterB))).toMatchObject({
      chapter: { id: chapterB, title: "Глава Б", text: "" },
    });
    first.unmount();

    // Ошибка активации показывает русское сообщение и не уводит со «Стола».
    const serverFail = new FakeDeskServer([
      { id: BOOK_A, title: "Книга", isActive: true, chapters: [{ title: "Глава" }] },
    ]);
    serverFail.override = (call) =>
      call.method === "POST" && call.url.endsWith("/activate")
        ? apiError(503, "tma_unavailable", UNAVAILABLE)
        : undefined;
    const failed = renderDesk(serverFail);
    await openBookList();
    const failedCard = await findBookCard("Книга");
    fireEvent.click(chapterButton(failedCard, "Глава"));
    expect(await screen.findByRole("alert")).toHaveTextContent(UNAVAILABLE);
    expect(failed.router.state.location.pathname).toBe(DESK_PATH);
  });
});

describe("DeskBookList: CRUD книг и глав", () => {
  it("создаёт книгу через форму под Idempotency-Key, делает активной, обновляет облачко/сессию и поддерживает Escape/фокус", async () => {
    const user = userEvent.setup();
    const server = new FakeDeskServer([
      { id: BOOK_A, title: "Старая книга", isActive: true, chapters: [{ title: "Глава" }] },
    ]);
    const { queryClient } = renderDesk(server);
    const list = await openBookList();
    await findBookCard("Старая книга");
    const addBook = within(list).getByRole("button", { name: DESK_BOOK_ADD_BOOK });
    addBook.focus();
    fireEvent.click(addBook);
    let dialog = await screen.findByRole("dialog", { name: "Новая книга" });
    expect(dialog).toHaveClass("desk-overlay__panel");
    expect(dialog).not.toHaveClass("sheet__panel");
    expect(dialog).not.toHaveClass("theme-menu");
    expect(dialog.parentElement).toHaveClass("desk-overlay");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const formHeading = document.getElementById(
      dialog.getAttribute("aria-labelledby") ?? "",
    );
    expect(formHeading).toHaveTextContent("Новая книга");
    expect(formHeading).toHaveClass("desk-overlay__title");
    expect(dialog.querySelector(".desk-overlay__header")).not.toBeNull();
    expect(dialog.querySelector(".desk-overlay__content")).not.toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Закрыть" }),
    ).toHaveClass("desk-overlay__close");
    expect(document.querySelector(".sheet__panel")).toBeNull();
    expect(document.querySelector(".theme-menu")).toBeNull();
    const input = within(dialog).getByLabelText("Название книги");
    expect(input).toHaveClass("desk-field__control", "desk-booklist__input");
    expect(input).not.toHaveClass("theme-paper-input");
    expect(input).toHaveFocus();
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(addBook).toHaveFocus();

    fireEvent.click(addBook);
    const backdropDialog = await screen.findByRole("dialog", {
      name: "Новая книга",
    });
    fireEvent.click(
      backdropDialog.parentElement?.querySelector(
        ".desk-overlay__backdrop",
      ) as Element,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(addBook).toHaveFocus();

    fireEvent.click(addBook);
    dialog = await screen.findByRole("dialog", { name: "Новая книга" });
    const field = within(dialog).getByLabelText("Название книги");
    await user.type(field, "Новая повесть");
    const gate = deferred<void>();
    server.before = async (call) => {
      if (call.method === "POST" && call.url === "/api/books") {
        await gate.promise;
      }
    };
    const form = within(dialog).getByRole("button", { name: "Создать" }).closest("form");
    if (!form) {
      throw new Error("Форма создания книги не найдена.");
    }
    fireEvent.submit(form);
    fireEvent.submit(form);
    const submit = within(dialog).getByRole("button", { name: "Создать" });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByLabelText("Название книги")).toBeDisabled();
    await waitFor(() => {
      expect(server.callsTo("POST", "/api/books")).toHaveLength(1);
    });
    gate.resolve();

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const newCard = await findBookCard("Новая повесть");
    expect(server.callsTo("POST", "/api/books")).toHaveLength(1);
    const [post] = server.callsTo("POST", "/api/books");
    expect(post?.body).toEqual({ title: "Новая повесть" });
    expect(post?.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    expect(within(newCard).getByText(DESK_BOOK_EMPTY_META)).toBeInTheDocument();
    expect(bookHead(newCard)).toHaveAttribute("aria-expanded", "true");
    const createdId =
      queryClient.getQueryData<{ activeBookId: string | null }>(queryKeys.books)
        ?.activeBookId ?? "";
    expect(
      server.callsTo("GET", `/api/books/${createdId}/chapters`),
    ).toHaveLength(0);
    await waitFor(() => {
      expect(document.querySelector(".desk-cloud__title")).toHaveTextContent("Новая повесть");
      expect(document.querySelector(".desk-cloud__meta")).toHaveTextContent(
        "0 глав · 0 слов",
      );
    });
    await waitFor(() => {
      expect(
        queryClient.getQueryData<{ activeBook: { title: string } | null }>(
          queryKeys.session,
        )?.activeBook?.title,
      ).toBe("Новая повесть");
    });
  });

  it("создаёт первую книгу из пустого облачка и показывает стопку и список", async () => {
    const user = userEvent.setup();
    const server = new FakeDeskServer();
    renderDesk(server);
    const cloud = await screen.findByRole("button", { name: DESK_CLOUD_CREATE_ARIA_LABEL });
    fireEvent.click(cloud);
    const dialog = await screen.findByRole("dialog", { name: "Новая книга" });
    const input = within(dialog).getByLabelText("Название книги");
    await user.type(input, "Первая книга");
    await user.click(within(dialog).getByRole("button", { name: "Создать" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const stack = await screen.findByRole("button", { name: DESK_CLOUD_ARIA_LABEL });
    expect(stack).not.toHaveClass("desk-cloud--empty");
    expect(stack).toHaveAttribute("aria-expanded", "true");
    expect(document.querySelector(".desk-cloud__title")).toHaveTextContent("Первая книга");
    expect(document.querySelector(".desk-cloud__meta")).toHaveTextContent("0 глав · 0 слов");
    expect(listElement()).not.toHaveAttribute("hidden");
    const card = await findBookCard("Первая книга");
    expect(within(card).getByText(DESK_BOOK_EMPTY_META)).toBeInTheDocument();
  });

  it("ошибки создания книги 400/503/сеть сохраняют ввод и повторяют с тем же Idempotency-Key, смена названия — новый ключ", async () => {
    const user = userEvent.setup();
    const server = new FakeDeskServer();
    renderDesk(server);
    fireEvent.click(
      await screen.findByRole("button", { name: DESK_CLOUD_CREATE_ARIA_LABEL }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Новая книга" });
    const input = within(dialog).getByLabelText("Название книги");
    const submit = within(dialog).getByRole("button", { name: "Создать" });

    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(BOOK_REQUIRED);
    expect(input).toHaveValue("");
    await user.type(input, "   ");
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(BOOK_REQUIRED);
    expect(input).toHaveValue("   ");
    const longTitle = "я".repeat(201);
    fireEvent.change(input, { target: { value: longTitle } });
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(BOOK_TOO_LONG);
    expect(input).toHaveValue(longTitle);
    expect(server.callsTo("POST", "/api/books")).toHaveLength(3);

    fireEvent.change(input, { target: { value: "Книга" } });
    let mode: "503" | "network" | "ok" = "503";
    server.override = (call) => {
      if (call.method !== "POST" || call.url !== "/api/books") {
        return undefined;
      }
      if (mode === "503") {
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      if (mode === "network") {
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(UNAVAILABLE);
    expect(input).toHaveValue("Книга");
    mode = "network";
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Нет соединения с сервером. Проверьте сеть.",
    );
    expect(input).toHaveValue("Книга");
    expect(submit).toBeEnabled();
    mode = "ok";
    await user.click(submit);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await findBookCard("Книга");
    const calls = server.callsTo("POST", "/api/books");
    expect(calls).toHaveLength(6);
    const keys = calls.map((call) => call.headers.get(IDEMPOTENCY_HEADER));
    expect(keys[3]).toMatch(UUID_PATTERN);
    expect(new Set(keys.slice(3))).toHaveProperty("size", 1);
    expect(new Set(keys).size).toBe(4);
  });

  it("добавляет главу в открытую книгу с валидацией, Idempotency-Key, структурой, метой и сессией", async () => {
    const user = userEvent.setup();
    const server = new FakeDeskServer([
      { id: BOOK_A, title: "Повесть", isActive: true },
    ]);
    const { queryClient } = renderDesk(server);
    await openBookList();
    const card = await findBookCard("Повесть");
    await user.click(
      within(card).getByRole("button", { name: DESK_BOOK_ADD_CHAPTER }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Добавить главу" });
    expect(dialog).toHaveClass("desk-overlay__panel");
    expect(dialog).not.toHaveClass("sheet__panel");
    expect(dialog).not.toHaveClass("theme-menu");
    expect(dialog.parentElement).toHaveClass("desk-overlay");
    expect(dialog.querySelector(".desk-overlay__title")).toHaveTextContent(
      "Добавить главу",
    );
    expect(document.querySelector(".sheet__panel")).toBeNull();
    const input = within(dialog).getByLabelText("Название главы");
    expect(input).toHaveClass("desk-field__control", "desk-booklist__input");
    expect(input).not.toHaveClass("theme-paper-input");
    expect(input).toHaveFocus();
    const submit = within(dialog).getByRole("button", { name: "Добавить главу" });

    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(CHAPTER_REQUIRED);
    const longTitle = "я".repeat(201);
    fireEvent.change(input, { target: { value: longTitle } });
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(CHAPTER_TOO_LONG);
    expect(input).toHaveValue(longTitle);
    let mode: "single" | "503" | "ok" = "single";
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.url === `/api/books/${BOOK_A}/chapters`
      ) {
        if (mode === "single") {
          mode = "ok";
          return apiError(400, "validation_error", CHAPTER_SINGLE_LINE);
        }
        if (mode === "503") {
          mode = "ok";
          return apiError(503, "tma_unavailable", UNAVAILABLE);
        }
      }
      return undefined;
    };
    fireEvent.change(input, { target: { value: "Две строки" } });
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      CHAPTER_SINGLE_LINE,
    );
    expect(input).toHaveValue("Две строки");

    fireEvent.change(input, { target: { value: "Глава первая" } });
    mode = "503";
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(UNAVAILABLE);
    expect(input).toHaveValue("Глава первая");
    await user.click(submit);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const created = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    expect(
      await within(card).findByRole("button", { name: "1. Глава первая" }),
    ).toBeInTheDocument();
    expect(within(card).getByText("1 глава · 0 слов")).toBeInTheDocument();
    const calls = server.callsTo("POST", `/api/books/${BOOK_A}/chapters`);
    const validCalls = calls.slice(3);
    expect(validCalls).toHaveLength(2);
    expect(validCalls[0]?.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    expect(
      validCalls[0]?.headers.get(IDEMPOTENCY_HEADER),
    ).toBe(validCalls[1]?.headers.get(IDEMPOTENCY_HEADER));
    await waitFor(() => {
      const structure = queryClient.getQueryData<{ activeChapterId: string | null }>(
        queryKeys.structure(BOOK_A),
      );
      expect(structure?.activeChapterId).toBe(created);
      const session = queryClient.getQueryData<{
        activeChapter: { id: string; title: string } | null;
      }>(queryKeys.session);
      expect(session?.activeChapter).toMatchObject({
        id: created,
        title: "Глава первая",
      });
    });
  });

  it("контекстное меню не открывает переименование и не меняет названия книги и главы", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Старая книга",
        isActive: true,
        chapters: [{ title: "Старая глава", wordCount: 1 }],
        activeChapterIndex: 0,
      },
    ]);
    renderDesk(server);
    await openBookList();
    const card = await findBookCard("Старая книга");
    const chapter = chapterButton(card, "Старая глава");

    expect(fireEvent.contextMenu(bookHead(card), { button: 2 })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Название и действия")).toBeNull();
    expect(fireEvent.contextMenu(chapter, { button: 2 })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await findBookCard("Старая книга")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "1. Старая глава" })).toBeInTheDocument();
    expect(server.callsTo("PATCH", new RegExp("^/api/books/"))).toHaveLength(0);
    expect(server.callsTo("PATCH", new RegExp("^/api/chapters/"))).toHaveLength(0);
  });

  it("удаляет книгу drag-броском в корзину только после подтверждения, держит ошибку 503 для повтора и очищает кэши/облачко после последней", async () => {
    const user = userEvent.setup();
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Последняя книга",
        isActive: true,
        chapters: [{ title: "Глава", wordCount: 1 }],
        activeChapterIndex: 0,
      },
    ]);
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    const { queryClient } = renderDesk(server);
    await openBookList();
    const card = await findBookCard("Последняя книга");
    await within(card).findByRole("button", { name: "1. Глава" });
    await waitFor(() => {
      expect(queryClient.getQueryData(queryKeys.structure(BOOK_A))).toBeDefined();
    });

    dragToTrash(bookHead(card));
    let confirm = await screen.findByRole("group", {
      name: "Удалить «Последняя книга»?",
    });
    expect(within(confirm).getByText("Удалить «Последняя книга»?")).toBeInTheDocument();
    expect(within(confirm).getByRole("button", { name: "Удалить" })).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("group", { name: "Удалить «Последняя книга»?" })).toBeNull();
    expect(server.callsTo("DELETE", `/api/books/${BOOK_A}`)).toHaveLength(0);
    expect(bookHead(card)).toHaveFocus();

    dragToTrash(bookHead(card));
    confirm = await screen.findByRole("group", {
      name: "Удалить «Последняя книга»?",
    });
    let fail = true;
    const gate = deferred<void>();
    server.override = async (call) => {
      if (call.method === "DELETE" && call.url === `/api/books/${BOOK_A}` && fail) {
        await gate.promise;
        fail = false;
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      return undefined;
    };
    const yes = within(confirm).getByRole("button", { name: "Удалить" });
    fireEvent.click(yes);
    fireEvent.click(yes);
    expect(yes).toBeDisabled();
    await waitFor(() => {
      expect(server.callsTo("DELETE", `/api/books/${BOOK_A}`)).toHaveLength(1);
    });
    gate.resolve();
    expect(await screen.findByRole("alert")).toHaveTextContent(UNAVAILABLE);
    expect(listElement().textContent).toContain("Последняя книга");
    await waitFor(() => {
      expect(
        within(screen.getByRole("group", { name: "Удалить «Последняя книга»?" })).getByRole("button", { name: "Удалить" }),
      ).toBeEnabled();
    });
    await user.click(
      within(screen.getByRole("group", { name: "Удалить «Последняя книга»?" })).getByRole("button", { name: "Удалить" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("group", { name: "Удалить «Последняя книга»?" })).toBeNull();
    });
    const deletes = server.callsTo("DELETE", `/api/books/${BOOK_A}`);
    expect(deletes).toHaveLength(2);
    expect(deletes[1]?.headers.get(IDEMPOTENCY_HEADER)).toBeNull();

    const emptyCloud = await screen.findByRole("button", {
      name: DESK_CLOUD_CREATE_ARIA_LABEL,
    });
    expect(emptyCloud).toHaveClass("desk-cloud--empty");
    expect(within(emptyCloud).getByText(DESK_CLOUD_EMPTY_TITLE)).toBeInTheDocument();
    expect(listElement()).toHaveAttribute("hidden");
    await waitFor(() => {
      expect(queryClient.getQueryData(queryKeys.structure(BOOK_A))).toBeUndefined();
      expect(queryClient.getQueryData(queryKeys.chapter(chapterId))).toBeUndefined();
      expect(
        queryClient.getQueryData<{ books: unknown[] }>(queryKeys.books)?.books,
      ).toHaveLength(0);
      expect(
        queryClient.getQueryData<{ activeBook: unknown }>(queryKeys.session)
          ?.activeBook,
      ).toBeNull();
    });
    expect(server.callsTo("GET", "/api/dictation/texts").length).toBeGreaterThan(0);
  });

  it("404 при удалении книги показывает «Не найдено.» без повтора и обновляет список", async () => {
    const user = userEvent.setup();
    const server = new FakeDeskServer([
      { id: BOOK_A, title: "Уже удалена", isActive: true },
    ]);
    server.override = (call) => {
      if (call.method === "DELETE" && call.url === `/api/books/${BOOK_A}`) {
        server.removeBookSilently(BOOK_A);
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      return undefined;
    };
    renderDesk(server);
    await openBookList();
    const card = await findBookCard("Уже удалена");
    dragToTrash(bookHead(card));
    const confirm = await screen.findByRole("group", {
      name: "Удалить «Уже удалена»?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(NOT_FOUND_MESSAGE);
    expect(screen.queryByRole("group", { name: "Удалить «Уже удалена»?" })).toBeNull();
    expect(
      await screen.findByRole("button", { name: DESK_CLOUD_CREATE_ARIA_LABEL }),
    ).toBeInTheDocument();
  });

  it("удаляет главу по подтверждению drag-броском в корзину, обновляет структуру/активную главу и пустую книгу", async () => {
    const user = userEvent.setup();
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 2 },
          { title: "Конец", wordCount: 3 },
        ],
        activeChapterIndex: 0,
      },
    ]);
    const { queryClient } = renderDesk(server);
    await openBookList();
    const card = await findBookCard("Повесть");
    const firstId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    await within(card).findByRole("button", { name: "1. Начало" });

    const chapter = chapterButton(card, "Начало");
    dragToTrash(chapter);
    const confirm = await screen.findByRole("group", {
      name: "Удалить «Начало»?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(screen.queryByRole("group", { name: "Удалить «Начало»?" })).toBeNull();
    });
    await waitFor(() => {
      expect(within(card).getByRole("button", { name: "1. Конец" })).toBeInTheDocument();
      expect(within(card).queryByRole("button", { name: "1. Начало" })).toBeNull();
      expect(within(card).getByText("1 глава · 3 слова")).toBeInTheDocument();
    });
    expect(
      server.callsTo("DELETE", `/api/chapters/${firstId}`),
    ).toHaveLength(1);
    await waitFor(() => {
      const session = queryClient.getQueryData<{
        activeChapter: { id: string } | null;
      }>(queryKeys.session);
      expect(session?.activeChapter).toBeNull();
    });
    expect(queryClient.getQueryData(queryKeys.chapter(firstId))).toBeUndefined();

    // Удаление последней главы даёт «пока без глав» и кнопку «＋ Новая глава».
    const lastChapter = chapterButton(card, "Конец");
    dragToTrash(lastChapter);
    const lastConfirm = await screen.findByRole("group", {
      name: "Удалить «Конец»?",
    });
    await user.click(
      within(lastConfirm).getByRole("button", { name: "Удалить" }),
    );
    await waitFor(() => {
      expect(within(card).getByText(DESK_BOOK_EMPTY_META)).toBeInTheDocument();
    });
    expect(
      within(card).getByRole("button", { name: DESK_BOOK_ADD_CHAPTER }),
    ).toBeInTheDocument();
    expect(document.querySelector(".desk-cloud__meta")).toHaveTextContent(
      "0 глав · 0 слов",
    );
  });
});

describe("DeskBookList: мобильные контракты, приватность и innerHTML", () => {
  it("переносит длинные названия книг и глав и закрепляет CSS без горизонтальной прокрутки на 320–430 px", async () => {
    const longBook = "Книга ".repeat(35).trim();
    const longChapter = "Очень длинное название главы ".repeat(7).trim();
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: longBook,
        isActive: true,
        chapters: [{ title: longChapter, wordCount: 5 }],
      },
    ]);
    renderDesk(server);
    await openBookList();
    const card = await findBookCard(longBook);
    const titleEl = card.querySelector(".desk-book__title");
    expect(titleEl).toHaveTextContent(longBook);
    expect(await within(card).findByText(longChapter, { selector: ".desk-book__chapter-title" })).toBeInTheDocument();
    const button = chapterButton(card, longChapter);
    expect(button).toHaveClass("desk-book__chapter");

    const css = readFileSync(
      join(import.meta.dirname, "../styles/components.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const body = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(css);
      if (!match?.[1]) {
        throw new Error(`Нет правила ${selector}`);
      }
      return match[1];
    };
    expect(body(".desk-booklist")).toMatch(/overflow-x:\s*hidden/u);
    expect(body(".desk-booklist__head")).toMatch(/position:\s*sticky/u);
    expect(body(".desk-booklist__head")).toMatch(/top:\s*0/u);
    expect(body(".desk-booklist__books")).toMatch(/min-width:\s*0/u);
    for (const selector of [
      ".desk-book",
      ".desk-book__head",
      ".desk-book__info",
      ".desk-book__title",
      ".desk-book__meta",
      ".desk-book__chapters",
      ".desk-book__chapter",
      ".desk-book__chapter-name",
      ".desk-book__chapter-title",
    ]) {
      expect(body(selector), `${selector}: min-width`).toMatch(/min-width:\s*0/u);
    }
    for (const selector of [
      ".desk-book__title",
      ".desk-book__meta",
      ".desk-booklist__add",
    ]) {
      expect(body(selector), `${selector}: overflow-wrap`).toMatch(
        /overflow-wrap:\s*anywhere/u,
      );
    }
    for (const selector of [
      ".desk-book__chapter-name",
      ".desk-book__chapter-title",
    ]) {
      const rule = body(selector);
      expect(rule, `${selector}: перенос по словам`).toMatch(
        /overflow-wrap:\s*break-word/u,
      );
      expect(rule, `${selector}: без anywhere`).not.toMatch(
        /overflow-wrap:\s*anywhere/u,
      );
      expect(rule, `${selector}: без break-all`).not.toMatch(
        /word-break:\s*break-all/u,
      );
      expect(rule, `${selector}: без обрезки`).not.toMatch(
        /text-overflow|-webkit-line-clamp|overflow:\s*hidden|white-space:\s*nowrap/u,
      );
    }
    expect(body(".desk-book__head")).toMatch(/min-height:\s*var\(--tap-row\)/u);
    expect(body(".desk-book__chapter")).toMatch(/min-height:\s*var\(--tap-row\)/u);
    expect(body(".desk-book__grip-button")).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(body(".desk-book__grip-button")).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(body(".desk-book__grip-button:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(body(".desk-booklist__chapter-row")).toMatch(/display:\s*flex/u);
    expect(body(".desk-booklist__chapter-row")).toMatch(/min-width:\s*0/u);
    expect(body(".desk-booklist__form-actions")).toMatch(/flex-wrap:\s*wrap/u);
    expect(css).not.toMatch(/\.desk-book[^,{]*\{[^}]*white-space:\s*nowrap/su);
    for (const selector of [
      ".desk-booklist__form",
      ".desk-booklist__form-actions",
      ".desk-booklist__input",
      ".desk-booklist__error",
    ]) {
      expect(body(selector), `${selector}: min-width`).toMatch(
        /min-width:\s*0/u,
      );
      expect(body(selector), `${selector}: paper`).not.toMatch(
        /--paper|--menu-bg|#[0-9a-f]{3,8}\b/iu,
      );
    }
  });

  it("на узкой ширине название «Глава 2 — проверка» переносится по словам, счётчик и шеврон видны", async () => {
    const title = "Глава 2 — проверка";
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Моя первая книга",
        isActive: true,
        chapters: [{ title, wordCount: 5 }],
      },
    ]);
    renderDesk(server);
    await openBookList();
    const card = await findBookCard("Моя первая книга");
    const chapter = await within(card).findByRole("button", {
      name: `1. ${title}`,
    });
    expect(chapter).toHaveClass("desk-book__chapter", "long-press-target");
    const name = chapter.querySelector(".desk-book__chapter-name");
    const titleNode = chapter.querySelector(".desk-book__chapter-title");
    expect(name).toHaveTextContent(`1. ${title}`);
    expect(titleNode).toHaveTextContent(title);
    expect(titleNode?.getAttribute("style") ?? "").not.toMatch(
      /display:\s*none|visibility:\s*hidden|text-overflow|-webkit-line-clamp|overflow:\s*hidden/u,
    );
    const words = chapter.querySelector(".desk-book__chapter-words");
    expect(words).toHaveTextContent("5 слов");
    expect(words).not.toHaveAttribute("hidden");
    const chev = chapter.querySelector(".desk-book__chapter-chev");
    expect(chev).toHaveTextContent("›");
    expect(chev).toHaveAttribute("aria-hidden", "true");
    expect(chev).not.toHaveAttribute("hidden");

    const css = readFileSync(
      join(import.meta.dirname, "../styles/components.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    expect(css).not.toMatch(
      /\.desk-book__chapter-(?:name|title)[^{]*\{[^}]*(?:overflow-wrap:\s*anywhere|word-break:\s*break-all|text-overflow|-webkit-line-clamp|overflow:\s*hidden|white-space:\s*nowrap)/u,
    );
    expect(css).not.toMatch(
      /\.desk-book__chapter-(?:words|chev)[^{]*\{[^}]*(?:display:\s*none|visibility:\s*hidden)/u,
    );
    const narrowStart = css.indexOf("@media (max-width: 380px)");
    expect(narrowStart).toBeGreaterThan(-1);
    const narrowOpen = css.indexOf("{", narrowStart);
    let depth = 0;
    let narrowEnd = -1;
    for (let index = narrowOpen; index < css.length; index += 1) {
      const char = css[index];
      if (char === "{") {
        depth += 1;
      } else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          narrowEnd = index;
          break;
        }
      }
    }
    expect(narrowEnd).toBeGreaterThan(narrowOpen);
    const narrow = css.slice(narrowOpen + 1, narrowEnd);
    expect(narrow).toMatch(
      /\.desk-book__chapter-name,\s*\.desk-book__chapter-title\s*\{[^}]*overflow-wrap:\s*break-word/u,
    );
    expect(narrow).not.toMatch(
      /overflow-wrap:\s*anywhere|word-break:\s*break-all|display:\s*none|visibility:\s*hidden/u,
    );
  });

  it("не использует innerHTML/dangerouslySetInnerHTML и не выводит initData/ownerId/секреты в DOM и консоль", async () => {
    for (const file of ["BookCloud.tsx", "BookList.tsx", "InlineRename.tsx", "DeskBooks.tsx", "DeskSheet.tsx", "bookCache.ts"]) {
      const source = readFileSync(join(import.meta.dirname, file), "utf8");
      expect(source, file).not.toMatch(
        /innerHTML|dangerouslySetInnerHTML|outerHTML/u,
      );
    }
    const deskBooksSource = readFileSync(
      join(import.meta.dirname, "DeskBooks.tsx"),
      "utf8",
    );
    expect(deskBooksSource, "DeskBooks.tsx: legacy BottomSheet").not.toMatch(
      /from\s+["'][^"']*BottomSheet["']/u,
    );
    expect(deskBooksSource, "DeskBooks.tsx: legacy-классы").not.toMatch(
      /sheet__panel|theme-menu|theme-paper-input/u,
    );
    expect(deskBooksSource, "DeskBooks.tsx: стили «Стола»").toContain(
      "DeskSheet",
    );
    const consoleSpies = (["log", "warn", "info", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Книга",
        isActive: true,
        chapters: [{ title: "Глава", wordCount: 1 }],
      },
    ]);
    renderDesk(server);
    await openBookList();
    const card = await findBookCard("Книга");
    fireEvent.contextMenu(bookHead(card), { button: 2 });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.contextMenu(chapterButton(card, "Глава"), { button: 2 });
    expect(screen.queryByRole("dialog")).toBeNull();
    dragToTrash(chapterButton(card, "Глава"));
    await screen.findByRole("group", { name: "Удалить «Глава»?" });
    const html = document.documentElement.outerHTML;
    expect(html).not.toContain(TEST_INIT_DATA);
    expect(html).not.toContain(OWNER_SECRET);
    expect(html).not.toContain(SCOPED_SECRET);
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        expect(call.map(String).join(" ")).not.toMatch(
          new RegExp(`${TEST_INIT_DATA}|${OWNER_SECRET}|${SCOPED_SECRET}`, "u"),
        );
      }
    }
  });
});

describe("DeskBookList: карандаш и инлайн-переименование", () => {
  it("показывает карандаши книги и главы вне кнопок-триггеров, а в шапке открытой главы карандаша нет", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Моя первая книга",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 1 },
          { title: "Поединок", wordCount: 2 },
        ],
        activeChapterIndex: 0,
      },
    ]);
    renderDesk(server);

    const cloud = await screen.findByRole("button", {
      name: DESK_CLOUD_ARIA_LABEL,
    });
    const bookPencil = await screen.findByRole("button", {
      name: bookRenameLabel("Моя первая книга"),
    });
    expect(bookPencil).toHaveAttribute("type", "button");
    expect(bookPencil.querySelector('svg[data-icon="edit"]')).not.toBeNull();
    expect(bookPencil.closest("button")).toBe(bookPencil);
    expect(cloud.contains(bookPencil)).toBe(false);
    expect(bookPencil.parentElement?.contains(cloud)).toBe(true);
    expect(document.querySelector("button button")).toBeNull();

    await openBookList();
    const card = await findBookCard("Моя первая книга");
    const chapter = await within(card).findByRole("button", {
      name: "1. Начало",
    });
    const chapterPencil = screen.getByRole("button", {
      name: chapterRenameLabel("Начало"),
    });
    expect(chapterPencil).toHaveAttribute("type", "button");
    expect(chapterPencil.querySelector('svg[data-icon="edit"]')).not.toBeNull();
    expect(chapterPencil.closest("button")).toBe(chapterPencil);
    expect(chapter.contains(chapterPencil)).toBe(false);
    expect(card.querySelector("button button")).toBeNull();
    expect(
      within(card).queryByRole("button", {
        name: bookRenameLabel("Моя первая книга"),
      }),
    ).toBeNull();

    fireEvent.click(chapter);
    const dialog = await screen.findByRole("dialog", { name: "Начало" });
    const header = dialog.querySelector<HTMLElement>(".desk-overlay__header");
    expect(header).not.toBeNull();
    expect(
      within(header!).queryByRole("button", { name: /Переименовать/u }),
    ).toBeNull();
    expect(header!.querySelector('[data-icon="edit"]')).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: /Переименовать/u }),
    ).toBeNull();
  });

  it("переименовывает книгу из облака по blur: trim, PATCH, кэши books/structure/chapter/session и фокус; неизменённое не отправляется", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Моя первая книга",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 1 }],
        activeChapterIndex: 0,
      },
    ]);
    const { queryClient } = renderDesk(server);
    await screen.findByRole("button", {
      name: bookRenameLabel("Моя первая книга"),
    });
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    expect(chapterId).not.toBe("");
    queryClient.setQueryData(queryKeys.chapter(chapterId), {
      book: {
        id: BOOK_A,
        title: "Моя первая книга",
        isActive: true,
        createdAt: "2026-02-14T10:00:00.000Z",
      },
      chapter: {
        id: chapterId,
        title: "Начало",
        position: 0,
        text: "",
        wordCount: 1,
        updatedAt: "2026-02-14T10:00:00.000Z",
      },
      activeChapterId: chapterId,
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(queryKeys.session)).toBeDefined();
    });

    fireEvent.click(
      screen.getByRole("button", { name: bookRenameLabel("Моя первая книга") }),
    );
    const input = screen.getByRole("textbox", {
      name: BOOK_RENAME_INPUT_LABEL,
    });
    expect(input).toHaveValue("Моя первая книга");
    expect(input).toHaveFocus();
    expect(input).toHaveProperty("selectionStart", 0);
    expect(input).toHaveProperty("selectionEnd", "Моя первая книга".length);
    expect(screen.queryByRole("button", { name: "Сохранить" })).toBeNull();

    fireEvent.change(input, { target: { value: "  Новая книга  " } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(document.querySelector(".desk-cloud__title")).toHaveTextContent(
        "Новая книга",
      );
    });
    const calls = server.callsTo("PATCH", `/api/books/${BOOK_A}`);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({ title: "Новая книга" });
    await waitFor(() => {
      const books = queryClient.getQueryData<{
        readonly books: readonly { readonly id: string; readonly title: string }[];
      }>(queryKeys.books);
      expect(books?.books.find((entry) => entry.id === BOOK_A)?.title).toBe(
        "Новая книга",
      );
      expect(queryKeys.structure(BOOK_A)).toEqual(["structure", BOOK_A]);
      const structure = queryClient.getQueryData<{
        readonly book: { readonly title: string };
      }>(queryKeys.structure(BOOK_A));
      expect(structure?.book.title).toBe("Новая книга");
      const session = queryClient.getQueryData<{
        readonly activeBook: { readonly id: string; readonly title: string } | null;
      }>(queryKeys.session);
      expect(session?.activeBook?.title).toBe("Новая книга");
      const chapterCache = queryClient.getQueryData<{
        readonly book: { readonly title: string };
      }>(queryKeys.chapter(chapterId));
      expect(chapterCache?.book.title).toBe("Новая книга");
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: DESK_CLOUD_ARIA_LABEL }),
      ).toHaveFocus();
    });
    expect(
      screen.queryByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL }),
    ).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(TEST_INIT_DATA);
    expect(document.documentElement.outerHTML).not.toContain(OWNER_SECRET);

    // Неизменённое название: поле закрывается без запроса.
    fireEvent.click(
      screen.getByRole("button", { name: bookRenameLabel("Новая книга") }),
    );
    const again = screen.getByRole("textbox", {
      name: BOOK_RENAME_INPUT_LABEL,
    });
    expect(again).toHaveValue("Новая книга");
    fireEvent.blur(again);
    await waitFor(() => {
      expect(
        screen.queryByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL }),
      ).toBeNull();
    });
    expect(server.callsTo("PATCH", `/api/books/${BOOK_A}`)).toHaveLength(1);
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: DESK_CLOUD_ARIA_LABEL }),
      ).toHaveFocus();
    });
  });

  it("пустое и пробельное имя книги и главы не сохраняется, Escape отменяет без запроса и возвращает название и фокус", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Моя первая книга",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 1 }],
        activeChapterIndex: 0,
      },
    ]);
    renderDesk(server);
    await screen.findByRole("button", {
      name: bookRenameLabel("Моя первая книга"),
    });

    fireEvent.click(
      screen.getByRole("button", { name: bookRenameLabel("Моя первая книга") }),
    );
    const bookInput = screen.getByRole("textbox", {
      name: BOOK_RENAME_INPUT_LABEL,
    });
    fireEvent.change(bookInput, { target: { value: "   " } });
    fireEvent.blur(bookInput);
    expect(await screen.findByRole("alert")).toHaveTextContent(BOOK_REQUIRED);
    expect(bookInput).toHaveValue("   ");
    expect(server.callsTo("PATCH", `/api/books/${BOOK_A}`)).toHaveLength(0);
    fireEvent.keyDown(bookInput, { key: "Escape" });
    expect(
      screen.queryByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL }),
    ).toBeNull();
    expect(
      document.querySelector(".desk-cloud__title"),
    ).toHaveTextContent("Моя первая книга");
    expect(
      screen.getByRole("button", { name: DESK_CLOUD_ARIA_LABEL }),
    ).toHaveFocus();

    await openBookList();
    const card = await findBookCard("Моя первая книга");
    await within(card).findByRole("button", { name: "1. Начало" });
    fireEvent.click(
      screen.getByRole("button", { name: chapterRenameLabel("Начало") }),
    );
    const chapterInput = screen.getByRole("textbox", {
      name: CHAPTER_RENAME_INPUT_LABEL,
    });
    fireEvent.change(chapterInput, { target: { value: "   " } });
    fireEvent.keyDown(chapterInput, { key: "Enter" });
    expect(await screen.findByRole("alert")).toHaveTextContent(CHAPTER_REQUIRED);
    expect(chapterInput).toHaveValue("   ");
    expect(server.callsTo("PATCH", /\/api\/chapters\//)).toHaveLength(0);
    fireEvent.keyDown(chapterInput, { key: "Escape" });
    expect(
      screen.queryByRole("textbox", { name: CHAPTER_RENAME_INPUT_LABEL }),
    ).toBeNull();
    const chapter = screen.getByRole("button", { name: "1. Начало" });
    expect(chapter).toHaveFocus();
    expect(
      chapter.querySelector(".desk-book__chapter-title"),
    ).toHaveTextContent("Начало");

    // Неизменённое название главы — без запроса.
    fireEvent.click(
      screen.getByRole("button", { name: chapterRenameLabel("Начало") }),
    );
    const unchanged = screen.getByRole("textbox", {
      name: CHAPTER_RENAME_INPUT_LABEL,
    });
    fireEvent.blur(unchanged);
    await waitFor(() => {
      expect(
        screen.queryByRole("textbox", { name: CHAPTER_RENAME_INPUT_LABEL }),
      ).toBeNull();
    });
    expect(server.callsTo("PATCH", /\/api\/chapters\//)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "1. Начало" })).toHaveFocus();
  });

  it("переименовывает главу по Enter и compositionend: PATCH, кэши structure/chapter/session и фокус", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Моя первая книга",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 1 }],
        activeChapterIndex: 0,
      },
    ]);
    const { queryClient } = renderDesk(server);
    await openBookList();
    const card = await findBookCard("Моя первая книга");
    await within(card).findByRole("button", { name: "1. Начало" });
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    expect(chapterId).not.toBe("");
    queryClient.setQueryData(queryKeys.chapter(chapterId), {
      book: {
        id: BOOK_A,
        title: "Моя первая книга",
        isActive: true,
        createdAt: "2026-02-14T10:00:00.000Z",
      },
      chapter: {
        id: chapterId,
        title: "Начало",
        position: 0,
        text: "",
        wordCount: 1,
        updatedAt: "2026-02-14T10:00:00.000Z",
      },
      activeChapterId: chapterId,
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(queryKeys.session)).toBeDefined();
    });

    fireEvent.click(
      screen.getByRole("button", { name: chapterRenameLabel("Начало") }),
    );
    const input = screen.getByRole("textbox", {
      name: CHAPTER_RENAME_INPUT_LABEL,
    });
    expect(input).toHaveValue("Начало");
    expect(input).toHaveFocus();
    expect(input).toHaveProperty("selectionStart", 0);
    expect(input).toHaveProperty("selectionEnd", "Начало".length);
    expect(screen.queryByRole("button", { name: "Сохранить" })).toBeNull();
    fireEvent.change(input, { target: { value: "  Новая глава  " } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(
        card.querySelector(".desk-book__chapter-title"),
      ).toHaveTextContent("Новая глава");
    });
    const calls = server.callsTo("PATCH", `/api/chapters/${chapterId}`);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({ title: "Новая глава" });
    await waitFor(() => {
      const structure = queryClient.getQueryData<{
        readonly chapters: readonly { readonly id: string; readonly title: string }[];
      }>(queryKeys.structure(BOOK_A));
      expect(
        structure?.chapters.find((entry) => entry.id === chapterId)?.title,
      ).toBe("Новая глава");
      const session = queryClient.getQueryData<{
        readonly activeChapter: { readonly id: string; readonly title: string } | null;
      }>(queryKeys.session);
      expect(session?.activeChapter?.title).toBe("Новая глава");
      const chapterCache = queryClient.getQueryData<{
        readonly chapter: { readonly id: string; readonly title: string };
      }>(queryKeys.chapter(chapterId));
      expect(chapterCache?.chapter.title).toBe("Новая глава");
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "1. Новая глава" }),
      ).toHaveFocus();
    });
    expect(
      screen.queryByRole("textbox", { name: CHAPTER_RENAME_INPUT_LABEL }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: chapterRenameLabel("Новая глава") }),
    );
    const imeInput = screen.getByRole("textbox", {
      name: CHAPTER_RENAME_INPUT_LABEL,
    });
    fireEvent.compositionStart(imeInput);
    fireEvent.change(imeInput, { target: { value: "Глава IME" } });
    fireEvent.compositionEnd(imeInput);
    await waitFor(() => {
      expect(
        card.querySelector(".desk-book__chapter-title"),
      ).toHaveTextContent("Глава IME");
    });
    const imeCalls = server.callsTo("PATCH", `/api/chapters/${chapterId}`);
    expect(imeCalls).toHaveLength(2);
    expect(imeCalls[1]?.body).toEqual({ title: "Глава IME" });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "1. Глава IME" }),
      ).toHaveFocus();
    });
  });

  it("не дублирует PATCH при повторных blur/Enter во время запроса, а 409 сохраняет ввод и повтор сохраняет имя", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Моя первая книга",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 1 }],
        activeChapterIndex: 0,
      },
    ]);
    renderDesk(server);
    await openBookList();
    const card = await findBookCard("Моя первая книга");
    await within(card).findByRole("button", { name: "1. Начало" });
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    const url = `/api/chapters/${chapterId}`;
    const gate = deferred<void>();
    let holdFirst = true;
    server.before = async (call) => {
      if (call.method === "PATCH" && call.url === url && holdFirst) {
        holdFirst = false;
        await gate.promise;
      }
    };

    fireEvent.click(
      screen.getByRole("button", { name: chapterRenameLabel("Начало") }),
    );
    const input = screen.getByRole("textbox", {
      name: CHAPTER_RENAME_INPUT_LABEL,
    });
    fireEvent.change(input, { target: { value: "  Первое имя  " } });
    fireEvent.blur(input);
    await waitFor(() => {
      expect(server.callsTo("PATCH", url)).toHaveLength(1);
    });
    fireEvent.blur(input);
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.compositionEnd(input);
    expect(server.callsTo("PATCH", url)).toHaveLength(1);
    expect(input).toHaveValue("  Первое имя  ");
    gate.resolve();
    await waitFor(() => {
      expect(
        card.querySelector(".desk-book__chapter-title"),
      ).toHaveTextContent("Первое имя");
    });
    expect(server.callsTo("PATCH", url)).toHaveLength(1);
    expect(
      screen.queryByRole("textbox", { name: CHAPTER_RENAME_INPUT_LABEL }),
    ).toBeNull();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "1. Первое имя" }),
      ).toHaveFocus();
    });

    let fail409 = true;
    server.override = (call) => {
      if (call.method === "PATCH" && call.url === url && fail409) {
        fail409 = false;
        return apiError(409, "chapter_busy", "Глава занята другой правкой.");
      }
      return undefined;
    };
    fireEvent.click(
      screen.getByRole("button", { name: chapterRenameLabel("Первое имя") }),
    );
    const retryInput = screen.getByRole("textbox", {
      name: CHAPTER_RENAME_INPUT_LABEL,
    });
    fireEvent.change(retryInput, { target: { value: "После 409" } });
    fireEvent.blur(retryInput);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Глава занята другой правкой.");
    expect(retryInput).toHaveValue("После 409");
    expect(server.callsTo("PATCH", url)).toHaveLength(2);
    expect(server.chaptersOf(BOOK_A)[0]?.title).toBe("Первое имя");

    fireEvent.keyDown(retryInput, { key: "Enter" });
    await waitFor(() => {
      expect(
        card.querySelector(".desk-book__chapter-title"),
      ).toHaveTextContent("После 409");
    });
    const retryCalls = server.callsTo("PATCH", url);
    expect(retryCalls).toHaveLength(3);
    expect(retryCalls[2]?.body).toEqual({ title: "После 409" });
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "1. После 409" }),
      ).toHaveFocus();
    });
  });

  it("карандаш и поле не запускают drag/раскрытие/открытие главы, а 503 сохраняет ввод и повтор сохраняет книгу", async () => {
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Моя первая книга",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 1 }],
        activeChapterIndex: 0,
      },
    ]);
    renderDesk(server);
    const pencil = await screen.findByRole("button", {
      name: bookRenameLabel("Моя первая книга"),
    });
    const list = listElement();
    expect(list).toHaveAttribute("hidden");

    pointerDown(pencil, 20, 20);
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 80, clientY: 20 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    fireEvent.click(pencil);
    const input = screen.getByRole("textbox", {
      name: BOOK_RENAME_INPUT_LABEL,
    });
    expect(list).toHaveAttribute("hidden");
    expect(screen.queryByRole("dialog")).toBeNull();

    pointerDown(input, 20, 20);
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 80, clientY: 20 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(list).toHaveAttribute("hidden");

    let fail503 = true;
    server.override = (call) => {
      if (
        call.method === "PATCH" &&
        call.url === `/api/books/${BOOK_A}` &&
        fail503
      ) {
        fail503 = false;
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      return undefined;
    };
    fireEvent.change(input, { target: { value: "  Книга после 503  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(UNAVAILABLE);
    expect(input).toHaveValue("  Книга после 503  ");
    expect(server.callsTo("PATCH", `/api/books/${BOOK_A}`)).toHaveLength(1);

    fireEvent.blur(input);
    await waitFor(() => {
      expect(
        document.querySelector(".desk-cloud__title"),
      ).toHaveTextContent("Книга после 503");
    });
    const calls = server.callsTo("PATCH", `/api/books/${BOOK_A}`);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toEqual({ title: "Книга после 503" });
    expect(
      screen.queryByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL }),
    ).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    await openBookList();
    const card = await findBookCard("Книга после 503");
    const chapterPencil = await within(card).findByRole("button", {
      name: chapterRenameLabel("Начало"),
    });
    pointerDown(chapterPencil, 20, 20);
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 80, clientY: 20 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    fireEvent.click(chapterPencil);
    expect(screen.queryByRole("dialog")).toBeNull();
    const chapterInput = screen.getByRole("textbox", {
      name: CHAPTER_RENAME_INPUT_LABEL,
    });
    pointerDown(chapterInput, 20, 20);
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 80, clientY: 20 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(chapterInput, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    // Основное действие строки по-прежнему открывает главу.
    fireEvent.click(screen.getByRole("button", { name: "1. Начало" }));
    await screen.findByRole("dialog", { name: "Начало" });
  });
});
