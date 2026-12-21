import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { ChapterStructure, ChapterTextResponse } from "@contracts";
import { App } from "../App";
import { ApiClient, INIT_DATA_HEADER } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient, queryKeys } from "../api/query";
import type { SessionInfo } from "../api/session";
import { ChapterScreen } from "./ChapterScreen";
import {
  forgetAppliedEdit,
  readAppliedEdit,
  rememberAppliedEdit,
} from "../lib/edit-chapter";
import { LONG_PRESS_DELAY_MS } from "../lib/use-long-press";
import {
  apiError,
  deferred,
  fakeTelegram,
  fakeTelegramWithBack,
  jsonResponse,
  TEST_INIT_DATA,
  type ControllableTelegram,
  type Deferred,
} from "../test/fakes";
import {
  testBook,
  testChapter,
  type RecordedCall,
  type TestBook,
  type TestChapter,
} from "../test/dictation-fakes";
import {
  TEST_SESSION_INFO,
  testSessionResponse,
  withTestSession,
} from "../test/session";
import { TelegramProvider } from "../telegram/context";

/**
 * Компонентные тесты экрана «Глава» (T-009, T-010) на фейковом API.
 *
 * Сеть не используется: `ApiClient` получает `fetchImpl`, который ведёт себя
 * как `GET /api/chapters/:chapterId` — отдаёт книгу главы, полный текст и объём
 * только владельцу, чужой id получает такой же `404`; `GET /api/session` идёт
 * через общий ответ сессии (`withTestSession`). Проверяются основной маршрут
 * `/` с активной главой из сессии, явный маршрут `/chapters/:chapterId`,
 * загрузка-скелетон, абзацы и переход в правку абзаца по тапу/Enter/Space,
 * подсказка, ссылки действий, пустое состояние, ошибки с повтором, `404`,
 * отмена последней правки с обновлением кэшей и отсутствие `innerHTML`.
 */

const BOOK_ID = "11111111-1111-4111-8111-111111111111";
const CHAPTER_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_CHAPTER_ID = "33333333-3333-4333-8333-333333333333";
const EDIT_ID = "44444444-4444-4444-8444-444444444444";

/** Глава с текстом по умолчанию; фикстуры книги и главы — общие с T-014. */
const chapter = (overrides: Partial<TestChapter> = {}): TestChapter =>
  testChapter(CHAPTER_ID, "Начало", {
    text: "Первая строка.\nВторая строка.",
    wordCount: 4,
    ...overrides,
  });

interface ServerOptions {
  /** `null` — главы нет у автора: любой запрос получает одинаковый `404`. */
  book?: TestBook | null;
  chapter?: TestChapter | null;
  /** Соседние главы книги: нужны для структуры и перестановки выше/ниже. */
  extraChapters?: TestChapter[];
  /** Активная глава книги: `null` — перед отменой правки её надо активировать. */
  activeChapterId?: string | null;
  /** Итог отмены правки по умолчанию: без него текст главы не меняется. */
  undoResult?: { text: string; wordCount: number } | null;
}

function parseJsonBody(init?: RequestInit): Record<string, unknown> | null {
  if (typeof init?.body !== "string" || init.body === "") {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(init.body);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const noContent = (): Response =>
  ({ ok: true, status: 204, text: async () => "" }) as Response;

const notFound = (): Response => apiError(404, "not_found", "Не найдено.");

/**
 * Фейковый сервер главы: та же семантика, что у `/api/chapters/:chapterId` и
 * `/api/books/:bookId/chapters`, без базы и сети. Текст отдаётся целиком, без
 * обрезки; чужой/несуществующий id даёт `404` с тем же телом.
 */
class FakeChapterServer {
  readonly book: TestBook | null;
  chapter: TestChapter | null;
  readonly extraChapters: TestChapter[];
  readonly calls: RecordedCall[] = [];
  activeChapterId: string | null;
  /** Итог отмены правки: новый текст и объём главы. */
  undoResult: { text: string; wordCount: number } | null;
  /** Подмена ответа текста: ошибка сети, 401 или задержка. */
  textOverride: (() => Promise<Response> | Response) | null = null;
  /** Подмена ответа отмены правки: `chapter_changed`, `nothing_to_undo` и т. п. */
  undoOverride: (() => Promise<Response> | Response) | null = null;
  /** Подмены ответов действий главы: ошибки сети, 404, 503. */
  renameOverride: (() => Promise<Response> | Response) | null = null;
  moveOverride: (() => Promise<Response> | Response) | null = null;
  deleteOverride: (() => Promise<Response> | Response) | null = null;
  /** Подмены ответов предпросмотра и применения правки для `/edits/:editId`. */
  editPreviewOverride: (() => Promise<Response> | Response) | null = null;
  editApplyOverride: (() => Promise<Response> | Response) | null = null;
  /** Пока не разрешена, `GET /api/chapters/:id` не отвечает. */
  gate: Deferred<void> | null = null;

  /** Запросы к указанному пути: удобно считать вызовы отмены и активации. */
  callsTo(path: string): RecordedCall[] {
    return this.calls.filter((call) => call.url === path);
  }

  constructor(options: ServerOptions = {}) {
    this.book = options.book ?? null;
    this.chapter = options.chapter ?? null;
    this.extraChapters = options.extraChapters ?? [];
    this.activeChapterId =
      options.activeChapterId === undefined
        ? (this.chapter?.id ?? null)
        : options.activeChapterId;
    this.undoResult = options.undoResult ?? null;
  }

  fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    this.calls.push({
      method,
      url,
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : null,
    });

    const chapterRequest = /^\/api\/chapters\/([^/]+)$/u.exec(url);
    if (chapterRequest && method === "GET") {
      if (this.gate) {
        await this.gate.promise;
      }
      if (this.textOverride) {
        return this.textOverride();
      }
      return this.chapterResponse(chapterRequest[1]);
    }

    if (chapterRequest && method === "PATCH") {
      if (this.renameOverride) {
        return this.renameOverride();
      }
      const body = parseJsonBody(init);
      const rawTitle = body?.["title"];
      if (typeof rawTitle !== "string" || rawTitle.trim() === "") {
        return apiError(400, "validation_error", "Введите название главы.");
      }
      if (/[\r\n]/u.test(rawTitle)) {
        return apiError(
          400,
          "validation_error",
          "Название главы должно быть в одну строку.",
        );
      }
      const title = rawTitle.trim().replace(/\s+/gu, " ");
      if ([...title].length > 200) {
        return apiError(
          400,
          "validation_error",
          "Название главы длиннее 200 символов.",
        );
      }
      const target = this.allChapters().find(
        (entry) => entry.id === chapterRequest[1],
      );
      if (!target) {
        return notFound();
      }
      target.title = title;
      return jsonResponse({ structure: this.structureResponse() });
    }

    if (chapterRequest && method === "DELETE") {
      if (this.deleteOverride) {
        return this.deleteOverride();
      }
      const all = this.allChapters();
      const target = all.find((entry) => entry.id === chapterRequest[1]);
      if (!target) {
        return notFound();
      }
      const remaining = all.filter((entry) => entry.id !== target.id);
      if (this.chapter?.id === target.id) {
        this.chapter = null;
      } else {
        const index = this.extraChapters.findIndex(
          (entry) => entry.id === target.id,
        );
        if (index >= 0) {
          this.extraChapters.splice(index, 1);
        }
      }
      remaining.forEach((entry, index) => {
        entry.position = index;
      });
      if (this.activeChapterId === target.id) {
        this.activeChapterId = null;
      }
      return noContent();
    }

    const structureRequest = /^\/api\/books\/([^/]+)\/chapters$/u.exec(url);
    if (structureRequest && method === "GET") {
      if (!this.book || this.book.id !== structureRequest[1]) {
        return notFound();
      }
      return jsonResponse(this.structureResponse());
    }

    const activateBookRequest = /^\/api\/books\/([^/]+)\/activate$/u.exec(url);
    if (activateBookRequest && method === "POST") {
      if (!this.book || this.book.id !== activateBookRequest[1]) {
        return notFound();
      }
      this.book.isActive = true;
      return jsonResponse({ book: { ...this.book }, activeBookId: this.book.id });
    }

    const moveRequest = /^\/api\/chapters\/([^/]+)\/move$/u.exec(url);
    if (moveRequest && method === "POST") {
      if (this.moveOverride) {
        return this.moveOverride();
      }
      const body = parseJsonBody(init);
      const direction = body?.["direction"];
      if (direction !== "up" && direction !== "down") {
        return apiError(
          400,
          "validation_error",
          "Направление перестановки — up или down.",
        );
      }
      const sorted = this.allChapters();
      const index = sorted.findIndex((entry) => entry.id === moveRequest[1]);
      if (index < 0) {
        return notFound();
      }
      const targetIndex = direction === "up" ? index - 1 : index + 1;
      if (targetIndex >= 0 && targetIndex < sorted.length) {
        const current = sorted[index];
        const neighbour = sorted[targetIndex];
        if (current && neighbour) {
          const previous = current.position;
          current.position = neighbour.position;
          neighbour.position = previous;
        }
      }
      return jsonResponse({ structure: this.structureResponse() });
    }

    const activateRequest = /^\/api\/chapters\/([^/]+)\/activate$/u.exec(url);
    if (activateRequest && method === "POST") {
      if (!this.chapter || this.chapter.id !== activateRequest[1]) {
        return notFound();
      }
      this.activeChapterId = this.chapter.id;
      return jsonResponse({
        structure: this.structureResponse(),
        activeChapterId: this.chapter.id,
      });
    }

    if (url === "/api/edits/undo" && method === "POST") {
      if (this.undoOverride) {
        return this.undoOverride();
      }
      if (!this.chapter) {
        return notFound();
      }
      if (this.undoResult) {
        this.chapter.text = this.undoResult.text;
        this.chapter.wordCount = this.undoResult.wordCount;
      }
      return jsonResponse({
        kind: "undone",
        chapter: { ...this.chapter },
        restoredWords: this.chapter.wordCount,
      });
    }

    const editApplyRequest = /^\/api\/edits\/([^/]+)\/apply$/u.exec(url);
    if (editApplyRequest && method === "POST") {
      if (this.editApplyOverride) {
        return this.editApplyOverride();
      }
      return notFound();
    }

    const editPreviewRequest = /^\/api\/edits\/([^/]+)$/u.exec(url);
    if (editPreviewRequest && method === "GET") {
      if (this.editPreviewOverride) {
        return this.editPreviewOverride();
      }
      return notFound();
    }

    return notFound();
  };

  private allChapters(): TestChapter[] {
    const list = this.chapter
      ? [this.chapter, ...this.extraChapters]
      : [...this.extraChapters];
    return [...list].sort((left, right) => left.position - right.position);
  }

  private chapterResponse(chapterId: string | undefined): Response {
    if (!this.book || !this.chapter || this.chapter.id !== chapterId) {
      return notFound();
    }
    return jsonResponse({
      book: { ...this.book },
      chapter: { ...this.chapter },
      activeChapterId: this.activeChapterId,
    });
  }

  /** Структура книги — нужна экрану «Глава» после перестановки и возврата. */
  private structureResponse(): unknown {
    if (!this.book) {
      throw new Error("Структура запрошена у сервера без книги.");
    }
    const chapters = this.allChapters().map((entry) => ({
      id: entry.id,
      title: entry.title,
      position: entry.position,
      wordCount: entry.wordCount,
    }));
    return {
      book: { ...this.book },
      activeChapterId: this.activeChapterId,
      chapters,
      totalWords: chapters.reduce((sum, entry) => sum + entry.wordCount, 0),
    };
  }
}

interface RenderOptions {
  path?: string;
  telegram?: ControllableTelegram;
  /** Переопределения общего ответа `GET /api/session`. */
  session?: Partial<SessionInfo>;
}

/** Открывает мини-приложение на экране главы с фейковым API и Telegram. */
function renderChapter(
  server: FakeChapterServer,
  options: RenderOptions = {},
): ControllableTelegram {
  const telegram = options.telegram ?? fakeTelegramWithBack(TEST_INIT_DATA);
  const client = new ApiClient({
    getInitData: () => telegram.initData,
    fetchImpl: withTestSession(server.fetch as typeof fetch, options.session ?? {}),
  });
  window.history.pushState({}, "", options.path ?? `/chapters/${CHAPTER_ID}`);
  render(<App telegram={telegram} client={client} />);
  return telegram;
}

interface QueryRenderOptions {
  path?: string;
  session?: Partial<SessionInfo>;
  structure?: ChapterStructure;
  /** Состояние перехода для fallback-метки применённой правки. */
  state?: unknown;
}

/**
 * Рендер экрана с доступом к `QueryClient`: так проверяется, что отмена правки
 * кладёт главу и объём в кэши `chapter`/`structure` без второго `GET`.
 */
function renderWithQueryClient(
  server: FakeChapterServer,
  options: QueryRenderOptions = {},
): ReturnType<typeof createAppQueryClient> {
  const queryClient = createAppQueryClient();
  if (options.structure) {
    queryClient.setQueryData(queryKeys.structure(BOOK_ID), options.structure);
  }
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: withTestSession(server.fetch as typeof fetch, options.session ?? {}),
  });
  const path = options.path ?? `/chapters/${CHAPTER_ID}`;
  render(
    <TelegramProvider context={fakeTelegram(TEST_INIT_DATA)}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter
            initialEntries={[
              options.state === undefined ? path : { pathname: path, state: options.state },
            ]}
          >
            <Routes>
              <Route path="/chapters/:chapterId" element={<ChapterScreen />} />
              <Route path="/" element={<ChapterScreen />} />
              <Route path="/edits/:editId" element={<ChapterScreen />} />
              <Route path="/toc" element={<p>Оглавление</p>} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
  return queryClient;
}

/** Блок с текстом главы: `white-space: pre-wrap` объявлен в components.css. */
function textBlock(): HTMLElement {
  const element = document.querySelector<HTMLElement>(".chapter-view__text");
  if (!element) {
    throw new Error("Блок текста главы не найден.");
  }
  return element;
}

/** Кнопки-абзацы внутри блока текста в порядке главы. */
function paragraphButtons(): HTMLElement[] {
  return within(textBlock()).getAllByRole("button");
}

/** Заголовок главы — скрытый триггер шторки действий. */
function chapterHeading(name: string): HTMLElement {
  return screen.getByRole("heading", { level: 2, name });
}

/** Открывает шторку действий главы контекстным меню по заголовку. */
function openChapterActions(name: string): HTMLElement {
  const heading = chapterHeading(name);
  fireEvent.contextMenu(heading, { button: 2 });
  return screen.getByRole("dialog", { name });
}

/** Открывает шторку действий заголовка и выбирает «Отменить последнюю правку». */
async function undoFromActionSheet(
  user: ReturnType<typeof userEvent.setup>,
  title = "Начало",
): Promise<void> {
  const dialog = openChapterActions(title);
  await user.click(
    within(dialog).getByRole("button", { name: "Отменить последнюю правку" }),
  );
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
  // jsdom планирует служебный setTimeout(0) при переводе фокуса.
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

function expectNoVisibleScreenHeader(): void {
  // Экранный Header с заголовком/подзаголовком «Глава» и кнопкой «Правка
  // главы» убран: остаётся только оболочка TmaHeader и скрытый для
  // скринридеров заголовок main.
  expect(document.querySelector(".screen > .header")).toBeNull();
  expect(screen.queryByRole("link", { name: "Правка главы" })).toBeNull();
  expect(
    screen.getByRole("heading", { level: 1, name: "Глава" }),
  ).toHaveClass("visually-hidden");
}

describe("экран «Глава»: чтение", () => {
  it("загружает главу по активной из сессии на /: скелетон, книга, позиция, абзацы и текст", async () => {
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({
        title: "Глава 1. Начало",
        position: 2,
        text: "Первая строка.\n\nВторая строка.",
        wordCount: 4,
      }),
    });
    server.gate = deferred<void>();

    const telegram = renderChapter(server, { path: "/" });

    // До ответа сервера видно состояние загрузки со скелетоном, а не пустой экран.
    expect(screen.getByRole("status")).toHaveTextContent("Загрузка главы…");
    expect(document.querySelector(".loading__skeleton")).not.toBeNull();
    server.gate.resolve();

    expect(
      await screen.findByRole("heading", { level: 2, name: "Глава 1. Начало" }),
    ).toBeInTheDocument();
    expectNoVisibleScreenHeader();
    // Название книги не дублируется видимым подзаголовком экранного Header.
    expect(screen.queryByText("Повесть")).toBeNull();
    expect(screen.getByText("Позиция 3 · 4 слова")).toBeInTheDocument();
    // Переводы строк сохранены, текст не обрезан и не нормализован.
    expect(textBlock().textContent).toBe("Первая строка.\n\nВторая строка.");
    expect(paragraphButtons()).toHaveLength(2);
    expect(
      screen.getByText("Нажмите на абзац, чтобы поправить текст"),
    ).toBeInTheDocument();

    // Запрошен ровно один адрес главы и владелец не передаётся из UI.
    expect(server.calls).toHaveLength(1);
    const [call] = server.calls;
    expect(call?.method).toBe("GET");
    expect(call?.url).toBe(`/api/chapters/${CHAPTER_ID}`);
    expect(call?.headers.get(INIT_DATA_HEADER)).toBe(TEST_INIT_DATA);
    expect(call?.url).not.toMatch(/owner|author|user/u);

    // Только чтение: полей ввода и редактируемых блоков нет.
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.querySelector("[contenteditable]")).toBeNull();

    // Действия и ссылки ведут на свои экраны (T-014, T-015, T-016).
    expect(screen.getByRole("link", { name: "Все главы →" })).toHaveAttribute(
      "href",
      `/toc`,
    );
    expect(screen.getByRole("link", { name: "Диктовать" })).toHaveAttribute(
      "href",
      "/dictation",
    );
    expect(screen.getByRole("link", { name: "Правка" })).toHaveAttribute(
      "href",
      `/chapters/${CHAPTER_ID}/edit`,
    );
    expect(screen.getByRole("link", { name: "Экспорт" })).toHaveAttribute(
      "href",
      `/export?bookId=${BOOK_ID}&chapterId=${CHAPTER_ID}`,
    );
    // Четвёртой кнопки отмены в футере нет.
    expect(
      screen.queryByRole("button", { name: "Отменить последнюю правку" }),
    ).toBeNull();

    // На основном экране нет возврата: это корневой экран приложения.
    expect(telegram.isBackVisible()).toBe(false);
    expect(screen.queryByRole("link", { name: /Назад/u })).toBeNull();
  });

  it("рендерит абзацы и открывает правку с индексом по тапу, Enter и Space", async () => {
    const text = "Первый абзац.\n\nВторой абзац.\n\nТретий абзац.";
    const cases: ReadonlyArray<{
      how: "tap" | "Enter" | "Space";
      index: number;
      key: string;
    }> = [
      { how: "tap", index: 0, key: "" },
      { how: "Enter", index: 1, key: "{Enter}" },
      { how: "Space", index: 2, key: " " },
    ];

    for (const scenario of cases) {
      cleanup();
      const server = new FakeChapterServer({
        book: testBook(BOOK_ID, "Повесть"),
        chapter: chapter({ title: "Начало", text, wordCount: 6 }),
      });
      const user = userEvent.setup();
      renderChapter(server, { path: "/" });

      expect(
        await screen.findByRole("heading", { level: 2, name: "Начало" }),
      ).toBeInTheDocument();
      const paragraphs = paragraphButtons();
      expect(paragraphs.map((paragraph) => paragraph.textContent)).toEqual([
        "Первый абзац.",
        "Второй абзац.",
        "Третий абзац.",
      ]);
      for (const paragraph of paragraphs) {
        expect(paragraph).toHaveAttribute("role", "button");
        expect(paragraph).toHaveAttribute("tabindex", "0");
        expect(paragraph).toHaveClass("chapter-view__paragraph");
      }
      expect(textBlock()).toHaveClass("chapter-view__text");

      const target = paragraphs[scenario.index];
      if (!target) {
        throw new Error(`Нет абзаца с индексом ${scenario.index}.`);
      }
      if (scenario.how === "tap") {
        await user.click(target);
      } else {
        target.focus();
        expect(target).toHaveFocus();
        await user.keyboard(scenario.key);
      }

      await waitFor(() => {
        expect(window.location.pathname).toBe(`/chapters/${CHAPTER_ID}/edit`);
      });
      expect(window.location.search).toBe(`?paragraph=${scenario.index}`);
    }
  });

  it("длинный текст доступен целиком: 800 абзацев без обрезки", async () => {
    const paragraphs = Array.from(
      { length: 800 },
      (_, index) => `Абзац ${index + 1}: ${"слово ".repeat(8).trim()}.`,
    );
    paragraphs[799] = "Абзац 800: конец рукописи.";
    const text = paragraphs.join("\n\n");
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Роман"),
      chapter: chapter({ title: "Длинная глава", text, wordCount: 6_400 }),
    });

    renderChapter(server, { path: "/" });

    expect(
      await screen.findByRole("heading", { level: 2, name: "Длинная глава" }),
    ).toBeInTheDocument();
    const block = textBlock();
    // Данные не обрезаны: блок содержит ровно то, что вернул сервер.
    expect(block.textContent).toBe(text);
    expect(block.textContent?.split("\n\n")).toHaveLength(800);
    expect(block.textContent?.startsWith("Абзац 1:")).toBe(true);
    expect(block.textContent?.endsWith("Абзац 800: конец рукописи.")).toBe(true);
    // Блок текста — область чтения; прокрутка и pre-wrap заданы в CSS
    // (проверяется в styles/tokens.test.ts).
    expect(block).toHaveClass("chapter-view__text");
    expect(paragraphButtons()).toHaveLength(800);
    expect(screen.getByText("Позиция 1 · 6400 слов")).toBeInTheDocument();
  });

  it("оформляет главу: заголовок, литературная карточка, подсказка и группа действий", async () => {
    const longTitle =
      "Очень длинное название главы, которое переносится на узком экране";
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: longTitle, text: "Текст.", wordCount: 1 }),
    });

    renderChapter(server, { path: "/" });

    expect(
      await screen.findByRole("heading", { level: 2, name: longTitle }),
    ).toBeInTheDocument();
    expectNoVisibleScreenHeader();
    const article = screen.getByRole("article");
    expect(article).toHaveClass("chapter-view", "lamp-active");
    expect(article).toHaveAttribute("aria-labelledby", "chapter-heading");
    expect(article.querySelector(".chapter-view__head")).not.toBeNull();

    const heading = screen.getByRole("heading", { level: 2, name: longTitle });
    expect(heading).toHaveClass(
      "chapter-view__title",
      "theme-paper-ink",
      "long-press-target",
    );
    expect(heading).toHaveAttribute("id", "chapter-heading");
    expect(heading).toHaveAttribute("tabindex", "0");
    expect(screen.getByText("Позиция 1 · 1 слово")).toHaveClass(
      "chapter-view__meta",
      "theme-desk-ink-2",
    );
    const allChapters = screen.getByRole("link", { name: "Все главы →" });
    expect(allChapters).toHaveClass("chapter-view__all", "theme-desk-ink-2");
    expect(allChapters).toHaveAttribute("href", `/toc`);

    expect(screen.getByText("Нажмите на абзац, чтобы поправить текст")).toHaveClass(
      "chapter-view__hint",
      "theme-paper-ink-2",
    );
    const footer = document.querySelector(".chapter-view__actions");
    expect(footer).not.toBeNull();
    expect(footer).toHaveClass("theme-footer");
    expect(within(footer as HTMLElement).getAllByRole("link")).toHaveLength(3);
    expect(
      within(footer as HTMLElement).queryByRole("button", {
        name: "Отменить последнюю правку",
      }),
    ).toBeNull();

    const dictate = screen.getByRole("link", { name: "Диктовать" });
    expect(dictate).toHaveClass(
      "button",
      "button--primary",
      "record-lit",
      "chapter-view__dictate",
    );
    expect(dictate.querySelector('[data-icon="mic"]')).not.toBeNull();
    expect(dictate.querySelector("svg")).toHaveAttribute("aria-hidden", "true");

    const edit = screen.getByRole("link", { name: "Правка" });
    expect(edit).toHaveClass(
      "button",
      "button--secondary",
      "theme-desk-btn",
      "chapter-view__edit",
    );
    expect(edit.querySelector('[data-icon="auto_fix_high"]')).not.toBeNull();
    expect(edit).toHaveAttribute("href", `/chapters/${CHAPTER_ID}/edit`);

    const exportLink = screen.getByRole("link", { name: "Экспорт" });
    expect(exportLink).toHaveClass(
      "button",
      "button--secondary",
      "theme-desk-btn",
      "chapter-view__export",
    );
    expect(exportLink).toHaveAttribute("aria-label", "Экспорт");
    expect(exportLink.querySelector('[data-icon="ios_share"]')).not.toBeNull();
    expect(exportLink).toHaveAttribute(
      "href",
      `/export?bookId=${BOOK_ID}&chapterId=${CHAPTER_ID}`,
    );
    expect(document.querySelector(".header")).toBeNull();
    expect(screen.queryByRole("button", { name: "Правка главы" })).toBeNull();
    expect(textBlock()).toHaveClass("chapter-view__text");
  });

  it("пустой текст показывает «Глава пока пустая» вместо пустой области", async () => {
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Новая глава", text: "", wordCount: 0 }),
    });

    renderChapter(server, { path: "/" });

    expect(await screen.findByText("Глава пока пустая")).toBeInTheDocument();
    expect(screen.getByText("Позиция 1 · 0 слов")).toBeInTheDocument();
    expect(document.querySelector(".chapter-view__text")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();

    // Пробельный текст тоже нечего показывать: подсказка остаётся.
    cleanup();
    const whitespaceServer = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Новая глава", text: "  \n\t ", wordCount: 0 }),
    });
    renderChapter(whitespaceServer, { path: "/" });

    expect(await screen.findByText("Глава пока пустая")).toBeInTheDocument();
    expect(document.querySelector(".chapter-view__text")).toBeNull();
  });

  it("нет активной главы: пустое состояние с объяснением и ссылкой в «Оглавление»", async () => {
    const cases: ReadonlyArray<Partial<SessionInfo>> = [
      { activeBook: null, activeChapter: null },
      { activeBook: null, activeChapter: TEST_SESSION_INFO.activeChapter },
      { activeBook: TEST_SESSION_INFO.activeBook, activeChapter: null },
    ];

    for (const session of cases) {
      cleanup();
      const server = new FakeChapterServer({
        book: testBook(BOOK_ID, "Повесть"),
        chapter: chapter({ title: "Начало" }),
      });
      renderChapter(server, { path: "/", session });

      expect(await screen.findByText("Глава не выбрана")).toBeInTheDocument();
      expect(
        screen.getByText(/Активная глава пока не выбрана/u),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { level: 1, name: "Глава" }),
      ).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Оглавление" })).toHaveAttribute(
        "href",
        "/toc",
      );
      expect(document.querySelector(".chapter-view__text")).toBeNull();
      // Главу не запрашиваем, пока активной главы нет.
      expect(server.calls).toHaveLength(0);
    }
  });

  it("глава по явному id открывается на /chapters/:chapterId с возвратом к главам книги", async () => {
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });

    renderChapter(server, { path: `/chapters/${OTHER_CHAPTER_ID}` });
    // Сервер не знает эту главу — экран показывает «Не найдено.».
    expect(await screen.findByText("Не найдено.")).toBeInTheDocument();
    expect(server.calls[0]?.url).toBe(`/api/chapters/${OTHER_CHAPTER_ID}`);

    cleanup();
    const ownServer = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    const telegram = renderChapter(ownServer, {
      path: `/chapters/${CHAPTER_ID}`,
    });

    expect(
      await screen.findByRole("heading", { level: 2, name: "Начало" }),
    ).toBeInTheDocument();
    expectNoVisibleScreenHeader();
    expect(screen.queryByText("Повесть")).toBeNull();
    // Видимой ссылки возврата нет, но Telegram BackButton показывает возврат.
    expect(screen.queryByRole("link", { name: /Назад/u })).toBeNull();
    expect(telegram.isBackVisible()).toBe(true);
    act(() => {
      telegram.pressBack();
    });
    await waitFor(() => {
      expect(window.location.pathname).toBe("/toc");
    });
  });
});

describe("экран «Глава»: ошибки", () => {
  it("ошибка сети показывает русский текст и повтор загружает текст", async () => {
    const user = userEvent.setup();
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    server.textOverride = () => Promise.reject(new TypeError("Failed to fetch"));

    renderChapter(server, { path: "/" });

    expect(
      await screen.findByText("Нет соединения с сервером. Проверьте сеть."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    expect(server.calls).toHaveLength(1);

    server.textOverride = null;
    await user.click(screen.getByRole("button", { name: "Повторить" }));

    expect(
      await screen.findByRole("heading", { level: 2, name: "Начало" }),
    ).toBeInTheDocument();
    expect(server.calls).toHaveLength(2);
  });

  it("ошибка загрузки сессии показывает русский текст с «Повторить» и повторяет запрос", async () => {
    const user = userEvent.setup();
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    let sessionCalls = 0;
    const fetchImpl = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (
        method === "GET" &&
        (url === "/api/session" || url.endsWith("/api/session"))
      ) {
        sessionCalls += 1;
        if (sessionCalls === 1) {
          return apiError(500, "internal_error", "Сервер временно недоступен.");
        }
        return testSessionResponse();
      }
      return server.fetch(input, init);
    }) as typeof fetch;
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl,
    });
    window.history.pushState({}, "", "/");
    render(<App telegram={fakeTelegramWithBack(TEST_INIT_DATA)} client={client} />);

    expect(
      await screen.findByText("Сервер временно недоступен."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Повторить" }));

    expect(
      await screen.findByRole("heading", { level: 2, name: "Начало" }),
    ).toBeInTheDocument();
    expect(sessionCalls).toBeGreaterThanOrEqual(2);
  });

  it("чужая или несуществующая глава показывает «Не найдено.» без названий и id", async () => {
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Чужая повесть"),
      chapter: chapter({ title: "Чужая глава" }),
    });

    renderChapter(server, { path: `/chapters/${OTHER_CHAPTER_ID}` });

    expect(await screen.findByText("Не найдено.")).toBeInTheDocument();
    expect(screen.queryByText("Повторить")).toBeNull();
    expect(screen.queryByText("Чужая повесть")).toBeNull();
    expect(screen.queryByText("Чужая глава")).toBeNull();
    // Ни id главы, ни текст не попадают на экран.
    expect(document.body.textContent ?? "").not.toContain(OTHER_CHAPTER_ID);
    expect(document.body.textContent ?? "").not.toContain(CHAPTER_ID);
    expect(server.calls).toHaveLength(1);

    // Несуществующая глава даёт тот же ответ, что и чужая.
    cleanup();
    const emptyServer = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
    });
    renderChapter(emptyServer);

    expect(await screen.findByText("Не найдено.")).toBeInTheDocument();
    expect(screen.queryByText("Повторить")).toBeNull();
    expect(emptyServer.calls).toHaveLength(1);

    // Активная глава из сессии, которой нет у сервера, на `/` тоже даёт 404.
    cleanup();
    const missingActiveServer = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
    });
    renderChapter(missingActiveServer, {
      path: "/",
      session: {
        activeChapter: {
          id: OTHER_CHAPTER_ID,
          title: "Чужая глава",
          position: 0,
        },
      },
    });

    expect(await screen.findByText("Не найдено.")).toBeInTheDocument();
    expect(screen.queryByText("Повторить")).toBeNull();
    expect(screen.queryByText("Чужая глава")).toBeNull();
  });
});

describe("экран «Глава»: возврат", () => {
  it("кнопка в заголовке и back-кнопка Telegram: видимой кнопки нет, возврат в «Оглавление» работает", async () => {
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    const telegram = renderChapter(server);

    expect(
      await screen.findByRole("heading", { level: 2, name: "Начало" }),
    ).toBeInTheDocument();
    expect(telegram.isBackVisible()).toBe(true);
    // Видимых кнопок/ссылок возврата и экранного Header нет.
    expect(screen.queryByRole("link", { name: /Назад/u })).toBeNull();
    expect(document.querySelector(".header")).toBeNull();
    expectNoVisibleScreenHeader();

    act(() => {
      telegram.pressBack();
    });

    await waitFor(() => {
      expect(window.location.pathname).toBe(`/toc`);
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Оглавление" }),
    ).toBeInTheDocument();
  });
});

describe("экран «Глава»: отмена последней правки", () => {
  it("отменяет последнюю правку, показывает восстановленный текст и обновляет кэши chapter/structure", async () => {
    const user = userEvent.setup();
    rememberAppliedEdit(CHAPTER_ID);
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({
        title: "Начало",
        text: "Текст после правки.",
        wordCount: 6,
      }),
      undoResult: { text: "Текст до правки.\n\nЕщё абзац.", wordCount: 5 },
    });
    const queryClient = renderWithQueryClient(server, {
      structure: {
        book: { ...server.book! },
        activeChapterId: CHAPTER_ID,
        chapters: [
          {
            id: CHAPTER_ID,
            title: "Начало",
            position: 0,
            wordCount: 6,
          },
        ],
        totalWords: 10,
      },
    });

    expect(
      await screen.findByRole("heading", { level: 2, name: "Начало" }),
    ).toBeInTheDocument();
    await undoFromActionSheet(user);

    expect(
      await screen.findByText("Правка отменена. В главе снова 5 слов."),
    ).toBeInTheDocument();
    expect(readAppliedEdit(CHAPTER_ID)).toBe(false);
    expect(screen.getByText("Позиция 1 · 5 слов")).toBeInTheDocument();
    expect(textBlock().textContent).toBe("Текст до правки.\n\nЕщё абзац.");
    expect(server.callsTo("/api/edits/undo")).toHaveLength(1);

    const cachedChapter = queryClient.getQueryData<ChapterTextResponse>(
      queryKeys.chapter(CHAPTER_ID),
    );
    expect(cachedChapter?.chapter.text).toBe("Текст до правки.\n\nЕщё абзац.");
    expect(cachedChapter?.chapter.wordCount).toBe(5);
    const cachedStructure = queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(BOOK_ID),
    );
    expect(cachedStructure?.chapters[0]?.wordCount).toBe(5);
    expect(cachedStructure?.totalWords).toBe(9);
  });

  it("перед отменой делает главу из URL активной", async () => {
    const user = userEvent.setup();
    rememberAppliedEdit(CHAPTER_ID);
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
      activeChapterId: null,
      undoResult: { text: "Возвращённый текст.", wordCount: 2 },
    });

    renderChapter(server);

    await screen.findByRole("heading", { level: 2, name: "Начало" });
    await undoFromActionSheet(user);

    await screen.findByText("Правка отменена. В главе снова 2 слова.");
    expect(server.callsTo(`/api/books/${BOOK_ID}/activate`)).toHaveLength(0);
    expect(server.callsTo(`/api/chapters/${CHAPTER_ID}/activate`)).toHaveLength(1);
    const activateIndex = server.calls.findIndex(
      (call) => call.url === `/api/chapters/${CHAPTER_ID}/activate`,
    );
    const undoIndex = server.calls.findIndex((call) => call.url === "/api/edits/undo");
    expect(activateIndex).toBeGreaterThanOrEqual(0);
    expect(activateIndex).toBeLessThan(undoIndex);
  });

  it("в неактивной книге сначала активирует книгу, затем главу и только потом отменяет", async () => {
    const user = userEvent.setup();
    rememberAppliedEdit(CHAPTER_ID);
    const book = testBook(BOOK_ID, "Повесть");
    book.isActive = false;
    const server = new FakeChapterServer({
      book,
      chapter: chapter({ title: "Начало" }),
      activeChapterId: null,
      undoResult: { text: "Возвращённый текст.", wordCount: 2 },
    });

    renderChapter(server);

    await screen.findByRole("heading", { level: 2, name: "Начало" });
    await undoFromActionSheet(user);

    await screen.findByText("Правка отменена. В главе снова 2 слова.");
    const bookIndex = server.calls.findIndex(
      (call) => call.url === `/api/books/${BOOK_ID}/activate`,
    );
    const chapterIndex = server.calls.findIndex(
      (call) => call.url === `/api/chapters/${CHAPTER_ID}/activate`,
    );
    const undoIndex = server.calls.findIndex((call) => call.url === "/api/edits/undo");
    expect(bookIndex).toBeGreaterThanOrEqual(0);
    expect(bookIndex).toBeLessThan(chapterIndex);
    expect(chapterIndex).toBeLessThan(undoIndex);
    expect(book.isActive).toBe(true);
    expect(textBlock().textContent).toBe("Возвращённый текст.");
  });

  it("неактивную книгу активирует, даже если глава в ней уже выбрана", async () => {
    const user = userEvent.setup();
    rememberAppliedEdit(CHAPTER_ID);
    const book = testBook(BOOK_ID, "Повесть");
    book.isActive = false;
    const server = new FakeChapterServer({
      book,
      chapter: chapter({ title: "Начало" }),
      undoResult: { text: "Возвращённый текст.", wordCount: 2 },
    });

    renderChapter(server);

    await screen.findByRole("heading", { level: 2, name: "Начало" });
    await undoFromActionSheet(user);

    await screen.findByText("Правка отменена. В главе снова 2 слова.");
    expect(server.callsTo(`/api/books/${BOOK_ID}/activate`)).toHaveLength(1);
    // Глава уже активна в книге: повторно её не выбираем.
    expect(server.callsTo(`/api/chapters/${CHAPTER_ID}/activate`)).toHaveLength(0);
    expect(server.callsTo("/api/edits/undo")).toHaveLength(1);
    expect(server.calls.at(-1)?.url).toBe("/api/edits/undo");
  });

  it("«глава изменилась» объясняет отказ и не трогает текст", async () => {
    const user = userEvent.setup();
    rememberAppliedEdit(CHAPTER_ID);
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    server.undoOverride = () =>
      apiError(
        409,
        "chapter_changed",
        "Глава изменилась после правки. Отмена невозможна.",
      );

    renderChapter(server);
    await screen.findByRole("heading", { level: 2, name: "Начало" });
    const before = textBlock().textContent;

    await undoFromActionSheet(user);

    expect(
      await screen.findByText(
        "Глава изменилась после правки. Отмена невозможна — текст остался прежним.",
      ),
    ).toBeInTheDocument();
    expect(textBlock().textContent).toBe(before);
    expect(readAppliedEdit(CHAPTER_ID)).toBe(false);
  });

  it("«нечего отменять» объясняет, что применённых правок нет", async () => {
    const user = userEvent.setup();
    rememberAppliedEdit(CHAPTER_ID);
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    server.undoOverride = () => apiError(409, "nothing_to_undo", "Нечего отменять.");

    renderChapter(server);
    await screen.findByRole("heading", { level: 2, name: "Начало" });

    await undoFromActionSheet(user);

    expect(
      await screen.findByText("Нечего отменять: применённых правок нет."),
    ).toBeInTheDocument();
    expect(readAppliedEdit(CHAPTER_ID)).toBe(false);
  });

  it("«нет активной главы» подсказывает выбрать главу", async () => {
    const user = userEvent.setup();
    rememberAppliedEdit(CHAPTER_ID);
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    server.undoOverride = () =>
      apiError(409, "no_active_chapter", "Сначала выберите главу.");

    renderChapter(server);
    await screen.findByRole("heading", { level: 2, name: "Начало" });

    await undoFromActionSheet(user);

    expect(
      await screen.findByText("Сначала выберите главу, затем повторите отмену."),
    ).toBeInTheDocument();
    expect(readAppliedEdit(CHAPTER_ID)).toBe(true);
  });

  it("сетевая ошибка отмены показывает русский текст и не теряет главу", async () => {
    const user = userEvent.setup();
    rememberAppliedEdit(CHAPTER_ID);
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    server.undoOverride = () => Promise.reject(new TypeError("Failed to fetch"));

    renderChapter(server);
    await screen.findByRole("heading", { level: 2, name: "Начало" });
    const before = textBlock().textContent;

    await undoFromActionSheet(user);

    expect(
      await screen.findByText("Нет соединения с сервером. Проверьте сеть."),
    ).toBeInTheDocument();
    expect(textBlock().textContent).toBe(before);
    // Уведомление можно закрыть, текст остаётся на месте.
    await user.click(screen.getByRole("button", { name: "Закрыть уведомление" }));
    expect(screen.queryByText("Нет соединения с сервером. Проверьте сеть.")).toBeNull();
    expect(textBlock().textContent).toBe(before);
  });
});

describe("экран «Глава»: шторка действий главы", () => {
  it("открывает шторку действий главы contextmenu, Shift+F10 и Enter/Space без видимых триггеров", async () => {
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    renderChapter(server, { path: "/" });
    const heading = await screen.findByRole("heading", {
      level: 2,
      name: "Начало",
    });

    // Видимых кнопок/значков действий и пункта «Сделать активной» нет.
    expect(document.querySelector(".chapter-view__title button")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Действия/u })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Сделать активной" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Отменить последнюю правку" }),
    ).toBeNull();

    heading.focus();
    expect(heading).toHaveFocus();
    expect(fireEvent.contextMenu(heading, { button: 2 })).toBe(false);
    let dialog = screen.getByRole("dialog", { name: "Начало" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveClass("sheet__panel", "theme-menu");
    expect(dialog.parentElement).toHaveClass("sheet", "action-sheet");
    expect(dialog.contains(document.activeElement)).toBe(true);
    for (const label of ["Переименовать", "Удалить", "Выше", "Ниже"]) {
      expect(
        within(dialog).getByRole("button", { name: label }),
      ).toBeInTheDocument();
    }
    expect(
      within(dialog).queryByRole("button", { name: "Сделать активной" }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("button", {
        name: "Отменить последнюю правку",
      }),
    ).toBeNull();
    // Четыре пункта и кнопка «Закрыть» — ничего лишнего.
    expect(within(dialog).getAllByRole("button")).toHaveLength(5);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(heading).toHaveFocus();

    fireEvent.keyDown(heading, { key: "F10", shiftKey: true });
    dialog = screen.getByRole("dialog", { name: "Начало" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(heading).toHaveFocus();

    fireEvent.keyDown(heading, { key: "ContextMenu" });
    expect(screen.getByRole("dialog", { name: "Начало" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });

    fireEvent.keyDown(heading, { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Начало" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyUp(heading, { key: "Enter" });

    fireEvent.keyDown(heading, { key: " " });
    expect(screen.getByRole("dialog", { name: "Начало" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyUp(heading, { key: " " });
  });

  it("открывает шторку действий долгим нажатием ≈500 мс и не открывает коротким тапом", async () => {
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    renderChapter(server, { path: "/" });
    const heading = await screen.findByRole("heading", {
      level: 2,
      name: "Начало",
    });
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
    expect(screen.getByRole("dialog", { name: "Начало" })).toBeInTheDocument();
    fireEvent.pointerUp(heading);
    expect(screen.getByRole("dialog", { name: "Начало" })).toBeInTheDocument();
    finishFakeTimers();
  });

  it("переименовывает главу из шторки действий и обновляет кэши chapter/structure", async () => {
    const user = userEvent.setup();
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало", text: "Текст.", wordCount: 1 }),
    });
    const queryClient = renderWithQueryClient(server, {
      structure: {
        book: { ...server.book! },
        activeChapterId: CHAPTER_ID,
        chapters: [
          { id: CHAPTER_ID, title: "Начало", position: 0, wordCount: 1 },
        ],
        totalWords: 1,
      },
    });
    await screen.findByRole("heading", { level: 2, name: "Начало" });

    const dialog = openChapterActions("Начало");
    await user.click(within(dialog).getByRole("button", { name: "Переименовать" }));
    const renameDialog = await screen.findByRole("dialog", {
      name: "Переименовать главу",
    });
    const input = within(renameDialog).getByRole("textbox", {
      name: "Новое название главы",
    });
    expect(input).toHaveValue("Начало");
    expect(input).toHaveFocus();

    await user.clear(input);
    await user.type(input, "Новая глава");
    await user.click(within(renameDialog).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Переименовать главу" }),
      ).toBeNull();
    });
    expect(
      await screen.findByRole("heading", { level: 2, name: "Новая глава" }),
    ).toBeInTheDocument();
    const patch = server.calls.find(
      (call) =>
        call.method === "PATCH" && call.url === `/api/chapters/${CHAPTER_ID}`,
    );
    expect(patch?.body).toBe(JSON.stringify({ title: "Новая глава" }));
    expect(patch?.headers.get(INIT_DATA_HEADER)).toBe(TEST_INIT_DATA);
    expect(
      queryClient.getQueryData<ChapterTextResponse>(
        queryKeys.chapter(CHAPTER_ID),
      )?.chapter.title,
    ).toBe("Новая глава");
    expect(
      queryClient.getQueryData<ChapterStructure>(queryKeys.structure(BOOK_ID))
        ?.chapters[0]?.title,
    ).toBe("Новая глава");
  });

  it("ошибка переименования показывает русский текст, сохраняет ввод и повторяется", async () => {
    const user = userEvent.setup();
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    server.renameOverride = () =>
      apiError(503, "tma_unavailable", "Сервис временно недоступен.");
    renderChapter(server, { path: "/" });
    await screen.findByRole("heading", { level: 2, name: "Начало" });

    const dialog = openChapterActions("Начало");
    await user.click(within(dialog).getByRole("button", { name: "Переименовать" }));
    const renameDialog = await screen.findByRole("dialog", {
      name: "Переименовать главу",
    });
    const input = within(renameDialog).getByRole("textbox", {
      name: "Новое название главы",
    });
    await user.clear(input);
    await user.type(input, "Новое имя");
    await user.click(within(renameDialog).getByRole("button", { name: "Сохранить" }));

    expect(
      await within(renameDialog).findByText("Сервис временно недоступен."),
    ).toBeInTheDocument();
    expect(input).toHaveValue("Новое имя");
    expect(renameDialog).toBeInTheDocument();

    server.renameOverride = null;
    await user.click(within(renameDialog).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Переименовать главу" }),
      ).toBeNull();
    });
    expect(
      await screen.findByRole("heading", { level: 2, name: "Новое имя" }),
    ).toBeInTheDocument();
    expect(server.calls.filter((call) => call.method === "PATCH")).toHaveLength(2);
  });

  it("переставляет главу выше и ниже через шторку действий, блокирует края и обновляет позицию", async () => {
    const user = userEvent.setup();
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({
        title: "Начало",
        position: 0,
        text: "Текст.",
        wordCount: 1,
      }),
      extraChapters: [
        testChapter(OTHER_CHAPTER_ID, "Вторая", {
          position: 1,
          text: "Второй.",
          wordCount: 1,
        }),
      ],
    });
    const queryClient = renderWithQueryClient(server, {
      structure: {
        book: { ...server.book! },
        activeChapterId: CHAPTER_ID,
        chapters: [
          { id: CHAPTER_ID, title: "Начало", position: 0, wordCount: 1 },
          {
            id: OTHER_CHAPTER_ID,
            title: "Вторая",
            position: 1,
            wordCount: 1,
          },
        ],
        totalWords: 2,
      },
    });
    await screen.findByRole("heading", { level: 2, name: "Начало" });
    expect(screen.getByText("Позиция 1 · 1 слово")).toBeInTheDocument();

    let dialog = openChapterActions("Начало");
    expect(within(dialog).getByRole("button", { name: "Выше" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Ниже" })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "Ниже" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Начало" })).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByText("Позиция 2 · 1 слово")).toBeInTheDocument();
    });
    const moveDown = server.calls.find(
      (call) =>
        call.method === "POST" &&
        call.url === `/api/chapters/${CHAPTER_ID}/move`,
    );
    expect(moveDown?.body).toBe(JSON.stringify({ direction: "down" }));
    expect(
      queryClient.getQueryData<ChapterStructure>(queryKeys.structure(BOOK_ID))
        ?.chapters.find((entry) => entry.id === CHAPTER_ID)?.position,
    ).toBe(1);

    dialog = openChapterActions("Начало");
    expect(within(dialog).getByRole("button", { name: "Выше" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Ниже" })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "Выше" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Начало" })).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByText("Позиция 1 · 1 слово")).toBeInTheDocument();
    });
    expect(
      server.calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url === `/api/chapters/${CHAPTER_ID}/move`,
      ),
    ).toHaveLength(2);
  });

  it("ошибка перестановки показывает русский текст и не меняет позицию", async () => {
    const user = userEvent.setup();
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало", position: 0 }),
      extraChapters: [
        testChapter(OTHER_CHAPTER_ID, "Вторая", { position: 1 }),
      ],
    });
    server.moveOverride = () =>
      apiError(503, "tma_unavailable", "Сервис временно недоступен.");
    renderChapter(server, { path: "/" });
    await screen.findByRole("heading", { level: 2, name: "Начало" });

    const dialog = openChapterActions("Начало");
    await user.click(within(dialog).getByRole("button", { name: "Ниже" }));

    expect(
      await screen.findByText("Сервис временно недоступен."),
    ).toBeInTheDocument();
    expect(screen.getByText("Позиция 1 · 4 слова")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Начало" })).toBeNull();
  });

  it("удаляет главу после InlineConfirm, обновляет кэши и снимает метку отмены", async () => {
    const user = userEvent.setup();
    rememberAppliedEdit(CHAPTER_ID);
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    const queryClient = renderWithQueryClient(server, {
      structure: {
        book: { ...server.book! },
        activeChapterId: CHAPTER_ID,
        chapters: [
          { id: CHAPTER_ID, title: "Начало", position: 0, wordCount: 4 },
        ],
        totalWords: 4,
      },
    });
    const heading = await screen.findByRole("heading", {
      level: 2,
      name: "Начало",
    });

    let dialog = openChapterActions("Начало");
    await user.click(within(dialog).getByRole("button", { name: "Удалить" }));
    let deleteDialog = await screen.findByRole("dialog", {
      name: "Удалить главу",
    });
    expect(deleteDialog.contains(document.activeElement)).toBe(true);
    const confirmGroup = within(deleteDialog).getByRole("group", {
      name: "Удаление главы «Начало»",
    });
    expect(within(confirmGroup).getByText("Удалить?")).toBeInTheDocument();
    expect(
      within(confirmGroup).getByRole("button", { name: "Да" }),
    ).toBeEnabled();
    expect(
      within(confirmGroup).getByRole("button", { name: "Отмена" }),
    ).toBeEnabled();
    expect(server.calls.filter((call) => call.method === "DELETE")).toHaveLength(0);

    await user.click(within(confirmGroup).getByRole("button", { name: "Отмена" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Удалить главу" }),
      ).toBeNull();
    });
    expect(server.calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
    expect(
      screen.getByRole("heading", { level: 2, name: "Начало" }),
    ).toBeInTheDocument();
    expect(heading).toHaveFocus();

    dialog = openChapterActions("Начало");
    await user.click(within(dialog).getByRole("button", { name: "Удалить" }));
    deleteDialog = await screen.findByRole("dialog", { name: "Удалить главу" });
    await user.click(within(deleteDialog).getByRole("button", { name: "Да" }));

    await waitFor(() => {
      expect(screen.getByText("Оглавление")).toBeInTheDocument();
    });
    expect(screen.queryByRole("dialog", { name: "Удалить главу" })).toBeNull();
    const deletes = server.calls.filter((call) => call.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.url).toBe(`/api/chapters/${CHAPTER_ID}`);
    expect(deletes[0]?.headers.get("idempotency-key")).toBeNull();
    expect(
      queryClient.getQueryData<ChapterTextResponse>(
        queryKeys.chapter(CHAPTER_ID),
      ),
    ).toBeUndefined();
    // Структура перечитана без удалённой главы (инвалидация кэша 009).
    await waitFor(() => {
      expect(
        queryClient.getQueryData<ChapterStructure>(
          queryKeys.structure(BOOK_ID),
        )?.chapters,
      ).toEqual([]);
    });
    expect(readAppliedEdit(CHAPTER_ID)).toBe(false);
  });

  it("ошибка удаления оставляет подтверждение для повтора и показывает русский текст", async () => {
    const user = userEvent.setup();
    rememberAppliedEdit(CHAPTER_ID);
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    server.deleteOverride = () =>
      Promise.reject(new TypeError("Failed to fetch"));
    renderWithQueryClient(server, {
      structure: {
        book: { ...server.book! },
        activeChapterId: CHAPTER_ID,
        chapters: [
          { id: CHAPTER_ID, title: "Начало", position: 0, wordCount: 4 },
        ],
        totalWords: 4,
      },
    });
    await screen.findByRole("heading", { level: 2, name: "Начало" });

    const actions = openChapterActions("Начало");
    await user.click(within(actions).getByRole("button", { name: "Удалить" }));
    const deleteDialog = await screen.findByRole("dialog", {
      name: "Удалить главу",
    });
    await user.click(within(deleteDialog).getByRole("button", { name: "Да" }));

    expect(
      await within(deleteDialog).findByText(
        "Нет соединения с сервером. Проверьте сеть.",
      ),
    ).toBeInTheDocument();
    expect(
      within(deleteDialog).getByRole("button", { name: "Да" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("heading", { level: 2, name: "Начало" }),
    ).toBeInTheDocument();

    server.deleteOverride = null;
    await user.click(within(deleteDialog).getByRole("button", { name: "Да" }));
    await waitFor(() => {
      expect(screen.getByText("Оглавление")).toBeInTheDocument();
    });
    expect(server.calls.filter((call) => call.method === "DELETE")).toHaveLength(2);
  });

  it("404 удаления показывает «Не найдено.» и снимает метку отмены", async () => {
    const user = userEvent.setup();
    rememberAppliedEdit(CHAPTER_ID);
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });
    server.deleteOverride = () => apiError(404, "not_found", "Не найдено.");
    renderWithQueryClient(server, {
      structure: {
        book: { ...server.book! },
        activeChapterId: CHAPTER_ID,
        chapters: [
          { id: CHAPTER_ID, title: "Начало", position: 0, wordCount: 4 },
        ],
        totalWords: 4,
      },
    });
    await screen.findByRole("heading", { level: 2, name: "Начало" });

    const actions = openChapterActions("Начало");
    await user.click(within(actions).getByRole("button", { name: "Удалить" }));
    const deleteDialog = await screen.findByRole("dialog", {
      name: "Удалить главу",
    });
    await user.click(within(deleteDialog).getByRole("button", { name: "Да" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Не найдено.");
    expect(
      screen.queryByRole("dialog", { name: "Удалить главу" }),
    ).toBeNull();
    expect(readAppliedEdit(CHAPTER_ID)).toBe(false);
    expect(server.calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
  });

  it("показывает отмену только при доступной метке и читает fallback из состояния перехода", async () => {
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало" }),
    });

    renderChapter(server, { path: "/" });
    await screen.findByRole("heading", { level: 2, name: "Начало" });
    let dialog = openChapterActions("Начало");
    expect(
      within(dialog).queryByRole("button", {
        name: "Отменить последнюю правку",
      }),
    ).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    cleanup();

    forgetAppliedEdit(CHAPTER_ID);
    rememberAppliedEdit(CHAPTER_ID);
    renderChapter(server, { path: "/" });
    await screen.findByRole("heading", { level: 2, name: "Начало" });
    dialog = openChapterActions("Начало");
    expect(
      within(dialog).getByRole("button", { name: "Отменить последнюю правку" }),
    ).toBeEnabled();
    fireEvent.keyDown(document, { key: "Escape" });
    cleanup();

    forgetAppliedEdit(CHAPTER_ID);
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    const removeItem = vi
      .spyOn(Storage.prototype, "removeItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    try {
      renderWithQueryClient(server, {
        path: `/chapters/${CHAPTER_ID}`,
        state: { editApplied: true },
      });
      await screen.findByRole("heading", { level: 2, name: "Начало" });
      dialog = openChapterActions("Начало");
      expect(
        within(dialog).getByRole("button", { name: "Отменить последнюю правку" }),
      ).toBeEnabled();
      fireEvent.keyDown(document, { key: "Escape" });
    } finally {
      getItem.mockRestore();
      removeItem.mockRestore();
    }
  });

  it("после успешного применения правки ставит метку отмены и показывает пункт в шторке", async () => {
    const user = userEvent.setup();
    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({
        title: "Начало",
        text: "Старый текст.",
        wordCount: 2,
      }),
    });
    server.editPreviewOverride = () =>
      jsonResponse({
        editId: EDIT_ID,
        chapterTitle: "Начало",
        summary: "Сократить.",
        fragment: {
          paragraphIndex: 0,
          before: "Старый текст.",
          after: "Новый текст.",
        },
      });
    server.editApplyOverride = () =>
      jsonResponse({
        kind: "applied",
        chapter: {
          id: CHAPTER_ID,
          title: "Начало",
          position: 0,
          text: "Новый текст.",
          wordCount: 2,
          updatedAt: "2026-02-14T10:00:00.000Z",
        },
      });

    renderWithQueryClient(server, { path: `/edits/${EDIT_ID}` });
    const dialog = await screen.findByRole("dialog", {
      name: "Правка главы",
    });
    expect(
      await within(dialog).findByText("Абзац 1 · Сократить."),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Применить" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      await screen.findByRole("heading", { level: 2, name: "Начало" }),
    ).toBeInTheDocument();
    expect(textBlock().textContent).toBe("Новый текст.");
    expect(readAppliedEdit(CHAPTER_ID)).toBe(true);

    const actions = openChapterActions("Начало");
    expect(
      within(actions).getByRole("button", {
        name: "Отменить последнюю правку",
      }),
    ).toBeEnabled();
  });
});

describe("экран «Глава»: безопасность разметки", () => {
  it("не использует innerHTML и dangerouslySetInnerHTML", async () => {
    const source = readFileSync(join(import.meta.dirname, "ChapterScreen.tsx"), "utf8");
    expect(source).not.toMatch(/dangerouslySetInnerHTML|innerHTML/u);

    const server = new FakeChapterServer({
      book: testBook(BOOK_ID, "Повесть"),
      chapter: chapter({ title: "Начало", text: "Первый абзац.\n\nВторой." }),
    });
    renderChapter(server, { path: "/" });

    expect(
      await screen.findByRole("heading", { level: 2, name: "Начало" }),
    ).toBeInTheDocument();
    // Абзацы — React-узлы с ролью кнопки, а не вставленный HTML.
    expect(paragraphButtons()).toHaveLength(2);
    expect(document.querySelector("[dangerouslysetinnerhtml]")).toBeNull();
  });
});
