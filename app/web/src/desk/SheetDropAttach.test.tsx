/**
 * Drop-действия листа «Стола»: глава, книга, новая книга и cloud (T-030).
 *
 * Проверяются `POST /api/attachments` с целями `chapter`/`newChapter`/`newBook`,
 * исчезновение листа, тосты с «Отменить» на 6,5 с и откат через
 * `POST /api/operations/:id/undo`, обновление/инвалидация кэшей, русские
 * ошибки/`409`/сеть без потери листа и текста, повтор с тем же
 * `Idempotency-Key` без дублей, выбор главы первой книги через `cloud`,
 * пустая цель не создаёт сущностей и доступные без drag альтернативы.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterStructure } from "@contracts";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import {
  dictationTextQueryKey,
  dictationTextsListQueryKey,
} from "../api/dictation-texts";
import { createAppQueryClient, queryKeys } from "../api/query";
import { TOAST_ACTION_DURATION_MS } from "../components/ToastHost";
import { TelegramProvider } from "../telegram/context";
import { apiError, fakeTelegramWithBack, TEST_INIT_DATA } from "../test/fakes";
import {
  DRAFT_TEXT_ID_1,
  type TestBook,
  type TestChapter,
} from "../test/drafts-fakes";
import {
  SheetDropFakeServer,
  defaultDropBooks,
} from "../test/desk-drop-fakes";
import {
  ATTACH_PICKER_EMPTY,
  ATTACH_PICKER_TITLE,
  ATTACH_TOAST_UNDO_LABEL,
  ATTACH_UNDO_DONE_TOAST,
  attachAddedToastText,
  attachNewChapterToastText,
} from "./AttachPicker";
import { InMemoryOutboxStorage } from "../offline/outbox";
import { DeskScreen } from "./DeskScreen";
import {
  DESK_LOCAL_SAVED_TOAST,
  DESK_OFFLINE_TOAST,
  DESK_ONLINE_SENT_TOAST,
} from "./offline";
import { DESK_PATH } from "./paths";
import {
  SHEET_OVERLAY_RAW,
  SHEET_OVERLAY_SHARE_LABEL,
  SHEET_OVERLAY_TITLE_ATTACH,
} from "./SheetOverlay";
import { ACTION_SHEET_SHARE_LABEL, ACTION_SHEET_TITLE } from "./ActionSheet";
import { targetForSheetDrop } from "./sheetDropActions";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const OWNER_A = "v1-aaaaaaaaaaaaaaaa";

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

function renderDesk(
  server: SheetDropFakeServer,
  options: { readonly storage?: InMemoryOutboxStorage } = {},
) {
  const telegram: ReturnType<typeof fakeTelegramWithBack> = {
    ...fakeTelegramWithBack(TEST_INIT_DATA),
    ownerScope: OWNER_A,
  };
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: server.fetch as typeof fetch,
  });
  const queryClient = createAppQueryClient();
  const result = render(
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[DESK_PATH]}>
            <DeskScreen
              {...(options.storage === undefined
                ? {}
                : {
                    offlineEnvironment: {
                      storage: options.storage,
                      eventTarget: window,
                    },
                  })}
            />
          </MemoryRouter>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
  return { ...result, queryClient, server };
}

function dispatchOffline(): void {
  act(() => {
    window.dispatchEvent(new Event("offline"));
  });
}

function dispatchOnline(): void {
  act(() => {
    window.dispatchEvent(new Event("online"));
  });
}

async function loadSheetCard(title: string): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: /^Листы/u }));
  return screen.findByRole("button", {
    name: `Открыть лист «${title}»`,
  });
}

function dropSheetOn(
  source: HTMLElement,
  target: HTMLElement,
  targetRect = { left: 0, top: 40, width: 300, height: 80 },
): void {
  mockRect(source, { left: 10, top: 400, width: 240, height: 72 });
  mockRect(target, targetRect);
  fireEvent.pointerDown(source, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 30,
    clientY: 420,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 70, clientY: 380 });
  const x = targetRect.left + targetRect.width / 2;
  const y = targetRect.top + targetRect.height / 2;
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

function makeServer(
  options: {
    books?: TestBook[];
    chaptersByBook?: Map<string, TestChapter[]>;
    sheet?: Partial<Parameters<SheetDropFakeServer["addDefaultSheet"]>[0]>;
  } = {},
): SheetDropFakeServer {
  const defaults = defaultDropBooks();
  const server = new SheetDropFakeServer({
    books: options.books ?? defaults.books,
    chaptersByBook: options.chaptersByBook ?? defaults.chaptersByBook,
  });
  server.addDefaultSheet({
    id: DRAFT_TEXT_ID_1,
    title: "Поезд",
    rawText: "Сырой текст поезда.",
    formattedText: "Готовый текст поезда.\n\nВторой абзац.",
    formatStatus: "ready",
    ...options.sheet,
  });
  return server;
}

const BOOK_A = "11111111-1111-4111-8111-111111111111";
const CHAPTER_A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

beforeEach(() => {
  window.history.replaceState(null, "", DESK_PATH);
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", DESK_PATH);
});

describe("Drop листа: глава и книга", () => {
  it("drop на строку главы дописывает текст, убирает лист, показывает тост с «Отменить» и откатывает операцию", async () => {
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    const source = await loadSheetCard("Поезд");
    fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
    const chapterRow = await screen.findByRole("button", {
      name: "1. Начало",
    });
    queryClient.setQueryData(["search", "поезд"], {
      query: "поезд",
      groups: { sheets: [], chapters: [], books: [] },
    });
    queryClient.setQueryData(queryKeys.chapter(CHAPTER_A1), {
      book: server.base.books.find((book) => book.id === BOOK_A)!,
      chapter: {
        id: CHAPTER_A1,
        title: "Начало",
        position: 0,
        text: "Первая строка.",
        wordCount: 2,
        updatedAt: "2026-02-14T10:00:00.000Z",
      },
      activeChapterId: CHAPTER_A1,
    });
    const sessionCallsBefore = server.calls.filter(
      (call) => call.path === "/api/session",
    ).length;

    dropSheetOn(source, chapterRow);

    const toastText = await screen.findByText(attachAddedToastText("Начало"));
    expect(toastText.closest(".desk-toast")).toHaveAttribute("role", "status");
    const calls = server.attachCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "formatted",
      target: { kind: "chapter", chapterId: CHAPTER_A1 },
    });
    expect(
      setTimeoutSpy.mock.calls.some(
        ([, delay]) => delay === TOAST_ACTION_DURATION_MS,
      ),
    ).toBe(true);

    // Лист исчезает из ленты и кэшей, сервер дописал абзацы в конец главы.
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
    expect(
      queryClient
        .getQueryData<{ items: { id: string }[] }>(
          dictationTextsListQueryKey(""),
        )
        ?.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
    expect(
      queryClient.getQueryData(dictationTextQueryKey(DRAFT_TEXT_ID_1)),
    ).toBeUndefined();
    expect(
      queryClient.getQueryState(["search", "поезд"])?.isInvalidated,
    ).toBe(true);
    expect(server.chapterById(CHAPTER_A1)?.text).toBe(
      "Первая строка.\n\nГотовый текст поезда.\n\nВторой абзац.",
    );
    expect(
      queryClient.getQueryData<ChapterStructure>(
        queryKeys.structure(BOOK_A),
      )?.chapters.find((chapter) => chapter.id === CHAPTER_A1)?.wordCount,
    ).toBe(7);
    await waitFor(() => {
      expect(
        server.calls.filter((call) => call.path === "/api/session").length,
      ).toBeGreaterThan(sessionCallsBefore);
    });
    expect(
      queryClient.getQueryState(queryKeys.chapter(CHAPTER_A1))?.isInvalidated,
    ).toBe(true);
    expect(
      (
        queryClient.getQueryData(queryKeys.chapter(CHAPTER_A1)) as
          | { chapter: { text: string } }
          | undefined
      )?.chapter.text,
    ).toBe("Первая строка.\n\nГотовый текст поезда.\n\nВторой абзац.");

    const undoButton = screen.getByRole("button", {
      name: ATTACH_TOAST_UNDO_LABEL,
    });
    expect(undoButton).toHaveClass("desk-toast__action");
    const operationId = server.lastOperationId;
    expect(operationId).toMatch(UUID_PATTERN);
    fireEvent.click(undoButton);

    await screen.findByText(ATTACH_UNDO_DONE_TOAST);
    expect(server.undoCalls()).toHaveLength(1);
    expect(server.undoCalls()[0]?.path).toBe(
      `/api/operations/${String(operationId)}/undo`,
    );
    expect(server.chapterById(CHAPTER_A1)?.text).toBe("Первая строка.");
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
    await waitFor(() => {
      expect(
        queryClient
          .getQueryData<{ items: { id: string }[] }>(
            dictationTextsListQueryKey(""),
          )
          ?.items.some((item) => item.id === DRAFT_TEXT_ID_1),
      ).toBe(true);
    });
    expect(
      await screen.findByRole("button", { name: "Открыть лист «Поезд»" }),
    ).toBeInTheDocument();
  });

  it("drop на карточку книги создаёт главу в конце, показывает «Новая глава в «…»», обновляет кэши и откатывается", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    const source = await loadSheetCard("Поезд");
    fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
    const bookTitle = await screen.findByText("Тихая книга", {
      selector: ".desk-book__title",
    });
    const bookHead = bookTitle.closest("button");
    expect(bookHead).not.toBeNull();
    queryClient.setQueryData(["search", "поезд"], {
      query: "поезд",
      groups: { sheets: [], chapters: [], books: [] },
    });

    dropSheetOn(source, bookHead as HTMLElement, {
      left: 0,
      top: 40,
      width: 300,
      height: 52,
    });

    const toastText = await screen.findByText(
      attachNewChapterToastText("Тихая книга"),
    );
    expect(toastText.closest(".desk-toast")).toHaveAttribute("role", "status");
    const calls = server.attachCalls();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "formatted",
      target: { kind: "newChapter", bookId: BOOK_A },
    });
    const chapters = server.base.chaptersByBook.get(BOOK_A) ?? [];
    expect(chapters).toHaveLength(3);
    expect(chapters[2]).toMatchObject({
      title: "Поезд",
      position: 2,
      text: "Готовый текст поезда.\n\nВторой абзац.",
    });
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
    expect(
      queryClient.getQueryState(["search", "поезд"])?.isInvalidated,
    ).toBe(true);
    await waitFor(() => {
      const structure = queryClient.getQueryData<ChapterStructure>(
        queryKeys.structure(BOOK_A),
      );
      expect(structure?.chapters).toHaveLength(3);
      expect(structure?.chapters[2]?.title).toBe("Поезд");
    });

    fireEvent.click(
      screen.getByRole("button", { name: ATTACH_TOAST_UNDO_LABEL }),
    );
    await screen.findByText(ATTACH_UNDO_DONE_TOAST);
    expect(server.base.chaptersByBook.get(BOOK_A)).toHaveLength(2);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
    await waitFor(() => {
      expect(
        queryClient
          .getQueryData<{ items: { id: string }[] }>(
            dictationTextsListQueryKey(""),
          )
          ?.items.some((item) => item.id === DRAFT_TEXT_ID_1),
      ).toBe(true);
    });
  });

  it("drop на newbook создаёт книгу и первую главу с дефолтными названиями, лист исчезает, отмена возвращает его", async () => {
    const server = new SheetDropFakeServer({
      books: [],
      chaptersByBook: new Map(),
    });
    server.addDefaultSheet({
      id: DRAFT_TEXT_ID_1,
      title: null,
      rawText: "Первый текст книги.",
      formattedText: "Первый текст книги.",
      formatStatus: "ready",
    });
    const { queryClient } = renderDesk(server);
    const source = await loadSheetCard("Новая запись");
    const emptyCloud = screen.getByRole("button", { name: "Создать книгу" });
    expect(emptyCloud).toHaveAttribute("data-drop", "newbook");

    queryClient.setQueryData(["search", "поезд"], {
      query: "поезд",
      groups: { sheets: [], chapters: [], books: [] },
    });
    dropSheetOn(source, emptyCloud, {
      left: 0,
      top: 40,
      width: 300,
      height: 96,
    });

    await screen.findByText(
      attachNewChapterToastText("Моя первая книга"),
    );
    const calls = server.attachCalls();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "formatted",
      target: { kind: "newBook" },
    });
    expect(server.base.books).toHaveLength(1);
    expect(server.base.books[0]).toMatchObject({
      title: "Моя первая книга",
      isActive: true,
    });
    expect(
      server.base.chaptersByBook.get(server.base.books[0]?.id ?? "")?.[0],
    ).toMatchObject({ title: "Глава 1", position: 0 });
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
    await waitFor(() => {
      expect(
        queryClient.getQueryData<{ books: { title: string }[] }>(
          queryKeys.books,
        )?.books[0]?.title,
      ).toBe("Моя первая книга");
    });
    expect(
      queryClient.getQueryState(["search", "поезд"])?.isInvalidated,
    ).toBe(true);

    fireEvent.click(
      screen.getByRole("button", { name: ATTACH_TOAST_UNDO_LABEL }),
    );
    await screen.findByText(ATTACH_UNDO_DONE_TOAST);
    expect(server.base.books).toHaveLength(0);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
    await waitFor(() => {
      expect(
        queryClient.getQueryData<{ books: { id: string }[] }>(
          queryKeys.books,
        )?.books,
      ).toHaveLength(0);
    });
    await screen.findByRole("button", { name: "Создать книгу" });
  });
});

describe("Drop листа: ошибки, 409 и отсутствие дублей", () => {
  it("409 показывает русскую ошибку, а сетевой обрыв сохраняет прикрепление в очередь и досылает его с тем же Idempotency-Key", async () => {
    const server = makeServer();
    const storage = new InMemoryOutboxStorage();
    const { queryClient } = renderDesk(server, { storage });
    const source = await loadSheetCard("Поезд");
    fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
    const chapterRow = await screen.findByRole("button", {
      name: "1. Начало",
    });
    const beforeList = queryClient.getQueryData(
      dictationTextsListQueryKey(""),
    );

    server.attachError = apiError(
      409,
      "chapter_changed",
      "Глава изменилась. Обновите её и повторите правку.",
    );
    dropSheetOn(source, chapterRow);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Глава изменилась. Обновите её и повторите правку.",
    );
    expect(server.attachCalls()).toHaveLength(1);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
    expect(server.chapterById(CHAPTER_A1)?.text).toBe("Первая строка.");
    expect(queryClient.getQueryData(dictationTextsListQueryKey(""))).toEqual(
      beforeList,
    );
    expect(
      await screen.findByRole("button", { name: "Открыть лист «Поезд»" }),
    ).toBeInTheDocument();
    const firstKey = server.attachCalls()[0]?.headers.get("Idempotency-Key");
    expect(firstKey).toMatch(UUID_PATTERN);

    // Сетевой обрыв: операция уходит в офлайн-очередь с тем же ключом,
    // лист остаётся в ленте до успешной синхронизации.
    server.attachError = null;
    server.attachFailOnce = true;
    dropSheetOn(source, chapterRow);
    expect(await screen.findByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();
    await waitFor(async () => {
      expect(await storage.list(OWNER_A)).toHaveLength(1);
    });
    const queued = (await storage.list(OWNER_A))[0]!;
    expect(queued.kind).toBe("attach");
    expect(queued.ownerScope).toBe(OWNER_A);
    expect(queued.idempotencyKey).toBe(firstKey);
    expect(queued.payload).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "formatted",
      target: { kind: "chapter", chapterId: CHAPTER_A1 },
    });
    expect(server.attachCalls()).toHaveLength(2);
    expect(server.attachCalls()[1]?.headers.get("Idempotency-Key")).toBe(
      firstKey,
    );
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);

    // Возврат сети досылает сохранённую операцию с тем же ключом: абзацы
    // дописаны один раз, лист исчезает из ленты.
    dispatchOnline();
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    const calls = server.attachCalls();
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.headers.get("Idempotency-Key")).toBe(firstKey);
    }
    const chapterText = server.chapterById(CHAPTER_A1)?.text ?? "";
    expect(chapterText.split("Готовый текст поезда.").length - 1).toBe(1);
    expect(chapterText).toBe(
      "Первая строка.\n\nГотовый текст поезда.\n\nВторой абзац.",
    );
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
  });

  it("повторный drop во время запроса и вторая цель не создают дублей, пустая цель не шлёт запрос", async () => {
    const server = makeServer();
    const { queryClient, unmount } = renderDesk(server);
    const source = await loadSheetCard("Поезд");
    fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
    const chapterRow = await screen.findByRole("button", {
      name: "1. Начало",
    });
    const deferredGate = (await import("../test/fakes")).deferred<void>();
    server.attachGate = deferredGate;
    queryClient.setQueryData(queryKeys.books, {
      books: server.base.books.map((book) => ({ ...book })),
      activeBookId: BOOK_A,
    });

    dropSheetOn(source, chapterRow);
    await waitFor(() => {
      expect(server.attachCalls()).toHaveLength(1);
    });
    // Второй drop того же листа во время запроса игнорируется guard-ом.
    mockRect(source, { left: 10, top: 400, width: 240, height: 72 });
    mockRect(chapterRow, { left: 0, top: 40, width: 300, height: 80 });
    fireEvent.pointerDown(source, {
      button: 0,
      isPrimary: true,
      pointerId: 2,
      clientX: 30,
      clientY: 420,
    });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 70, clientY: 380 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 80, clientY: 70 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 80, clientY: 70 });
    expect(server.attachCalls()).toHaveLength(1);

    deferredGate.resolve();
    server.attachGate = null;
    await screen.findByText(attachAddedToastText("Начало"));
    expect(server.attachCalls()).toHaveLength(1);
    unmount();

    // Пустая цель (без data-id) не отправляет запрос и не создаёт сущностей.
    const secondServer = makeServer();
    const second = renderDesk(secondServer);
    const secondSource = await loadSheetCard("Поезд");
    fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
    const secondChapter = await screen.findByRole("button", {
      name: "1. Начало",
    });
    secondChapter.removeAttribute("data-id");
    dropSheetOn(secondSource, secondChapter);
    expect(secondServer.attachCalls()).toHaveLength(0);
    expect(secondServer.base.books).toHaveLength(2);
    expect(
      secondServer.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
    expect(
      await screen.findByRole("button", { name: "Открыть лист «Поезд»" }),
    ).toBeInTheDocument();
    second.unmount();
  });
});

describe("Drop листа: офлайн-очередь", () => {
  it("drop на главу при обрыве сети сохраняет attach в OutboxStorage, показывает локальное сохранение и досылает при возврате сети", async () => {
    const server = makeServer();
    const storage = new InMemoryOutboxStorage();
    renderDesk(server, { storage });
    const source = await loadSheetCard("Поезд");
    fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
    const chapterRow = await screen.findByRole("button", {
      name: "1. Начало",
    });
    dispatchOffline();
    expect(await screen.findByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();
    dropSheetOn(source, chapterRow);
    expect(await screen.findByText(DESK_LOCAL_SAVED_TOAST)).toBeInTheDocument();
    await waitFor(async () => {
      expect(await storage.list(OWNER_A)).toHaveLength(1);
    });
    const record = (await storage.list(OWNER_A))[0]!;
    expect(record.kind).toBe("attach");
    expect(record.ownerScope).toBe(OWNER_A);
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.payload).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "formatted",
      target: { kind: "chapter", chapterId: CHAPTER_A1 },
    });
    expect(server.attachCalls()).toHaveLength(0);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);

    dispatchOnline();
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    const posts = server.attachCalls();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.headers.get("Idempotency-Key")).toBe(
      record.idempotencyKey,
    );
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    expect(server.chapterById(CHAPTER_A1)?.text).toBe(
      "Первая строка.\n\nГотовый текст поезда.\n\nВторой абзац.",
    );
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
  });

  it("отмена прикрепления при сетевом сбое сохраняется в очередь как operationUndo и отправляется при возврате сети", async () => {
    const server = makeServer();
    const storage = new InMemoryOutboxStorage();
    renderDesk(server, { storage });
    const source = await loadSheetCard("Поезд");
    fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
    const chapterRow = await screen.findByRole("button", {
      name: "1. Начало",
    });
    dropSheetOn(source, chapterRow);
    await screen.findByText(attachAddedToastText("Начало"));
    const operationId = server.lastOperationId ?? "";
    expect(operationId).toMatch(UUID_PATTERN);

    // Сеть пропала в момент отмены: операция не теряется, а сохраняется
    // в очереди с тем же ключом и досылается после возврата сети.
    server.undoMode = "network";
    fireEvent.click(
      screen.getByRole("button", { name: ATTACH_TOAST_UNDO_LABEL }),
    );
    expect(await screen.findByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();
    await waitFor(async () => {
      expect(await storage.list(OWNER_A)).toHaveLength(1);
    });
    const record = (await storage.list(OWNER_A))[0]!;
    expect(record.kind).toBe("operationUndo");
    expect(record.ownerScope).toBe(OWNER_A);
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.payload).toEqual({ operationId });
    expect(server.undoCalls()).toHaveLength(1);
    expect(server.undoCalls()[0]?.headers.get("Idempotency-Key")).toBe(
      record.idempotencyKey,
    );
    expect(server.chapterById(CHAPTER_A1)?.text).toBe(
      "Первая строка.\n\nГотовый текст поезда.\n\nВторой абзац.",
    );

    server.undoMode = null;
    dispatchOnline();
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    const undos = server.undoCalls();
    expect(undos).toHaveLength(2);
    expect(undos[1]?.headers.get("Idempotency-Key")).toBe(
      record.idempotencyKey,
    );
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    expect(server.chapterById(CHAPTER_A1)?.text).toBe("Первая строка.");
  });
});

describe("Drop листа: ошибки newBook и cloud", () => {
  it("newBook при 409 и сетевом обрыве не создаёт книгу молча, сохраняет лист в очередь и досылает с тем же ключом", async () => {
    const server = new SheetDropFakeServer({
      books: [],
      chaptersByBook: new Map(),
    });
    server.addDefaultSheet({
      id: DRAFT_TEXT_ID_1,
      title: null,
      rawText: "Текст будущей книги.",
      formattedText: "Текст будущей книги.",
      formatStatus: "ready",
    });
    const storage = new InMemoryOutboxStorage();
    renderDesk(server, { storage });
    const source = await loadSheetCard("Новая запись");
    const emptyCloud = screen.getByRole("button", { name: "Создать книгу" });

    server.attachError = apiError(
      409,
      "sheet_confirmed",
      "Лист уже подтверждён.",
    );
    dropSheetOn(source, emptyCloud, {
      left: 0,
      top: 40,
      width: 300,
      height: 96,
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Лист уже подтверждён.",
    );
    expect(server.base.books).toHaveLength(0);
    expect(server.base.chaptersByBook.size).toBe(0);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
    const firstKey = server.attachCalls()[0]?.headers.get("Idempotency-Key");
    expect(firstKey).toMatch(UUID_PATTERN);

    server.attachError = null;
    server.attachFailOnce = true;
    dropSheetOn(source, emptyCloud, {
      left: 0,
      top: 40,
      width: 300,
      height: 96,
    });
    expect(await screen.findByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();
    await waitFor(async () => {
      expect(await storage.list(OWNER_A)).toHaveLength(1);
    });
    const queued = (await storage.list(OWNER_A))[0]!;
    expect(queued.kind).toBe("attach");
    expect(queued.idempotencyKey).toBe(firstKey);
    expect(queued.payload).toMatchObject({ target: { kind: "newBook" } });
    expect(server.base.books).toHaveLength(0);
    expect(server.attachCalls()).toHaveLength(2);
    expect(server.attachCalls()[1]?.headers.get("Idempotency-Key")).toBe(
      firstKey,
    );

    dispatchOnline();
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    expect(server.base.books).toHaveLength(1);
    expect(server.base.books[0]).toMatchObject({
      title: "Моя первая книга",
      isActive: true,
    });
    expect(server.attachCalls()).toHaveLength(3);
    for (const call of server.attachCalls()) {
      expect(call.headers.get("Idempotency-Key")).toBe(firstKey);
    }
  });

  it("newBook с книгой в списке: drop на «＋ Новая книга» создаёт книгу и главу", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard("Поезд");
    fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
    const addBook = await screen.findByRole("button", {
      name: "＋ Новая книга",
    });
    expect(addBook).toHaveAttribute("data-drop", "newbook");
    dropSheetOn(source, addBook, {
      left: 0,
      top: 520,
      width: 300,
      height: 44,
    });
    await screen.findByText(
      attachNewChapterToastText("Моя первая книга"),
    );
    expect(server.base.books).toHaveLength(3);
    expect(server.base.books[2]).toMatchObject({
      title: "Моя первая книга",
      isActive: true,
    });
    expect(server.attachCalls()).toHaveLength(1);
    expect(JSON.parse(server.attachCalls()[0]?.body ?? "{}").target).toEqual({
      kind: "newBook",
    });
  });

  it("cloud: ошибка 409 сохраняет шторку/лист и повторяет с тем же ключом без дублей", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard("Поезд");
    const cloud = screen.getByRole("button", { name: "Книги и главы" });
    dropSheetOn(source, cloud, {
      left: 0,
      top: 10,
      width: 300,
      height: 96,
    });
    const picker = await screen.findByRole("dialog", {
      name: ATTACH_PICKER_TITLE,
    });
    server.attachError = apiError(
      409,
      "chapter_changed",
      "Глава изменилась. Обновите её и повторите правку.",
    );
    const row = await within(picker).findByRole("button", {
      name: /Начало/u,
    });
    fireEvent.click(row);
    expect(await within(picker).findByRole("alert")).toHaveTextContent(
      "Глава изменилась. Обновите её и повторите правку.",
    );
    expect(
      screen.getByRole("dialog", { name: ATTACH_PICKER_TITLE }),
    ).toBe(picker);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
    const firstKey = server.attachCalls()[0]?.headers.get("Idempotency-Key");

    server.attachError = null;
    fireEvent.click(
      within(picker).getByRole("button", { name: "Повторить" }),
    );
    await screen.findByText(attachAddedToastText("Начало"));
    expect(screen.queryByRole("dialog")).toBeNull();
    const calls = server.attachCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.headers.get("Idempotency-Key")).toBe(firstKey);
    const text = server.chapterById(CHAPTER_A1)?.text ?? "";
    expect(text.split("Готовый текст поезда.").length - 1).toBe(1);
  });
});

describe("Drop листа: зона cloud и выбор главы первой книги", () => {
  it("drop на cloud открывает шторку только первой книги и прикрепляет выбранную главу", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    const source = await loadSheetCard("Поезд");
    const cloud = screen.getByRole("button", { name: "Книги и главы" });
    expect(cloud).toHaveAttribute("data-drop", "cloud");
    queryClient.setQueryData(["search", "поезд"], {
      query: "поезд",
      groups: { sheets: [], chapters: [], books: [] },
    });

    dropSheetOn(source, cloud, {
      left: 0,
      top: 10,
      width: 300,
      height: 96,
    });

    const picker = await screen.findByRole("dialog", {
      name: ATTACH_PICKER_TITLE,
    });
    expect(
      await within(picker).findByRole("heading", {
        level: 3,
        name: "Тихая книга",
      }),
    ).toBeInTheDocument();
    expect(
      within(picker).queryByRole("heading", {
        level: 3,
        name: "Вторая книга",
      }),
    ).toBeNull();
    const row = await within(picker).findByRole("button", {
      name: /Начало/u,
    });
    expect(row).toHaveTextContent("Начало");
    fireEvent.click(row);

    await screen.findByText(attachAddedToastText("Начало"));
    expect(screen.queryByRole("dialog")).toBeNull();
    const call = server.attachCalls()[0];
    expect(JSON.parse(call?.body ?? "{}")).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "formatted",
      target: { kind: "chapter", chapterId: CHAPTER_A1 },
    });
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
    expect(
      queryClient.getQueryState(["search", "поезд"])?.isInvalidated,
    ).toBe(true);
  });

  it("drop на cloud без книг показывает «Сначала создайте книгу.»", async () => {
    const server = new SheetDropFakeServer({
      books: [],
      chaptersByBook: new Map(),
    });
    server.addDefaultSheet({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Текст.",
      formattedText: "Текст.",
      formatStatus: "ready",
    });
    renderDesk(server);
    const source = await loadSheetCard("Поезд");
    const cloud = document.createElement("div");
    cloud.setAttribute("data-drop", "cloud");
    cloud.textContent = "cloud";
    document.querySelector("main")?.appendChild(cloud);
    mockRect(cloud, { left: 0, top: 40, width: 100, height: 40 });

    dropSheetOn(source, cloud, {
      left: 0,
      top: 40,
      width: 300,
      height: 80,
    });

    const picker = await screen.findByRole("dialog", {
      name: ATTACH_PICKER_TITLE,
    });
    expect(
      await within(picker).findByText(ATTACH_PICKER_EMPTY),
    ).toBeInTheDocument();
    expect(server.attachCalls()).toHaveLength(0);
    cloud.remove();
  });
});

describe("Drop листа: чистые правила и альтернативы без drag", () => {
  it("пустая цель не превращается в attachment target", () => {
    expect(targetForSheetDrop({ zone: "chapter", id: "" })).toBeNull();
    expect(targetForSheetDrop({ zone: "chapter", id: null })).toBeNull();
    expect(targetForSheetDrop({ zone: "book", id: "   " })).toBeNull();
    expect(targetForSheetDrop({ zone: "book", id: null })).toBeNull();
    expect(targetForSheetDrop({ zone: "newbook", id: null })).toEqual({
      kind: "newBook",
    });
    expect(targetForSheetDrop({ zone: "chapter", id: "c1" })).toEqual({
      kind: "chapter",
      chapterId: "c1",
    });
    expect(targetForSheetDrop({ zone: "book", id: "b1" })).toEqual({
      kind: "newChapter",
      bookId: "b1",
    });
    expect(targetForSheetDrop({ zone: "trash", id: null })).toBeNull();
  });

  it("те же действия доступны без drag: «Прикрепить к…» в листе и «Отправить в чат» в шторке действий", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard("Поезд");
    fireEvent.click(source);
    const sheet = await screen.findByRole("dialog", { name: "Поезд" });
    expect(
      await within(sheet).findByRole("button", {
        name: SHEET_OVERLAY_TITLE_ATTACH,
      }),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByRole("button", { name: SHEET_OVERLAY_SHARE_LABEL }),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByRole("button", { name: "Удалить" }),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByRole("tab", { name: SHEET_OVERLAY_RAW }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Поезд" })).toBeNull();
    });

    const card = await screen.findByRole("button", {
      name: "Открыть лист «Поезд»",
    });
    fireEvent.contextMenu(card);
    const actionSheet = await screen.findByRole("dialog", {
      name: ACTION_SHEET_TITLE,
    });
    expect(
      within(actionSheet).getByRole("button", {
        name: ACTION_SHEET_SHARE_LABEL,
      }),
    ).toBeInTheDocument();
    expect(
      within(actionSheet).getByRole("button", { name: "Удалить" }),
    ).toBeInTheDocument();
    expect(server.attachCalls()).toHaveLength(0);
  });
});
