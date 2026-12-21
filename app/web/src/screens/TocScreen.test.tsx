import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { bookPath, createBooksApi } from "../api/books";
import { createChaptersApi } from "../api/chapters";
import { ApiClient, IDEMPOTENCY_HEADER, INIT_DATA_HEADER } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { dictationTextsQueryKey } from "../api/dictation-texts";
import { createAppQueryClient, queryKeys } from "../api/query";
import type { SessionInfo } from "../api/session";
import { TelegramProvider } from "../telegram/context";
import { TocScreen } from "./TocScreen";
import {
  apiError,
  deferred,
  fakeTelegram,
  jsonResponse,
  TEST_INIT_DATA,
  type Deferred,
} from "../test/fakes";
import { TEST_SESSION_INFO } from "../test/session";
import { LONG_PRESS_DELAY_MS } from "../lib/use-long-press";

/**
 * Компонентные тесты единого «Оглавления» (specs/009-tma-prototype-redesign
 * §7.3, T-012) на фейковом API.
 *
 * Сеть не используется: `ApiClient` получает `fetchImpl`, который ведёт себя
 * как сервер книг и глав (список владельца, структуры с непрерывными позициями
 * `0…N-1`, создание, переименование, перестановка, активные книга/глава,
 * удаление и динамическая сессия). Проверяются все действия, формы, ошибки
 * `400`/`404`/`409`/`503`/сеть, блокировки, кэши, пустые состояния и
 * доступность; сценарии прежних экранов «Книги» и «Главы» перенесены сюда без
 * ослабления.
 */

const BOOK_A = "11111111-1111-4111-8111-111111111111";
const BOOK_B = "22222222-2222-4222-8222-222222222222";
const BOOK_C = "33333333-3333-4333-8333-333333333333";

const idFor = (index: number): string =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const BOOK_REQUIRED = "Введите название книги.";
const BOOK_TOO_LONG = "Название книги длиннее 200 символов.";
const CHAPTER_REQUIRED = "Введите название главы.";
const CHAPTER_TOO_LONG = "Название главы длиннее 200 символов.";
const CHAPTER_SINGLE_LINE = "Название главы должно быть в одну строку.";
const NOT_FOUND_MESSAGE = "Не найдено.";

interface TestBook {
  id: string;
  title: string;
  isActive: boolean;
  createdAt: string;
}

interface TestChapter {
  id: string;
  title: string;
  position: number;
  wordCount: number;
}

interface SeedBook {
  id: string;
  title: string;
  isActive?: boolean;
  chapters?: ReadonlyArray<{ title: string; wordCount?: number }>;
  activeChapterIndex?: number | null;
}

interface RecordedCall {
  method: string;
  url: string;
  headers: Headers;
  body: unknown;
}

const testBook = (
  id: string,
  title: string,
  isActive = false,
): TestBook => ({
  id,
  title,
  isActive,
  createdAt: "2026-02-14T10:00:00.000Z",
});

const noContent = (): Response =>
  ({ ok: true, status: 204, text: async () => "" }) as Response;

function titleLength(value: string): number {
  return [...value].length;
}

/** Фейковый сервер книг и глав: семантика `/api/books` и `/api/chapters`. */
class FakeTocServer {
  books: TestBook[];
  readonly chaptersByBook = new Map<string, TestChapter[]>();
  readonly activeChapterByBook = new Map<string, string | null>();
  readonly calls: RecordedCall[] = [];
  /** Ожидание перед обработкой запроса (для проверки блокировок). */
  before: ((call: RecordedCall) => Promise<void> | void) | null = null;
  /** Подмена ответа или сетевая ошибка; `undefined` — обработать обычно. */
  override:
    | ((
        call: RecordedCall,
      ) => Promise<Response | undefined> | Response | undefined)
    | null = null;
  private nextBookId = 100;
  private nextChapterId: number;

  constructor(seedBooks: ReadonlyArray<SeedBook> = []) {
    this.books = seedBooks.map((seed) =>
      testBook(seed.id, seed.title, seed.isActive ?? false),
    );
    let nextChapterId = 0;
    for (const seed of seedBooks) {
      const chapters = (seed.chapters ?? []).map((chapter, index) => {
        nextChapterId += 1;
        return {
          id: idFor(nextChapterId),
          title: chapter.title,
          position: index,
          wordCount: chapter.wordCount ?? 0,
        };
      });
      this.chaptersByBook.set(seed.id, chapters);
      const activeIndex = seed.activeChapterIndex;
      const active =
        activeIndex === null || activeIndex === undefined
          ? null
          : (chapters[activeIndex]?.id ?? null);
      this.activeChapterByBook.set(seed.id, active);
    }
    this.nextChapterId = nextChapterId;
  }

  get activeBookId(): string | null {
    return this.books.find((book) => book.isActive)?.id ?? null;
  }

  snapshot(): { books: TestBook[]; activeBookId: string | null } {
    return {
      books: this.books.map((book) => ({ ...book })),
      activeBookId: this.activeBookId,
    };
  }

  chaptersOf(bookId: string): TestChapter[] {
    return (this.chaptersByBook.get(bookId) ?? []).map((chapter) => ({
      ...chapter,
    }));
  }

  callsTo(method: string, url: string | RegExp): RecordedCall[] {
    return this.calls.filter(
      (call) =>
        call.method === method &&
        (typeof url === "string" ? call.url === url : url.test(call.url)),
    );
  }

  private activeBook(): TestBook | undefined {
    return this.books.find((book) => book.isActive);
  }

  private sessionPayload(): unknown {
    const active = this.activeBook();
    const chapters = active ? (this.chaptersByBook.get(active.id) ?? []) : [];
    const activeChapterId = active
      ? (this.activeChapterByBook.get(active.id) ?? null)
      : null;
    const activeChapter =
      chapters.find((chapter) => chapter.id === activeChapterId) ?? null;
    return {
      author: { firstName: "Анна", username: "anna_test" },
      activeBook: active ? { id: active.id, title: active.title } : null,
      activeChapter: activeChapter
        ? {
            id: activeChapter.id,
            title: activeChapter.title,
            position: activeChapter.position,
          }
        : null,
      botUsername: "sofia_test_bot",
      publicUrl: "https://example.test",
      limits: {
        maxAudioSec: 600,
        maxAudioBytes: 20 * 1024 * 1024,
        maxJsonBytes: 1024 * 1024,
      },
    };
  }

  private structureOf(book: TestBook): unknown {
    const chapters = this.chaptersByBook.get(book.id) ?? [];
    const activeChapterId = this.activeChapterByBook.get(book.id) ?? null;
    return {
      book: { ...book },
      activeChapterId,
      chapters: chapters.map((chapter) => ({ ...chapter })),
      totalWords: chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0),
    };
  }

  private findChapter(
    chapterId: string,
  ): { book: TestBook; chapters: TestChapter[]; chapter: TestChapter } | null {
    for (const book of this.books) {
      const chapters = this.chaptersByBook.get(book.id) ?? [];
      const chapter = chapters.find((entry) => entry.id === chapterId);
      if (chapter) {
        return { book, chapters, chapter };
      }
    }
    return null;
  }

  private findBook(bookId: string): TestBook | undefined {
    return this.books.find((book) => book.id === bookId);
  }

  private validateChapterTitle(
    raw: unknown,
  ): { ok: true; title: string } | { ok: false; response: Response } {
    if (typeof raw !== "string") {
      return {
        ok: false,
        response: apiError(400, "validation_error", CHAPTER_REQUIRED),
      };
    }
    if (/[\r\n]/u.test(raw)) {
      return {
        ok: false,
        response: apiError(400, "validation_error", CHAPTER_SINGLE_LINE),
      };
    }
    const title = raw.trim();
    if (title === "") {
      return {
        ok: false,
        response: apiError(400, "validation_error", CHAPTER_REQUIRED),
      };
    }
    if (titleLength(title) > 200) {
      return {
        ok: false,
        response: apiError(400, "validation_error", CHAPTER_TOO_LONG),
      };
    }
    return { ok: true, title };
  }

  private validateBookTitle(
    raw: unknown,
  ): { ok: true; title: string } | { ok: false; response: Response } {
    if (typeof raw !== "string") {
      return {
        ok: false,
        response: apiError(400, "validation_error", BOOK_REQUIRED),
      };
    }
    const title = raw.trim();
    if (title === "") {
      return {
        ok: false,
        response: apiError(400, "validation_error", BOOK_REQUIRED),
      };
    }
    if (titleLength(title) > 200) {
      return {
        ok: false,
        response: apiError(400, "validation_error", BOOK_TOO_LONG),
      };
    }
    return { ok: true, title };
  }

  fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body: unknown =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as unknown)
        : undefined;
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

    if (method === "GET" && url === "/api/session") {
      return jsonResponse(this.sessionPayload());
    }

    if (method === "GET" && url === "/api/books") {
      return jsonResponse(this.snapshot());
    }
    if (method === "POST" && url === "/api/books") {
      const validated = this.validateBookTitle(
        (body as { title?: unknown } | undefined)?.title,
      );
      if (!validated.ok) {
        return validated.response;
      }
      this.nextBookId += 1;
      const created = testBook(idFor(this.nextBookId), validated.title, true);
      this.books = this.books.map((book) => ({ ...book, isActive: false }));
      this.books.push(created);
      this.chaptersByBook.set(created.id, []);
      this.activeChapterByBook.set(created.id, null);
      return jsonResponse({ book: { ...created }, activeBookId: created.id }, 201);
    }

    const bookChapters = /^\/api\/books\/([^/]+)\/chapters$/u.exec(url);
    if (bookChapters) {
      const bookId = decodeURIComponent(bookChapters[1] ?? "");
      const book = this.findBook(bookId);
      if (!book) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      if (method === "GET") {
        return jsonResponse(this.structureOf(book));
      }
      if (method === "POST") {
        const validated = this.validateChapterTitle(
          (body as { title?: unknown } | undefined)?.title,
        );
        if (!validated.ok) {
          return validated.response;
        }
        const chapters = this.chaptersByBook.get(book.id) ?? [];
        this.nextChapterId += 1;
        const created: TestChapter = {
          id: idFor(this.nextChapterId),
          title: validated.title,
          position: chapters.length,
          wordCount: 0,
        };
        const nextChapters = [...chapters, created];
        this.chaptersByBook.set(book.id, nextChapters);
        this.activeChapterByBook.set(book.id, created.id);
        return jsonResponse(
          { structure: this.structureOf(book), chapter: { ...created } },
          201,
        );
      }
    }

    const bookActivate = /^\/api\/books\/([^/]+)\/activate$/u.exec(url);
    if (method === "POST" && bookActivate) {
      const target = this.findBook(decodeURIComponent(bookActivate[1] ?? ""));
      if (!target) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      this.books = this.books.map((book) => ({
        ...book,
        isActive: book.id === target.id,
      }));
      const updated = this.findBook(target.id) ?? target;
      return jsonResponse({
        book: { ...updated },
        activeBookId: updated.id,
      });
    }

    const bookPathMatch = /^\/api\/books\/([^/]+)$/u.exec(url);
    if (bookPathMatch) {
      const bookId = decodeURIComponent(bookPathMatch[1] ?? "");
      const book = this.findBook(bookId);
      if (!book) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      if (method === "PATCH") {
        const validated = this.validateBookTitle(
          (body as { title?: unknown } | undefined)?.title,
        );
        if (!validated.ok) {
          return validated.response;
        }
        book.title = validated.title;
        return jsonResponse({ book: { ...book } });
      }
      if (method === "DELETE") {
        const wasActive = book.isActive;
        this.books = this.books
          .filter((entry) => entry.id !== bookId)
          .map((entry) => (wasActive ? { ...entry, isActive: false } : entry));
        this.chaptersByBook.delete(bookId);
        this.activeChapterByBook.delete(bookId);
        return noContent();
      }
    }

    const chapterMove = /^\/api\/chapters\/([^/]+)\/move$/u.exec(url);
    if (method === "POST" && chapterMove) {
      const found = this.findChapter(
        decodeURIComponent(chapterMove[1] ?? ""),
      );
      if (!found) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      const direction = (body as { direction?: unknown } | undefined)
        ?.direction;
      const index = found.chapters.indexOf(found.chapter);
      const target =
        direction === "up" ? index - 1 : direction === "down" ? index + 1 : -1;
      if (target >= 0 && target < found.chapters.length) {
        const next = [...found.chapters];
        const [moved] = next.splice(index, 1);
        if (moved) {
          next.splice(target, 0, moved);
        }
        next.forEach((chapter, position) => {
          chapter.position = position;
        });
        this.chaptersByBook.set(found.book.id, next);
      }
      return jsonResponse({ structure: this.structureOf(found.book) });
    }

    const chapterActivate = /^\/api\/chapters\/([^/]+)\/activate$/u.exec(url);
    if (method === "POST" && chapterActivate) {
      const found = this.findChapter(
        decodeURIComponent(chapterActivate[1] ?? ""),
      );
      if (!found) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      this.activeChapterByBook.set(found.book.id, found.chapter.id);
      return jsonResponse({
        structure: this.structureOf(found.book),
        activeChapterId: found.chapter.id,
      });
    }

    const chapterMatch = /^\/api\/chapters\/([^/]+)$/u.exec(url);
    if (chapterMatch) {
      const chapterId = decodeURIComponent(chapterMatch[1] ?? "");
      const found = this.findChapter(chapterId);
      if (!found) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      if (method === "GET") {
        return jsonResponse({
          book: { ...found.book },
          chapter: {
            ...found.chapter,
            text: `Текст главы «${found.chapter.title}».`,
          },
          activeChapterId:
            this.activeChapterByBook.get(found.book.id) ?? null,
        });
      }
      if (method === "PATCH") {
        const validated = this.validateChapterTitle(
          (body as { title?: unknown } | undefined)?.title,
        );
        if (!validated.ok) {
          return validated.response;
        }
        found.chapter.title = validated.title;
        return jsonResponse({ structure: this.structureOf(found.book) });
      }
      if (method === "DELETE") {
        const next = found.chapters.filter(
          (chapter) => chapter.id !== chapterId,
        );
        next.forEach((chapter, position) => {
          chapter.position = position;
        });
        this.chaptersByBook.set(found.book.id, next);
        if (
          (this.activeChapterByBook.get(found.book.id) ?? null) === chapterId
        ) {
          this.activeChapterByBook.set(found.book.id, null);
        }
        return noContent();
      }
    }

    return apiError(404, "not_found", NOT_FOUND_MESSAGE);
  };
}

interface RenderOptions {
  initData?: string;
}

/** Открывает приложение на `/toc` с фейковым API и Telegram-контекстом. */
function renderApp(server: FakeTocServer, options: RenderOptions = {}): void {
  const initData = options.initData ?? TEST_INIT_DATA;
  const client = new ApiClient({
    getInitData: () => initData,
    fetchImpl: server.fetch as typeof fetch,
  });
  window.history.pushState({}, "", "/toc");
  render(<App telegram={fakeTelegram(initData)} client={client} />);
}

/**
 * Рендер «Оглавления» с доступом к `QueryClient`: так проверяются кэши
 * `books`/`structure`/`session`/`chapter`/`dictation-texts`.
 */
function renderTocWithCache(
  server: FakeTocServer,
  queryClient: ReturnType<typeof createAppQueryClient>,
): { router: ReturnType<typeof createMemoryRouter>; queryClient: ReturnType<typeof createAppQueryClient> } {
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: server.fetch as typeof fetch,
  });
  const router = createMemoryRouter(
    [
      { path: "/toc", element: <TocScreen /> },
      { path: "/", element: <h1>Глава</h1> },
      { path: "/chapters/:chapterId", element: <h1>Глава</h1> },
    ],
    { initialEntries: ["/toc"] },
  );
  render(
    <TelegramProvider context={fakeTelegram(TEST_INIT_DATA)}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
  return { router, queryClient };
}

function bookCard(title: string): HTMLElement {
  const node = screen
    .getAllByText(title)
    .map((element) => element.closest("li.book"))
    .find((element): element is HTMLElement => element !== null);
  if (!node) {
    throw new Error(`Не найдена карточка книги «${title}».`);
  }
  return node;
}

function hasBookTitle(title: string): boolean {
  return screen
    .queryAllByText(title)
    .some((element) => element.closest("li.book") !== null);
}

async function findBookCard(title: string): Promise<HTMLElement> {
  return await waitFor(() => bookCard(title));
}

/** Бейдж активной книги в карточке (не путать с бейджем активной главы). */
function bookBadge(title: string): HTMLElement | null {
  return bookCard(title).querySelector<HTMLElement>(
    ".book__head .theme-active-badge",
  );
}

function chapterRow(title: string): HTMLElement {
  const node = screen
    .getAllByText(title)
    .map((element) => element.closest("li.chapter"))
    .find((element): element is HTMLElement => element !== null);
  if (!node) {
    throw new Error(`Не найдена строка главы «${title}».`);
  }
  return node;
}

function chapterRowButton(title: string): HTMLElement {
  return within(chapterRow(title)).getByRole("button");
}

function chapterRows(): HTMLElement[] {
  return screen
    .getAllByRole("listitem")
    .filter((item) => item.classList.contains("chapter"));
}

function chapterLabels(): string[] {
  return chapterRows().map(
    (row) =>
      row.querySelector(".chapter__button")?.getAttribute("aria-label") ?? "",
  );
}

function bookRows(): HTMLElement[] {
  return screen
    .queryAllByRole("listitem")
    .filter((item) => item.classList.contains("book"));
}

function headerBookTitle(): string {
  return document.querySelector(".tma-header__book")?.textContent ?? "";
}

function bookButton(title: string, name: string | RegExp): HTMLElement {
  return within(bookCard(title)).getByRole("button", { name });
}

async function openNewBookSheet(
  user: ReturnType<typeof userEvent.setup>,
): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "Новая книга" }));
  return await screen.findByRole("dialog", { name: "Новая книга" });
}

async function openAddChapterSheet(
  user: ReturnType<typeof userEvent.setup>,
  bookTitle: string,
): Promise<HTMLElement> {
  await user.click(bookButton(bookTitle, "Добавить главу"));
  return await screen.findByRole("dialog", { name: "Добавить главу" });
}

/** Шторка действий книги по контекстному меню на её заголовке. */
async function openBookActions(title: string): Promise<HTMLElement> {
  const heading = within(bookCard(title)).getByRole("heading", {
    level: 2,
    name: title,
  });
  fireEvent.contextMenu(heading, { button: 2 });
  return await screen.findByRole("dialog", { name: title });
}

/** Шторка действий главы по контекстному меню на её строке-кнопке. */
async function openChapterActions(title: string): Promise<HTMLElement> {
  fireEvent.contextMenu(chapterRowButton(title), { button: 2 });
  return await screen.findByRole("dialog", { name: title });
}

async function openBookRename(title: string): Promise<HTMLElement> {
  const actions = await openBookActions(title);
  fireEvent.click(within(actions).getByRole("button", { name: "Переименовать" }));
  return await screen.findByRole("dialog", { name: "Переименовать книгу" });
}

async function openChapterRename(title: string): Promise<HTMLElement> {
  const actions = await openChapterActions(title);
  fireEvent.click(within(actions).getByRole("button", { name: "Переименовать" }));
  return await screen.findByRole("dialog", { name: "Переименовать главу" });
}

async function openBookDelete(title: string): Promise<HTMLElement> {
  const actions = await openBookActions(title);
  fireEvent.click(within(actions).getByRole("button", { name: "Удалить" }));
  return await screen.findByRole("dialog", { name: "Удалить книгу" });
}

async function openChapterDelete(title: string): Promise<HTMLElement> {
  const actions = await openChapterActions(title);
  fireEvent.click(within(actions).getByRole("button", { name: "Удалить" }));
  return await screen.findByRole("dialog", { name: "Удалить главу" });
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

describe("«Оглавление»: список книг, глав и состояния", () => {
  it("загружает GET /api/books и показывает название книги, главы по порядку, объёмы и активную главу", async () => {
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 120 },
          { title: "Поединок", wordCount: 30 },
        ],
        activeChapterIndex: 1,
      },
      { id: BOOK_B, title: "Вторая книга" },
    ]);
    const listGate = deferred<void>();
    server.before = async (call) => {
      if (call.method === "GET" && call.url === "/api/books") {
        await listGate.promise;
      }
    };

    renderApp(server);

    expect(screen.getByRole("status")).toHaveTextContent("Загрузка книг…");
    listGate.resolve();

    expect(await findBookCard("Повесть")).toBeInTheDocument();
    expect(await findBookCard("Вторая книга")).toBeInTheDocument();
    expect(bookRows()).toHaveLength(2);

    // Заголовок экрана со счётчиком книг: без отдельной шапки и «Черновиков».
    const heading = screen.getByRole("heading", {
      level: 1,
      name: "Оглавление",
    });
    expect(heading).toHaveClass("toc__title", "theme-desk-ink");
    expect(document.querySelector(".screen > .header")).toBeNull();
    expect(screen.queryByRole("link", { name: "Черновики" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Черновики" })).toBeNull();
    const count = screen.getByText("2 книги");
    expect(count).toHaveClass("toc__count", "theme-desk-ink-2");

    // Активная книга — освещённая карточка lamp-active с бейджем и метой.
    const activeCard = bookCard("Повесть");
    expect(activeCard).toHaveClass("book", "lamp-active");
    expect(activeCard).not.toHaveClass("lamp-shadow-card");
    expect(activeCard).toHaveAttribute("aria-current", "true");
    const badge = bookBadge("Повесть");
    expect(badge).not.toBeNull();
    expect(badge).toHaveClass("theme-active-badge", "self-start");
    expect(badge).toHaveTextContent("Активная");
    expect(within(activeCard).getByText("Повесть")).toHaveClass(
      "book__title",
      "theme-paper-ink",
    );
    expect(
      await within(activeCard).findByText("2 главы · 150 слов"),
    ).toHaveClass("book__meta", "theme-paper-ink-2");
    expect(within(activeCard).queryByRole("button", { name: "Выбрать" })).toBeNull();

    // Главы активной книги — плоские строки-кнопки с иконками и шевроном.
    const rows = chapterRows();
    expect(rows).toHaveLength(2);
    const firstButton = within(rows[0] as HTMLElement).getByRole("button");
    expect(firstButton).toHaveClass("chapter__button", "theme-paper-btn");
    expect(firstButton).not.toHaveClass("chapter__button--active");
    expect(firstButton).not.toHaveAttribute("aria-current");
    expect(within(rows[0] as HTMLElement).getByText("Начало")).toHaveClass(
      "chapter__title",
    );
    expect(within(rows[0] as HTMLElement).getByText("1.")).toHaveClass(
      "chapter__position",
    );
    expect(
      within(rows[0] as HTMLElement).getByText("1."),
    ).toHaveAttribute("aria-hidden", "true");
    expect(
      within(rows[0] as HTMLElement).getByText("120 слов"),
    ).toHaveClass("chapter__meta");
    expect(within(rows[0] as HTMLElement).queryByText("Активная")).toBeNull();
    expect(
      rows[0]?.querySelector('[data-icon="drag_indicator"]'),
    ).not.toBeNull();
    expect(
      rows[0]?.querySelector('[data-icon="chevron_right"]'),
    ).not.toBeNull();

    const secondButton = within(rows[1] as HTMLElement).getByRole("button");
    expect(secondButton).toHaveClass(
      "chapter__button",
      "theme-paper-btn",
      "chapter__button--active",
    );
    expect(secondButton).toHaveAttribute("aria-current", "true");
    expect(
      within(rows[1] as HTMLElement).getByText("Поединок"),
    ).toBeInTheDocument();
    expect(
      within(rows[1] as HTMLElement).getByText("30 слов"),
    ).toBeInTheDocument();
    expect(
      within(rows[1] as HTMLElement).getByText("Активная"),
    ).toHaveClass("theme-active-badge");

    // Неактивная книга — lamp-shadow-card без бейджа и глав, с пилюлей «Выбрать».
    const inactiveCard = bookCard("Вторая книга");
    expect(inactiveCard).toHaveClass("book", "lamp-shadow-card");
    expect(bookBadge("Вторая книга")).toBeNull();
    expect(
      await within(inactiveCard).findByText("Пока без глав"),
    ).toHaveClass("book__meta", "theme-desk-ink-2");
    expect(within(inactiveCard).getByRole("button", { name: "Выбрать" })).toBeInTheDocument();
    expect(within(inactiveCard).queryByRole("button", { name: /^Главы/u })).toBeNull();

    // Владелец не передаётся из UI; подпись initData уходит в API.
    const listCall = server.callsTo("GET", "/api/books")[0];
    expect(listCall?.headers.get(INIT_DATA_HEADER)).toBe(TEST_INIT_DATA);
    expect(listCall?.url).not.toMatch(/owner|author|user/u);
    const structureCall = server.callsTo(
      "GET",
      `/api/books/${BOOK_A}/chapters`,
    )[0];
    expect(structureCall?.headers.get(INIT_DATA_HEADER)).toBe(TEST_INIT_DATA);
    expect(structureCall?.url).not.toMatch(/owner|author|user/u);
  });

  it("показывает в покое только состав макета: без запрещённых кнопок, подписей и «⋯»", async () => {
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 5 }],
        activeChapterIndex: 0,
      },
    ]);

    renderApp(server);
    await findBookCard("Повесть");
    await screen.findByText("Начало");

    for (const forbidden of [
      "Черновики",
      "Главы",
      "Открыть",
      "Выше",
      "Ниже",
      "Переименовать",
      "Удалить",
      "Сделать активной",
      "⋯",
    ]) {
      expect(
        screen.queryByRole("button", { name: forbidden }),
        `запрещённая кнопка «${forbidden}»`,
      ).toBeNull();
      expect(screen.queryByRole("link", { name: forbidden })).toBeNull();
    }
    expect(screen.queryByText("⋯")).toBeNull();
    expect(document.querySelector(".toc__chapters")).toBeNull();
    expect(document.querySelector(".book__actions")).toBeNull();
    expect(document.querySelector(".chapter__actions")).toBeNull();
    expect(screen.queryByText(/Позиция \d+ ·/u)).toBeNull();
    expect(screen.queryByText(/^Глав:/u)).toBeNull();
  });

  it("склоняет счётчик книг по-русски: 1 книга, 2 книги, 5 книг", async () => {
    for (const [count, label] of [
      [1, "1 книга"],
      [2, "2 книги"],
      [5, "5 книг"],
      [11, "11 книг"],
      [21, "21 книга"],
    ] as const) {
      const server = new FakeTocServer(
        Array.from({ length: count }, (_, index) => ({
          id: idFor(index + 1),
          title: `Книга ${index + 1}`,
          isActive: index === 0,
        })),
      );
      renderApp(server);
      expect(
        await screen.findByRole("heading", { level: 1, name: "Оглавление" }),
      ).toBeInTheDocument();
      expect(await screen.findByText(label)).toHaveClass(
        "toc__count",
        "theme-desk-ink-2",
      );
      cleanup();
    }
  });

  it("пустой список книг показывает «У вас пока нет книг» и открывает форму с фокусом в поле", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer();

    renderApp(server);

    expect(await screen.findByText("У вас пока нет книг")).toBeInTheDocument();
    expect(screen.getByText("0 книг")).toHaveClass("toc__count");
    expect(bookRows()).toHaveLength(0);
    expect(server.callsTo("GET", "/api/books")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Создать книгу" }));
    const dialog = await screen.findByRole("dialog", { name: "Новая книга" });
    expect(within(dialog).getByLabelText("Название книги")).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Новая книга" }));
    const secondDialog = await screen.findByRole("dialog", {
      name: "Новая книга",
    });
    expect(within(secondDialog).getByLabelText("Название книги")).toHaveFocus();
  });

  it("длинный список книг прокручивается без жёсткого лимита", async () => {
    const server = new FakeTocServer(
      Array.from({ length: 60 }, (_, index) => ({
        id: idFor(index + 1),
        title: `Книга ${index + 1}`,
        isActive: index === 0,
      })),
    );

    renderApp(server);

    expect(await findBookCard("Книга 60")).toBeInTheDocument();
    expect(bookRows()).toHaveLength(60);
    expect(await findBookCard("Книга 1")).toBeInTheDocument();
  });

  it("активная книга раскрыта, неактивная скрывает главы и показывает пилюлю «Выбрать»", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Первая книга",
        isActive: true,
        chapters: [{ title: "Глава первой", wordCount: 5 }],
        activeChapterIndex: 0,
      },
      {
        id: BOOK_B,
        title: "Вторая книга",
        chapters: [{ title: "Глава второй", wordCount: 7 }],
        activeChapterIndex: 0,
      },
    ]);

    renderApp(server);

    expect(await screen.findByText("Глава первой")).toBeInTheDocument();
    expect(screen.queryByText("Глава второй")).toBeNull();
    const inactiveCard = bookCard("Вторая книга");
    expect(
      await within(inactiveCard).findByText("1 глава · 7 слов"),
    ).toBeInTheDocument();
    expect(within(inactiveCard).queryByText("Глава второй")).toBeNull();
    expect(
      within(inactiveCard).queryByRole("button", { name: /^Главы/u }),
    ).toBeNull();
    const select = within(inactiveCard).getByRole("button", {
      name: "Выбрать",
    });
    expect(select).toBeInTheDocument();

    await user.click(select);

    expect(await screen.findByText("Глава второй")).toBeInTheDocument();
    await waitFor(() => {
      expect(bookCard("Вторая книга")).toHaveClass("lamp-active");
    });
    expect(bookCard("Первая книга")).toHaveClass("lamp-shadow-card");
    expect(bookBadge("Вторая книга")).not.toBeNull();
    expect(bookBadge("Первая книга")).toBeNull();
    expect(within(bookCard("Первая книга")).queryByText("Глава первой")).toBeNull();
  });

  it("показывает пустую книгу точным текстом, пунктирные пилюли «Добавить главу» и «Новая книга»", async () => {
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Пустая повесть", isActive: true },
    ]);

    renderApp(server);
    expect(await findBookCard("Пустая повесть")).toBeInTheDocument();
    const card = bookCard("Пустая повесть");
    expect(
      await within(card).findByText(
        "В этой книге пока нет глав — добавьте первую, чтобы начать диктовку.",
      ),
    ).toHaveClass("book__empty", "theme-paper-ink-2");
    expect(within(card).getByText("Пока без глав")).toBeInTheDocument();

    const addChapter = within(card).getByRole("button", {
      name: "Добавить главу",
    });
    expect(addChapter).toHaveClass("toc__pill", "theme-paper-btn");
    expect(addChapter.querySelector('[data-icon="add"]')).not.toBeNull();
    expect(addChapter).not.toHaveClass("button--full");

    const newBook = screen.getByRole("button", { name: "Новая книга" });
    expect(newBook).toHaveClass("toc__pill", "theme-desk-btn");
    expect(newBook.querySelector('[data-icon="add"]')).not.toBeNull();
    expect(newBook).not.toHaveClass("button--full");
    expect(document.querySelectorAll(".screen .button--full")).toHaveLength(0);
  });

  it("ошибка сети показывает повтор, который загружает список", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
    ]);
    server.override = (call) => {
      if (call.method === "GET" && call.url === "/api/books") {
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };

    renderApp(server);

    expect(
      await screen.findByText("Нет соединения с сервером. Проверьте сеть."),
    ).toBeInTheDocument();
    server.override = null;
    await user.click(screen.getByRole("button", { name: "Повторить" }));

    expect(await findBookCard("Первая книга")).toBeInTheDocument();
    expect(server.callsTo("GET", "/api/books").length).toBeGreaterThan(1);
  });

  it("ошибка API показывает повтор, который загружает список", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
    ]);
    server.override = (call) => {
      if (call.method === "GET" && call.url === "/api/books") {
        return apiError(500, "internal_error", "Сервер временно недоступен.");
      }
      return undefined;
    };

    renderApp(server);

    expect(
      await screen.findByText("Сервер временно недоступен."),
    ).toBeInTheDocument();
    server.override = null;
    await user.click(screen.getByRole("button", { name: "Повторить" }));

    expect(await findBookCard("Первая книга")).toBeInTheDocument();
  });

  it("ошибка загрузки глав показывает русский текст и повтор", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 10 }],
        activeChapterIndex: 0,
      },
    ]);
    server.override = (call) => {
      if (
        call.method === "GET" &&
        call.url === `/api/books/${BOOK_A}/chapters`
      ) {
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };

    renderApp(server);

    expect(
      await screen.findByText("Нет соединения с сервером. Проверьте сеть."),
    ).toBeInTheDocument();
    server.override = null;
    await user.click(screen.getByRole("button", { name: "Повторить" }));

    expect(await screen.findByText("Начало")).toBeInTheDocument();
  });

  it("404 структуры книги показывает «Не найдено.» без кнопки повтора", async () => {
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Пропавшая книга", isActive: true },
    ]);
    server.override = (call) => {
      if (
        call.method === "GET" &&
        call.url === `/api/books/${BOOK_A}/chapters`
      ) {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      return undefined;
    };

    renderApp(server);

    expect(await screen.findByText("Не найдено.")).toBeInTheDocument();
    expect(
      screen.getByText("Книга не найдена среди ваших книг."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
  });

  it("401 показывает «Откройте из бота» и больше не запрашивает данные", async () => {
    const server = new FakeTocServer();
    server.override = (call) => {
      if (call.method === "GET" && call.url === "/api/books") {
        return apiError(401, "unauthorized", "Откройте мини-приложение из бота.");
      }
      return undefined;
    };

    renderApp(server);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Откройте из бота" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Откройте мини-приложение из бота/u),
    ).toBeInTheDocument();
    expect(server.callsTo("GET", "/api/books")).toHaveLength(1);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.callsTo("GET", "/api/books")).toHaveLength(1);
    expect(screen.queryByText("Повторить")).toBeNull();
  });

  it("без initData данные не запрашиваются вовсе", async () => {
    const server = new FakeTocServer();

    renderApp(server, { initData: "" });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Откройте из бота" }),
    ).toBeInTheDocument();
    expect(server.calls).toHaveLength(0);
  });
});

describe("«Оглавление»: создание книги", () => {
  it("создаёт книгу в форме «Новая книга» под Idempotency-Key, делает её активной и обновляет кэши/заголовок", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Старая книга", isActive: true },
    ]);

    renderApp(server);
    await findBookCard("Старая книга");

    const dialog = await openNewBookSheet(user);
    await user.type(
      within(dialog).getByLabelText("Название книги"),
      "Новая книга",
    );
    await user.click(within(dialog).getByRole("button", { name: "Создать" }));

    await waitFor(() => {
      expect(bookCard("Новая книга")).toBeInTheDocument();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bookBadge("Новая книга")).not.toBeNull();
    expect(bookBadge("Старая книга")).toBeNull();
    expect(
      within(bookCard("Новая книга")).getByText("Пока без глав"),
    ).toBeInTheDocument();
    // Новая книга активна в сессии: заголовок шапки и серверный выбор обновлены.
    await waitFor(() => {
      expect(headerBookTitle()).toBe("Новая книга");
    });

    const [call] = server.callsTo("POST", "/api/books");
    expect(call?.body).toEqual({ title: "Новая книга" });
    expect(call?.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    const created = server.books.find((entry) => entry.title === "Новая книга");
    expect(created?.isActive).toBe(true);
    expect(server.snapshot().activeBookId).toBe(created?.id);
    // Структура новой книги пришла из ответа без лишнего GET.
    expect(
      server.callsTo(
        "GET",
        `/api/books/${created?.id ?? ""}/chapters`,
      ),
    ).toHaveLength(0);
  });

  it("пустое, пробельное и длинное название дают русскую ошибку сервера, введённое сохраняется, UI не дублирует валидацию", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer();
    renderApp(server);
    await screen.findByText("У вас пока нет книг");
    const dialog = await openNewBookSheet(user);
    const input = within(dialog).getByLabelText("Название книги");
    const submit = within(dialog).getByRole("button", { name: "Создать" });

    // Пустое название уходит на сервер: клиентской валидации нет.
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      BOOK_REQUIRED,
    );
    expect(input).toHaveValue("");
    expect(server.callsTo("POST", "/api/books")).toHaveLength(1);

    fireEvent.change(input, { target: { value: "   " } });
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      BOOK_REQUIRED,
    );
    expect(input).toHaveValue("   ");
    expect(server.callsTo("POST", "/api/books")).toHaveLength(2);

    const longTitle = "а".repeat(201);
    fireEvent.change(input, { target: { value: longTitle } });
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      BOOK_TOO_LONG,
    );
    expect(input).toHaveValue(longTitle);
    expect(server.callsTo("POST", "/api/books")).toHaveLength(3);
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });

  it("блокирует кнопку на время запроса, а двойной submit создаёт одну книгу", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer();
    const gate = deferred<void>();
    server.before = async (call) => {
      if (call.method === "POST" && call.url === "/api/books") {
        await gate.promise;
      }
    };

    renderApp(server);
    await screen.findByText("У вас пока нет книг");
    const dialog = await openNewBookSheet(user);
    await user.type(
      within(dialog).getByLabelText("Название книги"),
      "Новая книга",
    );
    const form = within(dialog)
      .getByRole("button", { name: "Создать" })
      .closest("form");
    if (!form) {
      throw new Error("Форма создания книги не найдена.");
    }

    fireEvent.submit(form);
    fireEvent.submit(form);

    const pendingButton = within(dialog).getByRole("button", {
      name: "Создать",
    });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByLabelText("Название книги")).toBeDisabled();
    expect(within(dialog).getByLabelText("Название книги")).toHaveValue(
      "Новая книга",
    );
    await waitFor(() => {
      expect(server.callsTo("POST", "/api/books")).toHaveLength(1);
    });

    gate.resolve();
    await waitFor(() => {
      expect(bookCard("Новая книга")).toBeInTheDocument();
    });
    expect(server.callsTo("POST", "/api/books")).toHaveLength(1);
    expect(server.books).toHaveLength(1);
  });

  it("ошибки 409/503/сети при создании сохраняют ввод и повторяют с тем же Idempotency-Key", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer();
    const gate = deferred<void>();
    let mode: "409" | "503" | "network" | "ok" = "409";
    server.before = async (call) => {
      if (call.method === "POST" && call.url === "/api/books") {
        await gate.promise;
      }
    };
    server.override = (call) => {
      if (call.method !== "POST" || call.url !== "/api/books") {
        return undefined;
      }
      if (mode === "409") {
        return apiError(409, "busy", "Запрос уже выполняется. Попробуйте ещё раз.");
      }
      if (mode === "503") {
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      if (mode === "network") {
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };

    renderApp(server);
    await screen.findByText("У вас пока нет книг");
    const dialog = await openNewBookSheet(user);
    const input = within(dialog).getByLabelText("Название книги");
    const submit = within(dialog).getByRole("button", { name: "Создать" });
    await user.type(input, "Новая книга");
    gate.resolve();

    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Запрос уже выполняется. Попробуйте ещё раз.",
    );
    expect(input).toHaveValue("Новая книга");

    mode = "503";
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Сервис временно недоступен.",
    );
    expect(input).toHaveValue("Новая книга");

    mode = "network";
    await user.click(submit);
    expect(
      await within(dialog).findByRole("alert"),
    ).toHaveTextContent("Нет соединения с сервером. Проверьте сеть.");
    expect(input).toHaveValue("Новая книга");
    expect(submit).toBeEnabled();

    mode = "ok";
    await user.click(submit);
    await waitFor(() => {
      expect(bookCard("Новая книга")).toBeInTheDocument();
    });
    const calls = server.callsTo("POST", "/api/books");
    expect(calls).toHaveLength(4);
    const keys = calls.map((call) =>
      call.headers.get(IDEMPOTENCY_HEADER),
    );
    expect(keys[0]).toMatch(UUID_PATTERN);
    expect(new Set(keys).size).toBe(1);
  });
});

describe("«Оглавление»: выбор, переименование и удаление книги", () => {
  it("выбирает активную книгу: POST activate, обновляет books/structure/session и заголовок", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Первая книга",
        isActive: true,
        chapters: [{ title: "Глава А", wordCount: 3 }],
        activeChapterIndex: 0,
      },
      {
        id: BOOK_B,
        title: "Вторая книга",
        chapters: [{ title: "Глава Б", wordCount: 4 }],
        activeChapterIndex: 0,
      },
    ]);

    renderApp(server);
    expect(await screen.findByText("Глава А")).toBeInTheDocument();
    expect(headerBookTitle()).toBe("Первая книга");

    // Активная книга стоит первой карточкой и поднимается анимацией макета.
    expect(bookRows()[0]).toHaveClass("book", "book-rising", "lamp-active");
    expect(bookRows()[1]).toHaveClass("book", "lamp-shadow-card");

    await user.click(bookButton("Вторая книга", /^Выбрать/u));

    await waitFor(() => {
      expect(bookBadge("Вторая книга")).not.toBeNull();
    });
    expect(bookBadge("Первая книга")).toBeNull();
    // После выбора активная книга поднимается наверх и остаётся одна.
    expect(bookRows()[0]).toContainElement(bookCard("Вторая книга"));
    expect(bookRows()[0]).toHaveClass("book", "book-rising", "lamp-active");
    expect(bookRows()[1]).toHaveClass("book", "lamp-shadow-card");
    expect(screen.getAllByText("Вторая книга")).not.toHaveLength(0);
    expect(
      within(bookCard("Первая книга")).getByRole("button", { name: /^Выбрать/u }),
    ).toBeInTheDocument();
    expect(server.snapshot().activeBookId).toBe(BOOK_B);
    expect(
      server.callsTo("POST", `/api/books/${BOOK_B}/activate`),
    ).toHaveLength(1);
    await waitFor(() => {
      expect(headerBookTitle()).toBe("Вторая книга");
    });

    // Повторное открытие TMA сохраняет выбор сервера.
    cleanup();
    renderApp(server);
    await findBookCard("Вторая книга");
    expect(bookBadge("Вторая книга")).not.toBeNull();
    expect(bookBadge("Первая книга")).toBeNull();
  });

  it("активация книги обновляет снимки books, structure и session в кэше", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Первая книга",
        isActive: true,
        chapters: [{ title: "Глава А", wordCount: 3 }],
        activeChapterIndex: 0,
      },
      {
        id: BOOK_B,
        title: "Вторая книга",
        chapters: [{ title: "Глава Б", wordCount: 4 }],
        activeChapterIndex: 0,
      },
    ]);
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(queryKeys.books, server.snapshot());
    queryClient.setQueryData(queryKeys.session, {
      ...TEST_SESSION_INFO,
      activeBook: { id: BOOK_A, title: "Первая книга" },
      activeChapter: null,
    });
    for (const book of server.books) {
      queryClient.setQueryData(queryKeys.structure(book.id), {
        book: { ...book },
        activeChapterId: server.chaptersOf(book.id)[0]?.id ?? null,
        chapters: server.chaptersOf(book.id),
        totalWords: server
          .chaptersOf(book.id)
          .reduce((sum, chapter) => sum + chapter.wordCount, 0),
      });
    }

    renderTocWithCache(server, queryClient);
    await findBookCard("Вторая книга");
    await user.click(bookButton("Вторая книга", /^Выбрать/u));

    await waitFor(() => {
      expect(
        queryClient.getQueryData<{ activeBookId: string | null }>(
          queryKeys.books,
        )?.activeBookId,
      ).toBe(BOOK_B);
    });
    expect(
      (
        queryClient.getQueryData<{ book: { isActive: boolean } }>(
          queryKeys.structure(BOOK_A),
        )?.book.isActive
      ),
    ).toBe(false);
    expect(
      (
        queryClient.getQueryData<{ book: { isActive: boolean } }>(
          queryKeys.structure(BOOK_B),
        )?.book.isActive
      ),
    ).toBe(true);
    expect(
      (
        queryClient.getQueryData<{ activeBook: { id: string } | null }>(
          queryKeys.session,
        )?.activeBook?.id
      ),
    ).toBe(BOOK_B);
  });

  it("активация книги без загруженной структуры сбрасывает чужую главу и синхронизирует сессию после загрузки структуры", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Первая книга",
        isActive: true,
        chapters: [{ title: "Глава А", wordCount: 3 }],
        activeChapterIndex: 0,
      },
      {
        id: BOOK_B,
        title: "Вторая книга",
        chapters: [{ title: "Глава Б", wordCount: 4 }],
        activeChapterIndex: 0,
      },
    ]);
    const chapterA = server.chaptersOf(BOOK_A)[0];
    const chapterB = server.chaptersOf(BOOK_B)[0];
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(queryKeys.books, server.snapshot());
    queryClient.setQueryData(queryKeys.session, {
      ...TEST_SESSION_INFO,
      activeBook: { id: BOOK_A, title: "Первая книга" },
      activeChapter: {
        id: chapterA?.id ?? "",
        title: "Глава А",
        position: 0,
      },
    });
    queryClient.setQueryData(queryKeys.structure(BOOK_A), {
      book: { ...server.books[0] },
      activeChapterId: chapterA?.id ?? null,
      chapters: server.chaptersOf(BOOK_A),
      totalWords: 3,
    });
    const structureGate = deferred<void>();
    server.before = async (call) => {
      if (
        call.method === "GET" &&
        call.url === `/api/books/${BOOK_B}/chapters`
      ) {
        await structureGate.promise;
      }
    };

    renderTocWithCache(server, queryClient);
    await findBookCard("Вторая книга");
    await user.click(bookButton("Вторая книга", /^Выбрать/u));

    await waitFor(() => {
      expect(
        queryClient.getQueryData<SessionInfo>(queryKeys.session)?.activeBook?.id,
      ).toBe(BOOK_B);
    });
    // Структура второй книги ещё не пришла: активная глава прежней книги
    // не должна остаться в сессии.
    expect(
      queryClient.getQueryData<SessionInfo>(queryKeys.session)?.activeChapter,
    ).toBeNull();

    structureGate.resolve();
    await waitFor(() => {
      expect(
        queryClient.getQueryData<SessionInfo>(queryKeys.session)?.activeChapter
          ?.id,
      ).toBe(chapterB?.id);
    });
  });

  it("ошибка переключения книги показывает сообщение, список не меняется", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
      { id: BOOK_B, title: "Вторая книга" },
    ]);
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.url === `/api/books/${BOOK_B}/activate`
      ) {
        return apiError(500, "internal_error", "Не удалось переключить книгу.");
      }
      return undefined;
    };

    renderApp(server);
    await findBookCard("Вторая книга");
    await user.click(bookButton("Вторая книга", /^Выбрать/u));

    expect(
      await screen.findByText("Не удалось переключить книгу."),
    ).toBeInTheDocument();
    expect(bookBadge("Первая книга")).not.toBeNull();
    expect(bookBadge("Вторая книга")).toBeNull();
    expect(server.snapshot().activeBookId).toBe(BOOK_A);
  });

  it("переименовывает книгу в шторке: текущее название, PATCH /api/books/:id и обновление кэшей", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Старая книга",
        isActive: true,
        chapters: [{ title: "Глава А", wordCount: 3 }],
        activeChapterIndex: 0,
      },
      { id: BOOK_B, title: "Вторая книга" },
    ]);
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(queryKeys.books, server.snapshot());
    queryClient.setQueryData(queryKeys.session, {
      ...TEST_SESSION_INFO,
      activeBook: { id: BOOK_A, title: "Старая книга" },
    });
    for (const book of server.books) {
      queryClient.setQueryData(queryKeys.structure(book.id), {
        book: { ...book },
        activeChapterId: server.chaptersOf(book.id)[0]?.id ?? null,
        chapters: server.chaptersOf(book.id),
        totalWords: server
          .chaptersOf(book.id)
          .reduce((sum, chapter) => sum + chapter.wordCount, 0),
      });
    }

    renderTocWithCache(server, queryClient);
    await findBookCard("Старая книга");
    const dialog = await openBookRename("Старая книга");
    const input = within(dialog).getByLabelText("Новое название книги");
    expect(input).toHaveValue("Старая книга");

    const gate = deferred<void>();
    server.before = async (call) => {
      if (call.method === "PATCH" && call.url === `/api/books/${BOOK_A}`) {
        await gate.promise;
      }
    };

    fireEvent.change(input, { target: { value: "Новая книга" } });
    const form = within(dialog)
      .getByRole("button", { name: "Сохранить" })
      .closest("form");
    if (!form) {
      throw new Error("Форма переименования книги не найдена.");
    }
    fireEvent.submit(form);
    fireEvent.submit(form);

    const save = within(dialog).getByRole("button", { name: "Сохранить" });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute("aria-busy", "true");
    expect(input).toBeDisabled();
    await waitFor(() => {
      expect(server.callsTo("PATCH", `/api/books/${BOOK_A}`)).toHaveLength(1);
    });

    gate.resolve();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(await findBookCard("Новая книга")).toBeInTheDocument();
    expect(bookBadge("Новая книга")).not.toBeNull();
    expect(hasBookTitle("Старая книга")).toBe(false);

    const [patch] = server.callsTo("PATCH", `/api/books/${BOOK_A}`);
    expect(patch?.body).toEqual({ title: "Новая книга" });
    expect(patch?.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    expect(patch?.headers.get(INIT_DATA_HEADER)).toBe(TEST_INIT_DATA);

    await waitFor(() => {
      expect(
        queryClient
          .getQueryData<{ books: Array<{ id: string; title: string }> }>(
            queryKeys.books,
          )
          ?.books.find((entry) => entry.id === BOOK_A)?.title,
      ).toBe("Новая книга");
    });
    expect(
      (
        queryClient.getQueryData<{ book: { title: string } }>(
          queryKeys.structure(BOOK_A),
        )?.book.title
      ),
    ).toBe("Новая книга");
    expect(
      (
        queryClient.getQueryData<{ activeBook: { title: string } | null }>(
          queryKeys.session,
        )?.activeBook?.title
      ),
    ).toBe("Новая книга");
  });

  it("ошибки переименования книги (400/404/409/503/сеть) показывают русский текст и сохраняют ввод", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Старая книга", isActive: true },
    ]);
    let mode: "404" | "409" | "503" | "network" | "ok" | "none" = "none";
    server.override = (call) => {
      if (call.method !== "PATCH" || call.url !== `/api/books/${BOOK_A}`) {
        return undefined;
      }
      if (mode === "404") {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      if (mode === "409") {
        return apiError(409, "busy", "Запрос уже выполняется. Попробуйте ещё раз.");
      }
      if (mode === "503") {
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      if (mode === "network") {
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };

    renderApp(server);
    await findBookCard("Старая книга");
    const dialog = await openBookRename("Старая книга");
    const input = within(dialog).getByLabelText("Новое название книги");
    const save = within(dialog).getByRole("button", { name: "Сохранить" });

    // Пустое название отклоняет сервер, ввод остаётся пустым и не теряется.
    fireEvent.change(input, { target: { value: "" } });
    await user.click(save);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      BOOK_REQUIRED,
    );
    expect(input).toHaveValue("");

    fireEvent.change(input, { target: { value: "Новая книга" } });
    mode = "404";
    await user.click(save);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      NOT_FOUND_MESSAGE,
    );
    expect(input).toHaveValue("Новая книга");

    mode = "409";
    await user.click(save);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Запрос уже выполняется. Попробуйте ещё раз.",
    );
    expect(input).toHaveValue("Новая книга");

    mode = "503";
    await user.click(save);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Сервис временно недоступен.",
    );
    expect(input).toHaveValue("Новая книга");

    mode = "network";
    await user.click(save);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Нет соединения с сервером. Проверьте сеть.",
    );
    expect(input).toHaveValue("Новая книга");
    expect(hasBookTitle("Новая книга")).toBe(false);

    mode = "ok";
    await user.click(save);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(await findBookCard("Новая книга")).toBeInTheDocument();
  });

  it("показывает «Удалить?» в шторке книги, закрывает по «Отмене» и держит одно подтверждение", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
      { id: BOOK_B, title: "Вторая книга" },
    ]);

    renderApp(server);
    await findBookCard("Первая книга");

    const actions = await openBookActions("Первая книга");
    expect(actions).toHaveClass("sheet__panel", "theme-menu");
    expect(actions.parentElement).toHaveClass("sheet", "action-sheet");
    expect(
      within(actions).getByRole("button", { name: "Переименовать" }),
    ).toBeInTheDocument();
    expect(
      within(actions).queryByRole("button", { name: "Да" }),
    ).toBeNull();
    await user.click(within(actions).getByRole("button", { name: "Удалить" }));
    const deleteDialog = await screen.findByRole("dialog", {
      name: "Удалить книгу",
    });
    const firstGroup = within(deleteDialog).getByRole("group", {
      name: "Удаление книги «Первая книга»",
    });
    expect(within(firstGroup).getByText("Удалить?")).toBeInTheDocument();
    expect(
      within(firstGroup).getByRole("button", { name: "Да" }),
    ).toHaveClass("button", "button--danger");
    expect(
      within(firstGroup).getByRole("button", { name: "Отмена" }),
    ).toHaveClass("button", "button--secondary");
    expect(within(deleteDialog).queryByRole("textbox")).toBeNull();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);

    await user.click(
      within(firstGroup).getByRole("button", { name: "Отмена" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Удалить?")).toBeNull();

    const secondDialog = await openBookDelete("Вторая книга");
    expect(
      within(secondDialog).getByRole("group", {
        name: "Удаление книги «Вторая книга»",
      }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Удалить?")).toHaveLength(1);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.click(
      within(secondDialog).getByRole("button", { name: "Отмена" }),
    );
    expect(screen.queryByText("Удалить?")).toBeNull();
    expect(server.callsTo("DELETE", /\/api\/books\//u)).toHaveLength(0);
    expect(bookRows()).toHaveLength(2);
  });

  it("удаляет книгу по «Да», обновляет список, чистит structure/chapter и инвалидирует books/session/черновики", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Первая книга",
        isActive: true,
        chapters: [{ title: "Глава А", wordCount: 5 }],
        activeChapterIndex: 0,
      },
      { id: BOOK_B, title: "Вторая книга" },
    ]);
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(queryKeys.books, server.snapshot());
    queryClient.setQueryData(queryKeys.session, TEST_SESSION_INFO);
    queryClient.setQueryData(queryKeys.structure(BOOK_A), {
      book: { ...server.books[0] },
      activeChapterId: chapterId,
      chapters: server.chaptersOf(BOOK_A),
      totalWords: 5,
    });
    queryClient.setQueryData(queryKeys.chapter(chapterId), { chapter: {} });
    queryClient.setQueryData(dictationTextsQueryKey, { items: [] });

    renderTocWithCache(server, queryClient);
    expect(await findBookCard("Первая книга")).toBeInTheDocument();
    const initialListCalls = server.callsTo("GET", "/api/books").length;

    const deleteDialog = await openBookDelete("Первая книга");
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );

    await waitFor(() => {
      expect(hasBookTitle("Первая книга")).toBe(false);
    });
    expect(await findBookCard("Вторая книга")).toBeInTheDocument();
    expect(bookBadge("Вторая книга")).toBeNull();
    expect(
      within(bookCard("Вторая книга")).getByRole("button", { name: "Выбрать" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Удалить?")).toBeNull();

    const [call] = server.callsTo("DELETE", /\/api\/books\//u);
    expect(call?.url).toBe(`/api/books/${BOOK_A}`);
    expect(call?.body).toBeUndefined();
    expect(call?.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    expect(call?.headers.get(INIT_DATA_HEADER)).toBe(TEST_INIT_DATA);
    expect(server.callsTo("GET", "/api/books").length).toBeGreaterThan(
      initialListCalls,
    );
    expect(
      queryClient.getQueryData(queryKeys.structure(BOOK_A)),
    ).toBeUndefined();
    expect(
      queryClient.getQueryData(queryKeys.chapter(chapterId)),
    ).toBeUndefined();
    expect(
      queryClient.getQueryState(dictationTextsQueryKey)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(queryKeys.session)?.isInvalidated,
    ).toBe(true);
  });

  it("удаление книги без загруженной структуры удаляет или инвалидирует кэши её глав", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Первая книга",
        isActive: true,
        chapters: [{ title: "Глава А", wordCount: 5 }],
        activeChapterIndex: 0,
      },
      { id: BOOK_B, title: "Вторая книга" },
    ]);
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    server.override = (call) => {
      if (
        call.method === "GET" &&
        call.url === `/api/books/${BOOK_A}/chapters`
      ) {
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      return undefined;
    };
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(queryKeys.books, server.snapshot());
    queryClient.setQueryData(queryKeys.session, TEST_SESSION_INFO);
    queryClient.setQueryData(queryKeys.chapter(chapterId), {
      book: { ...server.books[0] },
      chapter: {
        ...server.chaptersOf(BOOK_A)[0],
        text: "Текст главы.",
      },
      activeChapterId: chapterId,
    });

    renderTocWithCache(server, queryClient);
    expect(await findBookCard("Первая книга")).toBeInTheDocument();
    expect(
      await screen.findByText("Сервис временно недоступен."),
    ).toBeInTheDocument();
    expect(
      queryClient.getQueryData(queryKeys.structure(BOOK_A)),
    ).toBeUndefined();

    const deleteDialog = await openBookDelete("Первая книга");
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );

    await waitFor(() => {
      expect(hasBookTitle("Первая книга")).toBe(false);
    });
    const chapterState = queryClient.getQueryState(
      queryKeys.chapter(chapterId),
    );
    expect(
      chapterState === undefined || chapterState.isInvalidated,
    ).toBe(true);
  });

  it("удаление последней активной книги показывает пустое состояние", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Единственная книга", isActive: true },
    ]);

    renderApp(server);
    await findBookCard("Единственная книга");
    const deleteDialog = await openBookDelete("Единственная книга");
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );

    expect(await screen.findByText("У вас пока нет книг")).toBeInTheDocument();
    expect(hasBookTitle("Единственная книга")).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Удалить?")).toBeNull();
    expect(screen.getByText("0 книг")).toBeInTheDocument();
  });

  it("блокирует кнопки на время запроса и не отправляет повторное удаление книги", async () => {
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
    ]);
    const gate = deferred<void>();
    server.before = async (call) => {
      if (call.method === "DELETE" && call.url === `/api/books/${BOOK_A}`) {
        await gate.promise;
      }
    };

    renderApp(server);
    await findBookCard("Первая книга");
    const deleteDialog = await openBookDelete("Первая книга");
    const yes = within(deleteDialog).getByRole("button", { name: "Да" });
    fireEvent.click(yes);
    fireEvent.click(yes);

    await waitFor(() => {
      expect(within(deleteDialog).getByRole("button", { name: "Да" })).toBeDisabled();
    });
    expect(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    ).toHaveAttribute("aria-busy", "true");
    expect(
      within(deleteDialog).getByRole("button", { name: "Отмена" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Новая книга" })).toBeDisabled();
    expect(server.callsTo("DELETE", /\/api\/books\//u)).toHaveLength(1);

    gate.resolve();
    await waitFor(() => {
      expect(hasBookTitle("Первая книга")).toBe(false);
    });
    expect(server.callsTo("DELETE", /\/api\/books\//u)).toHaveLength(1);
  });

  it("404 при удалении книги показывает «Не найдено.», обновляет список и не предлагает повтор", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
      { id: BOOK_B, title: "Вторая книга" },
    ]);

    renderApp(server);
    await findBookCard("Первая книга");
    // Книгу уже удалили в другой сессии: сервер ответит 404, а список — без неё.
    server.books = server.books.filter((entry) => entry.id !== BOOK_A);
    const initialListCalls = server.callsTo("GET", "/api/books").length;

    const deleteDialog = await openBookDelete("Первая книга");
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );

    expect(
      await screen.findByText(NOT_FOUND_MESSAGE),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(hasBookTitle("Первая книга")).toBe(false);
    });
    expect(await findBookCard("Вторая книга")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Удалить?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
    expect(server.callsTo("DELETE", /\/api\/books\//u)).toHaveLength(1);
    expect(server.callsTo("GET", "/api/books").length).toBeGreaterThan(
      initialListCalls,
    );
  });

  it("503 оставляет книгу на месте и позволяет повторить удаление", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
    ]);
    let fail = true;
    server.override = (call) => {
      if (
        fail &&
        call.method === "DELETE" &&
        call.url === `/api/books/${BOOK_A}`
      ) {
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      return undefined;
    };

    renderApp(server);
    await findBookCard("Первая книга");
    const deleteDialog = await openBookDelete("Первая книга");
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );

    expect(
      await within(deleteDialog).findByRole("alert"),
    ).toHaveTextContent("Сервис временно недоступен.");
    expect(await findBookCard("Первая книга")).toBeInTheDocument();
    expect(within(deleteDialog).getByText("Удалить?")).toBeInTheDocument();
    expect(server.callsTo("DELETE", /\/api\/books\//u)).toHaveLength(1);

    fail = false;
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );
    expect(await screen.findByText("У вас пока нет книг")).toBeInTheDocument();
    expect(server.callsTo("DELETE", /\/api\/books\//u)).toHaveLength(2);
  });

  it("сетевая ошибка оставляет книгу на месте и позволяет повторить удаление", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
    ]);
    let fail = true;
    server.override = (call) => {
      if (
        fail &&
        call.method === "DELETE" &&
        call.url === `/api/books/${BOOK_A}`
      ) {
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };

    renderApp(server);
    await findBookCard("Первая книга");
    const deleteDialog = await openBookDelete("Первая книга");
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );

    expect(
      await within(deleteDialog).findByRole("alert"),
    ).toHaveTextContent("Нет соединения с сервером. Проверьте сеть.");
    expect(await findBookCard("Первая книга")).toBeInTheDocument();
    expect(within(deleteDialog).getByText("Удалить?")).toBeInTheDocument();

    fail = false;
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );
    expect(await screen.findByText("У вас пока нет книг")).toBeInTheDocument();
    expect(server.callsTo("DELETE", /\/api\/books\//u)).toHaveLength(2);
  });
});

describe("«Оглавление»: главы книги", () => {
  it("пустая книга показывает точный текст без глав и фокусирует форму добавления", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Пустая повесть", isActive: true },
    ]);

    renderApp(server);

    expect(await screen.findByText("В этой книге пока нет глав — добавьте первую, чтобы начать диктовку.")).toBeInTheDocument();
    expect(chapterRows()).toHaveLength(0);

    await user.click(
      screen.getByRole("button", { name: "Добавить главу" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Добавить главу" });
    expect(within(dialog).getByLabelText("Название главы")).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("добавляет главу через форму: POST с Idempotency-Key, новая глава активна, обновляются структура/книги/сессия", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 10 }],
        activeChapterIndex: 0,
      },
    ]);
    const existingId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(queryKeys.books, server.snapshot());
    queryClient.setQueryData(queryKeys.session, {
      ...TEST_SESSION_INFO,
      activeBook: { id: BOOK_A, title: "Повесть" },
      activeChapter: { id: existingId, title: "Начало", position: 0 },
    });
    queryClient.setQueryData(queryKeys.structure(BOOK_A), {
      book: { ...server.books[0] },
      activeChapterId: existingId,
      chapters: server.chaptersOf(BOOK_A),
      totalWords: 10,
    });

    renderTocWithCache(server, queryClient);
    await screen.findByText("Начало");
    const initialStructureCalls = server.callsTo(
      "GET",
      `/api/books/${BOOK_A}/chapters`,
    ).length;

    const dialog = await openAddChapterSheet(user, "Повесть");
    await user.type(
      within(dialog).getByLabelText("Название главы"),
      "Развязка",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Добавить главу" }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(await screen.findByText("Развязка")).toBeInTheDocument();
    const createdRow = chapterRow("Развязка");
    expect(within(createdRow).getByText("Активная")).toBeInTheDocument();
    expect(within(createdRow).getByText("0 слов")).toBeInTheDocument();
    expect(
      within(bookCard("Повесть")).getByText("2 главы · 10 слов"),
    ).toBeInTheDocument();
    expect(chapterRow("Начало")).toBeInTheDocument();

    const [create] = server.callsTo(
      "POST",
      `/api/books/${BOOK_A}/chapters`,
    );
    expect(create?.body).toEqual({ title: "Развязка" });
    expect(create?.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    const created = server.chaptersOf(BOOK_A).find(
      (chapter) => chapter.title === "Развязка",
    );
    expect(server.activeChapterByBook.get(BOOK_A)).toBe(created?.id);

    // Ответ 201 обновил структуру без второго GET; книги и сессия обновлены.
    expect(
      server.callsTo("GET", `/api/books/${BOOK_A}/chapters`).length,
    ).toBe(initialStructureCalls);
    await waitFor(() => {
      expect(
        queryClient
          .getQueryData<{ activeChapterId: string | null }>(
            queryKeys.structure(BOOK_A),
          )
          ?.activeChapterId,
      ).toBe(created?.id);
    });
    expect(
      (
        queryClient.getQueryData<{ activeChapter: { id: string } | null }>(
          queryKeys.session,
        )?.activeChapter?.id
      ),
    ).toBe(created?.id);
    expect(server.callsTo("GET", "/api/books").length).toBeGreaterThanOrEqual(1);
  });

  it("блокирует кнопку добавления главы на время запроса и не отправляет дубль", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Повесть", isActive: true },
    ]);
    const gate = deferred<void>();
    server.before = async (call) => {
      if (
        call.method === "POST" &&
        call.url === `/api/books/${BOOK_A}/chapters`
      ) {
        await gate.promise;
      }
    };

    renderApp(server);
    await screen.findByText("В этой книге пока нет глав — добавьте первую, чтобы начать диктовку.");
    const dialog = await openAddChapterSheet(user, "Повесть");
    await user.type(
      within(dialog).getByLabelText("Название главы"),
      "Развязка",
    );
    const form = within(dialog)
      .getByRole("button", { name: "Добавить главу" })
      .closest("form");
    if (!form) {
      throw new Error("Форма добавления главы не найдена.");
    }
    fireEvent.submit(form);
    fireEvent.submit(form);

    const pendingButton = within(dialog).getByRole("button", {
      name: "Добавить главу",
    });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByLabelText("Название главы")).toBeDisabled();
    await waitFor(() => {
      expect(
        server.callsTo("POST", `/api/books/${BOOK_A}/chapters`),
      ).toHaveLength(1);
    });

    gate.resolve();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(await screen.findByText("Развязка")).toBeInTheDocument();
    expect(server.callsTo("POST", `/api/books/${BOOK_A}/chapters`)).toHaveLength(1);
  });

  it("ошибки добавления главы (400, 404, 409, 503, сеть) показывают русский текст и сохраняют ввод", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Повесть", isActive: true },
    ]);
    let mode: "404" | "409" | "503" | "network" | "single" | "ok" | "none" =
      "none";
    server.override = (call) => {
      if (
        call.method !== "POST" ||
        call.url !== `/api/books/${BOOK_A}/chapters`
      ) {
        return undefined;
      }
      if (mode === "404") {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      if (mode === "409") {
        return apiError(409, "busy", "Запрос уже выполняется. Попробуйте ещё раз.");
      }
      if (mode === "503") {
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      if (mode === "network") {
        throw new TypeError("Failed to fetch");
      }
      if (mode === "single") {
        return apiError(400, "validation_error", CHAPTER_SINGLE_LINE);
      }
      return undefined;
    };

    renderApp(server);
    await screen.findByText("В этой книге пока нет глав — добавьте первую, чтобы начать диктовку.");
    const dialog = await openAddChapterSheet(user, "Повесть");
    const input = within(dialog).getByLabelText("Название главы");
    const submit = within(dialog).getByRole("button", {
      name: "Добавить главу",
    });

    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      CHAPTER_REQUIRED,
    );
    expect(input).toHaveValue("");

    const longTitle = "а".repeat(201);
    fireEvent.change(input, { target: { value: longTitle } });
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      CHAPTER_TOO_LONG,
    );
    expect(input).toHaveValue(longTitle);

    fireEvent.change(input, { target: { value: "Развязка" } });
    mode = "404";
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      NOT_FOUND_MESSAGE,
    );
    expect(input).toHaveValue("Развязка");

    mode = "409";
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Запрос уже выполняется. Попробуйте ещё раз.",
    );
    expect(input).toHaveValue("Развязка");

    mode = "503";
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Сервис временно недоступен.",
    );
    expect(input).toHaveValue("Развязка");

    mode = "network";
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Нет соединения с сервером. Проверьте сеть.",
    );
    expect(input).toHaveValue("Развязка");
    const retryCalls = server
      .callsTo("POST", `/api/books/${BOOK_A}/chapters`)
      .slice(-3);
    expect(
      new Set(
        retryCalls.map((call) => call.headers.get(IDEMPOTENCY_HEADER)),
      ).size,
    ).toBe(1);

    mode = "single";
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      CHAPTER_SINGLE_LINE,
    );
    expect(input).toHaveValue("Развязка");

    mode = "ok";
    await user.click(submit);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(await screen.findByText("Развязка")).toBeInTheDocument();
  });

  it("переименовывает главу через форму с текущим названием, сохраняя порядок и активную главу", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 120 },
          { title: "Финал", wordCount: 30 },
        ],
        activeChapterIndex: 1,
      },
    ]);
    const firstId = server.chaptersOf(BOOK_A)[0]?.id ?? "";

    renderApp(server);
    await screen.findByText("Начало");
    const initialStructureCalls = server.callsTo(
      "GET",
      `/api/books/${BOOK_A}/chapters`,
    ).length;

    const dialog = await openChapterRename("Начало");
    const input = within(dialog).getByLabelText("Новое название главы");
    expect(input).toHaveValue("Начало");

    const gate = deferred<void>();
    server.before = async (call) => {
      if (
        call.method === "PATCH" &&
        call.url === `/api/chapters/${firstId}`
      ) {
        await gate.promise;
      }
    };

    fireEvent.change(input, { target: { value: "Глава первая" } });
    const form = within(dialog)
      .getByRole("button", { name: "Сохранить" })
      .closest("form");
    if (!form) {
      throw new Error("Форма переименования главы не найдена.");
    }
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(
      within(dialog).getByRole("button", { name: "Сохранить" }),
    ).toBeDisabled();
    await waitFor(() => {
      expect(server.callsTo("PATCH", `/api/chapters/${firstId}`)).toHaveLength(1);
    });

    gate.resolve();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(await screen.findByText("Глава первая")).toBeInTheDocument();
    expect(screen.queryByText("Начало")).toBeNull();
    expect(chapterLabels()).toEqual([
      "Глава 1: Глава первая",
      "Глава 2: Финал",
    ]);
    expect(
      within(chapterRow("Глава первая")).getByText("120 слов"),
    ).toBeInTheDocument();
    expect(within(chapterRow("Финал")).getByText("Активная")).toBeInTheDocument();
    expect(
      within(bookCard("Повесть")).getByText("2 главы · 150 слов"),
    ).toBeInTheDocument();

    const [patch] = server.callsTo("PATCH", `/api/chapters/${firstId}`);
    expect(patch?.body).toEqual({ title: "Глава первая" });
    expect(
      server.callsTo("GET", `/api/books/${BOOK_A}/chapters`).length,
    ).toBe(initialStructureCalls);
    expect(server.chaptersOf(BOOK_A).map((chapter) => chapter.position)).toEqual([
      0, 1,
    ]);
  });

  it("ошибки переименования главы (400/404/409/503/сеть) показывают русский текст и сохраняют ввод", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 10 }],
        activeChapterIndex: 0,
      },
    ]);
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    let mode: "404" | "409" | "503" | "network" | "single" | "ok" | "none" =
      "none";
    server.override = (call) => {
      if (call.method !== "PATCH" || call.url !== `/api/chapters/${chapterId}`) {
        return undefined;
      }
      if (mode === "404") {
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      if (mode === "409") {
        return apiError(409, "busy", "Запрос уже выполняется. Попробуйте ещё раз.");
      }
      if (mode === "503") {
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      if (mode === "network") {
        throw new TypeError("Failed to fetch");
      }
      if (mode === "single") {
        return apiError(400, "validation_error", CHAPTER_SINGLE_LINE);
      }
      return undefined;
    };

    renderApp(server);
    await screen.findByText("Начало");
    const dialog = await openChapterRename("Начало");
    const input = within(dialog).getByLabelText("Новое название главы");
    const save = within(dialog).getByRole("button", { name: "Сохранить" });

    fireEvent.change(input, { target: { value: "" } });
    await user.click(save);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      CHAPTER_REQUIRED,
    );
    expect(input).toHaveValue("");

    fireEvent.change(input, { target: { value: "Новое имя" } });
    mode = "404";
    await user.click(save);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      NOT_FOUND_MESSAGE,
    );
    expect(input).toHaveValue("Новое имя");

    mode = "409";
    await user.click(save);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Запрос уже выполняется. Попробуйте ещё раз.",
    );
    expect(input).toHaveValue("Новое имя");

    mode = "503";
    await user.click(save);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Сервис временно недоступен.",
    );
    expect(input).toHaveValue("Новое имя");

    mode = "network";
    await user.click(save);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Нет соединения с сервером. Проверьте сеть.",
    );
    expect(input).toHaveValue("Новое имя");

    mode = "single";
    await user.click(save);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      CHAPTER_SINGLE_LINE,
    );
    expect(input).toHaveValue("Новое имя");
    expect(screen.queryByText("Новое имя")).toBeNull();

    mode = "ok";
    await user.click(save);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(await screen.findByText("Новое имя")).toBeInTheDocument();
  });

  it("открывает шторку действий книги contextmenu, Shift+F10, Enter/Space и долгим нажатием", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Повесть", isActive: true },
    ]);

    renderApp(server);
    const card = await findBookCard("Повесть");
    const heading = within(card).getByRole("heading", {
      level: 2,
      name: "Повесть",
    });
    const trigger = heading.closest(".book__head") as HTMLElement;
    expect(trigger).toHaveClass("book__head", "long-press-target");
    expect(trigger).toHaveAttribute("tabindex", "0");

    // Правая кнопка мыши/contextmenu открывает шторку действий книги.
    expect(fireEvent.contextMenu(heading, { button: 2 })).toBe(false);
    let dialog = screen.getByRole("dialog", { name: "Повесть" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveClass("sheet__panel", "theme-menu");
    expect(dialog.parentElement).toHaveClass("sheet", "action-sheet");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(
      within(dialog).getByRole("button", { name: "Переименовать" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Удалить" }),
    ).toHaveClass("action-sheet__item--danger");
    for (const forbidden of [
      "Сделать активной",
      "Открыть",
      "Выше",
      "Ниже",
      "Главы",
    ]) {
      expect(
        within(dialog).queryByRole("button", { name: forbidden }),
      ).toBeNull();
    }
    // Два пункта и кнопка «Закрыть» — ничего лишнего.
    expect(within(dialog).getAllByRole("button")).toHaveLength(3);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    // Shift+F10 открывает ту же шторку; фокус возвращается на триггер.
    trigger.focus();
    fireEvent.keyDown(heading, { key: "F10", shiftKey: true });
    dialog = screen.getByRole("dialog", { name: "Повесть" });
    await user.click(within(dialog).getByRole("button", { name: "Закрыть" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.keyDown(heading, { key: "ContextMenu" });
    expect(screen.getByRole("dialog", { name: "Повесть" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });

    // Enter/Space на книге без основного действия открывают шторку действий.
    fireEvent.keyDown(heading, { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Повесть" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyUp(heading, { key: "Enter" });

    fireEvent.keyDown(heading, { key: " " });
    expect(screen.getByRole("dialog", { name: "Повесть" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyUp(heading, { key: " " });

    // Долгое нажатие ≈500 мс открывает шторку, короткий тап — нет.
    vi.useFakeTimers();
    pointerDown(heading);
    await advanceFakeTimers(100);
    fireEvent.pointerUp(heading);
    await advanceFakeTimers(LONG_PRESS_DELAY_MS);
    expect(screen.queryByRole("dialog")).toBeNull();

    pointerDown(heading);
    await advanceFakeTimers(LONG_PRESS_DELAY_MS - 1);
    expect(screen.queryByRole("dialog")).toBeNull();
    await advanceFakeTimers(1);
    expect(screen.getByRole("dialog", { name: "Повесть" })).toBeInTheDocument();
    fireEvent.pointerUp(heading);
    expect(screen.getByRole("dialog", { name: "Повесть" })).toBeInTheDocument();
    finishFakeTimers();
  });

  it("открывает шторку действий главы contextmenu, Shift+F10, Enter/Space и долгим нажатием", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 10 }],
        activeChapterIndex: 0,
      },
    ]);

    renderTocWithCache(server, createAppQueryClient());
    await screen.findByText("Начало");
    const trigger = chapterRowButton("Начало");
    expect(trigger).toHaveClass(
      "chapter__button",
      "theme-paper-btn",
      "long-press-target",
    );

    expect(fireEvent.contextMenu(trigger, { button: 2 })).toBe(false);
    let dialog = screen.getByRole("dialog", { name: "Начало" });
    expect(dialog).toHaveClass("sheet__panel", "theme-menu");
    expect(dialog.parentElement).toHaveClass("sheet", "action-sheet");
    for (const label of ["Переименовать", "Удалить", "Выше", "Ниже"]) {
      expect(
        within(dialog).getByRole("button", { name: label }),
      ).toBeInTheDocument();
    }
    for (const forbidden of ["Сделать активной", "Открыть", "Главы"]) {
      expect(
        within(dialog).queryByRole("button", { name: forbidden }),
      ).toBeNull();
    }
    expect(within(dialog).getAllByRole("button")).toHaveLength(5);
    expect(within(dialog).getByRole("button", { name: "Выше" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Ниже" })).toBeDisabled();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    trigger.focus();
    fireEvent.keyDown(trigger, { key: "F10", shiftKey: true });
    dialog = screen.getByRole("dialog", { name: "Начало" });
    await user.click(within(dialog).getByRole("button", { name: "Закрыть" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.keyDown(trigger, { key: "ContextMenu" });
    expect(screen.getByRole("dialog", { name: "Начало" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });

    // Долгий Enter/Space (≥500 мс) открывает шторку, не открывая главу.
    vi.useFakeTimers();
    fireEvent.keyDown(trigger, { key: "Enter" });
    await advanceFakeTimers(LONG_PRESS_DELAY_MS);
    expect(screen.getByRole("dialog", { name: "Начало" })).toBeInTheDocument();
    fireEvent.keyUp(trigger, { key: "Enter" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.keyDown(trigger, { key: " " });
    await advanceFakeTimers(LONG_PRESS_DELAY_MS);
    expect(screen.getByRole("dialog", { name: "Начало" })).toBeInTheDocument();
    fireEvent.keyUp(trigger, { key: " " });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    // Долгое нажатие указателем ≈500 мс; короткий тап шторку не открывает.
    pointerDown(trigger);
    await advanceFakeTimers(100);
    fireEvent.pointerUp(trigger);
    await advanceFakeTimers(LONG_PRESS_DELAY_MS);
    expect(screen.queryByRole("dialog")).toBeNull();

    pointerDown(trigger);
    await advanceFakeTimers(LONG_PRESS_DELAY_MS - 1);
    expect(screen.queryByRole("dialog")).toBeNull();
    await advanceFakeTimers(1);
    expect(screen.getByRole("dialog", { name: "Начало" })).toBeInTheDocument();
    fireEvent.pointerUp(trigger);
    expect(screen.getByRole("dialog", { name: "Начало" })).toBeInTheDocument();
    finishFakeTimers();
  });

  it("короткие Enter/Space по строке главы открывают главу без шторки действий", async () => {
    for (const key of ["Enter", " "]) {
      const server = new FakeTocServer([
        {
          id: BOOK_A,
          title: "Повесть",
          isActive: true,
          chapters: [{ title: "Начало", wordCount: 10 }],
          activeChapterIndex: 0,
        },
      ]);
      const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
      const queryClient = createAppQueryClient();
      const { router } = renderTocWithCache(server, queryClient);
      await screen.findByText("Начало");
      const trigger = chapterRowButton("Начало");
      trigger.focus();
      fireEvent.keyDown(trigger, { key });
      fireEvent.keyUp(trigger, { key });

      await waitFor(() => {
        expect(router.state.location.pathname).toBe("/");
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        server.callsTo("POST", `/api/chapters/${chapterId}/activate`),
      ).toHaveLength(1);
      cleanup();
    }
  });

  it("«выше»/«ниже» меняют порядок, оставляют позиции 0…N-1 и блокируют границы", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Пролог", wordCount: 5 },
          { title: "Основная часть", wordCount: 50 },
          { title: "Эпилог", wordCount: 5 },
        ],
        activeChapterIndex: 2,
      },
    ]);
    const middleId = server.chaptersOf(BOOK_A)[1]?.id ?? "";

    renderApp(server);
    await screen.findByText("Основная часть");
    expect(chapterLabels()).toEqual([
      "Глава 1: Пролог",
      "Глава 2: Основная часть",
      "Глава 3: Эпилог",
    ]);

    let actions = await openChapterActions("Пролог");
    expect(within(actions).getByRole("button", { name: "Выше" })).toBeDisabled();
    expect(within(actions).getByRole("button", { name: "Ниже" })).toBeEnabled();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    actions = await openChapterActions("Эпилог");
    expect(within(actions).getByRole("button", { name: "Ниже" })).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    actions = await openChapterActions("Основная часть");
    await user.click(within(actions).getByRole("button", { name: "Выше" }));

    await waitFor(() => {
      expect(chapterLabels()).toEqual([
        "Глава 1: Основная часть",
        "Глава 2: Пролог",
        "Глава 3: Эпилог",
      ]);
    });
    const [upCall] = server.callsTo("POST", /\/move$/u);
    expect(upCall?.url).toBe(`/api/chapters/${middleId}/move`);
    expect(upCall?.body).toEqual({ direction: "up" });
    expect(server.chaptersOf(BOOK_A).map((chapter) => chapter.position)).toEqual([
      0, 1, 2,
    ]);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(within(chapterRow("Эпилог")).getByText("Активная")).toBeInTheDocument();

    actions = await openChapterActions("Основная часть");
    expect(within(actions).getByRole("button", { name: "Выше" })).toBeDisabled();
    await user.click(within(actions).getByRole("button", { name: "Ниже" }));

    await waitFor(() => {
      expect(chapterLabels()).toEqual([
        "Глава 1: Пролог",
        "Глава 2: Основная часть",
        "Глава 3: Эпилог",
      ]);
    });
    expect(server.chaptersOf(BOOK_A).map((chapter) => chapter.position)).toEqual([
      0, 1, 2,
    ]);
    expect(within(chapterRow("Эпилог")).getByText("Активная")).toBeInTheDocument();
  });

  it("ошибка перестановки показывает сообщение и не меняет порядок", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 10 },
          { title: "Финал", wordCount: 20 },
        ],
        activeChapterIndex: 0,
      },
    ]);
    server.override = (call) => {
      if (call.method === "POST" && /\/move$/u.test(call.url)) {
        return apiError(500, "internal_error", "Не удалось переставить главу.");
      }
      return undefined;
    };

    renderApp(server);
    await screen.findByText("Финал");
    const actions = await openChapterActions("Финал");
    await user.click(within(actions).getByRole("button", { name: "Выше" }));

    expect(
      await screen.findByText("Не удалось переставить главу."),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(chapterLabels()).toEqual(["Глава 1: Начало", "Глава 2: Финал"]);
    expect(within(chapterRow("Начало")).getByText("Активная")).toBeInTheDocument();
    expect(server.chaptersOf(BOOK_A).map((chapter) => chapter.position)).toEqual([
      0, 1,
    ]);
  });

  it("выбор активной главы открытием строки обновляет структуру и сохраняется на сервере", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 10 },
          { title: "Финал", wordCount: 20 },
        ],
        activeChapterIndex: 0,
      },
    ]);
    const firstId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    const secondId = server.chaptersOf(BOOK_A)[1]?.id ?? "";
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(queryKeys.session, {
      ...TEST_SESSION_INFO,
      activeBook: { id: BOOK_A, title: "Повесть" },
      activeChapter: { id: firstId, title: "Начало", position: 0 },
    });
    const { router } = renderTocWithCache(server, queryClient);
    await screen.findByText("Начало");
    expect(within(chapterRow("Начало")).getByText("Активная")).toBeInTheDocument();

    await user.click(chapterRowButton("Финал"));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/");
    });
    expect(server.activeChapterByBook.get(BOOK_A)).toBe(secondId);
    expect(
      server.callsTo("POST", `/api/chapters/${secondId}/activate`),
    ).toHaveLength(1);
    await waitFor(() => {
      expect(
        queryClient.getQueryData<{ activeChapterId: string | null }>(
          queryKeys.structure(BOOK_A),
        )?.activeChapterId,
      ).toBe(secondId);
      expect(
        queryClient.getQueryData<SessionInfo>(queryKeys.session)?.activeChapter
          ?.id,
      ).toBe(secondId);
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    cleanup();
    renderApp(server);
    await screen.findByText("Финал");
    expect(within(chapterRow("Финал")).getByText("Активная")).toBeInTheDocument();
    expect(within(chapterRow("Начало")).queryByText("Активная")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Сделать активной/u }),
    ).toBeNull();
  });

  it("открытие главы активной книги активирует только главу и ведёт на /", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 10 }],
        activeChapterIndex: 0,
      },
    ]);
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    const queryClient = createAppQueryClient();

    const { router } = renderTocWithCache(server, queryClient);
    await screen.findByText("Начало");

    await user.click(chapterRowButton("Начало"));

    expect(
      await screen.findByRole("heading", { level: 1, name: "Глава" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/");
    });
    expect(server.callsTo("POST", `/api/books/${BOOK_A}/activate`)).toHaveLength(0);
    expect(
      server.callsTo("POST", `/api/chapters/${chapterId}/activate`),
    ).toHaveLength(1);
  });

  it("выбор неактивной книги пилюлей «Выбрать» и открытие её главы активируют книгу, затем главу и ведут на /", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
      {
        id: BOOK_B,
        title: "Вторая книга",
        chapters: [{ title: "Глава второй", wordCount: 7 }],
        activeChapterIndex: 0,
      },
    ]);
    const chapterId = server.chaptersOf(BOOK_B)[0]?.id ?? "";
    const { router } = renderTocWithCache(server, createAppQueryClient());

    expect(await findBookCard("Первая книга")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        within(bookCard("Вторая книга")).getByText("1 глава · 7 слов"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText("Глава второй")).toBeNull();

    await user.click(bookButton("Вторая книга", "Выбрать"));
    expect(await screen.findByText("Глава второй")).toBeInTheDocument();
    await waitFor(() => {
      expect(bookCard("Вторая книга")).toHaveClass("lamp-active");
    });

    await user.click(chapterRowButton("Глава второй"));

    expect(
      await screen.findByRole("heading", { level: 1, name: "Глава" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/");
    });
    const bookIndex = server.calls.findIndex(
      (call) =>
        call.method === "POST" &&
        call.url === `/api/books/${BOOK_B}/activate`,
    );
    const chapterIndex = server.calls.findIndex(
      (call) =>
        call.method === "POST" &&
        call.url === `/api/chapters/${chapterId}/activate`,
    );
    expect(bookIndex).toBeGreaterThanOrEqual(0);
    expect(chapterIndex).toBeGreaterThan(bookIndex);
    expect(server.activeBookId).toBe(BOOK_B);
    expect(server.activeChapterByBook.get(BOOK_B)).toBe(chapterId);
  });

  it("ошибка активации при открытии главы показывает русский текст и не уводит с «Оглавления»", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 10 }],
        activeChapterIndex: 0,
      },
    ]);
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.url === `/api/chapters/${chapterId}/activate`
      ) {
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      return undefined;
    };

    renderApp(server);
    await screen.findByText("Начало");
    await user.click(chapterRowButton("Начало"));

    expect(
      await screen.findByText("Сервис временно недоступен."),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe("/toc");
    expect(
      server.callsTo("POST", `/api/chapters/${chapterId}/activate`),
    ).toHaveLength(1);
  });

  it("ошибка активации книги при выборе пилюлей «Выбрать» не открывает главы и не активирует главу", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      { id: BOOK_A, title: "Первая книга", isActive: true },
      {
        id: BOOK_B,
        title: "Вторая книга",
        chapters: [{ title: "Глава второй", wordCount: 7 }],
        activeChapterIndex: 0,
      },
    ]);
    const chapterId = server.chaptersOf(BOOK_B)[0]?.id ?? "";
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.url === `/api/books/${BOOK_B}/activate`
      ) {
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      return undefined;
    };

    renderApp(server);
    await waitFor(() => {
      expect(
        within(bookCard("Вторая книга")).getByText("1 глава · 7 слов"),
      ).toBeInTheDocument();
    });
    await user.click(bookButton("Вторая книга", "Выбрать"));

    expect(
      await screen.findByText("Сервис временно недоступен."),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe("/toc");
    expect(screen.queryByText("Глава второй")).toBeNull();
    expect(
      server.callsTo("POST", `/api/chapters/${chapterId}/activate`),
    ).toHaveLength(0);
  });

  it("показывает «Удалить?» в шторке главы, закрывает по «Отмене» и держит одно подтверждение", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 10 },
          { title: "Финал", wordCount: 20 },
        ],
        activeChapterIndex: 0,
      },
    ]);

    renderApp(server);
    await screen.findByText("Начало");
    const actions = await openChapterActions("Начало");
    expect(
      within(actions).getByRole("button", { name: "Удалить" }),
    ).toHaveClass("action-sheet__item--danger");
    await user.click(within(actions).getByRole("button", { name: "Удалить" }));
    const deleteDialog = await screen.findByRole("dialog", {
      name: "Удалить главу",
    });
    const firstGroup = within(deleteDialog).getByRole("group", {
      name: "Удаление главы «Начало»",
    });
    expect(within(firstGroup).getByText("Удалить?")).toBeInTheDocument();
    expect(
      within(firstGroup).getByRole("button", { name: "Да" }),
    ).toHaveClass("button--danger");
    expect(
      within(firstGroup).getByRole("button", { name: "Отмена" }),
    ).toHaveClass("button--secondary");
    await user.click(
      within(firstGroup).getByRole("button", { name: "Отмена" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Удалить?")).toBeNull();

    const secondDialog = await openChapterDelete("Финал");
    expect(
      within(secondDialog).getByRole("group", {
        name: "Удаление главы «Финал»",
      }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Удалить?")).toHaveLength(1);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.click(
      within(secondDialog).getByRole("button", { name: "Отмена" }),
    );
    expect(screen.queryByText("Удалить?")).toBeNull();
    expect(server.callsTo("DELETE", /\/api\/chapters\//u)).toHaveLength(0);
    expect(chapterLabels()).toEqual(["Глава 1: Начало", "Глава 2: Финал"]);
  });

  it("удаляет главу по «Да», обновляет структуру, чистит кэши и сохраняет активную главу", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 120 },
          { title: "Финал", wordCount: 30 },
        ],
        activeChapterIndex: 1,
      },
    ]);
    const firstId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(queryKeys.chapter(firstId), { chapter: {} });
    queryClient.setQueryData(queryKeys.books, server.snapshot());
    queryClient.setQueryData(queryKeys.session, TEST_SESSION_INFO);
    queryClient.setQueryData(dictationTextsQueryKey, { items: [] });

    renderTocWithCache(server, queryClient);
    await screen.findByText("Начало");
    const initialStructureCalls = server.callsTo(
      "GET",
      `/api/books/${BOOK_A}/chapters`,
    ).length;

    const deleteDialog = await openChapterDelete("Начало");
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );

    await waitFor(() => {
      expect(screen.queryByText("Начало")).toBeNull();
    });
    expect(chapterLabels()).toEqual(["Глава 1: Финал"]);
    expect(
      within(chapterRow("Финал")).getByText("30 слов"),
    ).toBeInTheDocument();
    expect(within(chapterRow("Финал")).getByText("Активная")).toBeInTheDocument();
    expect(
      within(bookCard("Повесть")).getByText("1 глава · 30 слов"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Удалить?")).toBeNull();

    const [call] = server.callsTo("DELETE", /\/api\/chapters\//u);
    expect(call?.url).toBe(`/api/chapters/${firstId}`);
    expect(call?.body).toBeUndefined();
    expect(call?.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    expect(call?.headers.get(INIT_DATA_HEADER)).toBe(TEST_INIT_DATA);
    expect(
      server.callsTo("GET", `/api/books/${BOOK_A}/chapters`).length,
    ).toBeGreaterThan(initialStructureCalls);
    expect(queryClient.getQueryData(queryKeys.chapter(firstId))).toBeUndefined();
    expect(
      queryClient.getQueryState(dictationTextsQueryKey)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(queryKeys.session)?.isInvalidated,
    ).toBe(true);
  });

  it("удаление активной главы сбрасывает активную, перенумеровывает и последняя даёт пустое состояние", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 10 },
          { title: "Финал", wordCount: 20 },
        ],
        activeChapterIndex: 0,
      },
    ]);

    renderApp(server);
    await screen.findByText("Начало");
    const deleteDialog = await openChapterDelete("Начало");
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );

    await waitFor(() => {
      expect(screen.queryByText("Начало")).toBeNull();
    });
    expect(chapterLabels()).toEqual(["Глава 1: Финал"]);
    expect(
      within(chapterRow("Финал")).getByText("20 слов"),
    ).toBeInTheDocument();
    expect(within(chapterRow("Финал")).queryByText("Активная")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Сделать активной/u }),
    ).toBeNull();
    expect(
      within(bookCard("Повесть")).getByText("1 глава · 20 слов"),
    ).toBeInTheDocument();

    const secondDialog = await openChapterDelete("Финал");
    await user.click(
      within(secondDialog).getByRole("button", { name: "Да" }),
    );
    expect(
      await screen.findByText(
        "В этой книге пока нет глав — добавьте первую, чтобы начать диктовку.",
      ),
    ).toBeInTheDocument();
    expect(chapterRows()).toHaveLength(0);
    expect(within(bookCard("Повесть")).getByText("Пока без глав")).toBeInTheDocument();
  });

  it("блокирует кнопки на время запроса и не отправляет повторное удаление главы", async () => {
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 10 },
          { title: "Финал", wordCount: 20 },
        ],
        activeChapterIndex: 0,
      },
    ]);
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    const gate = deferred<void>();
    server.before = async (call) => {
      if (
        call.method === "DELETE" &&
        call.url === `/api/chapters/${chapterId}`
      ) {
        await gate.promise;
      }
    };

    renderApp(server);
    await screen.findByText("Начало");
    const deleteDialog = await openChapterDelete("Начало");
    const yes = within(deleteDialog).getByRole("button", { name: "Да" });
    fireEvent.click(yes);
    fireEvent.click(yes);

    await waitFor(() => {
      expect(
        within(deleteDialog).getByRole("button", { name: "Да" }),
      ).toBeDisabled();
    });
    expect(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    ).toHaveAttribute("aria-busy", "true");
    expect(
      within(deleteDialog).getByRole("button", { name: "Отмена" }),
    ).toBeDisabled();
    expect(chapterRowButton("Финал")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Новая книга" })).toBeDisabled();
    expect(
      bookButton("Повесть", "Добавить главу"),
    ).toBeDisabled();
    expect(server.callsTo("DELETE", /\/api\/chapters\//u)).toHaveLength(1);

    gate.resolve();
    await waitFor(() => {
      expect(screen.queryByText("Начало")).toBeNull();
    });
    expect(server.callsTo("DELETE", /\/api\/chapters\//u)).toHaveLength(1);
  });

  it("404 при удалении главы показывает «Не найдено.», обновляет структуру и не предлагает повтор", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [
          { title: "Начало", wordCount: 10 },
          { title: "Финал", wordCount: 20 },
        ],
        activeChapterIndex: 0,
      },
    ]);
    const firstId = server.chaptersOf(BOOK_A)[0]?.id ?? "";

    renderApp(server);
    await screen.findByText("Начало");
    const initialStructureCalls = server.callsTo(
      "GET",
      `/api/books/${BOOK_A}/chapters`,
    ).length;
    // Главу уже удалили в другой сессии: сервер ответит 404 и вернёт структуру
    // без неё с перенумерованными позициями.
    const remaining = server
      .chaptersOf(BOOK_A)
      .filter((chapter) => chapter.id !== firstId)
      .map((chapter, position) => ({ ...chapter, position }));
    server.chaptersByBook.set(BOOK_A, remaining);
    server.activeChapterByBook.set(BOOK_A, null);

    const deleteDialog = await openChapterDelete("Начало");
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );

    expect(await screen.findByText(NOT_FOUND_MESSAGE)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText("Начало")).toBeNull();
    });
    expect(chapterLabels()).toEqual(["Глава 1: Финал"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Удалить?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
    expect(server.callsTo("DELETE", /\/api\/chapters\//u)).toHaveLength(1);
    expect(
      server.callsTo("GET", `/api/books/${BOOK_A}/chapters`).length,
    ).toBeGreaterThan(initialStructureCalls);
  });

  it("503 и сетевая ошибка при удалении главы оставляют её на месте и позволяют повторить", async () => {
    const user = userEvent.setup();
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: "Повесть",
        isActive: true,
        chapters: [{ title: "Начало", wordCount: 10 }],
        activeChapterIndex: 0,
      },
    ]);
    const chapterId = server.chaptersOf(BOOK_A)[0]?.id ?? "";
    let mode: "503" | "network" | "ok" = "503";
    server.override = (call) => {
      if (
        call.method !== "DELETE" ||
        call.url !== `/api/chapters/${chapterId}`
      ) {
        return undefined;
      }
      if (mode === "503") {
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      if (mode === "network") {
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };

    renderApp(server);
    await screen.findByText("Начало");
    const deleteDialog = await openChapterDelete("Начало");
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );
    expect(
      await within(deleteDialog).findByRole("alert"),
    ).toHaveTextContent("Сервис временно недоступен.");
    expect(screen.getByText("Начало")).toBeInTheDocument();
    expect(within(deleteDialog).getByText("Удалить?")).toBeInTheDocument();

    mode = "network";
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );
    expect(
      await within(deleteDialog).findByRole("alert"),
    ).toHaveTextContent("Нет соединения с сервером. Проверьте сеть.");
    expect(screen.getByText("Начало")).toBeInTheDocument();
    expect(within(deleteDialog).getByText("Удалить?")).toBeInTheDocument();

    mode = "ok";
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    );
    expect(
      await screen.findByText(
        "В этой книге пока нет глав — добавьте первую, чтобы начать диктовку.",
      ),
    ).toBeInTheDocument();
    expect(server.callsTo("DELETE", /\/api\/chapters\//u)).toHaveLength(3);
  });

  it("выделяет активную книгу и активную главу, переносит длинные названия и сохраняет подписи удаления", async () => {
    const user = userEvent.setup();
    const longBookTitle =
      "Очень длинное название книги, которое должно переноситься на узком экране";
    const longChapterTitle =
      "Очень длинное название главы, которое переносится на узком экране";
    const server = new FakeTocServer([
      {
        id: BOOK_A,
        title: longBookTitle,
        isActive: true,
        chapters: [
          { title: longChapterTitle, wordCount: 12 },
          { title: "Финал", wordCount: 8 },
        ],
        activeChapterIndex: 0,
      },
    ]);

    renderApp(server);
    expect(await screen.findByText(longChapterTitle)).toBeInTheDocument();

    const activeBook = bookCard(longBookTitle);
    expect(activeBook).toHaveClass("book", "lamp-active");
    expect(activeBook).toHaveAttribute("aria-current", "true");
    const badge = bookBadge(longBookTitle);
    expect(badge).toHaveTextContent("Активная");
    expect(badge).toHaveClass("theme-active-badge", "self-start");
    expect(within(activeBook).getByText(longBookTitle)).toHaveClass(
      "book__title",
      "theme-paper-ink",
    );
    expect(activeBook.querySelector(".book__head")).not.toBeNull();
    expect(activeBook.querySelector(".book__row")).not.toBeNull();
    expect(activeBook.querySelector(".book__actions")).toBeNull();
    expect(
      within(activeBook).getByText("2 главы · 20 слов"),
    ).toHaveClass("book__meta", "theme-paper-ink-2");

    const deleteBookDialog = await openBookDelete(longBookTitle);
    const bookGroup = within(deleteBookDialog).getByRole("group", {
      name: `Удаление книги «${longBookTitle}»`,
    });
    expect(within(bookGroup).getByText("Удалить?")).toBeInTheDocument();
    expect(
      within(bookGroup).getByRole("button", { name: "Да" }),
    ).toHaveClass("button", "button--danger");
    expect(
      within(bookGroup).getByRole("button", { name: "Отмена" }),
    ).toHaveClass("button", "button--secondary");
    await user.click(
      within(bookGroup).getByRole("button", { name: "Отмена" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    const activeChapter = chapterRow(longChapterTitle);
    expect(activeChapter).toHaveClass("chapter");
    const activeButton = within(activeChapter).getByRole("button");
    expect(activeButton).toHaveClass(
      "chapter__button",
      "theme-paper-btn",
      "chapter__button--active",
    );
    expect(activeButton).toHaveAttribute("aria-current", "true");
    expect(within(activeChapter).getByText("Активная")).toHaveClass(
      "theme-active-badge",
    );
    expect(within(activeChapter).getByText(longChapterTitle)).toHaveClass(
      "chapter__title",
    );
    const position = activeChapter.querySelector(".chapter__position");
    expect(position).not.toBeNull();
    expect(position).toHaveAttribute("aria-hidden", "true");
    expect(within(activeChapter).getByText("12 слов")).toHaveClass(
      "chapter__meta",
    );
    expect(
      activeChapter.querySelector('[data-icon="drag_indicator"]'),
    ).not.toBeNull();
    expect(
      activeChapter.querySelector('[data-icon="chevron_right"]'),
    ).not.toBeNull();
    expect(activeChapter.querySelector(".chapter__actions")).toBeNull();
    expect(screen.queryByText(/Позиция \\d+ ·/u)).toBeNull();

    const deleteChapterDialog = await openChapterDelete(longChapterTitle);
    const chapterGroup = within(deleteChapterDialog).getByRole("group", {
      name: `Удаление главы «${longChapterTitle}»`,
    });
    expect(within(chapterGroup).getByText("Удалить?")).toBeInTheDocument();
    expect(
      within(chapterGroup).getByRole("button", { name: "Да" }),
    ).toHaveClass("button", "button--danger");
    await user.click(
      within(chapterGroup).getByRole("button", { name: "Отмена" }),
    );
  });
});

describe("API книг и глав", () => {
  it("кодирует id, переименовывает книгу и удаляет без Idempotency-Key", async () => {
    const calls: Array<{
      url: string;
      method: string;
      headers: Headers;
      body: unknown;
    }> = [];
    const fetchImpl = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const method = init?.method ?? "GET";
      calls.push({
        url: String(input),
        method,
        headers: new Headers(init?.headers),
        body: init?.body,
      });
      if (method === "DELETE") {
        return noContent();
      }
      return jsonResponse({ book: {} });
    };
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(bookPath("book/with space")).toBe("/api/books/book%2Fwith%20space");
    await createBooksApi(client).rename("book/with space", "Новое название");
    await createBooksApi(client).remove("book/with space");
    await createChaptersApi(client).remove("chapter/with space");

    expect(calls).toHaveLength(3);
    expect(calls[0]?.url).toBe("/api/books/book%2Fwith%20space");
    expect(calls[0]?.method).toBe("PATCH");
    expect(calls[0]?.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    expect(calls[0]?.body).toBe(JSON.stringify({ title: "Новое название" }));
    expect(calls[1]?.url).toBe("/api/books/book%2Fwith%20space");
    expect(calls[1]?.method).toBe("DELETE");
    expect(calls[1]?.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    expect(calls[1]?.body).toBeUndefined();
    expect(calls[2]?.url).toBe("/api/chapters/chapter%2Fwith%20space");
    expect(calls[2]?.method).toBe("DELETE");
    expect(calls[2]?.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    expect(calls[2]?.body).toBeUndefined();
  });
});
