/**
 * Контракт оверлея поиска «Стола» (specs/011-sofia-desk/spec.md FR-12,
 * design-system.md §6.10, T-028).
 *
 * Проверяются состав/тексты/подсказка, чипы, debounce и отмена устаревших
 * запросов, группы/порядок/тег «по смыслу»/сниппет/мета, открытие листа,
 * главы и книги, пустой результат, деградация до прямого поиска без тега,
 * ошибки/повтор с сохранением запроса (`409`/сеть), глубокая ссылка
 * `/search?q=…`, фокус/Escape/фон/фокус-ловушка, клавиатурное открытие
 * результата, длинные тексты на 320–430 px, отсутствие лишних элементов,
 * `innerHTML` и утечек `ownerId`/рукописи.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SearchBookItem,
  SearchChapterItem,
  SearchGroups,
  SearchResponse,
  SearchSheetItem,
} from "@contracts";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient } from "../api/query";
import { routes } from "../routes";
import { LampProvider } from "../theme/context";
import { TelegramProvider } from "../telegram/context";
import {
  apiError,
  deferred,
  fakeTelegramWithBack,
  jsonResponse,
  TEST_INIT_DATA,
} from "../test/fakes";
import { SearchFakeServer, emptySearchResponse } from "../test/search-fakes";
import { testBook, testChapter } from "../test/drafts-fakes";
import { chaptersLabel, wordsLabel } from "../lib/words";
import {
  SEARCH_CHIPS,
  SEARCH_DEBOUNCE_MS,
  SEARCH_EMPTY,
  SEARCH_ERROR_TITLE,
  SEARCH_FIELD_LABEL,
  SEARCH_GROUP_TITLES,
  SEARCH_HINT,
  SEARCH_LOADING,
  SEARCH_PLACEHOLDER,
  SEARCH_SEMANTIC_TAG,
  searchSheetMetaLabel,
} from "./SearchOverlay";

const SOURCE = readFileSync(
  join(import.meta.dirname, "SearchOverlay.tsx"),
  "utf8",
);
const CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

const BOOK_A = "11111111-1111-4111-8111-111111111111";
const BOOK_B = "22222222-2222-4222-8222-222222222222";
const CHAPTER_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const CHAPTER_2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const SHEET_1 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const SHEET_2 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";

const BOOK_TITLE_A = "Тихая книга";
const BOOK_TITLE_B = "Вторая книга";
const CHAPTER_TITLE_1 = "Глава про вокзал";
const CHAPTER_TITLE_2 = "Глава про веранду";
const CHAPTER_TEXT_1 = "Первый абзац главы про поезд и вокзал.";
const CHAPTER_TEXT_2 = "Второй абзац про веранду.";
const SHEET_TITLE_1 = "Лист про поезд";
const SHEET_RAW_1 = "Сцена на вокзале: поезд опаздывает на сутки.";
const SHEET_TITLE_2 = "Лист про набережную";
const SHEET_RAW_2 = "Ветер, вода и набережная утром.";

/** Локальная дата в прошлом: мета не зависит от «Сегодня»/«Вчера». */
const CREATED_AT = new Date(2020, 2, 12, 14, 5, 0, 0).toISOString();
const EXPECTED_SHEET_META = searchSheetMetaLabel({ createdAt: CREATED_AT });
const OWNER_SECRET = "owner-secret-123";
const FULL_MANUSCRIPT_SECRET = "Полный-текст-рукописи-который-не-должен-утечь";

const SEARCH_TIMEOUT = SEARCH_DEBOUNCE_MS + 2_000;

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(CSS);
  if (!match?.[1]) {
    throw new Error(`Нет правила ${selector}`);
  }
  return match[1];
}

function makeServer(): SearchFakeServer {
  const server = new SearchFakeServer({
    books: [
      testBook(BOOK_A, BOOK_TITLE_A, true),
      testBook(BOOK_B, BOOK_TITLE_B),
    ],
    chaptersByBook: new Map([
      [
        BOOK_A,
        [
          testChapter(CHAPTER_1, CHAPTER_TITLE_1, 0, CHAPTER_TEXT_1),
          testChapter(CHAPTER_2, CHAPTER_TITLE_2, 1, CHAPTER_TEXT_2),
        ],
      ],
      [BOOK_B, []],
    ]),
  });
  server.addSheet({
    id: SHEET_1,
    title: SHEET_TITLE_1,
    rawText: SHEET_RAW_1,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  });
  server.addSheet({
    id: SHEET_2,
    title: SHEET_TITLE_2,
    rawText: SHEET_RAW_2,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  });
  return server;
}

function makeSheetItem(
  overrides: Partial<SearchSheetItem> = {},
): SearchSheetItem {
  return {
    kind: "sheet",
    id: SHEET_1,
    title: SHEET_TITLE_1,
    snippet: "Сцена на вокзале: поезд опаздывает на сутки.",
    semantic: false,
    meta: {
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      bookId: BOOK_A,
      bookTitle: BOOK_TITLE_A,
      chapterId: CHAPTER_1,
      chapterTitle: CHAPTER_TITLE_1,
    },
    ...overrides,
  };
}

function makeChapterItem(
  overrides: Partial<SearchChapterItem> = {},
): SearchChapterItem {
  return {
    kind: "chapter",
    id: CHAPTER_1,
    title: CHAPTER_TITLE_1,
    snippet: "Первый абзац главы про поезд и вокзал.",
    semantic: false,
    meta: {
      bookId: BOOK_A,
      bookTitle: BOOK_TITLE_A,
      updatedAt: CREATED_AT,
    },
    ...overrides,
  };
}

function makeBookItem(overrides: Partial<SearchBookItem> = {}): SearchBookItem {
  return {
    kind: "book",
    id: BOOK_B,
    title: BOOK_TITLE_B,
    snippet: BOOK_TITLE_B,
    semantic: false,
    meta: {
      chaptersCount: 2,
      wordsCount: 15,
    },
    ...overrides,
  };
}

function makeResponse(
  query: string,
  groups: Partial<SearchGroups> = {},
): SearchResponse {
  return {
    query,
    groups: {
      sheets: groups.sheets ?? [],
      chapters: groups.chapters ?? [],
      books: groups.books ?? [],
    },
  };
}

interface RenderOptions {
  readonly server?: SearchFakeServer;
  readonly path?: string;
}

function renderSearchApp(options: RenderOptions = {}) {
  const server = options.server ?? makeServer();
  const queryClient = createAppQueryClient();
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: server.fetch as typeof fetch,
  });
  const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
  const router = createMemoryRouter(routes, {
    initialEntries: [options.path ?? "/desk"],
  });
  const result = render(
    <LampProvider>
      <TelegramProvider context={telegram}>
        <ApiClientProvider client={client}>
          <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </ApiClientProvider>
      </TelegramProvider>
    </LampProvider>,
  );
  return { ...result, server, queryClient, router, telegram };
}

async function waitForDeskReady(): Promise<void> {
  await waitFor(
    () => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
    },
    { timeout: SEARCH_TIMEOUT },
  );
}

async function openSearch(server: SearchFakeServer = makeServer()) {
  const context = renderSearchApp({ server, path: "/desk" });
  await waitForDeskReady();
  const trigger = screen.getByRole("button", { name: "Поиск" });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "Поиск" });
  return { ...context, trigger, dialog };
}

function typeQuery(input: HTMLElement, value: string): void {
  fireEvent.change(input, { target: { value } });
}

beforeEach(() => {
  // История jsdom не должна уводить со стола при закрытии слоёв.
  vi.spyOn(window.history, "back").mockImplementation(() => undefined);
  vi.spyOn(window.history, "go").mockImplementation(() => undefined);
  window.history.replaceState(null, "", "/desk");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/desk");
});

describe("SearchOverlay: состав, чипы и подсказка", () => {
  it("показывает верх «‹»/«Поиск», поле, четыре чипа и подсказку, скрывает её при вводе и не шлёт пустой запрос", async () => {
    const { dialog, server } = await openSearch();

    expect(
      within(dialog).getByRole("heading", { level: 2, name: "Поиск" }),
    ).toBeInTheDocument();
    const back = within(dialog).getByRole("button", { name: "Назад" });
    expect(back).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Закрыть" })).toBeNull();

    const input = within(dialog).getByLabelText(SEARCH_FIELD_LABEL);
    expect(input).toHaveAttribute("type", "search");
    expect(input).toHaveAttribute("placeholder", SEARCH_PLACEHOLDER);
    expect(input).toHaveValue("");
    expect(input).toHaveClass("search-field__input", "lamp-shadow-card");
    expect(within(dialog).getByRole("searchbox")).toBe(input);

    const buttons = within(dialog)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(buttons).toEqual(["Назад", ...SEARCH_CHIPS]);
    for (const chip of SEARCH_CHIPS) {
      const chipButton = within(dialog).getByRole("button", { name: chip });
      expect(chipButton).toHaveClass("desk-search__chip");
      expect(chipButton.tagName).toBe("BUTTON");
    }
    expect(within(dialog).getByText(SEARCH_HINT)).toHaveClass(
      "desk-search__hint",
    );
    expect(within(dialog).queryByText(SEARCH_EMPTY)).toBeNull();
    expect(within(dialog).queryByText(SEARCH_LOADING)).toBeNull();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(within(dialog).queryAllByRole("heading", { level: 3 })).toHaveLength(
      0,
    );
    expect(server.searchCalls).toHaveLength(0);

    typeQuery(input, "п");
    expect(within(dialog).queryByText(SEARCH_HINT)).toBeNull();
    expect(server.searchCalls).toHaveLength(0);

    typeQuery(input, "   ");
    expect(within(dialog).getByText(SEARCH_HINT)).toBeInTheDocument();
    expect(server.searchCalls).toHaveLength(0);
  });

  it("чип подставляет запрос, сразу запускает поиск и возвращает фокус в поле", async () => {
    const server = makeServer();
    server.searchResponses.set(
      "поезд",
      jsonResponse(
        makeResponse("поезд", {
          sheets: [makeSheetItem()],
        }),
      ),
    );
    const { dialog } = await openSearch(server);
    const input = within(dialog).getByLabelText(SEARCH_FIELD_LABEL);

    await userEvent.click(within(dialog).getByRole("button", { name: "поезд" }));
    expect(input).toHaveValue("поезд");
    expect(input).toHaveFocus();
    expect(within(dialog).queryByText(SEARCH_HINT)).toBeNull();
    await waitFor(() => {
      expect(server.searchCalls.map((call) => call.q)).toEqual(["поезд"]);
    });
    expect(
      await within(dialog).findByText(SHEET_TITLE_1),
    ).toBeInTheDocument();
  });
});

describe("SearchOverlay: запросы, debounce и отмена", () => {
  it("ждёт debounce, кодирует q и не отправляет пустой запрос", async () => {
    const server = makeServer();
    server.searchResponses.set(
      "поезд и вокзал",
      jsonResponse(makeResponse("поезд и вокзал")),
    );
    const { dialog } = await openSearch(server);
    const input = within(dialog).getByLabelText(SEARCH_FIELD_LABEL);

    typeQuery(input, "п");
    typeQuery(input, "по");
    typeQuery(input, "поезд");
    expect(server.searchCalls).toHaveLength(0);
    await waitFor(
      () => {
        expect(server.searchCalls).toHaveLength(1);
      },
      { timeout: SEARCH_TIMEOUT },
    );
    expect(server.searchCalls[0]?.q).toBe("поезд");
    expect(server.searchCalls[0]?.url).toBe(
      `/api/search?q=${encodeURIComponent("поезд")}`,
    );

    typeQuery(input, "  поезд и вокзал  ");
    await waitFor(
      () => {
        expect(server.searchCalls).toHaveLength(2);
      },
      { timeout: SEARCH_TIMEOUT },
    );
    expect(server.searchCalls[1]?.q).toBe("поезд и вокзал");
    expect(server.searchCalls[1]?.url).toBe(
      `/api/search?q=${encodeURIComponent("поезд и вокзал")}`,
    );
    expect(await within(dialog).findByText(SEARCH_EMPTY)).toBeInTheDocument();

    const callsBeforeBlank = server.searchCalls.length;
    typeQuery(input, "   ");
    expect(await within(dialog).findByText(SEARCH_HINT)).toBeInTheDocument();
    await new Promise((resolve) => {
      setTimeout(resolve, SEARCH_DEBOUNCE_MS + 30);
    });
    expect(server.searchCalls).toHaveLength(callsBeforeBlank);
  });

  it("игнорирует устаревший ответ, отменяет прошлый запрос и не фильтрует выдачу", async () => {
    const server = makeServer();
    const firstGate = deferred<void>();
    server.searchGates.set("поезд", firstGate);
    server.searchResponses.set(
      "поезд",
      jsonResponse(
        makeResponse("поезд", { sheets: [makeSheetItem()] }),
      ),
    );
    server.searchResponses.set(
      "веранда",
      jsonResponse(
        makeResponse("веранда", {
          sheets: [
            makeSheetItem({
              id: SHEET_2,
              title: "Совсем другое название",
              snippet: "Текст без искомого слова.",
            }),
          ],
        }),
      ),
    );
    const { dialog } = await openSearch(server);
    const input = within(dialog).getByLabelText(SEARCH_FIELD_LABEL);

    typeQuery(input, "поезд");
    await waitFor(
      () => {
        expect(server.searchCalls).toHaveLength(1);
      },
      { timeout: SEARCH_TIMEOUT },
    );
    const firstCall = server.searchCalls[0]!;
    expect(firstCall.q).toBe("поезд");
    expect(firstCall.aborted).toBe(false);

    typeQuery(input, "веранда");
    await waitFor(
      () => {
        expect(
          server.searchCalls.some((call) => call.q === "веранда"),
        ).toBe(true);
      },
      { timeout: SEARCH_TIMEOUT },
    );
    await waitFor(() => {
      expect(firstCall.aborted).toBe(true);
    });
    expect(firstCall.signal?.aborted).toBe(true);

    // Сервер вернул запись без искомого слова — клиент показывает её как есть.
    expect(
      await within(dialog).findByText("Совсем другое название"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText("Текст без искомого слова."),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(SHEET_TITLE_1)).toBeNull();

    firstGate.resolve();
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    expect(
      within(dialog).getByText("Совсем другое название"),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(SHEET_TITLE_1)).toBeNull();
  });

  it("показывает состояние загрузки, пока ответ ещё не пришёл", async () => {
    const server = makeServer();
    const gate = deferred<void>();
    server.searchGates.set("поезд", gate);
    server.searchResponses.set(
      "поезд",
      jsonResponse(
        makeResponse("поезд", { sheets: [makeSheetItem()] }),
      ),
    );
    const { dialog } = await openSearch(server);
    typeQuery(within(dialog).getByLabelText(SEARCH_FIELD_LABEL), "поезд");

    expect(
      await within(dialog).findByText(SEARCH_LOADING, undefined, {
        timeout: SEARCH_TIMEOUT,
      }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("status")).toHaveTextContent(SEARCH_LOADING);

    gate.resolve();
    expect(
      await within(dialog).findByText(SHEET_TITLE_1),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(SEARCH_LOADING)).toBeNull();
  });
});

describe("SearchOverlay: группы, тег, сниппет и мета", () => {
  it("выводит группы «Листы»/«Главы»/«Книги» в порядке ответа, тег только для semantic и мету по типу", async () => {
    const server = makeServer();
    const firstSheet = makeSheetItem({
      id: SHEET_1,
      title: "Первый лист",
      snippet: "Сниппет первого листа.",
      semantic: false,
    });
    const semanticSheet = makeSheetItem({
      id: SHEET_2,
      title: "Второй лист",
      snippet: "Сниппет второго листа.",
      semantic: true,
    });
    const directChapter = makeChapterItem({
      id: CHAPTER_2,
      title: CHAPTER_TITLE_2,
      snippet: "Сниппет главы.",
      semantic: false,
    });
    const semanticChapter = makeChapterItem({
      id: CHAPTER_1,
      title: CHAPTER_TITLE_1,
      snippet: "Семантический сниппет главы.",
      semantic: true,
      meta: {
        bookId: BOOK_A,
        bookTitle: BOOK_TITLE_A,
        updatedAt: CREATED_AT,
      },
    });
    const book = makeBookItem({
      id: BOOK_B,
      title: BOOK_TITLE_B,
      semantic: false,
      meta: { chaptersCount: 2, wordsCount: 15 },
    });
    server.searchResponses.set(
      "поезд",
      jsonResponse(
        makeResponse("поезд", {
          sheets: [firstSheet, semanticSheet],
          chapters: [directChapter, semanticChapter],
          books: [book],
        }),
      ),
    );
    const { dialog } = await openSearch(server);
    typeQuery(within(dialog).getByLabelText(SEARCH_FIELD_LABEL), "поезд");

    expect(await within(dialog).findByText("Первый лист")).toBeInTheDocument();
    const headings = within(dialog).getAllByRole("heading", { level: 3 });
    expect(headings.map((heading) => heading.textContent)).toEqual([
      SEARCH_GROUP_TITLES.sheets,
      SEARCH_GROUP_TITLES.chapters,
      SEARCH_GROUP_TITLES.books,
    ]);

    const sheetsSection = within(dialog).getByRole("region", {
      name: SEARCH_GROUP_TITLES.sheets,
    });
    const sheetButtons = within(sheetsSection).getAllByRole("button");
    expect(sheetButtons).toHaveLength(2);
    expect(sheetButtons[0]).toHaveTextContent("Первый лист");
    expect(sheetButtons[1]).toHaveTextContent("Второй лист");
    expect(within(sheetButtons[0]!).queryByText(SEARCH_SEMANTIC_TAG)).toBeNull();
    expect(
      within(sheetButtons[1]!).getByText(SEARCH_SEMANTIC_TAG),
    ).toBeInTheDocument();
    expect(
      within(sheetButtons[0]!).getByText("Сниппет первого листа."),
    ).toHaveClass("desk-search__snippet");
    expect(
      within(sheetButtons[0]!).getByText(EXPECTED_SHEET_META),
    ).toHaveClass("desk-search__meta");

    const chaptersSection = within(dialog).getByRole("region", {
      name: SEARCH_GROUP_TITLES.chapters,
    });
    const chapterButtons = within(chaptersSection).getAllByRole("button");
    expect(chapterButtons).toHaveLength(2);
    expect(chapterButtons[0]).toHaveTextContent(CHAPTER_TITLE_2);
    expect(
      within(chapterButtons[0]!).queryByText(SEARCH_SEMANTIC_TAG),
    ).toBeNull();
    expect(
      within(chapterButtons[1]!).getByText(SEARCH_SEMANTIC_TAG),
    ).toBeInTheDocument();
    const chapterMeta = within(chapterButtons[0]!).getByText(BOOK_TITLE_A);
    expect(chapterMeta).toHaveClass("desk-search__meta");
    expect(within(chapterButtons[0]!).getByText("Сниппет главы.")).toHaveClass(
      "desk-search__snippet",
    );

    const booksSection = within(dialog).getByRole("region", {
      name: SEARCH_GROUP_TITLES.books,
    });
    const bookButtons = within(booksSection).getAllByRole("button");
    expect(bookButtons).toHaveLength(1);
    expect(bookButtons[0]).toHaveTextContent(BOOK_TITLE_B);
    expect(within(bookButtons[0]!).queryByText(SEARCH_SEMANTIC_TAG)).toBeNull();
    expect(
      within(bookButtons[0]!).getByText(
        `${chaptersLabel(2)} · ${wordsLabel(15)}`,
      ),
    ).toHaveClass("desk-search__meta");
    expect(bookButtons[0]!.querySelector(".desk-search__snippet")).toBeNull();
  });

  it("пустой результат показывает «Ничего не нашлось. Попробуйте другое слово.» без групп", async () => {
    const server = makeServer();
    server.searchResponses.set(
      "поезд",
      jsonResponse(emptySearchResponse("поезд")),
    );
    const { dialog } = await openSearch(server);
    typeQuery(within(dialog).getByLabelText(SEARCH_FIELD_LABEL), "поезд");

    const empty = await within(dialog).findByText(SEARCH_EMPTY);
    expect(empty).toHaveClass("desk-search__empty");
    expect(empty).toHaveAttribute("role", "status");
    expect(within(dialog).queryAllByRole("heading", { level: 3 })).toHaveLength(
      0,
    );
    expect(within(dialog).queryByText(SEARCH_SEMANTIC_TAG)).toBeNull();
  });

  it("деградация до прямого поиска: semantic=false не показывает тег и не даёт ошибку", async () => {
    const server = makeServer();
    server.searchResponses.set(
      "устал",
      jsonResponse(
        makeResponse("устал", {
          sheets: [
            makeSheetItem({
              title: "Прямое совпадение",
              semantic: false,
            }),
          ],
        }),
      ),
    );
    const { dialog } = await openSearch(server);
    typeQuery(within(dialog).getByLabelText(SEARCH_FIELD_LABEL), "устал");

    expect(
      await within(dialog).findByText("Прямое совпадение"),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(SEARCH_SEMANTIC_TAG)).toBeNull();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(within(dialog).queryByText(SEARCH_EMPTY)).toBeNull();
  });
});

describe("SearchOverlay: ошибки, сеть и повтор", () => {
  it("показывает русскую ошибку API с повтором и сохраняет запрос", async () => {
    const server = makeServer();
    server.searchResponses.set(
      "поезд",
      apiError(503, "tma_unavailable", "Сервис временно недоступен."),
    );
    const { dialog } = await openSearch(server);
    const input = within(dialog).getByLabelText(SEARCH_FIELD_LABEL);
    typeQuery(input, "поезд");

    expect(
      await within(dialog).findByText(
        "Сервис временно недоступен.",
        undefined,
        { timeout: SEARCH_TIMEOUT },
      ),
    ).toBeInTheDocument();
    const alert = within(dialog).getByRole("alert");
    expect(alert).toHaveClass("state", "state--error");
    expect(within(alert).getByText(SEARCH_ERROR_TITLE)).toBeInTheDocument();
    expect(input).toHaveValue("поезд");

    server.searchResponses.set(
      "поезд",
      jsonResponse(makeResponse("поезд", { sheets: [makeSheetItem()] })),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Повторить" }),
    );
    expect(
      await within(dialog).findByText(SHEET_TITLE_1),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(input).toHaveValue("поезд");
    expect(
      server.searchCalls.filter((call) => call.q === "поезд").length,
    ).toBe(2);
  });

  it("сеть и 409 сохраняют введённый запрос и дают понятную русскую ошибку с повтором", async () => {
    const server = makeServer();
    server.searchHandler = () => {
      throw new TypeError("Failed to fetch");
    };
    const { dialog } = await openSearch(server);
    const input = within(dialog).getByLabelText(SEARCH_FIELD_LABEL);
    typeQuery(input, "поезд");

    expect(
      await within(dialog).findByText(
        "Нет соединения с сервером. Проверьте сеть.",
        undefined,
        { timeout: SEARCH_TIMEOUT },
      ),
    ).toBeInTheDocument();
    expect(input).toHaveValue("поезд");

    server.searchHandler = () =>
      apiError(409, "busy", "Запрос уже выполняется. Попробуйте ещё раз.");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Повторить" }),
    );
    expect(
      await within(dialog).findByText(
        "Запрос уже выполняется. Попробуйте ещё раз.",
      ),
    ).toBeInTheDocument();
    expect(input).toHaveValue("поезд");

    server.searchHandler = (q) =>
      jsonResponse(makeResponse(q, { sheets: [makeSheetItem()] }));
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Повторить" }),
    );
    expect(
      await within(dialog).findByText(SHEET_TITLE_1),
    ).toBeInTheDocument();
    expect(input).toHaveValue("поезд");
    expect(
      server.searchCalls.filter((call) => call.q === "поезд"),
    ).toHaveLength(3);
  });

  it("некорректный ответ сервера показывает русскую ошибку без падения", async () => {
    const server = makeServer();
    server.searchHandler = () =>
      ({
        ok: true,
        status: 200,
        text: async () => "not-json",
      }) as Response;
    const { dialog } = await openSearch(server);
    typeQuery(within(dialog).getByLabelText(SEARCH_FIELD_LABEL), "поезд");
    expect(
      await within(dialog).findByText(
        "Сервер вернул некорректный ответ.",
        undefined,
        { timeout: SEARCH_TIMEOUT },
      ),
    ).toBeInTheDocument();
  });
});

describe("SearchOverlay: открытие результатов", () => {
  it("тап по листу открывает шторку листа и закрывает поиск", async () => {
    const server = makeServer();
    server.searchResponses.set(
      "поезд",
      jsonResponse(
        makeResponse("поезд", { sheets: [makeSheetItem()] }),
      ),
    );
    const { dialog } = await openSearch(server);
    typeQuery(within(dialog).getByLabelText(SEARCH_FIELD_LABEL), "поезд");
    const card = await within(dialog).findByRole("button", {
      name: new RegExp(SHEET_TITLE_1, "u"),
    });

    await userEvent.click(card);

    expect(screen.queryByRole("dialog", { name: "Поиск" })).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
    const sheetDialog = await screen.findByRole("dialog", {
      name: SHEET_TITLE_1,
    });
    expect(
      await within(sheetDialog).findByText(SHEET_RAW_1),
    ).toBeInTheDocument();
    expect(
      server.base.callsToPath(`/api/dictation/texts/${SHEET_1}`, "GET"),
    ).toHaveLength(1);
  });

  it("глава открывается с клавиатуры и заменяет поиск", async () => {
    const server = makeServer();
    server.searchResponses.set(
      "вокзал",
      jsonResponse(
        makeResponse("вокзал", {
          chapters: [makeChapterItem({ semantic: true })],
        }),
      ),
    );
    const { dialog } = await openSearch(server);
    typeQuery(within(dialog).getByLabelText(SEARCH_FIELD_LABEL), "вокзал");
    const card = await within(dialog).findByRole("button", {
      name: new RegExp(CHAPTER_TITLE_1, "u"),
    });
    card.focus();
    expect(card).toHaveFocus();
    await userEvent.keyboard("{Enter}");

    expect(screen.queryByRole("dialog", { name: "Поиск" })).toBeNull();
    const chapterDialog = await screen.findByRole("dialog", {
      name: CHAPTER_TITLE_1,
    });
    expect(
      await within(chapterDialog).findByText(CHAPTER_TEXT_1),
    ).toBeInTheDocument();
    expect(within(chapterDialog).queryByRole("searchbox")).toBeNull();
  });

  it("книга закрывает поиск и раскрывается в списке книг на «Столе»", async () => {
    const server = makeServer();
    server.searchResponses.set(
      "вторая",
      jsonResponse(
        makeResponse("вторая", { books: [makeBookItem()] }),
      ),
    );
    const { dialog } = await openSearch(server);
    typeQuery(within(dialog).getByLabelText(SEARCH_FIELD_LABEL), "вторая");
    const card = await within(dialog).findByRole("button", {
      name: new RegExp(BOOK_TITLE_B, "u"),
    });
    expect(card).toHaveTextContent(
      `${chaptersLabel(2)} · ${wordsLabel(15)}`,
    );
    await userEvent.click(card);

    expect(screen.queryByRole("dialog", { name: "Поиск" })).toBeNull();
    expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    await waitFor(() => {
      const targetHead = document.querySelector<HTMLButtonElement>(
        `[data-book-id="${BOOK_B}"] .desk-book__head`,
      );
      expect(targetHead).not.toBeNull();
      expect(targetHead).toHaveAttribute("aria-expanded", "true");
      const otherHead = document.querySelector<HTMLButtonElement>(
        `[data-book-id="${BOOK_A}"] .desk-book__head`,
      );
      expect(otherHead).toHaveAttribute("aria-expanded", "false");
    });
  });
});

describe("SearchOverlay: глубокая ссылка, фокус и доступность", () => {
  it("открывает оверлей по /search?q=… с подставленным запросом", async () => {
    const server = makeServer();
    server.searchResponses.set(
      "веранда",
      jsonResponse(
        makeResponse("веранда", {
          sheets: [makeSheetItem({ title: "На веранде" })],
        }),
      ),
    );
    renderSearchApp({
      server,
      path: `/search?q=${encodeURIComponent("веранда")}`,
    });
    const opened = await screen.findByRole("dialog", { name: "Поиск" });
    const input = within(opened).getByLabelText(SEARCH_FIELD_LABEL);
    expect(input).toHaveValue("веранда");
    expect(within(opened).queryByText(SEARCH_HINT)).toBeNull();
    expect(await within(opened).findByText("На веранде")).toBeInTheDocument();
    expect(server.searchCalls.map((call) => call.q)).toEqual(["веранда"]);
  });

  it("держит фокус в поле, замыкает Tab, закрывает Escape/фоном и возвращает фокус на лупу", async () => {
    const { dialog, trigger } = await openSearch();
    const input = within(dialog).getByLabelText(SEARCH_FIELD_LABEL);
    await waitFor(() => {
      expect(input).toHaveFocus();
    });

    const focusable = within(dialog).getAllByRole("button");
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(first).toHaveFocus();
    first.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    const reopened = await screen.findByRole("dialog", { name: "Поиск" });
    const backdrop = document.querySelector(".desk-overlay__backdrop");
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop!);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
    expect(reopened).not.toBeInTheDocument();
  });

  it("переносит длинные названия/сниппеты, держит зоны и стили из токенов", async () => {
    const longTitle = `Очень длинное название результата ${"слово ".repeat(30)}`.trim();
    const longSnippet = `Длинный сниппет ${"без обрезки текста ".repeat(40)}`.trim();
    const server = makeServer();
    server.searchResponses.set(
      "поезд",
      jsonResponse(
        makeResponse("поезд", {
          sheets: [
            makeSheetItem({ title: longTitle, snippet: longSnippet }),
          ],
        }),
      ),
    );
    const { dialog } = await openSearch(server);
    typeQuery(within(dialog).getByLabelText(SEARCH_FIELD_LABEL), "поезд");
    const title = await within(dialog).findByText(longTitle);
    expect(title).toHaveClass("desk-search__title");
    const snippet = within(dialog).getByText(longSnippet);
    expect(snippet).toHaveClass("desk-search__snippet");
    expect(title.textContent).toBe(longTitle);
    expect(snippet.textContent).toBe(longSnippet);

    const chip = ruleBody(".desk-search__chip");
    expect(chip).toMatch(/min-height:\s*var\(--tap-chip\)/u);
    expect(chip).toMatch(/min-width:\s*var\(--tap-chip\)/u);
    const card = ruleBody(".desk-search__card");
    expect(card).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(card).toMatch(/width:\s*100%/u);
    expect(card).toMatch(/min-width:\s*0/u);
    const snippetCss = ruleBody(".desk-search__snippet");
    expect(snippetCss).toMatch(/-webkit-line-clamp:\s*2/u);
    expect(snippetCss).toMatch(/display:\s*-webkit-box/u);
    expect(snippetCss).toMatch(/overflow:\s*hidden/u);
    expect(snippetCss).toMatch(/overflow-wrap:\s*anywhere/u);
    for (const selector of [
      ".desk-search__title",
      ".desk-search__meta",
      ".desk-search__hint",
    ]) {
      expect(ruleBody(selector)).toMatch(/overflow-wrap:\s*anywhere/u);
    }
    expect(ruleBody(".desk-search")).toMatch(/min-width:\s*0/u);
    expect(ruleBody(".desk-search__title-row")).toMatch(/flex-wrap:\s*wrap/u);
    expect(ruleBody(".desk-search__title")).toMatch(/font-family:\s*var\(--font-display\)/u);
  });

  it("не использует innerHTML и не выводит ownerId/текст рукописи/initData в DOM и консоль", async () => {
    const consoleSpies = (["log", "warn", "info", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    expect(SOURCE).not.toMatch(
      /innerHTML|dangerouslySetInnerHTML|outerHTML/u,
    );
    const server = makeServer();
    const leakySheet = {
      ...makeSheetItem(),
      ownerId: OWNER_SECRET,
      rawText: FULL_MANUSCRIPT_SECRET,
      meta: {
        ...makeSheetItem().meta,
        ownerId: OWNER_SECRET,
      },
    };
    server.searchResponses.set(
      "поезд",
      jsonResponse({
        query: "поезд",
        ownerId: OWNER_SECRET,
        groups: { sheets: [leakySheet], chapters: [], books: [] },
      } as unknown as SearchResponse),
    );
    const { dialog } = await openSearch(server);
    typeQuery(within(dialog).getByLabelText(SEARCH_FIELD_LABEL), "поезд");
    expect(await within(dialog).findByText(SHEET_TITLE_1)).toBeInTheDocument();

    const html = document.documentElement.outerHTML;
    expect(html).not.toContain(OWNER_SECRET);
    expect(html).not.toContain(FULL_MANUSCRIPT_SECRET);
    expect(html).not.toContain(TEST_INIT_DATA);
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        const text = call.map(String).join(" ");
        expect(text).not.toContain(OWNER_SECRET);
        expect(text).not.toContain(FULL_MANUSCRIPT_SECRET);
        expect(text).not.toContain(TEST_INIT_DATA);
      }
    }
  });
});
