/**
 * Контракт шторки «Название и действия» «Стола» (specs/011-sofia-desk,
 * design-system.md §6.9, T-027).
 *
 * Проверяются состав и тексты для книги/главы/листа, «Вернуть в листы» как
 * доступная альтернатива drag, переименование с валидацией/ошибками и
 * сохранением ввода, «Выше»/«Ниже» с краями и тостами, удаление с одним
 * подтверждением и ошибками/404/503, возврат листом с отменой и конфликтом,
 * «Отправить в чат» с выбранной целью, фокус/Escape/фон/клавиатура, длинные
 * названия, зоны ≥44 px и отсутствие innerHTML/утечек.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  useRef,
  useState,
  type ReactNode,
} from "react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHAPTER_TITLE_REQUIRED_MESSAGE,
  CHAPTER_TITLE_SINGLE_LINE_MESSAGE,
  CHAPTER_TITLE_TOO_LONG_MESSAGE,
  BOOK_TITLE_REQUIRED_MESSAGE,
  BOOK_TITLE_TOO_LONG_MESSAGE,
  CHAPTER_TO_SHEET_EMPTY_MESSAGE,
  DICTATION_TITLE_TOO_LONG_MESSAGE,
  UNDO_OPERATION_CONFLICT_MESSAGE,
} from "../../../src/api/contracts.js";
import { ApiClient, IDEMPOTENCY_HEADER } from "../api/client";
import { ApiClientProvider, useBooksApi, useSessionApi } from "../api/context";
import { createAppQueryClient, queryKeys } from "../api/query";
import {
  dictationTextQueryKey,
  dictationTextsListQueryKey,
} from "../api/dictation-texts";
import { ToastHost, TOAST_ACTION_DURATION_MS, type ToastMessage } from "../components/ToastHost";
import { DESK_PATH } from "./paths";
import { DeskScreen } from "./DeskScreen";
import { TelegramProvider } from "../telegram/context";
import {
  apiError,
  deferred,
  fakeTelegramWithBack,
  TEST_INIT_DATA,
} from "../test/fakes";
import {
  ACTION_BOOK_A,
  ACTION_CHAPTER_A1,
  ACTION_CHAPTER_A2,
  ACTION_SHEET_1,
  DeskActionFakeServer,
  actionFakeBooks,
} from "../test/desk-actions-fakes";
import { DeskOverlayStack, useDeskOverlays } from "./DeskOverlayStack";
import {
  ACTION_SHEET_CANCEL_LABEL,
  ACTION_SHEET_DELETE_LABEL,
  ACTION_SHEET_MOVE_BOOK_LABEL,
  ACTION_SHEET_MOVE_DOWN_EDGE_TOAST,
  ACTION_SHEET_MOVE_DOWN_LABEL,
  ACTION_SHEET_MOVE_DOWN_TOAST,
  ACTION_SHEET_MOVE_UP_EDGE_TOAST,
  ACTION_SHEET_MOVE_UP_LABEL,
  ACTION_SHEET_MOVE_UP_TOAST,
  ACTION_SHEET_PLACEHOLDER,
  ACTION_SHEET_SAVE_LABEL,
  ACTION_SHEET_SAVED_TOAST,
  ACTION_SHEET_SHARE_LABEL,
  ACTION_SHEET_TITLE,
  ACTION_SHEET_TO_SHEET_LABEL,
  ACTION_SHEET_TO_SHEET_TOAST,
  ACTION_SHEET_TO_SHEET_UNDO_DONE_TOAST,
  ACTION_SHEET_TO_SHEET_UNDO_LABEL,
  ActionSheet,
  actionDeleteConfirmMessage,
  type DeskActionTarget,
} from "./ActionSheet";
import { DESK_SHEET_FALLBACK_TITLE } from "./SheetsRibbon";
import { LampProvider } from "../theme/context";

const CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

function cssRule(selector: string): string {
  for (const match of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const selectors = (match[1] ?? "").split(",").map((part) => part.trim());
    if (selectors.includes(selector)) {
      return match[2] ?? "";
    }
  }
  throw new Error(`Нет правила ${selector}`);
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const UNAVAILABLE = "Сервис временно недоступен.";
const NOT_FOUND_MESSAGE = "Не найдено.";
const OWNER_SECRET = "owner-secret-123";

function makeServer(): DeskActionFakeServer {
  const { books, chaptersByBook } = actionFakeBooks();
  const server = new DeskActionFakeServer({ books, chaptersByBook });
  server.books.forEach((book) => {
    Object.assign(book, { ownerId: OWNER_SECRET });
  });
  return server;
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

function seedQueryClient(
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
  queryClient.setQueryData(dictationTextsListQueryKey(""), {
    items: server.items.map((item) => ({ ...item })),
  });
  for (const [id, detail] of server.details) {
    queryClient.setQueryData(dictationTextQueryKey(id), { text: detail });
  }
}

function DataObservers(): ReactNode {
  const booksApi = useBooksApi();
  const sessionApi = useSessionApi();
  useQuery({
    queryKey: queryKeys.books,
    queryFn: ({ signal }) => booksApi.list({ signal }),
  });
  useQuery({
    queryKey: queryKeys.session,
    queryFn: ({ signal }) => sessionApi.info({ signal }),
  });
  return null;
}

function StackStatus(): ReactNode {
  const overlays = useDeskOverlays();
  return (
    <output data-testid="stack-state">
      {overlays.stack.map((entry) => `${entry.id}|${entry.title}`).join(",")}
    </output>
  );
}

interface HarnessProps {
  readonly server: DeskActionFakeServer;
  readonly target: DeskActionTarget;
  readonly queryClient?: ReturnType<typeof createAppQueryClient>;
  readonly seed?: boolean;
}

function ActionHarness({
  server,
  target,
  queryClient: providedClient,
  seed = true,
}: HarnessProps): ReactNode {
  const [queryClient] = useState(() => {
    const client = providedClient ?? createAppQueryClient();
    if (seed) {
      seedQueryClient(server, client);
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
    setToast({ id: `toast-${String(seqRef.current)}`, ...next });
  };
  const close = (): void => {
    setOpen(false);
  };
  return (
    <LampProvider>
      <TelegramProvider context={telegram}>
        <ApiClientProvider client={client}>
          <QueryClientProvider client={queryClient}>
            <DeskOverlayStack
              renderOverlay={(entry) => (
                <div
                  data-testid="overlay-body"
                  data-overlay-id={entry.id}
                />
              )}
            >
              <main>
                <DataObservers />
                <button
                  ref={triggerRef}
                  type="button"
                  onClick={() => {
                    setOpen(true);
                  }}
                >
                  Открыть действия
                </button>
                <button type="button">Фон</button>
                {open ? (
                  <ActionSheet
                    open
                    target={target}
                    onClose={close}
                    returnFocusRef={triggerRef}
                    onToast={pushToast}
                  />
                ) : null}
                <StackStatus />
                <ToastHost
                  toast={toast}
                  onDismiss={(id) => {
                    setToast((current) => (current?.id === id ? null : current));
                  }}
                />
                <output data-testid="toast-info">
                  {toast?.text ?? ""}|{toast?.actionLabel ?? ""}|
                  {toast?.durationMs ?? ""}
                </output>
              </main>
            </DeskOverlayStack>
          </QueryClientProvider>
        </ApiClientProvider>
      </TelegramProvider>
    </LampProvider>
  );
}

function renderActionSheet(
  server: DeskActionFakeServer,
  target: DeskActionTarget,
  options: { readonly seed?: boolean } = {},
) {
  const seed = options.seed ?? true;
  const queryClient = createAppQueryClient();
  if (seed) {
    seedQueryClient(server, queryClient);
  }
  const view = render(
    <ActionHarness
      server={server}
      target={target}
      queryClient={queryClient}
      seed={seed}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Открыть действия" });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: ACTION_SHEET_TITLE });
  return { ...view, dialog, queryClient, trigger, server };
}

const BOOK_TARGET: DeskActionTarget = {
  kind: "book",
  bookId: ACTION_BOOK_A,
  title: "Тихая книга",
};
const CHAPTER_TARGET: DeskActionTarget = {
  kind: "chapter",
  bookId: ACTION_BOOK_A,
  chapterId: ACTION_CHAPTER_A1,
  title: "Первая глава",
};
const SECOND_CHAPTER_TARGET: DeskActionTarget = {
  kind: "chapter",
  bookId: ACTION_BOOK_A,
  chapterId: ACTION_CHAPTER_A2,
  title: "Вторая глава",
};
const SHEET_TARGET: DeskActionTarget = {
  kind: "sheet",
  textId: ACTION_SHEET_1,
  title: "Поезд",
};

function addSheet(
  server: DeskActionFakeServer,
  overrides: { readonly title?: string | null; readonly id?: string } = {},
) {
  return server.addSheet({
    id: overrides.id ?? ACTION_SHEET_1,
    title: overrides.title === undefined ? "Поезд" : overrides.title,
    rawText: "Текст листа про поезд.",
    state: "draft",
    formatStatus: "ready",
  });
}

function toastInfo(): {
  text: string;
  actionLabel: string;
  durationMs: string;
} {
  const parts = (screen.getByTestId("toast-info").textContent ?? "").split("|");
  return {
    text: parts[0] ?? "",
    actionLabel: parts[1] ?? "",
    durationMs: parts[2] ?? "",
  };
}

function callBody(call: { readonly body: string | null }): unknown {
  return call.body === null ? null : (JSON.parse(call.body) as unknown);
}

function alertDialog(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("alert");
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", DESK_PATH);
});

describe("ActionSheet: состав и тексты", () => {
  it("для книги: поле названия, «Сохранить»/«Отправить в чат», «Удалить» danger-ghost, без ряда перемещения", () => {
    const server = makeServer();
    const { dialog } = renderActionSheet(server, BOOK_TARGET);
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const heading = document.getElementById(
      dialog.getAttribute("aria-labelledby") ?? "",
    );
    expect(heading).toHaveTextContent(ACTION_SHEET_TITLE);
    const input = within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER);
    expect(input).toHaveValue("Тихая книга");
    expect(input).toHaveAttribute("placeholder", ACTION_SHEET_PLACEHOLDER);
    expect(input).toHaveFocus();
    expect(
      within(dialog).getByRole("button", { name: ACTION_SHEET_SAVE_LABEL }),
    ).toHaveClass("desk-button");
    expect(
      within(dialog).getByRole("button", { name: ACTION_SHEET_SHARE_LABEL }),
    ).toHaveClass("desk-button", "desk-button--ghost");
    const remove = within(dialog).getByRole("button", {
      name: ACTION_SHEET_DELETE_LABEL,
    });
    expect(remove).toHaveClass(
      "desk-button",
      "desk-button--ghost",
      "desk-button--danger-ghost",
    );
    for (const forbidden of [
      ACTION_SHEET_MOVE_UP_LABEL,
      ACTION_SHEET_MOVE_DOWN_LABEL,
      ACTION_SHEET_MOVE_BOOK_LABEL,
      ACTION_SHEET_TO_SHEET_LABEL,
    ]) {
      expect(
        within(dialog).queryByRole("button", { name: forbidden }),
      ).toBeNull();
    }
    expect(within(dialog).getAllByRole("button")).toHaveLength(4);
  });

  it("для главы: ряд «Выше»/«Ниже»/«В книгу…» и доступная без drag кнопка «Вернуть в листы»", () => {
    const server = makeServer();
    const { dialog } = renderActionSheet(server, CHAPTER_TARGET);
    expect(within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER)).toHaveValue(
      "Первая глава",
    );
    for (const label of [
      ACTION_SHEET_MOVE_UP_LABEL,
      ACTION_SHEET_MOVE_DOWN_LABEL,
      ACTION_SHEET_MOVE_BOOK_LABEL,
      ACTION_SHEET_TO_SHEET_LABEL,
    ]) {
      const button = within(dialog).getByRole("button", { name: label });
      expect(button).toBeEnabled();
      expect(button).toHaveClass("desk-button", "desk-button--ghost");
    }
    const moveRow = dialog.querySelector(".desk-action-sheet__move-row");
    expect(moveRow).not.toBeNull();
    expect(
      within(moveRow as HTMLElement).getByRole("button", {
        name: ACTION_SHEET_MOVE_UP_LABEL,
      }),
    ).toBeInTheDocument();
    expect(
      within(moveRow as HTMLElement).getByRole("button", {
        name: ACTION_SHEET_MOVE_BOOK_LABEL,
      }),
    ).toBeInTheDocument();
    expect(
      within(dialog)
        .getByRole("button", { name: ACTION_SHEET_TO_SHEET_LABEL })
        .closest(".desk-action-sheet__move-row"),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    ).toHaveClass("desk-button--danger-ghost");
  });

  it("для листа без названия: поле пустое с placeholder, «Сохранить» без правки шлёт title: null, нет ряда перемещения, подтверждение с «Удалить лист «…»?»", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    addSheet(server, { title: null });
    const { dialog, unmount } = renderActionSheet(server, {
      kind: "sheet",
      textId: ACTION_SHEET_1,
      title: null,
    });
    const input = within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER);
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("placeholder", ACTION_SHEET_PLACEHOLDER);
    for (const forbidden of [
      ACTION_SHEET_MOVE_UP_LABEL,
      ACTION_SHEET_MOVE_DOWN_LABEL,
      ACTION_SHEET_MOVE_BOOK_LABEL,
      ACTION_SHEET_TO_SHEET_LABEL,
    ]) {
      expect(
        within(dialog).queryByRole("button", { name: forbidden }),
      ).toBeNull();
    }
    await user.click(
      within(dialog).getByRole("button", { name: ACTION_SHEET_SAVE_LABEL }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const calls = server.callsToPath(
      `/api/dictation/texts/${ACTION_SHEET_1}`,
      "PATCH",
    );
    expect(calls).toHaveLength(1);
    expect(callBody(calls[0]!)).toEqual({ title: null });
    expect(toastInfo().text).toBe(ACTION_SHEET_SAVED_TOAST);
    unmount();
    expect(
      actionDeleteConfirmMessage({
        kind: "sheet",
        textId: ACTION_SHEET_1,
        title: null,
      }),
    ).toBe(`Удалить лист «${DESK_SHEET_FALLBACK_TITLE}»?`);
    expect(actionDeleteConfirmMessage(BOOK_TARGET)).toBe(
      "Удалить «Тихая книга»?",
    );
  });

  it("фокус удерживается, Escape/фон/«✕» закрывают и возвращают фокус на триггер", () => {
    const server = makeServer();
    const { trigger, dialog } = renderActionSheet(server, CHAPTER_TARGET);
    const buttons = within(dialog).getAllByRole("button");
    const last = buttons[buttons.length - 1] as HTMLElement;
    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(within(dialog).getAllByRole("button")[0]).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    expect(
      screen.getByRole("dialog", { name: ACTION_SHEET_TITLE }),
    ).toBeInTheDocument();
    fireEvent.click(document.querySelector(".sheet__backdrop") as Element);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    const reopened = screen.getByRole("dialog", { name: ACTION_SHEET_TITLE });
    fireEvent.click(
      within(reopened).getByRole("button", { name: "Закрыть" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });
});

describe("ActionSheet: переименование", () => {
  it("переименовывает книгу через PATCH /api/books/:id, обновляет кэши и показывает «Сохранено»", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { dialog, queryClient } = renderActionSheet(server, BOOK_TARGET);
    const input = within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER);
    await user.clear(input);
    await user.type(input, "Новое имя");
    await user.click(
      within(dialog).getByRole("button", { name: ACTION_SHEET_SAVE_LABEL }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const calls = server.callsToPath(
      `/api/books/${ACTION_BOOK_A}`,
      "PATCH",
    );
    expect(calls).toHaveLength(1);
    expect(callBody(calls[0]!)).toEqual({ title: "Новое имя" });
    expect(calls[0]?.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    expect(toastInfo().text).toBe(ACTION_SHEET_SAVED_TOAST);
    expect(
      queryClient.getQueryData<{ books: { id: string; title: string }[] }>(
        queryKeys.books,
      )?.books.find((book) => book.id === ACTION_BOOK_A)?.title,
    ).toBe("Новое имя");
    expect(
      queryClient.getQueryData<{ book: { title: string } }>(
        queryKeys.structure(ACTION_BOOK_A),
      )?.book.title,
    ).toBe("Новое имя");
    expect(
      queryClient.getQueryData<{ activeBook: { title: string } | null }>(
        queryKeys.session,
      )?.activeBook?.title,
    ).toBe("Новое имя");
  });

  it("сохраняет ввод и показывает русские ошибки валидации книги, повторяет после 503", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { dialog } = renderActionSheet(server, BOOK_TARGET);
    const input = within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER);
    const save = within(dialog).getByRole("button", {
      name: ACTION_SHEET_SAVE_LABEL,
    });

    await user.clear(input);
    await user.click(save);
    await waitFor(() => {
      expect(alertDialog(dialog)).toHaveTextContent(BOOK_TITLE_REQUIRED_MESSAGE);
    });
    expect(input).toHaveValue("");

    fireEvent.change(input, { target: { value: "   " } });
    await user.click(save);
    await waitFor(() => {
      expect(alertDialog(dialog)).toHaveTextContent(BOOK_TITLE_REQUIRED_MESSAGE);
    });
    expect(input).toHaveValue("   ");

    const longTitle = "я".repeat(201);
    fireEvent.change(input, { target: { value: longTitle } });
    await user.click(save);
    await waitFor(() => {
      expect(alertDialog(dialog)).toHaveTextContent(BOOK_TITLE_TOO_LONG_MESSAGE);
    });
    expect(input).toHaveValue(longTitle);

    fireEvent.change(input, { target: { value: "Исправлено" } });
    let mode: "503" | "ok" = "503";
    server.override = (call) => {
      if (
        call.method === "PATCH" &&
        call.path === `/api/books/${ACTION_BOOK_A}` &&
        mode === "503"
      ) {
        mode = "ok";
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      return undefined;
    };
    await user.click(save);
    await waitFor(() => {
      expect(alertDialog(dialog)).toHaveTextContent(UNAVAILABLE);
    });
    expect(input).toHaveValue("Исправлено");
    await user.click(save);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      server.callsToPath(`/api/books/${ACTION_BOOK_A}`, "PATCH"),
    ).toHaveLength(5);
  });

  it("переименовывает главу: валидация одной строки/длины, обновление структуры и сессии", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { dialog, queryClient } = renderActionSheet(server, CHAPTER_TARGET);
    const input = within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER);
    const save = within(dialog).getByRole("button", {
      name: ACTION_SHEET_SAVE_LABEL,
    });

    await user.clear(input);
    await user.click(save);
    await waitFor(() => {
      expect(alertDialog(dialog)).toHaveTextContent(CHAPTER_TITLE_REQUIRED_MESSAGE);
    });
    let singleLineOnce = true;
    server.override = (call) => {
      if (
        call.method === "PATCH" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}` &&
        singleLineOnce
      ) {
        singleLineOnce = false;
        return apiError(
          400,
          "validation_error",
          CHAPTER_TITLE_SINGLE_LINE_MESSAGE,
        );
      }
      return undefined;
    };
    fireEvent.change(input, { target: { value: "Две строки" } });
    await user.click(save);
    await waitFor(() => {
      expect(alertDialog(dialog)).toHaveTextContent(
        CHAPTER_TITLE_SINGLE_LINE_MESSAGE,
      );
    });
    expect(input).toHaveValue("Две строки");
    const longTitle = "я".repeat(201);
    fireEvent.change(input, { target: { value: longTitle } });
    await user.click(save);
    await waitFor(() => {
      expect(alertDialog(dialog)).toHaveTextContent(CHAPTER_TITLE_TOO_LONG_MESSAGE);
    });
    expect(input).toHaveValue(longTitle);

    fireEvent.change(input, { target: { value: "Новая глава" } });
    await user.click(save);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}`,
      "PATCH",
    );
    expect(calls).toHaveLength(4);
    expect(callBody(calls[3]!)).toEqual({ title: "Новая глава" });
    expect(toastInfo().text).toBe(ACTION_SHEET_SAVED_TOAST);
    const structure = queryClient.getQueryData<{
      chapters: { id: string; title: string }[];
    }>(queryKeys.structure(ACTION_BOOK_A));
    expect(
      structure?.chapters.find((chapter) => chapter.id === ACTION_CHAPTER_A1)
        ?.title,
    ).toBe("Новая глава");
    expect(
      queryClient.getQueryData<{ activeChapter: { title: string } | null }>(
        queryKeys.session,
      )?.activeChapter?.title,
    ).toBe("Новая глава");
  });

  it("переименовывает лист, обновляет список/детали и сохраняет ввод при 400 title_too_long", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    addSheet(server);
    const { dialog, queryClient } = renderActionSheet(server, SHEET_TARGET);
    const input = within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER);
    expect(input).toHaveValue("Поезд");
    const save = within(dialog).getByRole("button", {
      name: ACTION_SHEET_SAVE_LABEL,
    });
    const longTitle = "я".repeat(201);
    fireEvent.change(input, { target: { value: longTitle } });
    await user.click(save);
    await waitFor(() => {
      expect(alertDialog(dialog)).toHaveTextContent(
        DICTATION_TITLE_TOO_LONG_MESSAGE,
      );
    });
    expect(input).toHaveValue(longTitle);

    fireEvent.change(input, { target: { value: "Новый заголовок" } });
    await user.click(save);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const calls = server.callsToPath(
      `/api/dictation/texts/${ACTION_SHEET_1}`,
      "PATCH",
    );
    expect(calls).toHaveLength(2);
    expect(callBody(calls[1]!)).toEqual({ title: "Новый заголовок" });
    expect(
      queryClient.getQueryData<{ items: { id: string; title: string | null }[] }>(
        dictationTextsListQueryKey(""),
      )?.items.find((item) => item.id === ACTION_SHEET_1)?.title,
    ).toBe("Новый заголовок");
    expect(
      queryClient.getQueryData<{ text: { title: string | null } }>(
        dictationTextQueryKey(ACTION_SHEET_1),
      )?.text.title,
    ).toBe("Новый заголовок");
  });
});

describe("ActionSheet: «Выше»/«Ниже», края и ошибки", () => {
  it("на краю показывает тосты «Выше некуда»/«Ниже некуда» без запроса move и не закрывает шторку", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const first = renderActionSheet(server, CHAPTER_TARGET);
    await user.click(
      within(first.dialog).getByRole("button", {
        name: ACTION_SHEET_MOVE_UP_LABEL,
      }),
    );
    expect(toastInfo().text).toBe(ACTION_SHEET_MOVE_UP_EDGE_TOAST);
    expect(server.moveMethodCalls(ACTION_CHAPTER_A1)).toHaveLength(0);
    expect(
      screen.getByRole("dialog", { name: ACTION_SHEET_TITLE }),
    ).toBeInTheDocument();
    first.unmount();

    // Вторая глава — последняя в книге: «Ниже некуда».
    const second = renderActionSheet(server, SECOND_CHAPTER_TARGET);
    await user.click(
      within(second.dialog).getByRole("button", {
        name: ACTION_SHEET_MOVE_DOWN_LABEL,
      }),
    );
    expect(toastInfo().text).toBe(ACTION_SHEET_MOVE_DOWN_EDGE_TOAST);
    expect(server.moveMethodCalls(ACTION_CHAPTER_A2)).toHaveLength(0);
    expect(
      screen.getByRole("dialog", { name: ACTION_SHEET_TITLE }),
    ).toBeInTheDocument();
  });

  it("«Ниже»/«Выше» вызывают существующий move, обновляют структуру, закрывают шторку и показывают тост", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const first = renderActionSheet(server, CHAPTER_TARGET);
    await user.click(
      within(first.dialog).getByRole("button", {
        name: ACTION_SHEET_MOVE_DOWN_LABEL,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const downCalls = server.moveMethodCalls(ACTION_CHAPTER_A1);
    expect(downCalls).toHaveLength(1);
    expect(callBody(downCalls[0]!)).toEqual({ direction: "down" });
    expect(toastInfo().text).toBe(ACTION_SHEET_MOVE_DOWN_TOAST);
    let structure = first.queryClient.getQueryData<{
      chapters: { id: string; position: number }[];
    }>(queryKeys.structure(ACTION_BOOK_A));
    expect(
      structure?.chapters.find((chapter) => chapter.id === ACTION_CHAPTER_A1)
        ?.position,
    ).toBe(1);
    first.unmount();

    // Теперь первая глава стала второй: «Выше» поднимает её обратно.
    const second = renderActionSheet(server, CHAPTER_TARGET);
    await user.click(
      within(second.dialog).getByRole("button", {
        name: ACTION_SHEET_MOVE_UP_LABEL,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const upCalls = server.moveMethodCalls(ACTION_CHAPTER_A1);
    expect(upCalls).toHaveLength(2);
    expect(callBody(upCalls[1]!)).toEqual({ direction: "up" });
    expect(toastInfo().text).toBe(ACTION_SHEET_MOVE_UP_TOAST);
    structure = second.queryClient.getQueryData<{
      chapters: { id: string; position: number }[];
    }>(queryKeys.structure(ACTION_BOOK_A));
    expect(
      structure?.chapters.find((chapter) => chapter.id === ACTION_CHAPTER_A1)
        ?.position,
    ).toBe(0);
  });

  it("ошибка move (503) сохраняет ввод и шторку, показывает русский текст и даёт повторить", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { dialog, queryClient } = renderActionSheet(server, CHAPTER_TARGET);
    const before = queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A));
    let fail = true;
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/move` &&
        fail
      ) {
        fail = false;
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      return undefined;
    };
    await user.click(
      within(dialog).getByRole("button", { name: ACTION_SHEET_MOVE_DOWN_LABEL }),
    );
    await waitFor(() => {
      expect(alertDialog(dialog)).toHaveTextContent(UNAVAILABLE);
    });
    expect(
      within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER),
    ).toHaveValue("Первая глава");
    expect(queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A))).toEqual(
      before,
    );
    await user.click(
      within(dialog).getByRole("button", { name: ACTION_SHEET_MOVE_DOWN_LABEL }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(toastInfo().text).toBe(ACTION_SHEET_MOVE_DOWN_TOAST);
  });

  it("фолбэк без кэша структуры: guard держится до конца сетевого move и не шлёт второй запрос", async () => {
    const server = makeServer();
    const structureGate = deferred<void>();
    const moveGate = deferred<void>();
    server.before = async (call) => {
      if (
        call.method === "GET" &&
        call.path === `/api/books/${ACTION_BOOK_A}/chapters`
      ) {
        await structureGate.promise;
      }
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/move`
      ) {
        await moveGate.promise;
      }
    };
    const { dialog } = renderActionSheet(server, CHAPTER_TARGET, {
      seed: false,
    });
    const down = within(dialog).getByRole("button", {
      name: ACTION_SHEET_MOVE_DOWN_LABEL,
    });
    fireEvent.click(down);
    expect(down).toBeDisabled();

    await act(async () => {
      structureGate.resolve();
    });
    await waitFor(() => {
      expect(server.moveMethodCalls(ACTION_CHAPTER_A1)).toHaveLength(1);
    });

    // Пока сетевой move в полёте, кнопки заблокированы и повторный клик
    // не отправляет параллельный запрос.
    expect(down).toBeDisabled();
    expect(
      within(dialog).getByRole("button", {
        name: ACTION_SHEET_MOVE_UP_LABEL,
      }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", {
        name: ACTION_SHEET_DELETE_LABEL,
      }),
    ).toBeDisabled();
    fireEvent.click(down);
    expect(server.moveMethodCalls(ACTION_CHAPTER_A1)).toHaveLength(1);

    await act(async () => {
      moveGate.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const moves = server.moveMethodCalls(ACTION_CHAPTER_A1);
    expect(moves).toHaveLength(1);
    expect(callBody(moves[0]!)).toEqual({ direction: "down" });
    expect(toastInfo().text).toBe(ACTION_SHEET_MOVE_DOWN_TOAST);
  });
});

describe("ActionSheet: «Отправить в чат»", () => {
  it("открывает шторку экспорта с выбранной целью книги, главы и листа", () => {
    const bookServer = makeServer();
    const first = renderActionSheet(bookServer, BOOK_TARGET);
    fireEvent.click(
      within(first.dialog).getByRole("button", {
        name: ACTION_SHEET_SHARE_LABEL,
      }),
    );
    const exportDialog = screen.getByRole("dialog", { name: "Отправить в чат" });
    expect(exportDialog).toBeInTheDocument();
    expect(exportDialog.contains(document.activeElement)).toBe(true);
    expect(screen.getByTestId("overlay-body")).toHaveAttribute(
      "data-overlay-id",
      `export:book:${ACTION_BOOK_A}`,
    );
    first.unmount();

    const chapterServer = makeServer();
    const second = renderActionSheet(chapterServer, CHAPTER_TARGET);
    fireEvent.click(
      within(second.dialog).getByRole("button", {
        name: ACTION_SHEET_SHARE_LABEL,
      }),
    );
    expect(screen.getByTestId("overlay-body")).toHaveAttribute(
      "data-overlay-id",
      `export:book:${ACTION_BOOK_A}:chapter:${ACTION_CHAPTER_A1}`,
    );
    second.unmount();

    const sheetServer = makeServer();
    addSheet(sheetServer);
    const third = renderActionSheet(sheetServer, SHEET_TARGET);
    fireEvent.click(
      within(third.dialog).getByRole("button", {
        name: ACTION_SHEET_SHARE_LABEL,
      }),
    );
    expect(screen.getByTestId("overlay-body")).toHaveAttribute(
      "data-overlay-id",
      `export:sheet:${ACTION_SHEET_1}`,
    );
    third.unmount();
  });
});

describe("ActionSheet: удаление с подтверждением", () => {
  it("удаляет книгу только после подтверждения «Удалить «…»?», отмена закрывает без запроса", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { dialog, queryClient, trigger } = renderActionSheet(server, BOOK_TARGET);
    await user.click(
      within(dialog).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    let confirm = screen.getByRole("group", {
      name: "Удалить «Тихая книга»?",
    });
    expect(within(confirm).getByText("Удалить «Тихая книга»?")).toBeInTheDocument();
    expect(
      within(confirm).getByRole("button", { name: ACTION_SHEET_CANCEL_LABEL }),
    ).toBeEnabled();
    expect(
      within(confirm).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    ).toHaveClass("desk-button", "desk-button--danger");
    expect(confirm).toHaveClass("confirm-bar", "confirm-bar--danger");
    await user.click(
      within(confirm).getByRole("button", { name: ACTION_SHEET_CANCEL_LABEL }),
    );
    expect(
      screen.queryByRole("group", { name: "Удалить «Тихая книга»?" }),
    ).toBeNull();
    expect(
      server.callsToPath(`/api/books/${ACTION_BOOK_A}`, "DELETE"),
    ).toHaveLength(0);
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    const reopened = screen.getByRole("dialog", { name: ACTION_SHEET_TITLE });
    fireEvent.click(
      within(reopened).getByRole("button", {
        name: ACTION_SHEET_DELETE_LABEL,
      }),
    );
    confirm = screen.getByRole("group", { name: "Удалить «Тихая книга»?" });
    await user.click(
      within(confirm).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("group", { name: "Удалить «Тихая книга»?" }),
      ).toBeNull();
    });
    expect(
      server.callsToPath(`/api/books/${ACTION_BOOK_A}`, "DELETE"),
    ).toHaveLength(1);
    expect(toastInfo().text).toBe("Удалено");
    await waitFor(() => {
      const books = queryClient.getQueryData<{
        books: { id: string }[];
        activeBookId: string | null;
      }>(queryKeys.books);
      expect(books?.books.some((book) => book.id === ACTION_BOOK_A)).toBe(false);
      expect(books?.activeBookId).toBeNull();
    });
  });

  it("503 при удалении сохраняет подтверждение и даёт повтор с тем же результатом", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { dialog } = renderActionSheet(server, BOOK_TARGET);
    await user.click(
      within(dialog).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    );
    const confirm = screen.getByRole("group", {
      name: "Удалить «Тихая книга»?",
    });
    let fail = true;
    const gate = deferred<void>();
    server.override = async (call) => {
      if (
        call.method === "DELETE" &&
        call.path === `/api/books/${ACTION_BOOK_A}` &&
        fail
      ) {
        fail = false;
        await gate.promise;
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      return undefined;
    };
    const remove = within(confirm).getByRole("button", {
      name: ACTION_SHEET_DELETE_LABEL,
    });
    await user.click(remove);
    await user.click(remove);
    expect(remove).toBeDisabled();
    gate.resolve();
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(UNAVAILABLE);
    });
    expect(
      server.callsToPath(`/api/books/${ACTION_BOOK_A}`, "DELETE"),
    ).toHaveLength(1);
    expect(
      screen.getByRole("group", { name: "Удалить «Тихая книга»?" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(
        within(
          screen.getByRole("group", { name: "Удалить «Тихая книга»?" }),
        ).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
      ).toBeEnabled();
    });
    await user.click(
      within(
        screen.getByRole("group", { name: "Удалить «Тихая книга»?" }),
      ).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("group", { name: "Удалить «Тихая книга»?" }),
      ).toBeNull();
    });
    expect(
      server.callsToPath(`/api/books/${ACTION_BOOK_A}`, "DELETE"),
    ).toHaveLength(2);
  });

  it("404 при удалении главы показывает «Не найдено.» и обновляет кэши", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { dialog, queryClient } = renderActionSheet(server, CHAPTER_TARGET);
    await user.click(
      within(dialog).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    );
    const confirm = screen.getByRole("group", {
      name: "Удалить «Первая глава»?",
    });
    server.override = (call) => {
      if (
        call.method === "DELETE" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}`
      ) {
        const chapters = server.chaptersByBook.get(ACTION_BOOK_A) ?? [];
        server.chaptersByBook.set(
          ACTION_BOOK_A,
          chapters.filter((chapter) => chapter.id !== ACTION_CHAPTER_A1),
        );
        return apiError(404, "not_found", NOT_FOUND_MESSAGE);
      }
      return undefined;
    };
    await user.click(
      within(confirm).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    );
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(NOT_FOUND_MESSAGE);
    });
    expect(
      screen.queryByRole("group", { name: "Удалить «Первая глава»?" }),
    ).toBeNull();
    expect(queryClient.getQueryData(queryKeys.chapter(ACTION_CHAPTER_A1))).toBeUndefined();
  });

  it("удаляет лист с подтверждением «Удалить лист «…»?» и убирает его из кэшей", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    addSheet(server);
    const { dialog, queryClient } = renderActionSheet(server, SHEET_TARGET);
    await user.click(
      within(dialog).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    );
    const confirm = screen.getByRole("group", {
      name: "Удалить лист «Поезд»?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("group", { name: "Удалить лист «Поезд»?" }),
      ).toBeNull();
    });
    expect(
      server.callsToPath(`/api/dictation/texts/${ACTION_SHEET_1}`, "DELETE"),
    ).toHaveLength(1);
    expect(toastInfo().text).toBe("Удалено");
    expect(
      queryClient.getQueryData<{ items: { id: string }[] }>(
        dictationTextsListQueryKey(""),
      )?.items.some((item) => item.id === ACTION_SHEET_1),
    ).toBe(false);
    expect(
      queryClient.getQueryData(dictationTextQueryKey(ACTION_SHEET_1)),
    ).toBeUndefined();
  });
});

describe("ActionSheet: «Вернуть в листы» и отмена", () => {
  it("вызывает to-sheet с removeChapter: true и Idempotency-Key, обновляет ленту и отменяет через операцию", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { dialog, queryClient } = renderActionSheet(server, CHAPTER_TARGET);
    await user.click(
      within(dialog).getByRole("button", {
        name: ACTION_SHEET_TO_SHEET_LABEL,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const toSheetCalls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`,
      "POST",
    );
    expect(toSheetCalls).toHaveLength(1);
    expect(callBody(toSheetCalls[0]!)).toEqual({ removeChapter: true });
    expect(toSheetCalls[0]?.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    const operationId = server.lastOperationId ?? "";
    expect(operationId).toMatch(UUID_PATTERN);

    expect(toastInfo()).toMatchObject({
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
    expect(queryClient.getQueryData(queryKeys.chapter(ACTION_CHAPTER_A1))).toBeUndefined();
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
    expect(listAfterUndo?.items.some((item) => item.id === list?.items[0]?.id)).toBe(false);
  });

  it("409/ошибка to-sheet показывает сообщение, сохраняет ввод и повторяет с тем же ключом", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { dialog } = renderActionSheet(server, CHAPTER_TARGET);
    let fail = true;
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet` &&
        fail
      ) {
        fail = false;
        return apiError(409, "chapter_empty", CHAPTER_TO_SHEET_EMPTY_MESSAGE);
      }
      return undefined;
    };
    const button = within(dialog).getByRole("button", {
      name: ACTION_SHEET_TO_SHEET_LABEL,
    });
    await user.click(button);
    await waitFor(() => {
      expect(alertDialog(dialog)).toHaveTextContent(
        CHAPTER_TO_SHEET_EMPTY_MESSAGE,
      );
    });
    expect(
      within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER),
    ).toHaveValue("Первая глава");
    expect(screen.getByRole("dialog", { name: ACTION_SHEET_TITLE })).toBeInTheDocument();
    await user.click(button);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`,
      "POST",
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.headers.get(IDEMPOTENCY_HEADER)).toBe(
      calls[1]?.headers.get(IDEMPOTENCY_HEADER),
    );
  });

  it("конфликт при отмене возврата показывает понятную ошибку и не теряет данные", async () => {
    const user = userEvent.setup();
    const server = makeServer();
    const { dialog, queryClient } = renderActionSheet(server, CHAPTER_TARGET);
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
    const undoButton = await screen.findByRole("button", {
      name: ACTION_SHEET_TO_SHEET_UNDO_LABEL,
    });
    await user.click(undoButton);
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        UNDO_OPERATION_CONFLICT_MESSAGE,
      );
    });
    const structure = queryClient.getQueryData<{
      chapters: { id: string }[];
    }>(queryKeys.structure(ACTION_BOOK_A));
    expect(structure?.chapters.some((chapter) => chapter.id === ACTION_CHAPTER_A1)).toBe(false);
    expect(
      queryClient.getQueryData<{ items: { title: string | null }[] }>(
        dictationTextsListQueryKey(""),
      )?.items[0]?.title,
    ).toBe("Первая глава");
  });
});

describe("ActionSheet: длинные названия, доступность и гигиена", () => {
  it("CSS: danger-ghost, зоны ≥44 px, перенос длинных названий и токены без магических значений", () => {
    expect(cssRule(".desk-button--danger-ghost")).toMatch(
      /border-color:\s*var\(--danger\)/u,
    );
    expect(cssRule(".desk-button--danger-ghost")).toMatch(
      /background-color:\s*transparent/u,
    );
    expect(cssRule(".desk-action-sheet__input")).toMatch(
      /min-height:\s*var\(--tap-min\)/u,
    );
    expect(cssRule(".desk-action-sheet__row")).toMatch(
      /flex-wrap:\s*wrap/u,
    );
    expect(cssRule(".desk-action-sheet__row > .desk-button")).toMatch(
      /min-height:\s*var\(--tap-min\)/u,
    );
    expect(cssRule(".desk-action-sheet__to-sheet")).toMatch(
      /min-height:\s*var\(--tap-min\)/u,
    );
    expect(cssRule(".desk-action-sheet__delete")).toMatch(
      /min-height:\s*var\(--tap-min\)/u,
    );
    expect(cssRule(".desk-move-book__row")).toMatch(
      /min-height:\s*var\(--tap-min\)/u,
    );
    expect(cssRule(".desk-move-book__title")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".desk-move-book__meta")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".desk-move-book__retry")).toMatch(
      /min-height:\s*var\(--tap-min\)/u,
    );
    for (const selector of [
      ".desk-button--danger-ghost",
      ".desk-action-sheet__input",
      ".desk-action-sheet__row",
      ".desk-move-book__row",
      ".desk-move-book__retry",
    ]) {
      const body = cssRule(selector);
      expect(body, `${selector}: hex`).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
      expect(body, `${selector}: duration`).not.toMatch(/\b\d+(?:\.\d+)?m?s\b/u);
    }
    const longName = "Очень длинное название книги ".repeat(10).trim();
    const server = makeServer();
    server.books[0]!.title = longName;
    const target: DeskActionTarget = {
      kind: "book",
      bookId: ACTION_BOOK_A,
      title: longName,
    };
    const { dialog } = renderActionSheet(server, target);
    expect(within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER)).toHaveValue(
      longName,
    );
    expect(document.querySelector(".sheet__panel")).toHaveClass("sheet__panel");
  });

  it("клавиатура: все пункты — кнопки, Enter сохраняет, без innerHTML и утечек initData/ownerId", async () => {
    const consoleSpies = (["log", "warn", "info", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const server = makeServer();
    const { dialog } = renderActionSheet(server, CHAPTER_TARGET);
    for (const label of [
      ACTION_SHEET_SAVE_LABEL,
      ACTION_SHEET_SHARE_LABEL,
      ACTION_SHEET_MOVE_UP_LABEL,
      ACTION_SHEET_MOVE_DOWN_LABEL,
      ACTION_SHEET_MOVE_BOOK_LABEL,
      ACTION_SHEET_TO_SHEET_LABEL,
      ACTION_SHEET_DELETE_LABEL,
    ]) {
      const button = within(dialog).getByRole("button", { name: label });
      expect(button.tagName).toBe("BUTTON");
      expect(button).toBeEnabled();
    }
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
    for (const file of [
      "ActionSheet.tsx",
      "MoveBookSheet.tsx",
      "actionCache.ts",
      "useReturnFocus.ts",
      "useDeskToast.tsx",
    ]) {
      const source = readFileSync(join(import.meta.dirname, file), "utf8");
      expect(source, file).not.toMatch(
        /innerHTML|dangerouslySetInnerHTML|outerHTML/u,
      );
    }
  });
});

describe("ActionSheet: интеграция с лентой «Листы»", () => {
  it("контекстное меню и клавиша «Меню» на карточке листа открывают шторку действий", async () => {
    const server = makeServer();
    addSheet(server);
    const queryClient = createAppQueryClient();
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: server.fetch as typeof fetch,
    });
    const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
    render(
      <LampProvider>
        <TelegramProvider context={telegram}>
          <ApiClientProvider client={client}>
            <QueryClientProvider client={queryClient}>
              <MemoryRouter initialEntries={[DESK_PATH]}>
                <DeskScreen />
              </MemoryRouter>
            </QueryClientProvider>
          </ApiClientProvider>
        </TelegramProvider>
      </LampProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /Листы/u }));
    const openButton = await screen.findByRole("button", {
      name: "Открыть лист «Поезд»",
    });
    openButton.focus();
    expect(fireEvent.contextMenu(openButton, { button: 2 })).toBe(false);
    let dialog = screen.getByRole("dialog", { name: ACTION_SHEET_TITLE });
    expect(within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER)).toHaveValue(
      "Поезд",
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(openButton).toHaveFocus();

    fireEvent.keyDown(openButton, { key: "ContextMenu" });
    dialog = screen.getByRole("dialog", { name: ACTION_SHEET_TITLE });
    expect(
      within(dialog).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });

    fireEvent.keyDown(openButton, { key: "F10", shiftKey: true });
    expect(
      screen.getByRole("dialog", { name: ACTION_SHEET_TITLE }),
    ).toBeInTheDocument();
  });

  it("долгое нажатие на лист открывает шторку действий, короткий тап — лист", async () => {
    const server = makeServer();
    addSheet(server);
    const queryClient = createAppQueryClient();
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: server.fetch as typeof fetch,
    });
    const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
    render(
      <LampProvider>
        <TelegramProvider context={telegram}>
          <ApiClientProvider client={client}>
            <QueryClientProvider client={queryClient}>
              <MemoryRouter initialEntries={[DESK_PATH]}>
                <DeskScreen />
              </MemoryRouter>
            </QueryClientProvider>
          </ApiClientProvider>
        </TelegramProvider>
      </LampProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /Листы/u }));
    const openButton = await screen.findByRole("button", {
      name: "Открыть лист «Поезд»",
    });
    vi.useFakeTimers();
    fireEvent.pointerDown(openButton, {
      button: 0,
      isPrimary: true,
      pointerId: 1,
      clientX: 20,
      clientY: 20,
    });
    await act(async () => {
      vi.advanceTimersByTime(519);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    const dialog = screen.getByRole("dialog", { name: ACTION_SHEET_TITLE });
    expect(within(dialog).getByLabelText(ACTION_SHEET_PLACEHOLDER)).toHaveValue(
      "Поезд",
    );
    expect(
      within(dialog).queryByRole("button", { name: ACTION_SHEET_MOVE_UP_LABEL }),
    ).toBeNull();
    fireEvent.pointerUp(openButton);
    fireEvent.click(openButton);
    expect(screen.queryByRole("dialog", { name: "Поезд" })).toBeNull();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });
});
