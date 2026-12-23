/**
 * Touch-drag главы и касания в списке книг/глав «Стола» (спека 012, T-003).
 *
 * Компонентные тесты на фейковых touch-событиях подтверждают: глава после
 * короткого удержания 200 мс и смещения >8 px перетаскивается в позицию
 * порядка (`ins-before`/`ins-after`), на другую книгу, на ленту «Листы» и в
 * корзину; подтверждения, тосты и кэши работают как прежде; долгое нажатие
 * 520 мс открывает шторку действий; короткий тап/Enter/Space сохраняют
 * основное действие; быстрый вертикальный свайп по списку не запускает drag
 * и не блокирует прокрутку.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiBook, ApiChapterSummary, ChapterStructure } from "@contracts";
import { queryKeys } from "../api/query";
import { apiError } from "../test/fakes";
import {
  ACTION_BOOK_A,
  ACTION_BOOK_B,
} from "../test/desk-actions-fakes";
import {
  ACTION_CHAPTER_A3,
  UUID_PATTERN,
  bookHead,
  chapterButton,
  flushMicrotasks,
  makeServer,
  openBooks,
  renderDesk,
  seedChapterCache,
  serverChapters,
} from "../test/chapter-drop-helpers";
import {
  advanceTimers,
  beginTouchHold,
  dragLayer,
  ghostContent,
  mockRect,
  quickTouchSwipe,
  touchCancel,
  touchDragMove,
  touchPress,
  touchRelease,
} from "../test/desk-touch-helpers";
import {
  ACTION_SHEET_CANCEL_LABEL,
  ACTION_SHEET_DELETE_LABEL,
  ACTION_SHEET_DELETED_TOAST,
  ACTION_SHEET_MOVE_DOWN_TOAST,
  ACTION_SHEET_MOVE_UP_TOAST,
  ACTION_SHEET_TITLE,
} from "./ActionSheet";
import { BookList, type BookListBook } from "./BookList";
import { chapterDeleteConfirmMessage } from "./chapterDropActions";
import { DeskDragProvider } from "./drag/DeskDragContext";
import {
  DESK_DRAG_LONG_PRESS_MS,
  DESK_DRAG_SOURCE_CLASS,
} from "./drag/dragGeometry";
import {
  ACTION_SHEET_TO_SHEET_TOAST,
  ACTION_SHEET_TO_SHEET_UNDO_LABEL,
  moveBookToastText,
} from "./MoveBookSheet";
import { DESK_PATH } from "./paths";
import { TOUCH_DRAG_HOLD_MS } from "../lib/use-long-press";

function finishFakeTimers(): void {
  vi.clearAllTimers();
  vi.useRealTimers();
}

async function beginChapterDrag(source: HTMLElement): Promise<void> {
  mockRect(source, { left: 10, top: 500, width: 300, height: 44 });
  await beginTouchHold(source, 30, 520, TOUCH_DRAG_HOLD_MS);
  const move = touchDragMove(60, 520);
  expect(move.touchMoveAllowed).toBe(false);
  expect(dragLayer()).not.toBeNull();
}

function moveTo(x: number, y: number): void {
  const move = touchDragMove(x, y);
  expect(move.touchMoveAllowed).toBe(false);
}

function releaseAt(x: number, y: number): void {
  touchRelease(x, y);
  expect(dragLayer()).toBeNull();
}

function dropChapterTouchOn(
  selector: string,
  rect: { left: number; top: number; width: number; height: number },
): void {
  const target = document.querySelector<HTMLElement>(selector);
  expect(target, selector).not.toBeNull();
  mockRect(target!, rect);
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  moveTo(x, y);
  expect(target!).toHaveClass("over");
  releaseAt(x, y);
}

function sampleBook(): ApiBook {
  return {
    id: ACTION_BOOK_A,
    title: "Тихая книга",
    isActive: true,
    createdAt: "2026-02-14T10:00:00.000Z",
  };
}

function sampleChapters(): ApiChapterSummary[] {
  return [
    {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      title: "Первая глава",
      position: 0,
      wordCount: 2,
    },
    {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      title: "Вторая глава",
      position: 1,
      wordCount: 2,
    },
  ];
}

function renderBookList() {
  const book = sampleBook();
  const chapters = sampleChapters();
  const structure: ChapterStructure = {
    book,
    activeChapterId: chapters[0]?.id ?? null,
    chapters,
    totalWords: 4,
  };
  const entry: BookListBook = {
    book,
    open: true,
    structure,
    structureLoading: false,
    structureNotFound: false,
    onRetryStructure: vi.fn(),
  };
  const props = {
    books: [entry],
    booksLoading: false,
    onRetryBooks: vi.fn(),
    onCollapse: vi.fn(),
    disabled: false,
    onToggleBook: vi.fn(),
    onOpenBookActions: vi.fn(),
    onOpenChapter: vi.fn(),
    onOpenChapterActions: vi.fn(),
    onAddChapter: vi.fn(),
    onAddBook: vi.fn(),
  };
  render(
    <DeskDragProvider>
      <BookList {...props} />
    </DeskDragProvider>,
  );
  return { book, chapter: chapters[0]!, props };
}

beforeEach(() => {
  window.history.replaceState(null, "", DESK_PATH);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", DESK_PATH);
});

describe("Touch-drag главы: позиция порядка ins-before/ins-after", () => {
  it("ins-after: touch-drag первой главы после третьей показывает ins-after, переставляет и обновляет кэш", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    seedChapterCache(queryClient, server, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
    const first = chapterButton(1, "Первая глава");
    const third = chapterButton(3, "Третья глава");
    try {
      vi.useFakeTimers();
      mockRect(third, { left: 0, top: 320, width: 300, height: 44 });
      await beginChapterDrag(first);
      expect(first).toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(first.style.opacity).toBe("0.32");
      expect(ghostContent()).toHaveTextContent("Первая глава");
      expect(ghostContent()).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(
        dragLayer()?.querySelector('[data-drop="trash"]'),
      ).not.toBeNull();
      expect(dragLayer()?.querySelector('[data-drop="send"]')).not.toBeNull();
      moveTo(150, 356);
      expect(third).toHaveClass("over", "ins-after");
      expect(third).not.toHaveClass("ins-before");
      releaseAt(150, 356);
      expect(first).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
    } finally {
      finishFakeTimers();
    }

    await screen.findByText(ACTION_SHEET_MOVE_DOWN_TOAST);
    expect(
      server.moveMethodCalls("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"),
    ).toHaveLength(2);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      ACTION_CHAPTER_A3,
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    ]);
    expect(
      queryClient
        .getQueryData<ChapterStructure>(queryKeys.structure(ACTION_BOOK_A))
        ?.chapters.map((chapter) => chapter.position),
    ).toEqual([0, 1, 2]);
  });

  it("ins-before: touch-drag третьей главы до первой показывает ins-before и поднимает её", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const first = chapterButton(1, "Первая глава");
    const third = chapterButton(3, "Третья глава");
    try {
      vi.useFakeTimers();
      mockRect(first, { left: 0, top: 200, width: 300, height: 44 });
      await beginChapterDrag(third);
      moveTo(150, 208);
      expect(first).toHaveClass("over", "ins-before");
      expect(first).not.toHaveClass("ins-after");
      releaseAt(150, 208);
    } finally {
      finishFakeTimers();
    }

    await screen.findByText(ACTION_SHEET_MOVE_UP_TOAST);
    expect(
      server.moveMethodCalls(ACTION_CHAPTER_A3).map((call) => call.body),
    ).toEqual([
      JSON.stringify({ direction: "up" }),
      JSON.stringify({ direction: "up" }),
    ]);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([
      ACTION_CHAPTER_A3,
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
    ]);
  });
});

describe("Touch-drag главы: другая книга, лента «Листы» и корзина", () => {
  it("touch-drag на другую книгу вызывает move-to-book с Idempotency-Key и переносит главу", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const headB = await bookHead("Вторая книга");
    fireEvent.click(headB);
    await screen.findByRole("button", { name: "1. Чужая глава" });
    const first = chapterButton(1, "Первая глава");
    try {
      vi.useFakeTimers();
      mockRect(headB, { left: 0, top: 40, width: 300, height: 52 });
      await beginChapterDrag(first);
      moveTo(150, 66);
      expect(headB).toHaveClass("over");
      releaseAt(150, 66);
    } finally {
      finishFakeTimers();
    }

    await screen.findByText(moveBookToastText("Вторая книга"));
    const calls = server.callsToPath(
      "/api/chapters/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1/move-to-book",
      "POST",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      targetBookId: ACTION_BOOK_B,
    });
    expect(
      serverChapters(server, ACTION_BOOK_B).map((chapter) => chapter.id),
    ).toEqual(["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"]);
  });

  it("touch-drag на ленту «Листы» возвращает главу листом с тостом и «Отменить»", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const first = chapterButton(1, "Первая глава");
    try {
      vi.useFakeTimers();
      await beginChapterDrag(first);
      dropChapterTouchOn('[data-drop="drafts"]', {
        left: 0,
        top: 400,
        width: 300,
        height: 80,
      });
    } finally {
      finishFakeTimers();
    }

    await screen.findByText(ACTION_SHEET_TO_SHEET_TOAST);
    const calls = server.callsToPath(
      "/api/chapters/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1/to-sheet",
      "POST",
    );
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ removeChapter: true });
    expect(calls[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(
      screen.getByRole("button", { name: ACTION_SHEET_TO_SHEET_UNDO_LABEL }),
    ).toBeInTheDocument();
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      ACTION_CHAPTER_A3,
    ]);
    expect(server.items).toHaveLength(1);
    expect(server.items[0]).toMatchObject({ title: "Первая глава" });
  });

  it("touch-drag в корзину открывает подтверждение, отмена возвращает фокус, удаление — только после подтверждения", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    seedChapterCache(queryClient, server, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
    const source = chapterButton(1, "Первая глава");
    const message = chapterDeleteConfirmMessage("Первая глава");

    try {
      vi.useFakeTimers();
      await beginChapterDrag(source);
      dropChapterTouchOn('[data-drop="trash"]', {
        left: 200,
        top: 300,
        width: 86,
        height: 96,
      });
    } finally {
      finishFakeTimers();
    }

    let confirm = await screen.findByRole("group", { name: message });
    expect(
      server.callsToPath(
        "/api/chapters/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        "DELETE",
      ),
    ).toHaveLength(0);
    fireEvent.click(
      within(confirm).getByRole("button", { name: ACTION_SHEET_CANCEL_LABEL }),
    );
    expect(screen.queryByRole("group", { name: message })).toBeNull();
    expect(source).toHaveFocus();
    expect(
      serverChapters(server, ACTION_BOOK_A).some(
        (chapter) => chapter.id === "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      ),
    ).toBe(true);

    try {
      vi.useFakeTimers();
      await beginChapterDrag(source);
      dropChapterTouchOn('[data-drop="trash"]', {
        left: 200,
        top: 300,
        width: 86,
        height: 96,
      });
    } finally {
      finishFakeTimers();
    }
    confirm = await screen.findByRole("group", { name: message });
    fireEvent.click(
      within(confirm).getByRole("button", { name: ACTION_SHEET_DELETE_LABEL }),
    );
    await screen.findByText(ACTION_SHEET_DELETED_TOAST);
    expect(
      server.callsToPath(
        "/api/chapters/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        "DELETE",
      ),
    ).toHaveLength(1);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      ACTION_CHAPTER_A3,
    ]);
    expect(screen.queryByRole("group", { name: message })).toBeNull();
  });
});

describe("Свайп по списку книг/глав и long-press касанием", () => {
  it("быстрый вертикальный свайп по строке главы и заголовку книги не запускает drag и не блокирует прокрутку", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const head = await bookHead("Тихая книга");
    const chapter = chapterButton(1, "Первая глава");
    const expandedBefore = head.getAttribute("aria-expanded");
    try {
      vi.useFakeTimers();
      for (const target of [chapter, head]) {
        const swipe = await quickTouchSwipe(target, 30, 520, 30, 430);
        expect(swipe.pointerDownAllowed).toBe(true);
        expect(swipe.touchStartAllowed).toBe(true);
        expect(swipe.pointerMoveAllowed).toBe(true);
        expect(swipe.touchMoveAllowed).toBe(true);
        expect(dragLayer()).toBeNull();
        expect(target).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
        expect(target.style.opacity).toBe("");
        await advanceTimers(DESK_DRAG_LONG_PRESS_MS + 100);
        expect(screen.queryByRole("dialog")).toBeNull();
        touchRelease(30, 430);
      }
    } finally {
      finishFakeTimers();
    }
    expect(head).toHaveAttribute("aria-expanded", expandedBefore ?? "false");
    expect(server.callsToPath("/api/chapters/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1/move", "POST")).toHaveLength(0);
    expect(server.callsToPath("/api/chapters/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", "DELETE")).toHaveLength(0);
    await flushMicrotasks();
  });

  it("долгое нажатие 520 мс касанием по книге и главе открывает шторку действий, не запуская drag", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const head = await bookHead("Тихая книга");
    const chapter = chapterButton(1, "Первая глава");
    try {
      vi.useFakeTimers();
      touchPress(head, 20, 20);
      await advanceTimers(DESK_DRAG_LONG_PRESS_MS - 1);
      expect(screen.queryByRole("dialog")).toBeNull();
      await advanceTimers(1);
      let dialog = screen.getByRole("dialog", { name: ACTION_SHEET_TITLE });
      expect(within(dialog).getByLabelText("Название")).toHaveValue(
        "Тихая книга",
      );
      expect(dragLayer()).toBeNull();
      touchRelease(20, 20);
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();

      touchPress(chapter, 20, 20);
      await advanceTimers(DESK_DRAG_LONG_PRESS_MS);
      dialog = screen.getByRole("dialog", { name: ACTION_SHEET_TITLE });
      expect(within(dialog).getByLabelText("Название")).toHaveValue(
        "Первая глава",
      );
      expect(dragLayer()).toBeNull();
      touchRelease(20, 20);
    } finally {
      finishFakeTimers();
    }
  });
});

describe("BookList: touch-путь long-press и короткого тапа/Enter/Space", () => {
  it("короткий тап касанием и Enter/Space сохраняют основное действие, long-press 520 мс открывает шторку через колбэки", async () => {
    const { book, chapter, props } = renderBookList();
    const head = screen
      .getByText("Тихая книга", { selector: ".desk-book__title" })
      .closest("button");
    if (!(head instanceof HTMLElement)) {
      throw new Error("Нет заголовка книги");
    }
    const chapterButtonEl = screen.getByRole("button", {
      name: "1. Первая глава",
    });
    try {
      vi.useFakeTimers();
      touchPress(head, 20, 20);
      await advanceTimers(100);
      touchRelease(20, 20);
      fireEvent.click(head);
      expect(props.onToggleBook).toHaveBeenCalledTimes(1);
      expect(props.onToggleBook).toHaveBeenCalledWith(book.id);

      touchPress(chapterButtonEl, 20, 20);
      await advanceTimers(100);
      touchRelease(20, 20);
      fireEvent.click(chapterButtonEl);
      expect(props.onOpenChapter).toHaveBeenCalledTimes(1);
      expect(props.onOpenChapter).toHaveBeenCalledWith(book, chapter);

      props.onToggleBook.mockClear();
      props.onOpenChapter.mockClear();
      fireEvent.keyDown(chapterButtonEl, { key: "Enter" });
      fireEvent.keyUp(chapterButtonEl, { key: "Enter" });
      expect(props.onOpenChapter).toHaveBeenCalledWith(book, chapter);
      fireEvent.keyDown(head, { key: " ", code: "Space" });
      fireEvent.keyUp(head, { key: " ", code: "Space" });
      expect(props.onToggleBook).toHaveBeenCalledWith(book.id);

      props.onOpenBookActions.mockClear();
      props.onOpenChapterActions.mockClear();
      touchPress(head, 20, 20);
      await advanceTimers(DESK_DRAG_LONG_PRESS_MS - 1);
      expect(props.onOpenBookActions).not.toHaveBeenCalled();
      await advanceTimers(1);
      expect(props.onOpenBookActions).toHaveBeenCalledWith(book, head);
      expect(dragLayer()).toBeNull();
      touchRelease(20, 20);

      touchPress(chapterButtonEl, 20, 20);
      await advanceTimers(DESK_DRAG_LONG_PRESS_MS);
      expect(props.onOpenChapterActions).toHaveBeenCalledWith(
        book,
        chapter,
        chapterButtonEl,
      );
      expect(dragLayer()).toBeNull();
      touchRelease(20, 20);
    } finally {
      finishFakeTimers();
    }
  });
});

describe("Touch-drag главы: ошибки как прежде", () => {
  it("ошибка move-to-book касанием показывает русскую ошибку и не переносит главу", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const headB = await bookHead("Вторая книга");
    fireEvent.click(headB);
    await screen.findByRole("button", { name: "1. Чужая глава" });
    const first = chapterButton(1, "Первая глава");
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.path === "/api/chapters/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1/move-to-book"
      ) {
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      return undefined;
    };
    try {
      vi.useFakeTimers();
      mockRect(headB, { left: 0, top: 40, width: 300, height: 52 });
      await beginChapterDrag(first);
      moveTo(150, 66);
      releaseAt(150, 66);
    } finally {
      finishFakeTimers();
    }

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    expect(
      serverChapters(server, ACTION_BOOK_A).some(
        (chapter) => chapter.id === "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      ),
    ).toBe(true);
    expect(
      serverChapters(server, ACTION_BOOK_B).some(
        (chapter) => chapter.id === "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      ),
    ).toBe(false);
    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: "Повторить",
        }),
      ).toBeInTheDocument();
    });
  });
});

describe("BookList: touch-drag строки книги", () => {
  it("удержание 200 мс и смещение >8 px начинает drag книги с ghost, отмена очищает состояние", async () => {
    const { props } = renderBookList();
    const head = screen
      .getByText("Тихая книга", { selector: ".desk-book__title" })
      .closest("button");
    if (!(head instanceof HTMLElement)) {
      throw new Error("Нет заголовка книги");
    }
    try {
      vi.useFakeTimers();
      mockRect(head, { left: 10, top: 500, width: 300, height: 52 });
      await beginTouchHold(head, 30, 520, TOUCH_DRAG_HOLD_MS);
      expect(dragLayer()).toBeNull();
      const move = touchDragMove(60, 520);
      expect(move.touchMoveAllowed).toBe(false);
      expect(dragLayer()).not.toBeNull();
      expect(head).toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(head.style.opacity).toBe("0.32");
      expect(ghostContent()).toHaveTextContent("Тихая книга");
      expect(ghostContent()).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      touchCancel(window, 60, 520);
      expect(dragLayer()).toBeNull();
      expect(head).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(props.onToggleBook).not.toHaveBeenCalled();
      expect(props.onOpenBookActions).not.toHaveBeenCalled();
    } finally {
      finishFakeTimers();
    }
  });
});
