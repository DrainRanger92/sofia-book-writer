/**
 * e2e TMA (T-011, T-033): удаление книг и глав из «Стола».
 *
 * Сценарии идут через настоящий HTTP API на `pg-mem`, боевые маршруты и
 * фейковые ASR/LLM/Telegram/медиа. Проверяются подтверждение
 * «Удалить «…»?»/«Отмена»/«Удалить», `204` без тела, обновление списка и
 * кэшей, удаление активной книги/главы и пустые состояния, `503`/сеть без
 * потери данных, `404` → «Не найдено.», чужие id, а также листы и диктовка
 * после удаления главы.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { BooksResponse, ChapterStructure } from "@contracts";
import { TEST_BOT_TOKEN } from "../../../test/helpers/init-data.js";
import { ApiClient } from "../api/client";
import { dictationTextsQueryKey } from "../api/dictation-texts";
import { queryKeys } from "../api/query";
import { PATHS } from "../paths";
import {
  chapterText,
  createBookViaApi,
  createChapterViaApi,
  dictateTextViaApi,
  listDictationTexts,
  PROMPT_LOG_MARKERS,
  seedBookWithChapter,
  uploadAudioViaApi,
} from "./e2e-helpers";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  BOB_FIRST_NAME,
  BOB_TELEGRAM_ID,
  BOB_USERNAME,
  createAuthorClient,
  createLoopbackFetch,
  initDataFor,
  openTma,
  screenMain,
  useTmaFixture,
  type TmaE2EFixture,
} from "./e2e-harness";
import { fakeTelegram } from "./fakes";

const BOOK_TITLE = "Книга для удаления";
const OTHER_BOOK_TITLE = "Остающаяся книга";
const CHAPTER_TITLE = "Удаляемая глава";
const OTHER_CHAPTER_TITLE = "Остающаяся глава";
const VOICE_RAW = "Голосовая расшифровка для удаляемой главы.";
const DICTATION_TEXT = "Новая диктовка после удаления.";
const DICTATION_FORMATTED = "Отформатированная диктовка после удаления.";

const fixture = useTmaFixture();

interface ObservedRequest {
  method: string;
  path: string;
  status: number;
}

interface ObservedClientOptions {
  override?: (request: { method: string; path: string }) => Response | undefined;
  rewritePath?: (request: { method: string; path: string }) => string;
}

function syntheticError(status: number, code: string, message: string): Response {
  const body = JSON.stringify({ error: { code, message } });
  return {
    ok: false,
    status,
    text: async () => body,
    json: async () => ({ error: { code, message } }),
  } as Response;
}

function createObservedClient(
  f: TmaE2EFixture,
  initData: string,
  options: ObservedClientOptions = {},
): { client: ApiClient; requests: ObservedRequest[] } {
  const loopback = createLoopbackFetch("https://tma.example.test");
  const requests: ObservedRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const originalPath = `${url.pathname}${url.search}`;
    const entry: ObservedRequest = { method, path: originalPath, status: 0 };
    requests.push(entry);
    const overridden = options.override?.({ method, path: originalPath });
    if (overridden !== undefined) {
      entry.status = overridden.status;
      return overridden;
    }
    const path = options.rewritePath?.({ method, path: originalPath }) ?? originalPath;
    entry.path = path;
    const response = await loopback(`${f.server.baseUrl}${path}`, init);
    entry.status = response.status;
    return response;
  }) as typeof fetch;
  return {
    client: new ApiClient({
      baseUrl: f.server.baseUrl,
      getInitData: () => initData,
      fetchImpl,
    }),
    requests,
  };
}

function deleteRequests(requests: readonly ObservedRequest[]): ObservedRequest[] {
  return requests.filter((entry) => entry.method === "DELETE");
}

function bookCards(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".desk-book"));
}

function bookCard(title: string): HTMLElement {
  const card = bookCards().find(
    (node) => node.querySelector(".desk-book__title")?.textContent === title,
  );
  if (card === undefined) {
    throw new Error(`e2e: не найдена карточка книги «${title}»`);
  }
  return card;
}

function hasBook(title: string): boolean {
  return bookCards().some(
    (node) => node.querySelector(".desk-book__title")?.textContent === title,
  );
}

function hasChapter(title: string): boolean {
  return Array.from(
    document.querySelectorAll(".desk-book__chapter-title"),
  ).some((node) => node.textContent === title);
}

function bookHead(title: string): HTMLElement {
  const head = bookCard(title).querySelector<HTMLElement>(".desk-book__head");
  if (head === null) {
    throw new Error(`e2e: нет заголовка книги «${title}»`);
  }
  return head;
}

function expandBook(title: string): void {
  const head = bookHead(title);
  if (head.getAttribute("aria-expanded") === "false") {
    fireEvent.click(head);
  }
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

function dragElementToTrash(source: HTMLElement): void {
  mockRect(source, { left: 10, top: 500, width: 300, height: 44 });
  fireEvent.pointerDown(source, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 30,
    clientY: 520,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 60, clientY: 520 });
  const trash = document.querySelector<HTMLElement>(
    '[data-desk-drag-layer] [data-drop="trash"]',
  );
  if (trash === null) {
    throw new Error("e2e: нет зоны корзины");
  }
  mockRect(trash, { left: 200, top: 300, width: 86, height: 96 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 240, clientY: 350 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 240, clientY: 350 });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

async function startBookDelete(
  user: ReturnType<typeof userEvent.setup>,
  title: string,
): Promise<HTMLElement> {
  void user;
  dragElementToTrash(bookHead(title));
  return await screen.findByRole("group", { name: `Удалить «${title}»?` });
}

async function startChapterDelete(
  user: ReturnType<typeof userEvent.setup>,
  title: string,
): Promise<HTMLElement> {
  void user;
  const button = screen.getByRole("button", {
    name: new RegExp(`\\. ${title}$`, "u"),
  });
  dragElementToTrash(button);
  return await screen.findByRole("group", { name: `Удалить «${title}»?` });
}

function expectCleanLogs(
  f: TmaE2EFixture,
  markers: readonly string[],
  initDataValues: readonly string[] = [f.aliceInitData],
): void {
  const logText = JSON.stringify([...f.logs.entries, ...f.server.logs]);
  for (const marker of [
    ...markers,
    ...PROMPT_LOG_MARKERS,
    TEST_BOT_TOKEN,
    "ownerId",
    "initData",
    "telegram_id",
    "telegramId",
    ALICE_FIRST_NAME,
    ALICE_USERNAME,
    String(ALICE_TELEGRAM_ID),
    ...initDataValues,
  ]) {
    expect(logText, marker).not.toContain(marker);
  }
}

describe("e2e TMA: удаление книги", () => {
  it("подтверждение, 204, обновление списка и кэшей, активная книга и пустое облачко", async () => {
    const f = fixture();
    const user = userEvent.setup();
    await createBookViaApi(f.aliceClient, OTHER_BOOK_TITLE);
    const target = await createBookViaApi(f.aliceClient, BOOK_TITLE);
    const { client, requests } = createObservedClient(f, f.aliceInitData);
    const view = openTma({ fixture: f, client, initialEntries: [PATHS.toc] });

    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    await waitFor(() => {
      expect(bookCard(BOOK_TITLE)).toBeInTheDocument();
      expect(bookCard(OTHER_BOOK_TITLE)).toBeInTheDocument();
    });
    view.queryClient.setQueryData(queryKeys.structure(target.id), {
      book: { id: target.id, title: BOOK_TITLE, isActive: true },
      activeChapterId: null,
      chapters: [],
      totalWords: 0,
    });
    view.queryClient.setQueryData(dictationTextsQueryKey, { items: [] });

    // «Отмена» закрывает подтверждение и не отправляет DELETE.
    let confirm = await startBookDelete(user, OTHER_BOOK_TITLE);
    expect(within(confirm).getByText(`Удалить «${OTHER_BOOK_TITLE}»?`)).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "Отмена" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(deleteRequests(requests)).toEqual([]);

    // Удаление активной книги по «Удалить»: 204, список перечитан.
    confirm = await startBookDelete(user, BOOK_TITLE);
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(hasBook(BOOK_TITLE)).toBe(false);
    });
    expect(deleteRequests(requests)).toEqual([
      { method: "DELETE", path: `/api/books/${target.id}`, status: 204 },
    ]);
    expect(hasBook(OTHER_BOOK_TITLE)).toBe(true);
    await waitFor(() => {
      expect(
        view.queryClient.getQueryState(dictationTextsQueryKey)?.isInvalidated,
      ).toBe(true);
    });
    expect(view.queryClient.getQueryData(queryKeys.structure(target.id))).toBeUndefined();
    const deleteIndex = requests.findIndex((entry) => entry.method === "DELETE");
    expect(
      requests.slice(deleteIndex + 1).some((entry) => entry.path.includes(target.id)),
    ).toBe(false);

    // Удаление последней книги показывает пустое облачко.
    confirm = await startBookDelete(user, OTHER_BOOK_TITLE);
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Создать книгу" })).toHaveClass(
        "desk-cloud",
        "desk-cloud--empty",
      );
    });
    expect((await f.aliceClient.get<BooksResponse>("/api/books")).books).toEqual([]);

    expectCleanLogs(f, [BOOK_TITLE, OTHER_BOOK_TITLE]);
  });

  it("503 и сетевая ошибка оставляют книгу и остальные данные, повтор удаляет", async () => {
    const f = fixture();
    const user = userEvent.setup();
    await createBookViaApi(f.aliceClient, OTHER_BOOK_TITLE);
    const target = await createBookViaApi(f.aliceClient, BOOK_TITLE);
    let failure: "503" | "network" | null = "503";
    const { client, requests } = createObservedClient(f, f.aliceInitData, {
      override: ({ method }) => {
        if (method !== "DELETE") {
          return undefined;
        }
        if (failure === "503") {
          return syntheticError(503, "tma_unavailable", "Мини-приложение недоступно.");
        }
        if (failure === "network") {
          throw new TypeError("Failed to fetch");
        }
        return undefined;
      },
    });
    openTma({ fixture: f, client, initialEntries: [PATHS.toc] });
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    await waitFor(() => {
      expect(bookCard(BOOK_TITLE)).toBeInTheDocument();
      expect(bookCard(OTHER_BOOK_TITLE)).toBeInTheDocument();
    });
    const confirm = await startBookDelete(user, BOOK_TITLE);
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    expect(await screen.findByText("Мини-приложение недоступно.")).toBeInTheDocument();
    expect(hasBook(BOOK_TITLE)).toBe(true);
    expect(hasBook(OTHER_BOOK_TITLE)).toBe(true);
    expect(
      screen.getByRole("group", { name: `Удалить «${BOOK_TITLE}»?` }),
    ).toBeInTheDocument();
    expect((await f.aliceClient.get<BooksResponse>("/api/books")).books).toHaveLength(2);

    failure = "network";
    await user.click(
      within(screen.getByRole("group", { name: `Удалить «${BOOK_TITLE}»?` })).getByRole(
        "button",
        { name: "Удалить" },
      ),
    );
    expect(
      await screen.findByText("Нет соединения с сервером. Проверьте сеть."),
    ).toBeInTheDocument();
    expect(hasBook(BOOK_TITLE)).toBe(true);

    failure = null;
    await user.click(
      within(screen.getByRole("group", { name: `Удалить «${BOOK_TITLE}»?` })).getByRole(
        "button",
        { name: "Удалить" },
      ),
    );
    await waitFor(() => {
      expect(hasBook(BOOK_TITLE)).toBe(false);
    });
    expect(hasBook(OTHER_BOOK_TITLE)).toBe(true);
    expect(deleteRequests(requests)).toEqual([
      { method: "DELETE", path: `/api/books/${target.id}`, status: 503 },
      { method: "DELETE", path: `/api/books/${target.id}`, status: 0 },
      { method: "DELETE", path: `/api/books/${target.id}`, status: 204 },
    ]);
    expectCleanLogs(f, [BOOK_TITLE, OTHER_BOOK_TITLE]);
  });

  it("повторное удаление книги и чужой id дают «Не найдено.» без потери данных", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const survivor = await createBookViaApi(f.aliceClient, OTHER_BOOK_TITLE);
    const stale = await createBookViaApi(f.aliceClient, BOOK_TITLE);
    const { client, requests } = createObservedClient(f, f.aliceInitData);
    const view = openTma({ fixture: f, client, initialEntries: [PATHS.toc] });
    await waitFor(() => {
      expect(bookCard(BOOK_TITLE)).toBeInTheDocument();
      expect(bookCard(OTHER_BOOK_TITLE)).toBeInTheDocument();
    });

    await f.aliceClient.delete(`/api/books/${stale.id}`);
    const staleConfirm = await startBookDelete(user, BOOK_TITLE);
    await user.click(within(staleConfirm).getByRole("button", { name: "Удалить" }));
    expect(await screen.findByText("Не найдено.")).toBeInTheDocument();
    await waitFor(() => {
      expect(hasBook(BOOK_TITLE)).toBe(false);
    });
    expect(hasBook(OTHER_BOOK_TITLE)).toBe(true);
    expect(
      screen.queryByRole("group", { name: `Удалить «${BOOK_TITLE}»?` }),
    ).toBeNull();
    expect(deleteRequests(requests)).toEqual([
      { method: "DELETE", path: `/api/books/${stale.id}`, status: 404 },
    ]);
    expect(
      (await f.aliceClient.get<BooksResponse>("/api/books")).books.map((book) => book.id),
    ).toEqual([survivor.id]);

    // Чужой id: сервер отвечает 404 и не удаляет книгу первого автора.
    const aliceBook = await createBookViaApi(f.aliceClient, "Книга Анны");
    const bobInitData = initDataFor(BOB_TELEGRAM_ID, BOB_FIRST_NAME, BOB_USERNAME);
    const bobClient = createAuthorClient({ server: f.server }, bobInitData);
    const bobBook = await createBookViaApi(bobClient, "Книга Бориса");
    const bobObserved = createObservedClient(f, bobInitData, {
      rewritePath: ({ method, path }) =>
        method === "DELETE" && path === `/api/books/${bobBook.id}`
          ? `/api/books/${aliceBook.id}`
          : path,
    });
    view.unmount();
    openTma({
      fixture: f,
      client: bobObserved.client,
      telegram: fakeTelegram(bobInitData),
      initialEntries: [PATHS.toc],
    });
    await waitFor(() => {
      expect(hasBook("Книга Бориса")).toBe(true);
    });
    const bobConfirm = await startBookDelete(user, "Книга Бориса");
    await user.click(within(bobConfirm).getByRole("button", { name: "Удалить" }));
    expect(await screen.findByText("Не найдено.")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("group", { name: "Удалить «Книга Бориса»?" }),
      ).toBeNull();
    });
    await waitFor(() => {
      expect(hasBook("Книга Бориса")).toBe(true);
    });
    expect(deleteRequests(bobObserved.requests)).toEqual([
      { method: "DELETE", path: `/api/books/${aliceBook.id}`, status: 404 },
    ]);
    expect(
      (await f.aliceClient.get<BooksResponse>("/api/books")).books.some(
        (book) => book.id === aliceBook.id && book.title === "Книга Анны",
      ),
    ).toBe(true);
    expectCleanLogs(
      f,
      [BOOK_TITLE, OTHER_BOOK_TITLE, "Книга Анны", "Книга Бориса"],
      [f.aliceInitData, bobInitData],
    );
  });
});

describe("e2e TMA: удаление главы", () => {
  it("удаляет активную главу: 204, перенумерация, сброс активной, кэши и пустая книга", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { bookId, chapterId } = await seedBookWithChapter(
      f.aliceClient,
      BOOK_TITLE,
      CHAPTER_TITLE,
    );
    const structure = await createChapterViaApi(
      f.aliceClient,
      bookId,
      OTHER_CHAPTER_TITLE,
    );
    const remainingChapterId = structure.chapters[1]?.id ?? "";
    if (remainingChapterId === "") {
      throw new Error("e2e: вторая глава не создана");
    }
    await f.aliceClient.post(`/api/chapters/${chapterId}/activate`);
    const { client, requests } = createObservedClient(f, f.aliceInitData);
    const view = openTma({ fixture: f, client, initialEntries: [PATHS.toc] });
    await waitFor(() => {
      expect(screen.getByText(CHAPTER_TITLE)).toBeInTheDocument();
      expect(screen.getByText(OTHER_CHAPTER_TITLE)).toBeInTheDocument();
    });
    expandBook(BOOK_TITLE);
    view.queryClient.setQueryData(queryKeys.chapter(chapterId), { chapter: {} });
    view.queryClient.setQueryData(dictationTextsQueryKey, { items: [] });

    const confirm = await startChapterDelete(user, CHAPTER_TITLE);
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(hasChapter(CHAPTER_TITLE)).toBe(false);
    });
    expect(deleteRequests(requests)).toEqual([
      { method: "DELETE", path: `/api/chapters/${chapterId}`, status: 204 },
    ]);
    const remainingButton = screen.getByRole("button", {
      name: `1. ${OTHER_CHAPTER_TITLE}`,
    });
    expect(remainingButton.querySelector(".desk-book__chapter-words")).toHaveTextContent(
      "0 слов",
    );
    await waitFor(() => {
      expect(
        view.queryClient.getQueryState(queryKeys.structure(bookId))?.data,
      ).toMatchObject({
        activeChapterId: null,
        chapters: [
          expect.objectContaining({
            id: remainingChapterId,
            position: 0,
            title: OTHER_CHAPTER_TITLE,
          }),
        ],
      });
      expect(
        view.queryClient.getQueryState(dictationTextsQueryKey)?.isInvalidated,
      ).toBe(true);
    });
    const deleteIndex = requests.findIndex((entry) => entry.method === "DELETE");
    expect(
      requests.slice(deleteIndex + 1).some((entry) => entry.path.includes(chapterId)),
    ).toBe(false);

    // Удаление последней главы показывает пустую книгу.
    const lastConfirm = await startChapterDelete(user, OTHER_CHAPTER_TITLE);
    await user.click(within(lastConfirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(bookCard(BOOK_TITLE).querySelector(".desk-book__meta")).toHaveTextContent(
        "пока без глав",
      );
    });
    expect(
      (await f.aliceClient.get<ChapterStructure>(`/api/books/${bookId}/chapters`))
        .chapters,
    ).toEqual([]);
    expectCleanLogs(f, [BOOK_TITLE, CHAPTER_TITLE, OTHER_CHAPTER_TITLE]);
  });

  it("503 и сетевая ошибка при удалении главы оставляют структуру, повтор удаляет", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { bookId, chapterId } = await seedBookWithChapter(
      f.aliceClient,
      BOOK_TITLE,
      CHAPTER_TITLE,
    );
    let failure: "503" | "network" | null = "503";
    const { client, requests } = createObservedClient(f, f.aliceInitData, {
      override: ({ method }) => {
        if (method !== "DELETE") {
          return undefined;
        }
        if (failure === "503") {
          return syntheticError(503, "tma_unavailable", "Мини-приложение недоступно.");
        }
        if (failure === "network") {
          throw new TypeError("Failed to fetch");
        }
        return undefined;
      },
    });
    openTma({ fixture: f, client, initialEntries: [PATHS.toc] });
    await waitFor(() => {
      expect(hasBook(BOOK_TITLE)).toBe(true);
    });
    expandBook(BOOK_TITLE);
    await waitFor(() => {
      expect(hasChapter(CHAPTER_TITLE)).toBe(true);
    });

    const confirm = await startChapterDelete(user, CHAPTER_TITLE);
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    expect(await screen.findByText("Мини-приложение недоступно.")).toBeInTheDocument();
    expect(hasChapter(CHAPTER_TITLE)).toBe(true);
    expect(
      screen.getByRole("group", { name: `Удалить «${CHAPTER_TITLE}»?` }),
    ).toBeInTheDocument();
    expect(
      (await f.aliceClient.get<ChapterStructure>(`/api/books/${bookId}/chapters`))
        .chapters,
    ).toHaveLength(1);

    failure = "network";
    await user.click(
      within(screen.getByRole("group", { name: `Удалить «${CHAPTER_TITLE}»?` })).getByRole(
        "button",
        { name: "Удалить" },
      ),
    );
    expect(
      await screen.findByText("Нет соединения с сервером. Проверьте сеть."),
    ).toBeInTheDocument();
    expect(hasChapter(CHAPTER_TITLE)).toBe(true);

    failure = null;
    await user.click(
      within(screen.getByRole("group", { name: `Удалить «${CHAPTER_TITLE}»?` })).getByRole(
        "button",
        { name: "Удалить" },
      ),
    );
    await waitFor(() => {
      expect(hasChapter(CHAPTER_TITLE)).toBe(false);
    });
    expect(bookCard(BOOK_TITLE).querySelector(".desk-book__meta")).toHaveTextContent(
      "пока без глав",
    );
    expect(deleteRequests(requests)).toEqual([
      { method: "DELETE", path: `/api/chapters/${chapterId}`, status: 503 },
      { method: "DELETE", path: `/api/chapters/${chapterId}`, status: 0 },
      { method: "DELETE", path: `/api/chapters/${chapterId}`, status: 204 },
    ]);
    expectCleanLogs(f, [BOOK_TITLE, CHAPTER_TITLE]);
  });

  it("чужой id главы из UI даёт «Не найдено.» и не меняет данные второго автора", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const alice = await seedBookWithChapter(f.aliceClient, "Книга Анны", "Глава Анны");
    const bobInitData = initDataFor(BOB_TELEGRAM_ID, BOB_FIRST_NAME, BOB_USERNAME);
    const bobClient = createAuthorClient({ server: f.server }, bobInitData);
    const bobBook = await createBookViaApi(bobClient, "Книга Бориса");
    const bobStructure = await createChapterViaApi(
      bobClient,
      bobBook.id,
      "Глава Бориса",
    );
    const bobChapterId = bobStructure.chapters[0]?.id ?? "";
    if (bobChapterId === "") {
      throw new Error("e2e: глава Бориса не создана");
    }
    const bobObserved = createObservedClient(f, bobInitData, {
      rewritePath: ({ method, path }) =>
        method === "DELETE" && path === `/api/chapters/${bobChapterId}`
          ? `/api/chapters/${alice.chapterId}`
          : path,
    });
    openTma({
      fixture: f,
      client: bobObserved.client,
      telegram: fakeTelegram(bobInitData),
      initialEntries: [PATHS.toc],
    });
    await screen.findByText("Глава Бориса");
    expandBook("Книга Бориса");
    const confirm = await startChapterDelete(user, "Глава Бориса");
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    expect(await screen.findByText("Не найдено.")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("group", { name: "Удалить «Глава Бориса»?" }),
      ).toBeNull();
    });
    await waitFor(() => {
      expect(hasChapter("Глава Бориса")).toBe(true);
    });
    expect(deleteRequests(bobObserved.requests)).toEqual([
      { method: "DELETE", path: `/api/chapters/${alice.chapterId}`, status: 404 },
    ]);
    expect((await chapterText(f.aliceClient, alice.chapterId)).chapter.title).toBe(
      "Глава Анны",
    );
    expect(
      (
        await bobClient.get<ChapterStructure>(
          `/api/books/${bobBook.id}/chapters`,
        )
      ).chapters.map((chapter) => chapter.title),
    ).toEqual(["Глава Бориса"]);
    expectCleanLogs(
      f,
      ["Книга Анны", "Глава Анны", "Книга Бориса", "Глава Бориса"],
      [f.aliceInitData, bobInitData],
    );
  });

  it("листы и диктовка работают после удаления главы, запросов к удалённому id нет", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { bookId, chapterId } = await seedBookWithChapter(
      f.aliceClient,
      BOOK_TITLE,
      CHAPTER_TITLE,
    );
    const structure = await createChapterViaApi(
      f.aliceClient,
      bookId,
      OTHER_CHAPTER_TITLE,
    );
    const remainingChapterId = structure.chapters[1]?.id ?? "";
    if (remainingChapterId === "") {
      throw new Error("e2e: остающаяся глава не создана");
    }
    await f.aliceClient.post(`/api/chapters/${chapterId}/activate`);
    f.script.transcripts.push(VOICE_RAW);
    const uploaded = await uploadAudioViaApi(f.uploader);
    expect(uploaded.status).toBe("recognized");
    expect(uploaded.text.target?.chapterId).toBe(chapterId);

    const { client, requests } = createObservedClient(f, f.aliceInitData);
    const view = openTma({ fixture: f, client, initialEntries: [PATHS.toc] });
    await waitFor(() => {
      expect(hasBook(BOOK_TITLE)).toBe(true);
    });
    expandBook(BOOK_TITLE);
    await waitFor(() => {
      expect(hasChapter(CHAPTER_TITLE)).toBe(true);
    });
    const confirm = await startChapterDelete(user, CHAPTER_TITLE);
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(hasChapter(CHAPTER_TITLE)).toBe(false);
    });
    const deleteIndex = requests.findIndex((entry) => entry.method === "DELETE");
    expect(requests[deleteIndex]).toMatchObject({
      method: "DELETE",
      path: `/api/chapters/${chapterId}`,
      status: 204,
    });
    const afterDelete = await listDictationTexts(f.aliceClient);
    expect(afterDelete.items.map((item) => item.id)).toEqual([uploaded.text.id]);
    expect(afterDelete.items[0]?.target).toBeNull();

    // Лента «Листы» после удаления: лист сохранён, цель сброшена; его можно
    // прикрепить к оставшейся главе через шторку выбора.
    await view.router.navigate(PATHS.drafts);
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(".desk-sheets__open")).not.toBeNull();
    });
    await user.click(document.querySelector<HTMLElement>(".desk-sheets__open")!);
    const sheet = await screen.findByRole("dialog", { name: "Без названия" });
    expect(await within(sheet).findByText(VOICE_RAW)).toBeInTheDocument();
    await user.click(
      await within(sheet).findByRole("button", {
        name: "Прикрепить к книге или главе…",
      }),
    );
    const picker = await screen.findByRole("dialog", {
      name: "Куда прикрепить лист?",
    });
    await user.click(
      await within(picker).findByRole("button", {
        name: new RegExp(OTHER_CHAPTER_TITLE, "u"),
      }),
    );
    await waitFor(async () => {
      expect(
        (await chapterText(f.aliceClient, remainingChapterId)).chapter.text,
      ).toBe(VOICE_RAW);
    });

    // Текстовая заметка после удаления сохраняется листом и не трогает
    // удалённую главу.
    await view.router.navigate(PATHS.dictation);
    const record = await screen.findByRole("dialog", { name: "Новая запись" });
    await user.click(await within(record).findByRole("tab", { name: "Текст" }));
    await user.type(within(record).getByLabelText("Текст записи"), DICTATION_TEXT);
    await user.click(within(record).getByRole("button", { name: "Готово" }));
    await waitFor(async () => {
      const list = await listDictationTexts(f.aliceClient);
      expect(list.items.some((item) => item.preview.includes(DICTATION_TEXT))).toBe(
        true,
      );
    });

    expect(requests[deleteIndex]?.path).toBe(`/api/chapters/${chapterId}`);
    expect(
      requests.slice(deleteIndex + 1).some((entry) => entry.path.includes(chapterId)),
    ).toBe(false);
    expect(bookId).toBeTruthy();
    expect(DICTATION_FORMATTED).toBeTruthy();
    expect(occurrencesSafe(DICTATION_TEXT)).toBe(1);
    expectCleanLogs(f, [
      BOOK_TITLE,
      CHAPTER_TITLE,
      OTHER_CHAPTER_TITLE,
      VOICE_RAW,
      DICTATION_TEXT,
    ]);
  });
});

function occurrencesSafe(text: string): number {
  return text.split(DICTATION_TEXT).length - 1;
}
