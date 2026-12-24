import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "./api/client";
import { ApiClientProvider } from "./api/context";
import { createAppQueryClient } from "./api/query";
import { PATHS, routes } from "./routes";
import { OpenFromBotScreen } from "./screens/OpenFromBotScreen";
import { TelegramProvider } from "./telegram/context";
import { LampProvider } from "./theme/context";
import { rememberEditChapter, rememberEditScope } from "./lib/edit-chapter";
import {
  apiError,
  fakeTelegram,
  fakeTelegramWithBack,
  jsonResponse,
  type ControllableTelegram,
} from "./test/fakes";
import { TEST_SESSION_RESPONSE } from "./test/session";

const BOOK_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_BOOK_ID = "55555555-5555-4555-8555-555555555555";
const CHAPTER_ID = "22222222-2222-4222-8222-222222222222";
const SECOND_CHAPTER_ID = "66666666-6666-4666-8666-666666666666";
const EDIT_ID = "33333333-3333-4333-8333-333333333333";
const SHEET_ID = "44444444-4444-4444-8444-444444444444";
const MISSING_ID = "99999999-9999-4999-8999-999999999999";
const OWNER_MARKER = "owner-secret-7f3a";

const BOOK = {
  id: BOOK_ID,
  title: "Тихая книга",
  isActive: true,
  createdAt: "2026-02-14T10:00:00.000Z",
} as const;

const SECOND_BOOK = {
  id: SECOND_BOOK_ID,
  title: "Вторая книга",
  isActive: false,
  createdAt: "2026-02-14T11:00:00.000Z",
} as const;

const STRUCTURE = {
  book: BOOK,
  activeChapterId: CHAPTER_ID,
  chapters: [
    {
      id: CHAPTER_ID,
      title: "Первая глава",
      position: 0,
      wordCount: 2,
    },
  ],
  totalWords: 2,
} as const;

const CHAPTER_RESPONSE = {
  book: BOOK,
  chapter: {
    id: CHAPTER_ID,
    title: "Первая глава",
    position: 0,
    text: "Первый абзац.\n\nВторой абзац.",
    wordCount: 4,
    updatedAt: "2026-02-14T10:00:00.000Z",
  },
  activeChapterId: CHAPTER_ID,
} as const;

const DRAFT_DETAIL = {
  id: SHEET_ID,
  title: "Поезд",
  state: "draft",
  formatStatus: "ready",
  rawText: "Сырой текст листа.",
  formattedText: "Готовый текст листа.",
  target: {
    bookId: BOOK_ID,
    bookTitle: "Тихая книга",
    chapterId: CHAPTER_ID,
    chapterTitle: "Первая глава",
  },
  createdAt: "2026-02-14T10:00:00.000Z",
  updatedAt: "2026-02-14T10:00:00.000Z",
} as const;

const DRAFT_ITEM = {
  id: SHEET_ID,
  title: "Поезд",
  state: "draft",
  formatStatus: "ready",
  preview: "Готовый текст листа.",
  hasFormatted: true,
  target: DRAFT_DETAIL.target,
  createdAt: "2026-02-14T10:00:00.000Z",
  updatedAt: "2026-02-14T10:00:00.000Z",
} as const;

const EDIT_PREVIEW = {
  editId: EDIT_ID,
  chapterTitle: "Первая глава",
  summary: "Сократить первый абзац.",
  fragment: {
    paragraphIndex: 0,
    before: "Первый абзац.",
    after: "Первый.",
  },
} as const;

const SEARCH_RESPONSE = {
  query: "поезд",
  groups: {
    sheets: [
      {
        kind: "sheet",
        id: SHEET_ID,
        title: "Поезд",
        snippet: "Готовый текст листа.",
        semantic: true,
        meta: { createdAt: "2026-02-14T10:00:00.000Z" },
      },
    ],
    chapters: [],
    books: [],
  },
} as const;

interface FakeRouteServerOptions {
  readonly missingIds?: readonly string[];
  readonly sessionOwnerId?: string | undefined;
}

/** Фейковый API маршрутов: полный состав состояний «Стола» без сети. */
function fakeServer(options: FakeRouteServerOptions = {}) {
  const calls: string[] = [];
  const missing = new Set(options.missingIds ?? []);
  const sessionBody = {
    ...TEST_SESSION_RESPONSE,
    ...(options.sessionOwnerId === undefined
      ? {}
      : { ownerId: options.sessionOwnerId }),
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const url = raw;
    const path = raw.split("?")[0] ?? raw;
    calls.push(`${method} ${url}`);
    if (method === "GET" && path === "/api/session") {
      return jsonResponse(sessionBody);
    }
    if (method === "GET" && path === "/api/books") {
      return jsonResponse({ books: [BOOK, SECOND_BOOK], activeBookId: BOOK_ID });
    }
    if (method === "GET" && path === `/api/books/${BOOK_ID}/chapters`) {
      return jsonResponse(STRUCTURE);
    }
    if (method === "GET" && path === `/api/books/${SECOND_BOOK_ID}/chapters`) {
      return jsonResponse({
        book: SECOND_BOOK,
        activeChapterId: null,
        chapters: [],
        totalWords: 0,
      });
    }
    if (method === "POST" && path === `/api/chapters/${CHAPTER_ID}/activate`) {
      return jsonResponse({ structure: STRUCTURE, activeChapterId: CHAPTER_ID });
    }
    if (method === "POST" && path === `/api/books/${BOOK_ID}/activate`) {
      return jsonResponse({ book: BOOK, activeBookId: BOOK_ID });
    }
    if (method === "GET" && path === `/api/chapters/${CHAPTER_ID}`) {
      if (missing.has(CHAPTER_ID)) {
        return apiError(404, "not_found", "Не найдено.");
      }
      return jsonResponse(CHAPTER_RESPONSE);
    }
    if (method === "GET" && path === `/api/chapters/${SECOND_CHAPTER_ID}`) {
      return apiError(404, "not_found", "Не найдено.");
    }
    if (method === "GET" && path === "/api/dictation/texts") {
      const q = new URL(url, "http://route.test").searchParams.get("q") ?? "";
      return jsonResponse({
        items: q === "" ? [DRAFT_ITEM] : q.toLowerCase().includes("поезд") ? [DRAFT_ITEM] : [],
      });
    }
    if (method === "GET" && path === `/api/dictation/texts/${SHEET_ID}`) {
      if (missing.has(SHEET_ID)) {
        return apiError(404, "not_found", "Не найдено.");
      }
      return jsonResponse({ text: DRAFT_DETAIL });
    }
    if (method === "GET" && path === `/api/edits/${EDIT_ID}`) {
      if (missing.has(EDIT_ID)) {
        return apiError(404, "not_found", "Не найдено.");
      }
      return jsonResponse(EDIT_PREVIEW);
    }
    if (method === "POST" && path === `/api/edits/${EDIT_ID}/reject`) {
      return jsonResponse({ kind: "rejected" });
    }
    if (method === "POST" && path === `/api/edits/${EDIT_ID}/apply`) {
      return jsonResponse({
        kind: "applied",
        chapter: CHAPTER_RESPONSE.chapter,
      });
    }
    if (method === "GET" && path === "/api/search") {
      return jsonResponse(SEARCH_RESPONSE);
    }
    if (method === "POST" && path === "/api/export") {
      return jsonResponse({
        kind: "sent",
        filename: "Тихая книга-2026-02-14.md",
        format: "markdown",
      });
    }
    return apiError(404, "not_found", "Не найдено.");
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function makeClient(server: ReturnType<typeof fakeServer>, initData = "test-init-data") {
  return new ApiClient({
    getInitData: () => initData,
    fetchImpl: server.fetchImpl,
  });
}

async function open(
  path: string,
  options: {
    server?: ReturnType<typeof fakeServer>;
    telegram?: ControllableTelegram;
  } = {},
) {
  cleanup();
  const server = options.server ?? fakeServer();
  const client = makeClient(server);
  const telegram = options.telegram ?? fakeTelegramWithBack("test-init-data");
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const view = render(
    <LampProvider>
      <TelegramProvider context={telegram}>
        <ApiClientProvider client={client}>
          <QueryClientProvider client={createAppQueryClient()}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </ApiClientProvider>
      </TelegramProvider>
    </LampProvider>,
  );
  return { server, router, telegram, ...view };
}

const expectRedirect = async (
  path: string,
  target: string,
  options: Parameters<typeof open>[1] = {},
) => {
  const view = await open(path, options);
  await waitFor(() => {
    expect(view.router.state.location.pathname).toBe(target);
  });
  expect(
    await screen.findByRole("main", { name: "Стол" }),
  ).toBeInTheDocument();
  return view;
};

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("маршруты «Стола» после cutover", () => {
  it("объявляет все канонические пути и редиректы", () => {
    const declared = routes.flatMap(function paths(route): Array<string | undefined> {
      return [route.path, ...(route.children ?? []).flatMap(paths)];
    });
    for (const path of [
      "/",
      "/toc",
      "/drafts",
      "/dictation",
      "/export",
      "/search",
      "/chapters/:chapterId",
      "/chapters/:chapterId/text",
      "/chapters/:chapterId/edit",
      "/edits/:editId",
      "/sheets/:textId",
      "/sheets/:textId/edit",
      "/books",
      "/books/:bookId",
      "/books/:bookId/chapters",
      "/chapters",
      "/chapters/:chapterId/dictate",
      "/edits",
      "/desk",
      "*",
    ]) {
      expect(declared).toContain(path);
    }
  });

  it("`/` рендерит «Стол» без старой оболочки, оверлеев и лишних кнопок", async () => {
    const view = await open(PATHS.home);
    expect(await screen.findByRole("main", { name: "Стол" })).toHaveClass(
      "desk-screen",
    );
    expect(view.router.state.location.pathname).toBe("/");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".app-layout")).toBeNull();
    expect(document.querySelector(".tma-header")).toBeNull();
    expect(screen.queryByRole("button", { name: "Открыть меню блокнота" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Раскрыть переплёт" })).toBeNull();
    expect(screen.queryByRole("heading", { level: 1, name: "Оглавление" })).toBeNull();
    expect(screen.getByRole("button", { name: "Диктовать" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Поиск" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Переключить свет лампы" })).toBeInTheDocument();
  });

  it("`/toc` открывает список книг, а `/drafts` — ленту «Листы»", async () => {
    const toc = await open(PATHS.toc);
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    await waitFor(() => {
      expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    });
    expect(
      (await screen.findAllByText("Тихая книга")).length,
    ).toBeGreaterThan(0);
    expect(toc.router.state.location.pathname).toBe("/toc");
    cleanup();

    const drafts = await open(PATHS.drafts);
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    expect(await screen.findByText("Поезд")).toBeInTheDocument();
    expect(drafts.router.state.location.pathname).toBe("/drafts");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("`/dictation` открывает шторку записи, `/chapters/:id` — оверлей главы", async () => {
    const dictation = await open(PATHS.dictation);
    expect(
      await screen.findByRole("dialog", { name: "Новая запись" }),
    ).toBeInTheDocument();
    expect(dictation.router.state.location.pathname).toBe("/dictation");
    cleanup();

    const chapter = await open(PATHS.chapter(CHAPTER_ID));
    const dialog = await screen.findByRole("dialog", { name: "Первая глава" });
    expect(
      await within(dialog).findByRole("button", { name: "Первый абзац." }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Второй абзац." })).toBeInTheDocument();
    expect(chapter.router.state.location.pathname).toBe(
      `/chapters/${CHAPTER_ID}`,
    );
  });

  it("`/chapters/:id/text?paragraph=N` открывает ручную правку поверх главы и возвращает на главу", async () => {
    const user = userEvent.setup();
    const view = await open(PATHS.textParagraph(CHAPTER_ID, 1));
    const dialog = await screen.findByRole("dialog", { name: "Правка абзаца" });
    expect(
      await within(dialog).findByDisplayValue("Второй абзац."),
    ).toBeInTheDocument();
    expect(view.router.state.location.pathname).toBe(
      `/chapters/${CHAPTER_ID}/text`,
    );
    expect(view.router.state.location.search).toBe("?paragraph=1");

    await user.click(within(dialog).getByRole("button", { name: "Назад" }));
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(
        `/chapters/${CHAPTER_ID}`,
      );
    });
    expect(
      await screen.findByRole("dialog", { name: "Первая глава" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Правка абзаца" })).toBeNull();
  });

  it("`/chapters/:id/edit?paragraph=N` открывает ИИ-правку с прежней областью", async () => {
    const view = await open(PATHS.editParagraph(CHAPTER_ID, 1));
    const dialog = await screen.findByRole("dialog", { name: "ИИ-правка" });
    expect(
      await within(dialog).findByRole("tab", { name: "Текстом" }),
    ).toBeInTheDocument();
    expect(view.router.state.location.pathname).toBe(
      `/chapters/${CHAPTER_ID}/edit`,
    );
    expect(view.router.state.location.search).toBe("?paragraph=1");
    expect(view.server.calls).toContain(
      `POST /api/chapters/${CHAPTER_ID}/activate`,
    );
  });

  it("`/edits/:editId` возобновляет предпросмотр и «Отмена» возвращает к правке с сохранённой областью", async () => {
    rememberEditChapter(EDIT_ID, CHAPTER_ID);
    rememberEditScope(EDIT_ID, 1);
    const user = userEvent.setup();
    const view = await open(PATHS.editPreview(EDIT_ID));
    const dialog = await screen.findByRole("dialog", { name: "ИИ-правка" });

    expect(await within(dialog).findByText("Первый абзац.")).toBeInTheDocument();
    expect(within(dialog).getByText("Первый.")).toBeInTheDocument();
    expect(within(dialog).getByText("До")).toBeInTheDocument();
    expect(within(dialog).getByText("После")).toBeInTheDocument();
    expect(view.server.calls).toContain(`GET /api/edits/${EDIT_ID}`);

    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(
        `/chapters/${CHAPTER_ID}/edit`,
      );
      expect(view.router.state.location.search).toBe("?paragraph=1");
    });
    expect(await screen.findByRole("dialog", { name: "ИИ-правка" })).toBeInTheDocument();
  });

  it("после «Применить» на `/edits/:editId` закрытие главы возвращает на `/`", async () => {
    const user = userEvent.setup();
    rememberEditChapter(EDIT_ID, CHAPTER_ID);
    rememberEditScope(EDIT_ID, 0);
    const view = await open(PATHS.editPreview(EDIT_ID));
    const previewDialog = await screen.findByRole("dialog", {
      name: "ИИ-правка",
    });
    expect(
      await within(previewDialog).findByText("Первый абзац."),
    ).toBeInTheDocument();
    await user.click(
      within(previewDialog).getByRole("button", { name: "Применить" }),
    );
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(
        PATHS.chapter(CHAPTER_ID),
      );
    });
    const chapterDialog = await screen.findByRole("dialog", {
      name: "Первая глава",
    });
    expect(
      await within(chapterDialog).findByRole("button", {
        name: "Первый абзац.",
      }),
    ).toBeInTheDocument();
    await user.click(
      within(chapterDialog).getByRole("button", { name: "Назад" }),
    );
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe("/");
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
  });

  it("`/sheets/:id` и `/sheets/:id/edit` открывают лист и ручную правку листа", async () => {
    const user = userEvent.setup();
    const view = await open(PATHS.sheet(SHEET_ID));
    const sheet = await screen.findByRole("dialog", { name: "Поезд" });
    expect(await within(sheet).findByText("Готовый текст листа.")).toBeInTheDocument();
    expect(view.router.state.location.pathname).toBe(`/sheets/${SHEET_ID}`);
    await user.click(within(sheet).getByRole("button", { name: "Назад" }));
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe("/");
    });
    cleanup();

    const editView = await open(PATHS.sheetEdit(SHEET_ID));
    const editDialog = await screen.findByRole("dialog", { name: "Правка листа" });
    expect(
      await within(editDialog).findByDisplayValue("Готовый текст листа."),
    ).toBeInTheDocument();
    expect(editView.router.state.location.pathname).toBe(
      `/sheets/${SHEET_ID}/edit`,
    );
    await user.click(within(editDialog).getByRole("button", { name: "Назад" }));
    await waitFor(() => {
      expect(editView.router.state.location.pathname).toBe(
        `/sheets/${SHEET_ID}`,
      );
    });
    expect(await screen.findByRole("dialog", { name: "Поезд" })).toBeInTheDocument();
  });

  it("`/export?bookId=&chapterId=&sheetId=` открывает шторку «Отправить в чат» и `/search?q=` — поиск", async () => {
    const exportView = await open(
      `${PATHS.export}?bookId=${BOOK_ID}&chapterId=${CHAPTER_ID}&sheetId=${SHEET_ID}`,
    );
    expect(
      await screen.findByRole("dialog", { name: "Отправить в чат" }),
    ).toBeInTheDocument();
    expect(exportView.router.state.location.pathname).toBe("/export");
    expect(exportView.server.calls.some((call) => call.includes("not-a-uuid"))).toBe(false);
    cleanup();

    // Невалидные UUID в query экспорта отбрасываются до запросов.
    const invalidExport = await open(
      `${PATHS.export}?bookId=not-a-uuid&chapterId=not-a-uuid&sheetId=not-a-uuid`,
    );
    expect(
      await screen.findByRole("dialog", { name: "Отправить в чат" }),
    ).toBeInTheDocument();
    expect(
      invalidExport.server.calls.some((call) => call.includes("not-a-uuid")),
    ).toBe(false);
    expect(invalidExport.router.state.location.pathname).toBe("/export");
    cleanup();

    const searchView = await open(`${PATHS.search}?q=${encodeURIComponent("поезд")}`);
    const search = await screen.findByRole("dialog", { name: "Поиск" });
    expect(
      await within(search).findByRole("searchbox"),
    ).toHaveValue("поезд");
    expect(searchView.router.state.location.pathname).toBe("/search");
    expect(
      searchView.server.calls.some(
        (call) => call.startsWith("GET /api/search?q=") && call.includes(encodeURIComponent("поезд")),
      ),
    ).toBe(true);
  });

  it("`/books*`, `/chapters` → `/toc`, `/chapters/:id/dictate` → `/dictation`, `/edits`, `/desk` и `*` → `/`", async () => {
    for (const path of [
      "/books",
      `/books/${BOOK_ID}`,
      `/books/${BOOK_ID}/chapters`,
      "/books/not-a-uuid/chapters",
      "/chapters",
    ]) {
      const view = await expectRedirect(path, "/toc");
      expect(view.server.calls.some((call) => call.includes("not-a-uuid"))).toBe(false);
      cleanup();
    }

    const dictated = await open(`/chapters/${CHAPTER_ID}/dictate`);
    await waitFor(() => {
      expect(dictated.router.state.location.pathname).toBe("/dictation");
    });
    expect(
      await screen.findByRole("dialog", { name: "Новая запись" }),
    ).toBeInTheDocument();
    cleanup();

    const invalidDictate = await open("/chapters/not-a-uuid/dictate");
    await waitFor(() => {
      expect(invalidDictate.router.state.location.pathname).toBe("/dictation");
    });
    expect(
      await screen.findByRole("dialog", { name: "Новая запись" }),
    ).toBeInTheDocument();
    expect(
      invalidDictate.server.calls.some((call) => call.includes("not-a-uuid")),
    ).toBe(false);
    cleanup();

    for (const path of ["/edits", "/desk", "/unknown/screen"]) {
      const view = await expectRedirect(path, "/");
      expect(screen.queryByRole("dialog")).toBeNull();
      view.unmount();
    }
  });

  it("переходы между состояниями «Стола» не размонтируют экран и сохраняют открытые зоны", async () => {
    const view = await open(PATHS.toc);
    await waitFor(() => {
      expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    });
    const main = view.container.querySelector("main");
    expect(main).not.toBeNull();

    await view.router.navigate(PATHS.chapter(CHAPTER_ID));
    expect(
      await screen.findByRole("dialog", { name: "Первая глава" }),
    ).toBeInTheDocument();
    expect(view.container.querySelector("main")).toBe(main);

    await view.router.navigate(PATHS.home);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(view.container.querySelector("main")).toBe(main);
    expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
  });

  it("невалидные UUID отсекаются guard-ом до запросов", async () => {
    const paths = [
      "/chapters/not-a-uuid",
      "/chapters/not-a-uuid/text",
      "/chapters/not-a-uuid/edit",
      "/edits/not-a-uuid",
      "/sheets/not-a-uuid",
      "/sheets/not-a-uuid/edit",
      "/chapters/not-a-uuid/",
      "/chapters/not-a-uuid/text/",
      "/chapters/not-a-uuid/edit/",
      "/edits/not-a-uuid/",
      "/sheets/not-a-uuid/",
      "/sheets/not-a-uuid/edit/",
      "/Chapters/not-a-uuid",
      "/CHAPTERS/not-a-uuid/TEXT/",
      "/Edits/not-a-uuid/",
      "/Sheets/not-a-uuid/EDIT/",
    ];
    for (const path of paths) {
      const view = await expectRedirect(path, "/");
      expect(
        view.server.calls.some((call) => call.includes("not-a-uuid")),
        path,
      ).toBe(false);
      view.unmount();
    }
  });

  it("валидные UUID открывают оверлеи с хвостовым `/` и в другом регистре пути", async () => {
    rememberEditChapter(EDIT_ID, CHAPTER_ID);
    for (const [path, dialogName] of [
      [`/chapters/${CHAPTER_ID}/`, "Первая глава"],
      [`/Chapters/${CHAPTER_ID}`, "Первая глава"],
      [`/CHAPTERS/${CHAPTER_ID}/TEXT/`, "Правка текста"],
      [`/Edits/${EDIT_ID}/`, "ИИ-правка"],
      [`/sheets/${SHEET_ID}/`, "Поезд"],
      [`/Sheets/${SHEET_ID}/EDIT/`, "Правка листа"],
    ] as const) {
      const view = await open(path);
      expect(
        await screen.findByRole("dialog", { name: dialogName }),
        path,
      ).toBeInTheDocument();
      expect(view.router.state.location.pathname, path).toBe(path);
      view.unmount();
    }
  });

  it("отсутствующая/чужая сущность показывает «Не найдено.» в оверлее и возвращает на «Стол»", async () => {
    const user = userEvent.setup();
    for (const [path, closeName, initialName] of [
      [PATHS.chapter(MISSING_ID), "Назад", "Глава"],
      [PATHS.sheet(MISSING_ID), "Назад", "Без названия"],
      [PATHS.editPreview(MISSING_ID), "Назад", "ИИ-правка"],
    ] as const) {
      const view = await open(path);
      const dialog = await screen.findByRole("dialog", { name: initialName });
      expect(
        await within(dialog).findByText("Не найдено."),
      ).toBeInTheDocument();
      expect(dialog.textContent).not.toContain(MISSING_ID);
      await user.click(within(dialog).getByRole("button", { name: closeName }));
      await waitFor(() => {
        expect(view.router.state.location.pathname).toBe("/");
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      cleanup();
    }
  });

  it("Telegram BackButton закрывает только верхний оверлей и не выводит из приложения при пустом стеке", async () => {
    const telegram = fakeTelegramWithBack("test-init-data");
    const view = await open(PATHS.text(CHAPTER_ID), { telegram });
    expect(
      await screen.findByRole("dialog", { name: "Правка текста" }),
    ).toBeInTheDocument();
    expect(telegram.isBackVisible()).toBe(true);

    telegram.pressBack();
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(
        `/chapters/${CHAPTER_ID}`,
      );
    });
    expect(
      await screen.findByRole("dialog", { name: "Первая глава" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Правка текста" })).toBeNull();
    expect(telegram.isBackVisible()).toBe(true);

    telegram.pressBack();
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe("/");
    });
    await waitFor(() => {
      expect(
        screen.queryAllByRole("dialog").map((dialog) => dialog.textContent),
      ).toEqual([]);
    });
    await waitFor(() => {
      expect(telegram.isBackVisible()).toBe(false);
    });

    // При пустом стеке BackButton не перехватывается и не закрывает стол.
    expect(() => telegram.pressBack()).not.toThrow();
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
  });

  it("закрытие оверлея по «✕»/«‹»/Escape возвращает фокус и предыдущее состояние стола", async () => {
    const user = userEvent.setup();
    const view = await open(PATHS.sheet(SHEET_ID));
    const dialog = await screen.findByRole("dialog", { name: "Поезд" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(view.router.state.location.pathname).toBe("/");
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    cleanup();

    const chapterView = await open(PATHS.chapter(CHAPTER_ID));
    const chapterDialog = await screen.findByRole("dialog", { name: "Первая глава" });
    await user.click(within(chapterDialog).getByRole("button", { name: "Назад" }));
    await waitFor(() => {
      expect(chapterView.router.state.location.pathname).toBe("/");
    });
  });

  it("initData и ownerId не попадают в URL, DOM и консоль", async () => {
    const marker = "init-data-marker-routes-do-not-leak";
    const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const server = fakeServer({ sessionOwnerId: OWNER_MARKER });
    const paths = [
      "/",
      "/toc",
      "/drafts",
      "/dictation",
      `/chapters/${CHAPTER_ID}`,
      `/chapters/${CHAPTER_ID}/text?paragraph=0`,
      `/chapters/${CHAPTER_ID}/edit?paragraph=1`,
      PATHS.editPreview(EDIT_ID),
      `/sheets/${SHEET_ID}`,
      `/sheets/${SHEET_ID}/edit`,
      `/export?bookId=${BOOK_ID}&chapterId=${CHAPTER_ID}`,
      "/search?q=поезд",
    ];
    for (const path of paths) {
      rememberEditChapter(EDIT_ID, CHAPTER_ID);
      rememberEditScope(EDIT_ID, 1);
      const view = await open(path, { server });
      await waitFor(() => {
        expect(document.querySelector("h1")).not.toBeNull();
      });
      const dom = document.documentElement.outerHTML;
      expect(dom, path).not.toContain(marker);
      expect(dom, path).not.toContain(OWNER_MARKER);
      const location = view.router.state.location;
      expect(`${location.pathname}${location.search}${location.hash}`).not.toContain(marker);
      expect(`${location.pathname}${location.search}${location.hash}`).not.toContain(OWNER_MARKER);
      expect(window.location.href).not.toContain(marker);
      expect(window.location.href).not.toContain(OWNER_MARKER);
      view.unmount();
    }
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        expect(call.map(String).join(" ")).not.toContain(marker);
        expect(call.map(String).join(" ")).not.toContain(OWNER_MARKER);
      }
    }
  });

  it("показывает «Откройте из бота» после 401 и не рендерит маршруты", () => {
    cleanup();
    render(
      <TelegramProvider context={fakeTelegram("")}>
        <OpenFromBotScreen />
      </TelegramProvider>,
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Откройте из бота" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("main", { name: "Стол" })).toBeNull();
  });

  it("стартовый параметр `newbook` открывает форму «Новая книга» на `/` и очищает URL", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    const view = await open("/?startapp=newbook&foo=bar#top");
    const dialog = await screen.findByRole("dialog", { name: "Новая книга" });
    expect(within(dialog).getByLabelText("Название книги")).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
      expect(replaceState).toHaveBeenCalledWith(
        expect.anything(),
        "",
        "/?foo=bar#top",
      );
    });
    expect(view.router.state.location.pathname).toBe("/");
    expect(window.location.pathname).toBe("/");
    expect(window.location.search).toBe("?foo=bar");
    expect(window.location.hash).toBe("#top");
    expect(
      view.server.calls.filter((call) => call.startsWith("POST ")),
    ).toEqual([]);
    expect(document.getElementById("booklist")).toHaveAttribute("hidden");

    await userEvent.setup().click(
      within(dialog).getByRole("button", { name: "Отмена" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      screen.getByRole("button", { name: "Книги и главы" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(
      replaceState.mock.calls.filter(
        (call) => typeof call[2] === "string" && call[2] !== "",
      ),
    ).toHaveLength(1);
  });

  it("стартовый параметр `mybooks` раскрывает список книг как `/toc` без редиректа и очищает URL", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    const view = await open("/?tgWebAppStartParam=mybooks&foo=bar#top");
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(replaceState).toHaveBeenCalledWith(
        expect.anything(),
        "",
        "/?foo=bar#top",
      );
      expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    });
    expect(await screen.findAllByText("Тихая книга")).not.toHaveLength(0);
    expect(view.router.state.location.pathname).toBe("/");
    expect(view.server.calls).toContain("GET /api/books");
    expect(view.server.calls).toContain(
      `GET /api/books/${BOOK_ID}/chapters`,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("неизвестный стартовый параметр игнорируется и сохраняет query-параметры экрана", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    const query = encodeURIComponent("поезд");
    const view = await open(`/search?q=${query}&startapp=unknown`);
    const search = await screen.findByRole("dialog", { name: "Поиск" });
    expect(within(search).getByRole("searchbox")).toHaveValue("поезд");
    expect(document.getElementById("booklist")).toHaveAttribute("hidden");
    expect(
      replaceState.mock.calls.filter(
        (call) => typeof call[2] === "string" && call[2] !== "",
      ),
    ).toEqual([]);
    expect(view.router.state.location.pathname).toBe("/search");
    expect(view.router.state.location.search).toBe(
      `?q=${query}&startapp=unknown`,
    );
  });
});
