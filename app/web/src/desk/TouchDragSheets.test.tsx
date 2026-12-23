/**
 * Touch-drag листа «Стола» на все зоны броска (спека 012, T-003).
 *
 * Фейковые touch-события (`pointer*` с `pointerType: "touch"` и `TouchEvent`)
 * проходят через `SheetsRibbon` → `useDeskDrag` → `DeskDragProvider`:
 * короткое удержание 200 мс + смещение >8 px начинает drag, ghost/зоны/
 * автопрокрутка работают как прежде, лист доходит до `chapter`, `book`,
 * `newbook`, `cloud`, `trash` и `send`; быстрый свайп по ленте не запускает
 * drag и не блокирует прокрутку.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient } from "../api/query";
import { TelegramProvider } from "../telegram/context";
import {
  fakeTelegramWithBack,
  TEST_INIT_DATA,
} from "../test/fakes";
import {
  DRAFT_TEXT_ID_1,
} from "../test/drafts-fakes";
import {
  SheetDropFakeServer,
  defaultDropBooks,
} from "../test/desk-drop-fakes";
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
import { ATTACH_PICKER_TITLE } from "./AttachPicker";
import { EXPORT_OVERLAY_TITLE } from "./ChapterOverlay";
import { DeskScreen } from "./DeskScreen";
import {
  DESK_DRAG_LONG_PRESS_MS,
  DESK_DRAG_SOURCE_CLASS,
} from "./drag/dragGeometry";
import { DESK_PATH } from "./paths";
import {
  SHEET_DROP_DELETED_TOAST,
  SHEET_DROP_TRASH_CANCEL_LABEL,
  SHEET_DROP_TRASH_CONFIRM_LABEL,
} from "./sheetDropActions";
import { sheetDeleteConfirmMessage } from "./SheetOverlay";
import { TOUCH_DRAG_HOLD_MS } from "../lib/use-long-press";

const BOOK_A = "11111111-1111-4111-8111-111111111111";
const CHAPTER_A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const OWNER_SCOPE = "v1-touch-sheet-owner";

const COMPONENTS_CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
);

function makeServer(): SheetDropFakeServer {
  const server = new SheetDropFakeServer(defaultDropBooks());
  server.addDefaultSheet({
    id: DRAFT_TEXT_ID_1,
    title: "Поезд",
    rawText: "Сырой текст поезда.",
    formattedText: "Готовый текст поезда.",
    formatStatus: "ready",
  });
  return server;
}

function renderDesk(server: SheetDropFakeServer) {
  const telegram = {
    ...fakeTelegramWithBack(TEST_INIT_DATA),
    ownerScope: OWNER_SCOPE,
  };
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: server.fetch as typeof fetch,
  });
  const queryClient = createAppQueryClient();
  return render(
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[DESK_PATH]}>
            <DeskScreen />
          </MemoryRouter>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
}

async function loadSheetCard(title = "Поезд"): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: /^Листы/u }));
  return screen.findByRole("button", { name: `Открыть лист «${title}»` });
}

async function openBookList(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
  await screen.findByRole("button", { name: "1. Начало" });
}

async function beginSheetDrag(source: HTMLElement): Promise<void> {
  mockRect(source, { left: 10, top: 400, width: 240, height: 72 });
  await beginTouchHold(source, 30, 430, TOUCH_DRAG_HOLD_MS);
  const move = touchDragMove(60, 430);
  expect(move.touchMoveAllowed).toBe(false);
  expect(dragLayer()).not.toBeNull();
}

function finishFakeTimers(): void {
  vi.clearAllTimers();
  vi.useRealTimers();
}

function moveTo(x: number, y: number): void {
  const move = touchDragMove(x, y);
  expect(move.touchMoveAllowed).toBe(false);
}

function dropOnRect(
  selector: string,
  rect: { left: number; top: number; width: number; height: number },
): HTMLElement {
  const target = document.querySelector<HTMLElement>(selector);
  expect(target, selector).not.toBeNull();
  mockRect(target!, rect);
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  moveTo(x, y);
  touchRelease(x, y);
  expect(dragLayer()).toBeNull();
  return target!;
}

function dropOnElement(
  target: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
): void {
  mockRect(target, rect);
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  moveTo(x, y);
  touchRelease(x, y);
  expect(dragLayer()).toBeNull();
}

beforeEach(() => {
  window.history.replaceState(null, "", DESK_PATH);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", DESK_PATH);
});

describe("Touch-drag листа: короткое удержание, ghost и зоны", () => {
  it("стартует после 200 мс и смещения >8 px, показывает ghost без приглушения и зоны «в чат»/корзина, затем кладёт лист на главу", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard();
    await openBookList();
    const chapterRow = await screen.findByRole("button", {
      name: "1. Начало",
    });
    const addEventListenerSpy = vi.spyOn(window, "addEventListener");
    try {
      vi.useFakeTimers();
      mockRect(source, { left: 10, top: 400, width: 240, height: 72 });
      await beginTouchHold(source, 30, 430, TOUCH_DRAG_HOLD_MS);
      expect(dragLayer()).toBeNull();
      const start = touchDragMove(60, 430);
      expect(start.touchMoveAllowed).toBe(false);
      expect(dragLayer()).not.toBeNull();
      expect(source).toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(source.style.opacity).toBe("0.32");
      const ghost = ghostContent();
      expect(ghost).not.toBeNull();
      expect(ghost).toHaveTextContent("Поезд");
      expect(ghost).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(ghost?.style.getPropertyValue("opacity")).toBe("");
      const touchMoveCalls = (
        addEventListenerSpy.mock.calls as Array<
          [string, unknown, boolean | AddEventListenerOptions | undefined]
        >
      ).filter(([type]) => type === "touchmove");
      expect(
        touchMoveCalls.some(
          ([, , options]) =>
            typeof options === "object" &&
            options !== null &&
            options.passive === false,
        ),
      ).toBe(true);
      expect(
        dragLayer()?.querySelector('[data-drop="trash"]'),
      ).toHaveTextContent("удалить");
      expect(
        dragLayer()?.querySelector('[data-drop="send"]'),
      ).toHaveTextContent("в чат");

      mockRect(chapterRow, { left: 0, top: 40, width: 300, height: 80 });
      moveTo(150, 80);
      expect(chapterRow).toHaveClass("over");
      expect(source).toHaveClass(DESK_DRAG_SOURCE_CLASS);
      touchRelease(150, 80);
      expect(dragLayer()).toBeNull();
      expect(source).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
    } finally {
      finishFakeTimers();
    }

    const toast = await screen.findByText("Текст добавлен в «Начало»");
    expect(toast.closest(".desk-toast")).toHaveAttribute("role", "status");
    expect(
      screen.getByRole("button", { name: "Отменить" }),
    ).toBeInTheDocument();
    const calls = server.attachCalls();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "formatted",
      target: { kind: "chapter", chapterId: CHAPTER_A1 },
    });
    expect(server.chapterById(CHAPTER_A1)?.text).toBe(
      "Первая строка.\n\nГотовый текст поезда.",
    );
    expect(
      screen.queryByRole("button", { name: "Открыть лист «Поезд»" }),
    ).toBeNull();
    expect(screen.queryByRole("group")).toBeNull();
    expect(server.deleteCalls()).toHaveLength(0);
  });

  it("touch-drag на карточку книги создаёт главу в конце и обновляет структуру", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard();
    await openBookList();
    const titleNode = await screen.findByText("Тихая книга", {
      selector: ".desk-book__title",
    });
    const bookHead = titleNode.closest("button");
    if (!(bookHead instanceof HTMLElement)) {
      throw new Error("Нет заголовка книги");
    }
    try {
      vi.useFakeTimers();
      await beginSheetDrag(source);
      dropOnElement(bookHead, { left: 0, top: 40, width: 300, height: 52 });
    } finally {
      finishFakeTimers();
    }

    await screen.findByText("Новая глава в «Тихая книга»");
    const calls = server.attachCalls();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "formatted",
      target: { kind: "newChapter", bookId: BOOK_A },
    });
    expect(server.base.chaptersByBook.get(BOOK_A)).toHaveLength(3);
    expect(server.base.chaptersByBook.get(BOOK_A)?.[2]).toMatchObject({
      title: "Поезд",
      position: 2,
    });
  });

  it("touch-drag на «＋ Новая книга» создаёт книгу с главой", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard();
    await openBookList();
    const addBook = screen.getByRole("button", { name: "＋ Новая книга" });
    expect(addBook).toHaveAttribute("data-drop", "newbook");
    try {
      vi.useFakeTimers();
      await beginSheetDrag(source);
      dropOnElement(addBook, { left: 0, top: 520, width: 300, height: 44 });
    } finally {
      finishFakeTimers();
    }

    await screen.findByText("Новая глава в «Моя первая книга»");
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

  it("touch-drag на облачко cloud открывает шторку выбора главы первой книги", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard();
    const cloud = screen.getByRole("button", { name: "Книги и главы" });
    expect(cloud).toHaveAttribute("data-drop", "cloud");
    try {
      vi.useFakeTimers();
      await beginSheetDrag(source);
      dropOnElement(cloud, { left: 0, top: 10, width: 300, height: 96 });
    } finally {
      finishFakeTimers();
    }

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
      within(picker).queryByRole("heading", { level: 3, name: "Вторая книга" }),
    ).toBeNull();
    expect(server.attachCalls()).toHaveLength(0);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
  });
});

describe("Touch-drag листа: корзина, «в чат» и автопрокрутка", () => {
  it("touch-drag в корзину открывает подтверждение, отмена возвращает фокус, удаление идёт только после «Удалить»", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard();
    const message = sheetDeleteConfirmMessage("Поезд");
    try {
      vi.useFakeTimers();
      await beginSheetDrag(source);
      dropOnRect('[data-drop="trash"]', {
        left: 200,
        top: 300,
        width: 86,
        height: 96,
      });
    } finally {
      finishFakeTimers();
    }

    let confirm = await screen.findByRole("group", { name: message });
    expect(confirm).toHaveClass("confirm-bar", "confirm-bar--danger");
    expect(server.deleteCalls()).toHaveLength(0);
    fireEvent.click(
      within(confirm).getByRole("button", {
        name: SHEET_DROP_TRASH_CANCEL_LABEL,
      }),
    );
    expect(screen.queryByRole("group", { name: message })).toBeNull();
    expect(source).toHaveFocus();
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);

    try {
      vi.useFakeTimers();
      await beginSheetDrag(source);
      dropOnRect('[data-drop="trash"]', {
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
      within(confirm).getByRole("button", {
        name: SHEET_DROP_TRASH_CONFIRM_LABEL,
      }),
    );
    await screen.findByText(SHEET_DROP_DELETED_TOAST);
    expect(server.deleteCalls()).toHaveLength(1);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
    expect(screen.queryByRole("button", { name: "Отменить" })).toBeNull();
  });

  it("touch-drag в «в чат» открывает шторку экспорта с целью-листом и не шлёт файл", async () => {
    vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard();
    try {
      vi.useFakeTimers();
      await beginSheetDrag(source);
      dropOnRect('[data-drop="send"]', {
        left: 300,
        top: 40,
        width: 78,
        height: 78,
      });
    } finally {
      finishFakeTimers();
    }

    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    expect(dialog.contains(document.activeElement)).toBe(true);
    await waitFor(() => {
      expect(
        document.querySelector(".export-sheet__preview")?.textContent ?? "",
      ).toContain("Будет отправлен: ");
    });
    expect(
      within(dialog).getByRole("button", { name: "Отправить файл" }),
    ).toBeInTheDocument();
    expect(server.calls.some((call) => call.path === "/api/export")).toBe(
      false,
    );
  });

  it("touch-drag у нижнего края списка книг автопрокручивает его и отменяется по touchcancel", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard();
    await openBookList();
    const bookList = document.getElementById("booklist");
    expect(bookList).not.toBeNull();
    mockRect(bookList!, { left: 0, top: 100, width: 320, height: 300 });
    bookList!.scrollTop = 100;
    try {
      vi.useFakeTimers();
      await beginSheetDrag(source);
      // Точка у нижней границы списка (в пределах 46 px от края).
      moveTo(150, 390);
      expect(bookList!.scrollTop).toBe(116);
      touchCancel(window, 150, 390);
      expect(dragLayer()).toBeNull();
      expect(source).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(server.attachCalls()).toHaveLength(0);
    } finally {
      finishFakeTimers();
    }
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
  });
});

describe("Быстрый свайп по ленте «Листы» сохраняет прокрутку", () => {
  it("вертикальный свайп >8 px до удержания не запускает drag, не вызывает preventDefault и отменяет long-press", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard();
    try {
      vi.useFakeTimers();
      const swipe = await quickTouchSwipe(source, 30, 430, 30, 350);
      expect(swipe.pointerDownAllowed).toBe(true);
      expect(swipe.touchStartAllowed).toBe(true);
      expect(swipe.pointerMoveAllowed).toBe(true);
      expect(swipe.touchMoveAllowed).toBe(true);
      expect(dragLayer()).toBeNull();
      expect(source).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(source.style.opacity).toBe("");
      await advanceTimers(520 + 100);
      expect(screen.queryByRole("dialog")).toBeNull();
      touchRelease(30, 350);
      expect(server.attachCalls()).toHaveLength(0);
    } finally {
      finishFakeTimers();
    }
  });

  it("не блокирует прокрутку через touch-action и overflow: контейнеры прокручиваются, drag-источники без touch-action: none", () => {
    expect(COMPONENTS_CSS).not.toMatch(/touch-action:\s*none/u);
    const ruleBody = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      const body = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(
        COMPONENTS_CSS,
      )?.[1];
      expect(body, selector).toBeDefined();
      return body ?? "";
    };
    for (const selector of [".desk-tray__panel", ".desk-booklist"]) {
      const body = ruleBody(selector);
      expect(body, selector).toMatch(/overflow-y:\s*auto/u);
      expect(body, selector).not.toMatch(/touch-action\s*:\s*none/u);
    }
    for (const selector of [
      ".desk-sheets__open",
      ".desk-book__head",
      ".desk-book__chapter",
    ]) {
      const body = ruleBody(selector);
      expect(body, selector).toMatch(/touch-action:\s*manipulation/u);
      expect(body, selector).not.toMatch(/touch-action\s*:\s*none/u);
    }
    expect(ruleBody(".long-press-target")).not.toMatch(/touch-action/u);
  });
});

describe("Карточка листа: long-press и короткий тап касанием", () => {
  it("долгое нажатие 520 мс без смещения открывает шторку действий и не запускает drag", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard();
    try {
      vi.useFakeTimers();
      touchPress(source, 30, 430);
      await advanceTimers(TOUCH_DRAG_HOLD_MS);
      await advanceTimers(
        DESK_DRAG_LONG_PRESS_MS - TOUCH_DRAG_HOLD_MS - 1,
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      await advanceTimers(1);
      const dialog = screen.getByRole("dialog", {
        name: "Название и действия",
      });
      expect(within(dialog).getByLabelText("Название")).toHaveValue("Поезд");
      expect(dragLayer()).toBeNull();
      expect(source).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(server.attachCalls()).toHaveLength(0);
      touchRelease(30, 430);
    } finally {
      finishFakeTimers();
    }
  });

  it("короткий тап касанием сохраняет основное действие и открывает лист", async () => {
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard();
    try {
      vi.useFakeTimers();
      touchPress(source, 30, 430);
      await advanceTimers(120);
      touchRelease(30, 430);
      fireEvent.click(source);
    } finally {
      finishFakeTimers();
    }
    const dialog = await screen.findByRole("dialog", { name: "Поезд" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(server.attachCalls()).toHaveLength(0);
  });
});
