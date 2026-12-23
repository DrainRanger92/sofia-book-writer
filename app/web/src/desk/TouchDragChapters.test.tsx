/**
 * Touch-drag главы и касания в списке книг/глав «Стола» (спека 012, T-003).
 *
 * Компонентные тесты на фейковых touch-событиях подтверждают: глава после
 * короткого удержания 180–200 мс с подъёмом и смещения >8 px
 * перетаскивается телом на другую книгу, на ленту «Листы» и в корзину, но
 * бросок на строку своей книги не меняет порядок и не показывает
 * `ins-before`/`ins-after`; ручка `⋮⋮` (T-003) с той же touch-механикой
 * подъёма/прокрутки/очистки переставляет только позиции своей книги через
 * `move` и отменяется на чужих зонах; подтверждения, тосты и кэши работают
 * как прежде; долгое нажатие 520 мс не открывает шторку действий и не
 * запускает drag; короткий тап/Enter/Space сохраняют основное действие;
 * быстрый вертикальный свайп по списку не запускает drag и не блокирует
 * прокрутку.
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
  chapterHandleButton,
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
import { BookList, type BookListBook } from "./BookList";
import {
  CHAPTER_DROP_CANCEL_LABEL,
  CHAPTER_DROP_DELETED_TOAST,
  CHAPTER_DROP_DELETE_LABEL,
  CHAPTER_DROP_MOVE_DOWN_TOAST,
  CHAPTER_DROP_MOVE_UP_TOAST,
  CHAPTER_DROP_TO_SHEET_TOAST,
  CHAPTER_DROP_TO_SHEET_UNDO_LABEL,
  chapterDeleteConfirmMessage,
  moveBookToastText,
} from "./chapterDropActions";
import { DeskDragProvider } from "./drag/DeskDragContext";
import {
  DESK_DRAG_LONG_PRESS_MS,
  DESK_DRAG_SOURCE_CLASS,
} from "./drag/dragGeometry";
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
    onOpenChapter: vi.fn(),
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

describe("Touch-drag главы: тело не меняет позицию порядка", () => {
  it("после удержания с подъёмом drag на строку своей книги не показывает ins-before/ins-after и не переставляет", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    seedChapterCache(queryClient, server, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
    const first = chapterButton(1, "Первая глава");
    const third = chapterButton(3, "Третья глава");
    const ordersBefore = serverChapters(server, ACTION_BOOK_A).map(
      (chapter) => chapter.id,
    );
    try {
      vi.useFakeTimers();
      mockRect(first, { left: 10, top: 500, width: 300, height: 44 });
      mockRect(third, { left: 0, top: 320, width: 300, height: 44 });
      await beginTouchHold(first, 30, 520, TOUCH_DRAG_HOLD_MS);
      expect(first).toHaveAttribute("data-lift", "true");
      expect(first).toHaveAttribute("aria-grabbed", "true");
      const move = touchDragMove(60, 520);
      expect(move.touchMoveAllowed).toBe(false);
      expect(first).toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(first.style.opacity).toBe("0.32");
      expect(ghostContent()).toHaveTextContent("Первая глава");
      expect(ghostContent()).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(
        dragLayer()?.querySelector('[data-drop="trash"]'),
      ).not.toBeNull();
      expect(dragLayer()?.querySelector('[data-drop="send"]')).not.toBeNull();
      moveTo(150, 356);
      expect(third).not.toHaveClass("over");
      expect(third).not.toHaveClass("ins-before");
      expect(third).not.toHaveClass("ins-after");
      releaseAt(150, 356);
      expect(first).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(first).not.toHaveAttribute("data-lift");
    } finally {
      finishFakeTimers();
    }

    expect(screen.queryByText(CHAPTER_DROP_MOVE_DOWN_TOAST)).toBeNull();
    expect(screen.queryByText(CHAPTER_DROP_MOVE_UP_TOAST)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(server.moveMethodCalls("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1")).toHaveLength(0);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual(ordersBefore);
    expect(
      queryClient
        .getQueryData<ChapterStructure>(queryKeys.structure(ACTION_BOOK_A))
        ?.chapters.map((chapter) => chapter.id),
    ).toEqual(ordersBefore);
  });

  it("touch-drag третьей главы до первой не показывает ins-before и оставляет порядок прежним", async () => {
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
      expect(first).not.toHaveClass("over");
      expect(first).not.toHaveClass("ins-before");
      expect(first).not.toHaveClass("ins-after");
      releaseAt(150, 208);
    } finally {
      finishFakeTimers();
    }

    expect(screen.queryByText(CHAPTER_DROP_MOVE_UP_TOAST)).toBeNull();
    expect(server.moveMethodCalls(ACTION_CHAPTER_A3)).toHaveLength(0);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      ACTION_CHAPTER_A3,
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

    await screen.findByText(CHAPTER_DROP_TO_SHEET_TOAST);
    const calls = server.callsToPath(
      "/api/chapters/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1/to-sheet",
      "POST",
    );
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ removeChapter: true });
    expect(calls[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(
      screen.getByRole("button", { name: CHAPTER_DROP_TO_SHEET_UNDO_LABEL }),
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
      within(confirm).getByRole("button", { name: CHAPTER_DROP_CANCEL_LABEL }),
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
      within(confirm).getByRole("button", { name: CHAPTER_DROP_DELETE_LABEL }),
    );
    await screen.findByText(CHAPTER_DROP_DELETED_TOAST);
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
    const handle = chapterHandleButton("Первая глава");
    const expandedBefore = head.getAttribute("aria-expanded");
    try {
      vi.useFakeTimers();
      for (const target of [chapter, head, handle]) {
        const swipe = await quickTouchSwipe(target, 30, 520, 30, 430);
        expect(swipe.pointerDownAllowed).toBe(true);
        expect(swipe.touchStartAllowed).toBe(true);
        expect(swipe.pointerMoveAllowed).toBe(true);
        expect(swipe.touchMoveAllowed).toBe(true);
        expect(dragLayer()).toBeNull();
        expect(target).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
        expect(target).not.toHaveAttribute("data-lift");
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

  it("долгое нажатие 520 мс касанием по книге и главе не открывает шторку и не запускает drag", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const head = await bookHead("Тихая книга");
    const chapter = chapterButton(1, "Первая глава");
    const handle = chapterHandleButton("Первая глава");
    try {
      vi.useFakeTimers();
      touchPress(head, 20, 20);
      await advanceTimers(DESK_DRAG_LONG_PRESS_MS - 1);
      expect(screen.queryByRole("dialog")).toBeNull();
      await advanceTimers(1);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(dragLayer()).toBeNull();
      expect(head).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      touchRelease(20, 20);

      touchPress(chapter, 20, 20);
      await advanceTimers(DESK_DRAG_LONG_PRESS_MS);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(dragLayer()).toBeNull();
      expect(chapter).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      touchRelease(20, 20);

      touchPress(handle, 20, 20);
      await advanceTimers(DESK_DRAG_LONG_PRESS_MS);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(dragLayer()).toBeNull();
      expect(handle).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      touchRelease(20, 20);
    } finally {
      finishFakeTimers();
    }
  });
});

describe("Touch-drag ручки порядка: только своя книга и та же механика", () => {
  it("удержание с подъёмом и смещением >8 px тащит ручку, показывает ins-after на своей главе и переставляет порядок", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const handle = chapterHandleButton("Первая глава");
    const body = chapterButton(1, "Первая глава");
    const third = chapterButton(3, "Третья глава");
    const thirdHandle = chapterHandleButton("Третья глава");
    try {
      vi.useFakeTimers();
      // Реальная раскладка строки: ручка — левая колонка, тело — правее.
      mockRect(handle, { left: 0, top: 500, width: 44, height: 44 });
      mockRect(body, { left: 44, top: 500, width: 256, height: 44 });
      mockRect(thirdHandle, { left: 0, top: 320, width: 44, height: 44 });
      mockRect(third, { left: 44, top: 320, width: 256, height: 44 });
      await beginTouchHold(handle, 20, 520, TOUCH_DRAG_HOLD_MS);
      expect(handle).toHaveAttribute("data-lift", "true");
      expect(handle).toHaveAttribute("aria-grabbed", "true");
      expect(body).not.toHaveAttribute("data-lift");
      expect(body).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      const move = touchDragMove(40, 520);
      expect(move.touchMoveAllowed).toBe(false);
      expect(dragLayer()).not.toBeNull();
      expect(handle).toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(handle.style.opacity).toBe("0.32");
      expect(body).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      // Ghost — строка главы (тело), а не ручка с точками; зон у ручки нет.
      expect(ghostContent()).toHaveTextContent("Первая глава");
      expect(ghostContent()?.querySelector('[data-icon="drag_indicator"]')).toBeNull();
      expect(dragLayer()?.querySelector<HTMLElement>(".drag-ghost")?.style.width).toBe("256px");
      expect(dragLayer()?.querySelector('[data-drop="trash"]')).toBeNull();
      expect(dragLayer()?.querySelector('[data-drop="send"]')).toBeNull();

      // Движение по колонке ручки (x=20) находит главу третьей строки.
      moveTo(20, 356);
      expect(third).toHaveClass("over", "ins-after");
      releaseAt(20, 356);
      expect(handle).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(handle).not.toHaveAttribute("data-lift");
    } finally {
      finishFakeTimers();
    }

    await screen.findByText(CHAPTER_DROP_MOVE_DOWN_TOAST);
    expect(server.moveMethodCalls("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1")).toHaveLength(2);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      ACTION_CHAPTER_A3,
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    ]);
    expect(
      server.calls.filter(
        (call) =>
          call.method === "DELETE" ||
          call.path.endsWith("/to-sheet") ||
          call.path.endsWith("/move-to-book"),
      ),
    ).toHaveLength(0);
  });

  it("touch-drag ручки на чужую главу и чужую зону отменяется без подсветки, переноса и удаления", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const headB = await bookHead("Вторая книга");
    fireEvent.click(headB);
    const foreign = await screen.findByRole("button", {
      name: "1. Чужая глава",
    });
    const handle = chapterHandleButton("Первая глава");
    const before = server.calls.filter((call) => call.method !== "GET").length;
    try {
      vi.useFakeTimers();
      mockRect(foreign, { left: 0, top: 200, width: 300, height: 44 });
      await beginChapterDrag(handle);
      moveTo(150, 220);
      expect(foreign).not.toHaveClass("over");
      expect(foreign).not.toHaveClass("ins-before");
      expect(foreign).not.toHaveClass("ins-after");
      releaseAt(150, 220);

      mockRect(headB, { left: 0, top: 260, width: 300, height: 52 });
      await beginChapterDrag(handle);
      moveTo(150, 286);
      expect(headB).not.toHaveClass("over");
      releaseAt(150, 286);

      await beginChapterDrag(handle);
      expect(
        dragLayer()?.querySelector('[data-drop="trash"]'),
      ).toBeNull();
      expect(dragLayer()?.querySelector('[data-drop="send"]')).toBeNull();
      moveTo(640, 650);
      releaseAt(640, 650);
    } finally {
      finishFakeTimers();
    }

    expect(
      server.calls.filter((call) => call.method !== "GET"),
    ).toHaveLength(before);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      ACTION_CHAPTER_A3,
    ]);
    expect(
      serverChapters(server, ACTION_BOOK_B).map((chapter) => chapter.id),
    ).toEqual(["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1"]);
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("BookList: touch-путь long-press и короткого тапа/Enter/Space", () => {
  it("короткий тап касанием и Enter/Space сохраняют основное действие, долгое нажатие не открывает шторку", async () => {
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

      // Долгое удержание 520 мс не открывает шторку и не запускает drag.
      touchPress(head, 20, 20);
      await advanceTimers(DESK_DRAG_LONG_PRESS_MS / 2);
      await advanceTimers(DESK_DRAG_LONG_PRESS_MS / 2);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(dragLayer()).toBeNull();
      touchRelease(20, 20);

      touchPress(chapterButtonEl, 20, 20);
      await advanceTimers(DESK_DRAG_LONG_PRESS_MS);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(dragLayer()).toBeNull();
      touchRelease(20, 20);
    } finally {
      finishFakeTimers();
    }
  });
});

describe("BookList: ручка главы без клавиатурных альтернатив порядка", () => {
  it("клик/Enter/Space по ручке не открывают главу, у книги ручки нет", () => {
    const { chapter, props } = renderBookList();
    const chapterEl = screen.getByRole("button", {
      name: `1. ${chapter.title}`,
    });
    const handle = screen.getByRole("button", {
      name: `Переставить главу «${chapter.title}»`,
    });
    expect(handle).toHaveAttribute("type", "button");
    expect(handle).not.toBe(chapterEl);
    expect(chapterEl.contains(handle)).toBe(false);
    expect(screen.queryByRole("button", { name: /Переставить главу «Тихая/u })).toBeNull();
    fireEvent.click(handle);
    fireEvent.keyDown(handle, { key: "Enter" });
    fireEvent.keyUp(handle, { key: "Enter" });
    fireEvent.keyDown(handle, { key: " " });
    fireEvent.keyUp(handle, { key: " " });
    expect(props.onOpenChapter).not.toHaveBeenCalled();
    expect(props.onToggleBook).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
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
    } finally {
      finishFakeTimers();
    }
  });
});
