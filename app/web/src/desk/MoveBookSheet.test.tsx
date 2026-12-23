/**
 * Контракт шторки «Перенести главу в книгу» «Стола» (specs/011-sofia-desk,
 * design-system.md §6.9, T-027).
 *
 * Проверяются состав/тексты, список других книг с метой или «пока без глав»,
 * исключение текущей книги, пустое состояние «Других книг нет — создайте
 * книгу на столе.», загрузка/ошибка с повтором, перенос через
 * `POST /api/chapters/:chapterId/move-to-book` с `Idempotency-Key`, обновление
 * книг/структуры/сессии, тост «Глава перенесена в «<книга>»», ошибки/409/сеть
 * с повтором и без потери данных; отдельная ghost-кнопка «Вернуть в листы»
 * внизу шторки (всегда, включая пусто/загрузку/ошибку), её блокировка на
 * время отправки/переноса, `to-sheet` с `removeChapter: true`, офлайн-очередь
 * `chapterToSheet`, тост «Глава вернулась в листы» с «Отменить» (6,5 с) и
 * откат через `POST /api/operations/:id/undo`; фокус/Escape/фон/«✕»,
 * зоны ≥44 px и гигиена.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useRef, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHAPTER_TO_SHEET_EMPTY_MESSAGE,
  MOVE_TO_BOOK_SAME_BOOK_MESSAGE,
  UNDO_OPERATION_CONFLICT_MESSAGE,
} from "../../../src/api/contracts.js";
import { ApiClient, IDEMPOTENCY_HEADER } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient, queryKeys } from "../api/query";
import { dictationTextsListQueryKey } from "../api/dictation-texts";
import {
  ToastHost,
  TOAST_ACTION_DURATION_MS,
  type ToastMessage,
} from "../components/ToastHost";
import { InMemoryOutboxStorage } from "../offline/outbox";
import { TelegramProvider } from "../telegram/context";
import {
  apiError,
  deferred,
  fakeTelegramWithBack,
  TEST_INIT_DATA,
} from "../test/fakes";
import {
  ACTION_BOOK_A,
  ACTION_BOOK_B,
  ACTION_BOOK_C,
  ACTION_CHAPTER_A1,
  ACTION_CHAPTER_A2,
  ACTION_CHAPTER_B1,
  DeskActionFakeServer,
  actionFakeBooks,
} from "../test/desk-actions-fakes";
import {
  ACTION_SHEET_TO_SHEET_LABEL,
  ACTION_SHEET_TO_SHEET_TOAST,
  ACTION_SHEET_TO_SHEET_UNDO_DONE_TOAST,
  ACTION_SHEET_TO_SHEET_UNDO_LABEL,
  MOVE_BOOK_EMPTY,
  MOVE_BOOK_LOADING,
  MOVE_BOOK_RETRY_LABEL,
  MOVE_BOOK_SHEET_TITLE,
  MoveBookSheet,
  moveBookToastText,
} from "./MoveBookSheet";
import {
  DESK_LOCAL_SAVED_TOAST,
  DeskOfflineProvider,
} from "./offline";

const CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(CSS);
  if (!match?.[1]) {
    throw new Error(`Нет правила ${selector}`);
  }
  return match[1];
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const UNAVAILABLE = "Сервис временно недоступен.";
const OWNER_SECRET = "owner-secret-123";
const OWNER_A = "v1-aaaaaaaaaaaaaaaa";

function makeServer(
  options: {
    readonly books?: ReturnType<typeof actionFakeBooks>["books"];
    readonly chaptersByBook?: ReturnType<typeof actionFakeBooks>["chaptersByBook"];
  } = {},
): DeskActionFakeServer {
  const defaults = actionFakeBooks();
  const server = new DeskActionFakeServer({
    books: options.books ?? defaults.books,
    chaptersByBook: options.chaptersByBook ?? defaults.chaptersByBook,
  });
  for (const book of server.books) {
    Object.assign(book, { ownerId: OWNER_SECRET });
  }
  return server;
}

function callBody(call: { readonly body: string | null }): unknown {
  return call.body === null ? null : (JSON.parse(call.body) as unknown);
}

function serverStructure(server: DeskActionFakeServer, bookId: string) {
  const book = server.books.find((entry) => entry.id === bookId)!;
  const chapters = [...(server.chaptersByBook.get(bookId) ?? [])]
    .sort((left, right) => left.position - right.position)
    .map((chapter) => ({
      id: chapter.id,
      title: chapter.title,
      position: chapter.position,
      wordCount: chapter.wordCount,
    }));
  return {
    book: { ...book, isActive: book.id === server.activeBookId },
    activeChapterId: server.activeChapterByBook.get(bookId) ?? null,
    chapters,
    totalWords: chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0),
  };
}

function seedMoveCaches(
  server: DeskActionFakeServer,
  queryClient: ReturnType<typeof createAppQueryClient>,
): void {
  queryClient.setQueryData(queryKeys.books, {
    books: server.books.map((book) => ({
      ...book,
      isActive: book.id === server.activeBookId,
    })),
    activeBookId: server.activeBookId,
  });
  for (const book of server.books) {
    queryClient.setQueryData(
      queryKeys.structure(book.id),
      serverStructure(server, book.id),
    );
  }
  const activeBook =
    server.activeBookId === null
      ? null
      : (server.books.find((book) => book.id === server.activeBookId) ?? null);
  let activeChapter: { id: string; title: string; position: number } | null = null;
  if (activeBook) {
    const chapterId = server.activeChapterByBook.get(activeBook.id) ?? null;
    const chapter = (server.chaptersByBook.get(activeBook.id) ?? []).find(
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
  queryClient.setQueryData(queryKeys.session, {
    activeBook: activeBook
      ? { id: activeBook.id, title: activeBook.title }
      : null,
    activeChapter,
    botUsername: "sofia_test_bot",
  });
  queryClient.setQueryData(queryKeys.chapter(ACTION_CHAPTER_A1), {
    book: { ...activeBook, isActive: true },
    chapter: {
      id: ACTION_CHAPTER_A1,
      title: "Первая глава",
      position: 0,
      text: "Текст первой главы.",
      wordCount: 3,
      updatedAt: "2026-02-14T10:00:00.000Z",
    },
    activeChapterId: ACTION_CHAPTER_A1,
  });
  queryClient.setQueryData(dictationTextsListQueryKey(""), {
    items: server.items.map((item) => ({ ...item })),
  });
}

interface HarnessProps {
  readonly server: DeskActionFakeServer;
  readonly chapterId?: string | undefined;
  readonly currentBookId?: string | undefined;
  readonly seed?: boolean | undefined;
  readonly queryClient?: ReturnType<typeof createAppQueryClient> | undefined;
  readonly onMoved?: ((title: string) => void) | undefined;
}

function MoveHarness({
  server,
  chapterId = ACTION_CHAPTER_A1,
  currentBookId = ACTION_BOOK_A,
  seed = true,
  queryClient: providedClient,
  onMoved,
}: HarnessProps): ReactNode {
  const [queryClient] = useState(() => {
    const client = providedClient ?? createAppQueryClient();
    if (seed) {
      seedMoveCaches(server, client);
    }
    return client;
  });
  const [client] = useState(
    () =>
      new ApiClient({
        getInitData: () => TEST_INIT_DATA,
        fetchImpl: server.fetch as typeof fetch,
      }),
  );
  const [telegram] = useState(() => fakeTelegramWithBack(TEST_INIT_DATA));
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const seqRef = useRef(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const pushToast = (next: Omit<ToastMessage, "id">): void => {
    seqRef.current += 1;
    setToast({ id: `move-toast-${String(seqRef.current)}`, ...next });
  };
  return (
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <main>
            <button
              ref={triggerRef}
              type="button"
              onClick={() => {
                setOpen(true);
              }}
            >
              Открыть перенос
            </button>
            <button type="button">Фон</button>
            {open ? (
              <MoveBookSheet
                open
                chapterId={chapterId}
                currentBookId={currentBookId}
                returnFocusRef={triggerRef}
                onToast={pushToast}
                onMoved={(response) => {
                  onMoved?.(response.targetBook.book.title);
                }}
                onClose={() => {
                  setOpen(false);
                }}
              />
            ) : null}
            <ToastHost
              toast={toast}
              onDismiss={(id) => {
                setToast((current) => (current?.id === id ? null : current));
              }}
            />
            <output data-testid="move-toast">{toast?.text ?? ""}</output>
            <output data-testid="move-toast-info">
              {toast?.text ?? ""}|{toast?.actionLabel ?? ""}|
              {toast?.durationMs ?? ""}
            </output>
          </main>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>
  );
}

function toastInfo(): {
  readonly text: string;
  readonly actionLabel: string;
  readonly durationMs: string;
} {
  const parts = (
    screen.getByTestId("move-toast-info").textContent ?? ""
  ).split("|");
  return {
    text: (parts[0] ?? "").trim(),
    actionLabel: (parts[1] ?? "").trim(),
    durationMs: (parts[2] ?? "").trim(),
  };
}

function renderMoveSheet(
  options: Partial<HarnessProps> = {},
) {
  const server = options.server ?? makeServer();
  const queryClient = options.queryClient ?? createAppQueryClient();
  const view = render(
    <MoveHarness
      server={server}
      chapterId={options.chapterId}
      currentBookId={options.currentBookId}
      seed={options.seed ?? true}
      queryClient={queryClient}
      onMoved={options.onMoved}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Открыть перенос" });
  trigger.focus();
  fireEvent.click(trigger);
  return { ...view, server, trigger, queryClient };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("MoveBookSheet: состав, список других книг и пустое состояние", () => {
  it("показывает «Перенести главу в книгу» и другие книги с метой «<N глав> · <M слов>» / «пока без глав»", async () => {
    const server = makeServer();
    renderMoveSheet({ server });
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveClass("desk-overlay__panel");
    expect(dialog).not.toHaveClass("sheet__panel");
    expect(dialog).not.toHaveClass("theme-menu");
    expect(dialog.parentElement).toHaveClass("desk-overlay");
    expect(
      dialog.parentElement?.querySelector(".desk-overlay__backdrop"),
    ).not.toBeNull();
    const heading = document.getElementById(
      dialog.getAttribute("aria-labelledby") ?? "",
    );
    expect(heading).toHaveTextContent(MOVE_BOOK_SHEET_TITLE);
    expect(heading).toHaveClass("desk-overlay__title");
    expect(dialog.querySelector(".desk-overlay__header")).not.toBeNull();
    expect(dialog.querySelector(".desk-overlay__content")).not.toBeNull();
    expect(within(dialog).getByRole("button", { name: "Закрыть" })).toHaveClass(
      "desk-overlay__close",
    );
    expect(document.querySelector(".sheet__panel")).toBeNull();
    expect(document.querySelector(".theme-menu")).toBeNull();
    const bookB = await within(dialog).findByRole("button", {
      name: /Вторая книга/u,
    });
    const bookC = await within(dialog).findByRole("button", {
      name: /Пустая книга/u,
    });
    expect(bookB).toHaveClass("desk-move-book__row");
    expect(within(bookB).getByText("Вторая книга")).toBeInTheDocument();
    expect(within(bookB).getByText("1 глава · 4 слова")).toBeInTheDocument();
    expect(within(bookC).getByText("пока без глав")).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: /Тихая книга/u }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", {
        name: ACTION_SHEET_TO_SHEET_LABEL,
      }),
    ).toBeEnabled();
  });

  it("без других книг показывает «Других книг нет — создайте книгу на столе.»", async () => {
    const single = actionFakeBooks();
    const server = makeServer({
      books: [single.books[0]!],
      chaptersByBook: new Map([[ACTION_BOOK_A, single.chaptersByBook.get(ACTION_BOOK_A)!]]),
    });
    renderMoveSheet({ server });
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    expect(
      await within(dialog).findByText(MOVE_BOOK_EMPTY),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /книг/u })).toBeNull();
    const toSheet = within(dialog).getByRole("button", {
      name: ACTION_SHEET_TO_SHEET_LABEL,
    });
    expect(toSheet).toBeEnabled();
    expect(toSheet).toHaveClass(
      "desk-button",
      "desk-button--ghost",
      "desk-move-book__to-sheet",
    );
  });

  it("показывает загрузку и ошибку списка с повтором", async () => {
    const server = makeServer();
    const gate = deferred<void>();
    server.booksGate = gate;
    const first = renderMoveSheet({ server, seed: false });
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    expect(within(dialog).getByText(MOVE_BOOK_LOADING)).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", {
        name: ACTION_SHEET_TO_SHEET_LABEL,
      }),
    ).toBeEnabled();
    await act(async () => {
      gate.resolve();
    });
    expect(
      await within(dialog).findByRole("button", { name: /Вторая книга/u }),
    ).toBeInTheDocument();
    first.unmount();

    const failed = makeServer();
    failed.booksError = apiError(503, "tma_unavailable", UNAVAILABLE);
    const second = renderMoveSheet({ server: failed, seed: false });
    const failedDialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    expect(await within(failedDialog).findByRole("alert")).toHaveTextContent(
      UNAVAILABLE,
    );
    expect(
      within(failedDialog).getByRole("button", {
        name: ACTION_SHEET_TO_SHEET_LABEL,
      }),
    ).toBeEnabled();
    failed.booksError = null;
    await userEvent.click(
      within(failedDialog).getByRole("button", { name: "Повторить" }),
    );
    expect(
      await within(failedDialog).findByRole("button", { name: /Вторая книга/u }),
    ).toBeInTheDocument();
    second.unmount();
  });
});

describe("MoveBookSheet: перенос главы", () => {
  it("вызывает move-to-book с Idempotency-Key, блокирует строки, обновляет кэши и показывает тост", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const movedTitles: string[] = [];
    render(
      <MoveHarness
        server={server}
        onMoved={(title) => {
          movedTitles.push(title);
        }}
      />,
    );
    const gate = deferred<void>();
    server.before = async (call) => {
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`
      ) {
        await gate.promise;
      }
    };
    const trigger = screen.getByRole("button", { name: "Открыть перенос" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    const bookB = await within(dialog).findByRole("button", {
      name: /Вторая книга/u,
    });
    expect(bookB.tagName).toBe("BUTTON");
    await user.click(bookB);
    expect(bookB).toBeDisabled();
    expect(
      within(dialog).getByRole("button", {
        name: ACTION_SHEET_TO_SHEET_LABEL,
      }),
    ).toBeDisabled();
    expect(
      dialog.querySelector(".desk-move-book"),
    ).toHaveAttribute("aria-busy", "true");
    expect(
      server.callsToPath(
        `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`,
        "POST",
      ),
    ).toHaveLength(1);
    gate.resolve();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`,
      "POST",
    );
    expect(calls).toHaveLength(1);
    expect(callBody(calls[0]!)).toEqual({ targetBookId: ACTION_BOOK_B });
    expect(calls[0]?.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    expect(screen.getByTestId("move-toast")).toHaveTextContent(
      moveBookToastText("Вторая книга"),
    );
    expect(movedTitles).toEqual(["Вторая книга"]);
  });

  it("обновляет структуру исходной и целевой книг, книги и сессию в кэше", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const queryClient = createAppQueryClient();
    seedMoveCaches(server, queryClient);
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: server.fetch as typeof fetch,
    });
    const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
    render(
      <TelegramProvider context={telegram}>
        <ApiClientProvider client={client}>
          <QueryClientProvider client={queryClient}>
            <MoveBookSheet
              open
              chapterId={ACTION_CHAPTER_A1}
              currentBookId={ACTION_BOOK_A}
              onClose={() => undefined}
            />
          </QueryClientProvider>
        </ApiClientProvider>
      </TelegramProvider>,
    );
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    const bookB = await within(dialog).findByRole("button", {
      name: /Вторая книга/u,
    });
    await user.click(bookB);
    await waitFor(() => {
      const structureA = queryClient.getQueryData<{
        chapters: { id: string }[];
      }>(queryKeys.structure(ACTION_BOOK_A));
      expect(structureA?.chapters.map((chapter) => chapter.id)).toEqual([
        ACTION_CHAPTER_A2,
      ]);
    });
    const structureB = queryClient.getQueryData<{
      activeChapterId: string | null;
      chapters: { id: string; position: number }[];
    }>(queryKeys.structure(ACTION_BOOK_B));
    expect(structureB?.chapters.map((chapter) => chapter.id)).toEqual([
      ACTION_CHAPTER_B1,
      ACTION_CHAPTER_A1,
    ]);
    expect(structureB?.chapters[1]?.position).toBe(1);
    expect(structureB?.activeChapterId).toBe(ACTION_CHAPTER_A1);
    const books = queryClient.getQueryData<{
      activeBookId: string | null;
      books: { id: string; isActive: boolean }[];
    }>(queryKeys.books);
    expect(books?.activeBookId).toBe(ACTION_BOOK_B);
    expect(books?.books.find((book) => book.id === ACTION_BOOK_B)?.isActive).toBe(
      true,
    );
    expect(books?.books.find((book) => book.id === ACTION_BOOK_A)?.isActive).toBe(
      false,
    );
    const session = queryClient.getQueryData<{
      activeBook: { id: string } | null;
      activeChapter: { id: string } | null;
    }>(queryKeys.session);
    expect(session?.activeBook?.id).toBe(ACTION_BOOK_B);
    expect(session?.activeChapter?.id).toBe(ACTION_CHAPTER_A1);
    expect(queryClient.getQueryData(queryKeys.chapter(ACTION_CHAPTER_A1))).toBeUndefined();
  });

  it("ошибки/409/сеть не теряют список, показывают русский текст и повторяют с тем же ключом", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const failures: Response[] = [
      apiError(503, "tma_unavailable", UNAVAILABLE),
      apiError(409, "validation_error", MOVE_TO_BOOK_SAME_BOOK_MESSAGE),
    ];
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`
      ) {
        const next = failures.shift();
        if (next) {
          return next;
        }
      }
      return undefined;
    };
    renderMoveSheet({ server });
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    const bookB = await within(dialog).findByRole("button", {
      name: /Вторая книга/u,
    });
    await user.click(bookB);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(UNAVAILABLE);
    expect(
      within(dialog).getByRole("button", { name: /Вторая книга/u }),
    ).toBeEnabled();
    await user.click(
      within(dialog).getByRole("button", { name: MOVE_BOOK_RETRY_LABEL }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      MOVE_TO_BOOK_SAME_BOOK_MESSAGE,
    );
    await user.click(
      within(dialog).getByRole("button", { name: MOVE_BOOK_RETRY_LABEL }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`,
      "POST",
    );
    expect(calls).toHaveLength(3);
    const keys = calls.map((call) => call.headers.get(IDEMPOTENCY_HEADER));
    for (const key of keys) {
      expect(key).toMatch(UUID_PATTERN);
    }
    expect(new Set(keys).size).toBe(1);
    expect(screen.getByTestId("move-toast")).toHaveTextContent(
      "Глава перенесена в «Вторая книга»",
    );
  });

  it("сетевая ошибка показывает запасной русский текст и сохраняет список", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    let fail = true;
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book` &&
        fail
      ) {
        fail = false;
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };
    renderMoveSheet({ server });
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    await user.click(
      await within(dialog).findByRole("button", { name: /Вторая книга/u }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Нет соединения с сервером. Проверьте сеть.",
    );
    expect(
      within(dialog).getByRole("button", { name: /Пустая книга/u }),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: MOVE_BOOK_RETRY_LABEL }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("выбор другой книги после ошибки использует новый ключ идемпотентности", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    let fail = true;
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book` &&
        fail
      ) {
        fail = false;
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      return undefined;
    };
    renderMoveSheet({ server });
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    await user.click(
      await within(dialog).findByRole("button", { name: /Вторая книга/u }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(UNAVAILABLE);
    await user.click(
      within(dialog).getByRole("button", { name: /Пустая книга/u }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`,
      "POST",
    );
    expect(calls).toHaveLength(2);
    expect(callBody(calls[1]!)).toEqual({ targetBookId: ACTION_BOOK_C });
    expect(calls[0]?.headers.get(IDEMPOTENCY_HEADER)).not.toBe(
      calls[1]?.headers.get(IDEMPOTENCY_HEADER),
    );
  });
});

function OfflineMoveHarness({
  server,
  storage,
}: {
  readonly server: DeskActionFakeServer;
  readonly storage: InMemoryOutboxStorage;
}): ReactNode {
  const [queryClient] = useState(() => {
    const client = createAppQueryClient();
    seedMoveCaches(server, client);
    return client;
  });
  const [client] = useState(
    () =>
      new ApiClient({
        getInitData: () => TEST_INIT_DATA,
        fetchImpl: server.fetch as typeof fetch,
      }),
  );
  const [telegram] = useState(() => ({
    ...fakeTelegramWithBack(TEST_INIT_DATA),
    ownerScope: OWNER_A,
  }));
  const [open, setOpen] = useState(true);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const seqRef = useRef(0);
  const pushToast = (next: Omit<ToastMessage, "id">): void => {
    seqRef.current += 1;
    setToast({ id: `offline-toast-${String(seqRef.current)}`, ...next });
  };
  return (
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <DeskOfflineProvider
            environment={{ storage, eventTarget: window }}
            onToast={pushToast}
          >
            {open ? (
              <MoveBookSheet
                open
                chapterId={ACTION_CHAPTER_A1}
                currentBookId={ACTION_BOOK_A}
                onToast={pushToast}
                onClose={() => {
                  setOpen(false);
                }}
              />
            ) : null}
            <ToastHost
              toast={toast}
              onDismiss={(id) => {
                setToast((current) => (current?.id === id ? null : current));
              }}
            />
          </DeskOfflineProvider>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>
  );
}

describe("MoveBookSheet: «Вернуть в листы»", () => {
  it("вызывает to-sheet с removeChapter: true и Idempotency-Key, обновляет ленту, показывает тост 6,5 с и откатывает", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { queryClient } = renderMoveSheet({ server });
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    const button = await within(dialog).findByRole("button", {
      name: ACTION_SHEET_TO_SHEET_LABEL,
    });
    await user.click(button);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const toSheetCalls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`,
      "POST",
    );
    expect(toSheetCalls).toHaveLength(1);
    expect(callBody(toSheetCalls[0]!)).toEqual({ removeChapter: true });
    expect(toSheetCalls[0]?.headers.get(IDEMPOTENCY_HEADER)).toMatch(
      UUID_PATTERN,
    );
    const operationId = server.lastOperationId ?? "";
    expect(operationId).toMatch(UUID_PATTERN);

    expect(toastInfo()).toEqual({
      text: ACTION_SHEET_TO_SHEET_TOAST,
      actionLabel: ACTION_SHEET_TO_SHEET_UNDO_LABEL,
      durationMs: String(TOAST_ACTION_DURATION_MS),
    });
    expect(TOAST_ACTION_DURATION_MS).toBe(6500);
    const actionButton = await screen.findByRole("button", {
      name: ACTION_SHEET_TO_SHEET_UNDO_LABEL,
    });
    expect(actionButton).toBeInTheDocument();

    const structure = queryClient.getQueryData<{
      activeChapterId: string | null;
      chapters: { id: string; position: number }[];
    }>(queryKeys.structure(ACTION_BOOK_A));
    expect(structure?.chapters).toHaveLength(1);
    expect(structure?.chapters[0]?.id).toBe(ACTION_CHAPTER_A2);
    expect(structure?.chapters[0]?.position).toBe(0);
    expect(structure?.activeChapterId).toBeNull();
    expect(
      queryClient.getQueryData(queryKeys.chapter(ACTION_CHAPTER_A1)),
    ).toBeUndefined();
    const list = queryClient.getQueryData<{
      items: { id: string; title: string | null; preview: string }[];
    }>(dictationTextsListQueryKey(""));
    expect(list?.items[0]?.title).toBe("Первая глава");
    expect(list?.items[0]?.preview).toContain("Текст первой главы.");
    expect(
      queryClient.getQueryData<{ activeChapter: { id: string } | null }>(
        queryKeys.session,
      )?.activeChapter,
    ).toBeNull();
    expect(
      server.chaptersByBook.get(ACTION_BOOK_A)?.some(
        (chapter) => chapter.id === ACTION_CHAPTER_A1,
      ),
    ).toBe(false);

    await user.click(actionButton);
    await waitFor(() => {
      expect(toastInfo().text).toBe(ACTION_SHEET_TO_SHEET_UNDO_DONE_TOAST);
    });
    const undoCall = server.callsToPath(
      `/api/operations/${operationId}/undo`,
      "POST",
    );
    expect(undoCall).toHaveLength(1);
    expect(undoCall[0]?.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    const restored = queryClient.getQueryData<{
      activeChapterId: string | null;
      chapters: { id: string; position: number }[];
    }>(queryKeys.structure(ACTION_BOOK_A));
    expect(restored?.chapters.map((chapter) => chapter.id)).toEqual([
      ACTION_CHAPTER_A1,
      ACTION_CHAPTER_A2,
    ]);
    expect(restored?.activeChapterId).toBe(ACTION_CHAPTER_A1);
    expect(
      queryClient.getQueryData<{ activeChapter: { id: string } | null }>(
        queryKeys.session,
      )?.activeChapter?.id,
    ).toBe(ACTION_CHAPTER_A1);
    const chapterCache = queryClient.getQueryData<{
      chapter: { id: string; text: string };
    }>(queryKeys.chapter(ACTION_CHAPTER_A1));
    expect(chapterCache?.chapter.text).toBe("Текст первой главы.");
    const listAfterUndo = queryClient.getQueryData<{
      items: { id: string }[];
    }>(dictationTextsListQueryKey(""));
    expect(
      listAfterUndo?.items.some((item) => item.id === list?.items[0]?.id),
    ).toBe(false);
  });

  it("409 и сетевая ошибка показывают русский текст, сохраняют главу и повторяют с тем же ключом", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const failures: Array<() => Response> = [
      () => apiError(409, "chapter_empty", CHAPTER_TO_SHEET_EMPTY_MESSAGE),
      () => {
        throw new TypeError("Failed to fetch");
      },
    ];
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`
      ) {
        const next = failures.shift();
        if (next) {
          return next();
        }
      }
      return undefined;
    };
    renderMoveSheet({ server });
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    const button = within(dialog).getByRole("button", {
      name: ACTION_SHEET_TO_SHEET_LABEL,
    });
    await user.click(button);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      CHAPTER_TO_SHEET_EMPTY_MESSAGE,
    );
    expect(screen.getByRole("dialog", { name: MOVE_BOOK_SHEET_TITLE })).toBeInTheDocument();
    expect(button).toBeEnabled();
    expect(
      server.chaptersByBook
        .get(ACTION_BOOK_A)
        ?.find((chapter) => chapter.id === ACTION_CHAPTER_A1)?.text,
    ).toBe("Текст первой главы.");
    expect(
      await within(dialog).findByRole("button", { name: /Вторая книга/u }),
    ).toBeInTheDocument();

    await user.click(
      within(dialog).getByRole("button", { name: MOVE_BOOK_RETRY_LABEL }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Нет соединения с сервером. Проверьте сеть.",
    );
    expect(
      within(dialog).getByRole("button", { name: /Пустая книга/u }),
    ).toBeInTheDocument();
    expect(
      server.chaptersByBook
        .get(ACTION_BOOK_A)
        ?.find((chapter) => chapter.id === ACTION_CHAPTER_A1)?.text,
    ).toBe("Текст первой главы.");

    await user.click(
      within(dialog).getByRole("button", { name: MOVE_BOOK_RETRY_LABEL }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`,
      "POST",
    );
    expect(calls).toHaveLength(3);
    const keys = calls.map((call) => call.headers.get(IDEMPOTENCY_HEADER));
    for (const key of keys) {
      expect(key).toMatch(UUID_PATTERN);
    }
    expect(new Set(keys).size).toBe(1);
    expect(toastInfo().text).toBe(ACTION_SHEET_TO_SHEET_TOAST);
  });

  it("конфликт при отмене возврата показывает понятную ошибку и не теряет данные", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { queryClient } = renderMoveSheet({ server });
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    await user.click(
      within(dialog).getByRole("button", {
        name: ACTION_SHEET_TO_SHEET_LABEL,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const operationId = server.lastOperationId ?? "";
    const operation = server.operations.get(operationId);
    expect(operation).toBeDefined();
    if (operation) {
      operation.conflict = true;
    }
    await user.click(
      await screen.findByRole("button", {
        name: ACTION_SHEET_TO_SHEET_UNDO_LABEL,
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      UNDO_OPERATION_CONFLICT_MESSAGE,
    );
    const structure = queryClient.getQueryData<{
      chapters: { id: string }[];
    }>(queryKeys.structure(ACTION_BOOK_A));
    expect(
      structure?.chapters.some((chapter) => chapter.id === ACTION_CHAPTER_A1),
    ).toBe(false);
    expect(
      queryClient.getQueryData<{ items: { title: string | null }[] }>(
        dictationTextsListQueryKey(""),
      )?.items[0]?.title,
    ).toBe("Первая глава");
  });

  it("блокирует кнопку на время отправки и не шлёт повторный запрос", async () => {
    const server = makeServer();
    const gate = deferred<void>();
    server.before = async (call) => {
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`
      ) {
        await gate.promise;
      }
    };
    renderMoveSheet({ server });
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    const button = within(dialog).getByRole("button", {
      name: ACTION_SHEET_TO_SHEET_LABEL,
    });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(
      dialog.querySelector(".desk-move-book"),
    ).toHaveAttribute("aria-busy", "true");
    fireEvent.click(button);
    expect(
      server.callsToPath(
        `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`,
        "POST",
      ),
    ).toHaveLength(1);
    await act(async () => {
      gate.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      server.callsToPath(
        `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`,
        "POST",
      ),
    ).toHaveLength(1);
  });

  it("офлайн кладёт chapterToSheet в очередь, закрывает шторку и показывает «Сохранено локально»", async () => {
    const server = makeServer();
    const storage = new InMemoryOutboxStorage();
    render(<OfflineMoveHarness server={server} storage={storage} />);
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    const button = within(dialog).getByRole("button", {
      name: ACTION_SHEET_TO_SHEET_LABEL,
    });
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    fireEvent.click(button);
    expect(await screen.findByText(DESK_LOCAL_SAVED_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: MOVE_BOOK_SHEET_TITLE }),
      ).toBeNull();
    });
    const records = await storage.list(OWNER_A);
    expect(records).toHaveLength(1);
    const record = records[0]!;
    expect(record.kind).toBe("chapterToSheet");
    expect(record.ownerScope).toBe(OWNER_A);
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.payload).toEqual({
      chapterId: ACTION_CHAPTER_A1,
      removeChapter: true,
    });
    expect(
      server.callsToPath(
        `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`,
        "POST",
      ),
    ).toHaveLength(0);
  });
});

describe("MoveBookSheet: фокус, клавиатура, стили и гигиена", () => {
  it("Escape/фон/«✕» закрывают шторку и возвращают фокус на триггер", async () => {
    const server = makeServer();
    const { trigger } = renderMoveSheet({ server });
    let dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    await within(dialog).findByRole("button", { name: /Вторая книга/u });
    expect(document.body.style.overflow).toBe("hidden");
    const close = within(dialog).getByRole("button", { name: "Закрыть" });
    const toSheet = within(dialog).getByRole("button", {
      name: ACTION_SHEET_TO_SHEET_LABEL,
    });
    expect(close).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(toSheet).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    dialog = await screen.findByRole("dialog", { name: MOVE_BOOK_SHEET_TITLE });
    await within(dialog).findByRole("button", { name: /Вторая книга/u });
    fireEvent.click(
      document.querySelector(".desk-overlay__backdrop") as Element,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    dialog = await screen.findByRole("dialog", { name: MOVE_BOOK_SHEET_TITLE });
    expect(dialog).not.toHaveClass("sheet__panel");
    expect(document.querySelector(".sheet__panel")).toBeNull();
    expect(document.querySelector(".theme-menu")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("CSS: строки и кнопка повтора ≥44 px, длинные названия переносятся, только токены", () => {
    for (const selector of [
      ".desk-move-book__row",
      ".desk-move-book__retry",
      ".desk-move-book__to-sheet",
    ]) {
      const body = cssRule(selector);
      expect(body, selector).toMatch(/min-height:\s*var\(--tap-min\)/u);
      expect(body, `${selector}: hex`).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
      expect(body, `${selector}: duration`).not.toMatch(/\b\d+(?:\.\d+)?m?s\b/u);
    }
    expect(cssRule(".desk-move-book__row")).toMatch(/width:\s*100%/u);
    expect(cssRule(".desk-move-book__title")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".desk-move-book__meta")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".desk-move-book__empty")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".desk-move-book__row:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
  });

  it("не использует innerHTML и не выводит initData/ownerId в DOM и консоль", async () => {
    const consoleSpies = (["log", "warn", "info", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    for (const file of [
      "MoveBookSheet.tsx",
      "ActionSheet.tsx",
      "DeskBooks.tsx",
      "DeskSheet.tsx",
      "useDeskToast.tsx",
    ]) {
      const source = readFileSync(join(import.meta.dirname, file), "utf8");
      expect(source, file).not.toMatch(
        /innerHTML|dangerouslySetInnerHTML|outerHTML/u,
      );
    }
    const server = makeServer();
    server.books[1]!.title = `Очень длинное название ${"слова ".repeat(60)}`.trim();
    renderMoveSheet({ server });
    const dialog = await screen.findByRole("dialog", {
      name: MOVE_BOOK_SHEET_TITLE,
    });
    await within(dialog).findByRole("button", { name: /Очень длинное название/u });
    expect(within(dialog).getByRole("button", { name: "Закрыть" })).toHaveFocus();
    const html = document.documentElement.outerHTML;
    expect(html).not.toContain(TEST_INIT_DATA);
    expect(html).not.toContain(OWNER_SECRET);
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        expect(call.map(String).join(" ")).not.toMatch(
          new RegExp(`${TEST_INIT_DATA}|${OWNER_SECRET}`, "u"),
        );
      }
    }
  });
});
