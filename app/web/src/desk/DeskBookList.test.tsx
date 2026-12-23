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
} from "./BookList";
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
    const grip = firstChapter.querySelector(".desk-book__grip");
    expect(grip?.tagName.toLowerCase()).toBe("svg");
    expect(grip).toHaveAttribute("data-icon", "drag_indicator");
    expect(grip?.querySelectorAll("circle")).toHaveLength(6);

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
  it("долгое нажатие 520 мс без смещения открывает ActionSheet книги, короткий тап раскрывает/сворачивает", async () => {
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
    pointerDown(head, 20, 20);
    await advanceFakeTimers(DESK_LONG_PRESS_MS - 1);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.pointerMove(head, { clientX: 29, clientY: 20 });
    await advanceFakeTimers(10);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.pointerUp(head);

    pointerDown(head, 20, 20);
    await advanceFakeTimers(DESK_LONG_PRESS_MS - 1);
    expect(screen.queryByRole("dialog")).toBeNull();
    await advanceFakeTimers(1);
    const dialog = screen.getByRole("dialog", { name: "Название и действия" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveClass("desk-overlay__panel");
    expect(dialog).not.toHaveClass("sheet__panel");
    expect(dialog).not.toHaveClass("theme-menu");
    expect(dialog.parentElement).toHaveClass("desk-overlay");
    expect(
      dialog.parentElement?.querySelector(".desk-overlay__backdrop"),
    ).not.toBeNull();
    expect(dialog.querySelector(".desk-overlay__header")).not.toBeNull();
    expect(dialog.querySelector(".desk-overlay__title")).toHaveTextContent(
      "Название и действия",
    );
    expect(dialog.querySelector(".desk-overlay__content")).not.toBeNull();
    expect(document.querySelector(".sheet__panel")).toBeNull();
    expect(document.querySelector(".theme-menu")).toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(
      within(dialog).getByLabelText("Название"),
    ).toHaveValue("Повесть");
    expect(
      within(dialog).getByRole("button", { name: "Сохранить" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Отправить в чат" }),
    ).toBeInTheDocument();
    const remove = within(dialog).getByRole("button", { name: "Удалить" });
    expect(remove).toHaveClass(
      "desk-button",
      "desk-button--ghost",
      "desk-button--danger-ghost",
    );
    expect(within(dialog).getAllByRole("button")).toHaveLength(4);
    for (const forbidden of ["Переименовать", "Выбрать", "Сделать активной", "Открыть", "Выше", "Ниже", "Главы", "В книгу…", "Вернуть в листы"]) {
      expect(within(dialog).queryByRole("button", { name: forbidden })).toBeNull();
    }
    fireEvent.pointerUp(head);
    expect(screen.getByRole("dialog", { name: "Название и действия" })).toBeInTheDocument();
    finishFakeTimers();
  });

  it("контекстное меню, Shift+F10, «Меню» и долгий Enter/Space открывают ActionSheet; короткие клавиши и Escape сохраняют основное действие и фокус", async () => {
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
    expect(fireEvent.contextMenu(head, { button: 2 })).toBe(false);
    let dialog = screen.getByRole("dialog", { name: "Название и действия" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(head).toHaveFocus();

    head.focus();
    fireEvent.keyDown(head, { key: "F10", shiftKey: true });
    dialog = screen.getByRole("dialog", { name: "Название и действия" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(head).toHaveFocus();

    fireEvent.keyDown(head, { key: "ContextMenu" });
    expect(screen.getByRole("dialog", { name: "Название и действия" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });

    // Короткий Enter сворачивает книгу без шторки действий.
    fireEvent.keyDown(head, { key: "Enter" });
    fireEvent.keyUp(head, { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(head).toHaveAttribute("aria-expanded", "false");
    fireEvent.keyDown(head, { key: " " });
    fireEvent.keyUp(head, { key: " " });
    expect(head).toHaveAttribute("aria-expanded", "true");

    // Долгий Enter (520 мс) открывает шторку и не меняет раскрытие книги.
    vi.useFakeTimers();
    fireEvent.keyDown(head, { key: "Enter" });
    await advanceFakeTimers(DESK_LONG_PRESS_MS);
    expect(screen.getByRole("dialog", { name: "Название и действия" })).toBeInTheDocument();
    expect(head).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyUp(head, { key: "Enter" });
    finishFakeTimers();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("шторка действий главы показывает границы «Выше/Ниже», перемещает главу и обновляет порядок", async () => {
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
    renderDesk(server);
    await openBookList();
    const card = await findBookCard("Повесть");
    const first = chapterButton(card, "Начало");
    const last = chapterButton(card, "Конец");

    first.focus();
    expect(fireEvent.contextMenu(first, { button: 2 })).toBe(false);
    let dialog = screen.getByRole("dialog", { name: "Название и действия" });
    expect(
      within(dialog).getByLabelText("Название"),
    ).toHaveValue("Начало");
    expect(
      within(dialog).getByRole("button", { name: "Удалить" }),
    ).toHaveClass("desk-button", "desk-button--danger-ghost");
    expect(within(dialog).getByRole("button", { name: "Выше" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Ниже" })).toBeEnabled();
    expect(
      within(dialog).getByRole("button", { name: "В книгу…" }),
    ).toBeEnabled();
    expect(
      within(dialog).queryByRole("button", { name: "Вернуть в листы" }),
    ).toBeNull();
    expect(within(dialog).getAllByRole("button")).toHaveLength(7);
    for (const forbidden of ["Сделать активной", "Открыть", "Главы", "Вернуть в листы"]) {
      expect(within(dialog).queryByRole("button", { name: forbidden })).toBeNull();
    }
    fireEvent.click(within(dialog).getByRole("button", { name: "Выше" }));
    expect(await screen.findByText("Выше некуда")).toBeInTheDocument();
    expect(server.callsTo("POST", `/api/chapters/${server.chaptersOf(BOOK_A)[0]?.id ?? ""}/move`)).toHaveLength(0);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(first).toHaveFocus();

    const lastChapterId = server.chaptersOf(BOOK_A)[1]?.id ?? "";
    fireEvent.keyDown(last, { key: "F10", shiftKey: true });
    dialog = screen.getByRole("dialog", { name: "Название и действия" });
    expect(
      within(dialog).getByLabelText("Название"),
    ).toHaveValue("Конец");
    expect(within(dialog).getByRole("button", { name: "Выше" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Ниже" })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Ниже" }));
    expect(await screen.findByText("Ниже некуда")).toBeInTheDocument();
    expect(server.callsTo("POST", `/api/chapters/${lastChapterId}/move`)).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Выше" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const moveCall = server.callsTo("POST", `/api/chapters/${lastChapterId}/move`)[0];
    expect(moveCall?.body).toEqual({ direction: "up" });
    expect(await screen.findByText("Глава поднята выше")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        within(card).getByRole("button", { name: "1. Конец" }),
      ).toBeInTheDocument();
      expect(
        within(card).getByRole("button", { name: "2. Начало" }),
      ).toBeInTheDocument();
    });

    let fail = true;
    server.override = (call) => {
      if (call.method === "POST" && call.url.endsWith("/move") && fail) {
        fail = false;
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      return undefined;
    };
    const currentFirst = chapterButton(card, "Конец");
    fireEvent.contextMenu(currentFirst, { button: 2 });
    dialog = screen.getByRole("dialog", { name: "Название и действия" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Ниже" }));
    await waitFor(() => {
      expect(within(dialog).getByRole("alert")).toHaveTextContent(UNAVAILABLE);
    });
    expect(within(card).getByRole("button", { name: "1. Конец" })).toBeInTheDocument();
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

  it("переименовывает книгу и главу через шторку действий, обновляет облачко/структуру/сессию и сохраняет ввод при ошибке", async () => {
    const user = userEvent.setup();
    const server = new FakeDeskServer([
      {
        id: BOOK_A,
        title: "Старая книга",
        isActive: true,
        chapters: [{ title: "Старая глава", wordCount: 1 }],
        activeChapterIndex: 0,
      },
    ]);
    const { queryClient } = renderDesk(server);
    await openBookList();
    const card = await findBookCard("Старая книга");
    await within(card).findByRole("button", { name: "1. Старая глава" });

    fireEvent.contextMenu(bookHead(card), { button: 2 });
    let actionDialog = screen.getByRole("dialog", { name: "Название и действия" });
    let input = within(actionDialog).getByLabelText("Название");
    expect(input).toHaveValue("Старая книга");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Новое имя" } });
    let fail = true;
    server.override = (call) => {
      if (call.method === "PATCH" && call.url === `/api/books/${BOOK_A}` && fail) {
        fail = false;
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      return undefined;
    };
    await user.click(within(actionDialog).getByRole("button", { name: "Сохранить" }));
    expect(await within(actionDialog).findByRole("alert")).toHaveTextContent(UNAVAILABLE);
    expect(input).toHaveValue("Новое имя");
    await user.click(within(actionDialog).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await findBookCard("Новое имя");
    await waitFor(() => {
      expect(document.querySelector(".desk-cloud__title")).toHaveTextContent("Новое имя");
    });
    const patchBook = server.callsTo("PATCH", `/api/books/${BOOK_A}`);
    expect(patchBook).toHaveLength(2);
    expect(patchBook[0]?.body).toEqual({ title: "Новое имя" });
    expect(patchBook[0]?.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    await waitFor(() => {
      expect(
        queryClient.getQueryData<{ activeBook: { title: string } | null }>(
          queryKeys.session,
        )?.activeBook?.title,
      ).toBe("Новое имя");
      expect(
        queryClient.getQueryData<{ book: { title: string } }>(
          queryKeys.structure(BOOK_A),
        )?.book.title,
      ).toBe("Новое имя");
    });

    const renamedCard = await findBookCard("Новое имя");
    const chapter = chapterButton(renamedCard, "Старая глава");
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    fireEvent.contextMenu(chapter, { button: 2 });
    actionDialog = screen.getByRole("dialog", { name: "Название и действия" });
    input = within(actionDialog).getByLabelText("Название");
    expect(input).toHaveValue("Старая глава");
    fireEvent.change(input, { target: { value: "Новая глава" } });
    await user.click(within(actionDialog).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => {
      expect(
        within(renamedCard).getByRole("button", { name: "1. Новая глава" }),
      ).toBeInTheDocument();
    });
    const patchChapter = server.callsTo("PATCH", `/api/chapters/${chapterId}`);
    expect(patchChapter).toHaveLength(1);
    expect(patchChapter[0]?.body).toEqual({ title: "Новая глава" });
    expect(patchChapter[0]?.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    await waitFor(() => {
      const session = queryClient.getQueryData<{
        activeChapter: { title: string } | null;
      }>(queryKeys.session);
      expect(session?.activeChapter?.title).toBe("Новая глава");
    });
  });

  it("удаляет книгу только после подтверждения, держит ошибку 503 для повтора и очищает кэши/облачко после последней", async () => {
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

    fireEvent.contextMenu(bookHead(card), { button: 2 });
    let actionDialog = screen.getByRole("dialog", { name: "Название и действия" });
    fireEvent.click(within(actionDialog).getByRole("button", { name: "Удалить" }));
    let confirm = await screen.findByRole("group", {
      name: "Удалить «Последняя книга»?",
    });
    expect(within(confirm).getByText("Удалить «Последняя книга»?")).toBeInTheDocument();
    expect(within(confirm).getByRole("button", { name: "Удалить" })).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("group", { name: "Удалить «Последняя книга»?" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.callsTo("DELETE", `/api/books/${BOOK_A}`)).toHaveLength(0);

    fireEvent.contextMenu(bookHead(card), { button: 2 });
    actionDialog = screen.getByRole("dialog", { name: "Название и действия" });
    fireEvent.click(within(actionDialog).getByRole("button", { name: "Удалить" }));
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
    expect(screen.queryByRole("dialog")).toBeNull();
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
    fireEvent.contextMenu(bookHead(card), { button: 2 });
    const actionDialog = screen.getByRole("dialog", { name: "Название и действия" });
    fireEvent.click(within(actionDialog).getByRole("button", { name: "Удалить" }));
    const confirm = await screen.findByRole("group", {
      name: "Удалить «Уже удалена»?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(NOT_FOUND_MESSAGE);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("group", { name: "Удалить «Уже удалена»?" })).toBeNull();
    expect(
      await screen.findByRole("button", { name: DESK_CLOUD_CREATE_ARIA_LABEL }),
    ).toBeInTheDocument();
  });

  it("удаляет главу по подтверждению, обновляет структуру/активную главу и пустую книгу", async () => {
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
    fireEvent.contextMenu(chapter, { button: 2 });
    const actionDialog = screen.getByRole("dialog", { name: "Название и действия" });
    fireEvent.click(within(actionDialog).getByRole("button", { name: "Удалить" }));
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
    fireEvent.contextMenu(lastChapter, { button: 2 });
    const lastAction = screen.getByRole("dialog", { name: "Название и действия" });
    fireEvent.click(within(lastAction).getByRole("button", { name: "Удалить" }));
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
      ".desk-book__chapter-name",
      ".desk-book__chapter-title",
      ".desk-booklist__add",
    ]) {
      expect(body(selector), `${selector}: overflow-wrap`).toMatch(
        /overflow-wrap:\s*anywhere/u,
      );
    }
    expect(body(".desk-book__head")).toMatch(/min-height:\s*var\(--tap-row\)/u);
    expect(body(".desk-book__chapter")).toMatch(/min-height:\s*var\(--tap-row\)/u);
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

  it("не использует innerHTML/dangerouslySetInnerHTML и не выводит initData/ownerId/секреты в DOM и консоль", async () => {
    for (const file of ["BookCloud.tsx", "BookList.tsx", "DeskBooks.tsx", "DeskSheet.tsx", "bookCache.ts"]) {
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
    expect(
      screen.getByRole("dialog", { name: "Название и действия" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.contextMenu(chapterButton(card, "Глава"), { button: 2 });
    const dialog = screen.getByRole("dialog", { name: "Название и действия" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Удалить" }));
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
