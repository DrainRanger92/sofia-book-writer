import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { useLongPress } from "../../lib/use-long-press";
import {
  DESK_DRAG_GHOST_CLASS,
  DESK_DRAG_LIFT_PX,
  DESK_DRAG_LONG_PRESS_MS,
  DESK_DRAG_SOURCE_CLASS,
  DESK_DRAG_THRESHOLD_PX,
  DESK_INSERT_AFTER_CLASS,
  DESK_INSERT_BEFORE_CLASS,
  autoScrollAt,
  resolveDropTarget,
  type DeskDragKind,
} from "./dragGeometry";
import { DeskDragProvider } from "./DeskDragContext";
import { DragLayer } from "./DragLayer";
import { useDeskDrag } from "./useDeskDrag";

const SOURCE_DIR = import.meta.dirname;
const COMPONENTS_CSS = readFileSync(
  join(SOURCE_DIR, "../../styles/components.css"),
  "utf8",
);
const DRAG_SOURCES = [
  "dragGeometry.ts",
  "types.ts",
  "DeskDragContext.tsx",
  "DragLayer.tsx",
  "useDeskDrag.ts",
  "index.ts",
] as const;

function advance(ms: number): Promise<void> {
  return act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

function finishFakeTimers(): void {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
}

function pointerDown(
  target: Element,
  x = 20,
  y = 20,
  pointerId = 1,
): void {
  fireEvent.pointerDown(target, {
    button: 0,
    isPrimary: true,
    pointerId,
    clientX: x,
    clientY: y,
  });
}

function installElementFromPoint(
  handler: (x: number, y: number) => Element | null,
): () => void {
  const target = document as unknown as {
    elementFromPoint?: (x: number, y: number) => Element | null;
  };
  const original = target.elementFromPoint;
  const mock = vi.fn(handler);
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    writable: true,
    value: (x: number, y: number) => mock(x, y),
  });
  return () => {
    if (original === undefined) {
      delete target.elementFromPoint;
    } else {
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  };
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

interface DragButtonProps {
  readonly kind: DeskDragKind;
  readonly id: string;
  readonly title: string;
  readonly label: string;
  readonly drop?: string | undefined;
  readonly className?: string | undefined;
  readonly onPrimary?: () => void;
  readonly disabled?: boolean;
}

function DragButton({
  kind,
  id,
  title,
  label,
  drop,
  className,
  onPrimary,
  disabled,
}: DragButtonProps): ReactNode {
  const { triggerProps } = useDeskDrag({
    kind,
    id,
    title,
    primaryAction: onPrimary,
    disabled,
  });
  return (
    <button
      type="button"
      className={`desk-book__chapter long-press-target ${className ?? ""}`}
      data-drag={kind}
      data-id={id}
      data-drop={drop}
      disabled={disabled}
      {...triggerProps}
      onClick={onPrimary}
    >
      {label}
    </button>
  );
}

interface HarnessProps {
  readonly onPrimary?: () => void;
  readonly onDrop?: Parameters<typeof DeskDragProvider>[0]["onDrop"];
  readonly disabled?: boolean;
}

function Harness({
  onPrimary = vi.fn(),
  onDrop,
  disabled = false,
}: HarnessProps): ReactNode {
  return (
    <DeskDragProvider onDrop={onDrop}>
      <div
        className="desk-booklist"
        data-desk-scroll="booklist"
        data-testid="booklist"
      >
        <DragButton
          kind="book"
          id="book-1"
          title="Книга"
          label="Книга"
          drop="book"
          className="desk-book__head"
          onPrimary={onPrimary}
          disabled={disabled}
        />
        <button type="button" data-drop="cloud">
          Облако
        </button>
        <button type="button" data-drop="drafts">
          Листы
        </button>
        <button type="button" data-drop="newbook">
          Новая книга
        </button>
        <DragButton
          kind="chapter"
          id="ch-1"
          title="Глава 1"
          label="Глава 1"
          drop="chapter"
          onPrimary={onPrimary}
          disabled={disabled}
        />
        <DragButton
          kind="chapter"
          id="ch-2"
          title="Глава 2"
          label="Глава 2"
          drop="chapter"
          onPrimary={onPrimary}
          disabled={disabled}
        />
        <DragButton
          kind="sheet"
          id="sheet-1"
          title="Лист"
          label="Лист"
          onPrimary={onPrimary}
          disabled={disabled}
        />
      </div>
    </DeskDragProvider>
  );
}

interface HandleDragButtonProps {
  readonly id: string;
  readonly title: string;
  readonly bookId: string;
}

function HandleDragButton({
  id,
  title,
  bookId,
}: HandleDragButtonProps): ReactNode {
  const { triggerProps } = useDeskDrag({
    kind: "chapter",
    id,
    title,
    handle: true,
    bookId,
  });
  return (
    <button
      type="button"
      className="desk-book__grip-button long-press-target"
      aria-label={`Переставить главу «${title}»`}
      data-drag-handle="chapter"
      {...triggerProps}
    >
      ⋮⋮
    </button>
  );
}

function HandleHarness({
  onDrop,
}: {
  readonly onDrop?: Parameters<typeof DeskDragProvider>[0]["onDrop"];
}): ReactNode {
  return (
    <DeskDragProvider onDrop={onDrop}>
      <div className="desk-booklist" data-testid="handle-list">
        <div data-book-id="book-a">
          <div data-chapter-row="ch-1">
            <HandleDragButton id="ch-1" title="Глава 1" bookId="book-a" />
            <button type="button" data-drop="chapter" data-id="ch-1">
              Глава 1
            </button>
          </div>
          <div data-chapter-row="ch-2">
            <HandleDragButton id="ch-2" title="Глава 2" bookId="book-a" />
            <button type="button" data-drop="chapter" data-id="ch-2">
              Глава 2
            </button>
          </div>
        </div>
        <div data-book-id="book-b">
          <div data-chapter-row="ch-3">
            <button type="button" data-drop="chapter" data-id="ch-3">
              Чужая глава
            </button>
          </div>
        </div>
        <button type="button" data-drop="book" data-id="book-a">
          Книга A
        </button>
        <button type="button" data-drop="book" data-id="book-b">
          Книга B
        </button>
        <button type="button" data-drop="cloud">
          Облако
        </button>
        <button type="button" data-drop="drafts">
          Листы
        </button>
        <button type="button" data-drop="newbook">
          Новая книга
        </button>
      </div>
    </DeskDragProvider>
  );
}

function startHandleDrag(title = "Глава 1"): HTMLElement {
  const handle = screen.getByRole("button", {
    name: `Переставить главу «${title}»`,
  });
  mockRect(handle, { left: 0, top: 480, width: 44, height: 44 });
  pointerDown(handle, 20, 20);
  fireEvent.pointerMove(window, { clientX: 29, clientY: 20, pointerId: 1 });
  expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
  return handle;
}

function startChapterDrag(chapter = "Глава 1"): HTMLElement {
  const trigger = screen.getByRole("button", { name: chapter });
  mockRect(trigger, { left: 0, top: 480, width: 200, height: 44 });
  pointerDown(trigger, 20, 20);
  fireEvent.pointerMove(window, { clientX: 29, clientY: 20, pointerId: 1 });
  return trigger;
}

describe("useDeskDrag: удержание 520 мс и отмена", () => {
  it("удержание 520 мс без смещения не открывает шторку, а короткий тап сохраняет основное действие", async () => {
    vi.useFakeTimers();
    try {
      const onPrimary = vi.fn();
      render(<Harness onPrimary={onPrimary} />);
      const trigger = screen.getByRole("button", { name: "Глава 1" });
      expect(DESK_DRAG_LONG_PRESS_MS).toBe(520);
      expect(DESK_DRAG_THRESHOLD_PX).toBe(8);

      pointerDown(trigger, 20, 20);
      await advance(519);
      await advance(1);
      expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(onPrimary).not.toHaveBeenCalled();

      fireEvent.pointerUp(trigger);
      fireEvent.click(trigger);
      expect(onPrimary).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      finishFakeTimers();
    }
  });

  it("игнорирует события второго указателя: drag не стартует и не завершается", () => {
    const onDrop = vi.fn();
    const onPrimary = vi.fn();
    render(<Harness onDrop={onDrop} onPrimary={onPrimary} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    const target = screen.getByRole("button", { name: "Глава 2" });
    mockRect(trigger, { left: 0, top: 480, width: 200, height: 44 });
    mockRect(target, { left: 0, top: 100, width: 200, height: 40 });

    pointerDown(trigger, 20, 20, 1);
    fireEvent.pointerMove(window, {
      clientX: 200,
      clientY: 200,
      pointerId: 2,
    });
    fireEvent.pointerMove(trigger, {
      clientX: 200,
      clientY: 200,
      pointerId: 2,
    });
    fireEvent.pointerUp(trigger, {
      clientX: 200,
      clientY: 200,
      pointerId: 2,
    });
    fireEvent.pointerCancel(trigger, { pointerId: 2 });

    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
    expect(onDrop).not.toHaveBeenCalled();

    // Первый указатель продолжает работать: смещение >8 px начинает drag.
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
    fireEvent.pointerUp(window, { clientX: 50, clientY: 110, pointerId: 1 });
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it("не завершает и не двигает drag первого указателя событиями второго", () => {
    const onDrop = vi.fn();
    render(<Harness onDrop={onDrop} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    const target = screen.getByRole("button", { name: "Глава 2" });
    mockRect(trigger, { left: 0, top: 480, width: 200, height: 44 });
    mockRect(target, { left: 0, top: 100, width: 200, height: 40 });

    pointerDown(trigger, 20, 20, 1);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    const layer = document.querySelector<HTMLElement>("[data-desk-drag-layer]");
    expect(layer).not.toBeNull();
    const ghost = layer?.querySelector<HTMLElement>(`.${DESK_DRAG_GHOST_CLASS}`);
    expect(ghost).not.toBeNull();
    const left = ghost?.style.left;
    const top = ghost?.style.top;

    fireEvent.pointerMove(window, { clientX: 160, clientY: 340, pointerId: 2 });
    fireEvent.pointerMove(trigger, { clientX: 160, clientY: 340, pointerId: 2 });
    fireEvent.pointerUp(window, { clientX: 160, clientY: 340, pointerId: 2 });
    fireEvent.pointerCancel(window, { pointerId: 2 });

    expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
    expect(ghost?.style.left).toBe(left);
    expect(ghost?.style.top).toBe(top);
    expect(onDrop).not.toHaveBeenCalled();

    // Первый указатель завершает жест как обычно; тело главы не показывает
    // ins-before/ins-after и не применяет перестановку.
    fireEvent.pointerMove(window, { clientX: 50, clientY: 110, pointerId: 1 });
    expect(target).toHaveClass("over");
    expect(target).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
    expect(target).not.toHaveClass(DESK_INSERT_AFTER_CLASS);
    fireEvent.pointerUp(window, { clientX: 50, clientY: 110, pointerId: 1 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(onDrop).toHaveBeenCalledTimes(1);
    const result = onDrop.mock.calls[0]?.[0] as
      | { drop: { zone: string; id: string | null; insert: string | null } }
      | undefined;
    expect(result?.drop).toMatchObject({
      zone: "chapter",
      id: "ch-2",
      insert: null,
    });
  });

  it("смещение до 8 px не начинает drag, больше 8 px начинает; pointerup/cancel/leave/blur очищают состояние", async () => {
    vi.useFakeTimers();
    try {
      const onDrop = vi.fn();
      render(<Harness onDrop={onDrop} />);
      const trigger = screen.getByRole("button", { name: "Глава 1" });
      mockRect(trigger, { left: 0, top: 0, width: 200, height: 44 });

      // Смещение ровно 8 px drag не начинает.
      pointerDown(trigger, 20, 20);
      fireEvent.pointerMove(trigger, { clientX: 28, clientY: 20 });
      await advance(520);
      expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
      fireEvent.pointerUp(trigger);

      // Движение больше порога переводит в drag.
      pointerDown(trigger, 20, 20);
      fireEvent.pointerMove(window, { clientX: 29, clientY: 20, pointerId: 1 });
      expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
      fireEvent.pointerUp(window, { clientX: 29, clientY: 20, pointerId: 1 });
      expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();

      pointerDown(trigger, 20, 20);
      fireEvent.pointerMove(window, { clientX: 29, clientY: 20, pointerId: 1 });
      fireEvent.pointerCancel(trigger);
      expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();

      pointerDown(trigger, 20, 20);
      fireEvent.pointerMove(window, { clientX: 29, clientY: 20, pointerId: 1 });
      fireEvent.pointerLeave(trigger);
      expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
      expect(trigger).toHaveClass(DESK_DRAG_SOURCE_CLASS);
      fireEvent.pointerUp(window, { clientX: 29, clientY: 20, pointerId: 1 });

      pointerDown(trigger, 20, 20);
      fireEvent.pointerMove(window, { clientX: 29, clientY: 20, pointerId: 1 });
      fireEvent.blur(window);
      expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    } finally {
      finishFakeTimers();
    }
  });

  it("короткий тап и Enter/Space сохраняют основное действие, долгие Enter/Space не открывают шторку", async () => {
    vi.useFakeTimers();
    try {
      const onPrimary = vi.fn();
      render(<Harness onPrimary={onPrimary} />);
      const trigger = screen.getByRole("button", { name: "Глава 1" });

      pointerDown(trigger, 20, 20);
      await advance(120);
      fireEvent.pointerUp(trigger);
      fireEvent.click(trigger);
      expect(onPrimary).toHaveBeenCalledTimes(1);

      fireEvent.keyDown(trigger, { key: "Enter" });
      fireEvent.keyUp(trigger, { key: "Enter" });
      expect(onPrimary).toHaveBeenCalledTimes(2);

      fireEvent.keyDown(trigger, { key: " " });
      fireEvent.keyUp(trigger, { key: " " });
      expect(onPrimary).toHaveBeenCalledTimes(3);

      // Долгий Enter не открывает шторку и не добавляет клавиатурных альтернатив.
      fireEvent.keyDown(trigger, { key: "Enter" });
      await advance(520);
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.keyUp(trigger, { key: "Enter" });
      expect(onPrimary).toHaveBeenCalledTimes(4);
      fireEvent.keyDown(trigger, { key: "F10", shiftKey: true });
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.keyDown(trigger, { key: "ContextMenu" });
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      finishFakeTimers();
    }
  });

  it("подавляет click после завершённого drag, но не после обычного тапа", () => {
    const onPrimary = vi.fn();
    render(<Harness onPrimary={onPrimary} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    mockRect(trigger, { left: 0, top: 480, width: 200, height: 44 });

    pointerDown(trigger, 20, 20);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 31, clientY: 20, pointerId: 1 });
    fireEvent.click(trigger);
    expect(onPrimary).not.toHaveBeenCalled();

    pointerDown(trigger, 20, 20);
    fireEvent.pointerUp(trigger);
    fireEvent.click(trigger);
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });
});

describe("useDeskDrag: ручка порядка главы", () => {
  it("показывает ins-before/ins-after только на главах своей книги и возвращает handle в drop-результате", () => {
    const onDrop = vi.fn();
    render(<HandleHarness onDrop={onDrop} />);
    const first = screen.getByRole("button", { name: "Глава 1" });
    const second = screen.getByRole("button", { name: "Глава 2" });
    const foreign = screen.getByRole("button", { name: "Чужая глава" });
    mockRect(first, { left: 0, top: 100, width: 200, height: 40 });
    mockRect(second, { left: 0, top: 150, width: 200, height: 40 });
    mockRect(foreign, { left: 0, top: 200, width: 200, height: 40 });

    const handle = startHandleDrag();
    // Своя строка не цель вставки: индикатора и подсветки на ней нет.
    fireEvent.pointerMove(window, { clientX: 50, clientY: 106, pointerId: 1 });
    expect(first).not.toHaveClass("over");
    expect(first).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
    expect(first).not.toHaveClass(DESK_INSERT_AFTER_CLASS);
    fireEvent.pointerMove(window, { clientX: 50, clientY: 156, pointerId: 1 });
    expect(second).toHaveClass("over", DESK_INSERT_BEFORE_CLASS);
    expect(second).not.toHaveClass(DESK_INSERT_AFTER_CLASS);
    fireEvent.pointerMove(window, { clientX: 50, clientY: 184, pointerId: 1 });
    expect(second).toHaveClass("over", DESK_INSERT_AFTER_CLASS);
    expect(second).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);

    // Чужая книга: ни подсветки, ни индикатора вставки.
    fireEvent.pointerMove(window, { clientX: 50, clientY: 210, pointerId: 1 });
    expect(second).not.toHaveClass("over");
    expect(second).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
    expect(second).not.toHaveClass(DESK_INSERT_AFTER_CLASS);
    expect(foreign).not.toHaveClass("over");
    expect(foreign).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
    expect(foreign).not.toHaveClass(DESK_INSERT_AFTER_CLASS);

    // Возврат на свою строку снова даёт индикатор, drop передаёт handle.
    fireEvent.pointerMove(window, { clientX: 50, clientY: 184, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 50, clientY: 184, pointerId: 1 });
    expect(handle).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
    expect(onDrop).toHaveBeenCalledTimes(1);
    const result = onDrop.mock.calls[0]?.[0] as
      | {
          item: { kind: string; id: string; handle?: boolean; bookId?: string };
          drop: { zone: string; id: string | null; insert: string | null };
        }
      | undefined;
    expect(result?.item).toMatchObject({
      kind: "chapter",
      id: "ch-1",
      handle: true,
      bookId: "book-a",
    });
    expect(result?.drop).toMatchObject({
      zone: "chapter",
      id: "ch-2",
      insert: "after",
    });
  });

  it("отменяет drop ручки в корзину, чат, книгу, облачко, листы и новую книгу", () => {
    const onDrop = vi.fn();
    render(<HandleHarness onDrop={onDrop} />);
    const bookA = screen.getByRole("button", { name: "Книга A" });
    const bookB = screen.getByRole("button", { name: "Книга B" });
    const cloud = screen.getByRole("button", { name: "Облако" });
    const drafts = screen.getByRole("button", { name: "Листы" });
    const newbook = screen.getByRole("button", { name: "Новая книга" });
    mockRect(bookA, { left: 0, top: 100, width: 200, height: 40 });
    mockRect(bookB, { left: 0, top: 150, width: 200, height: 40 });
    mockRect(cloud, { left: 0, top: 200, width: 200, height: 40 });
    mockRect(drafts, { left: 0, top: 250, width: 200, height: 40 });
    mockRect(newbook, { left: 0, top: 300, width: 200, height: 40 });

    startHandleDrag();
    const layer = document.querySelector<HTMLElement>(
      "[data-desk-drag-layer]",
    )!;
    // При drag за ручку корзина и «в чат» не рендерятся и не становятся целями.
    expect(layer.querySelector('[data-drop="trash"]')).toBeNull();
    expect(layer.querySelector('[data-drop="send"]')).toBeNull();

    for (const [element, x, y] of [
      [bookA, 50, 120],
      [bookB, 50, 170],
      [cloud, 50, 220],
      [drafts, 50, 270],
      [newbook, 50, 320],
      [layer, 240, 340],
      [layer, 350, 70],
    ] as const) {
      fireEvent.pointerMove(window, { clientX: x, clientY: y, pointerId: 1 });
      expect(element).not.toHaveClass("over");
      expect(element).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
      expect(element).not.toHaveClass(DESK_INSERT_AFTER_CLASS);
    }
    fireEvent.pointerUp(window, { clientX: 50, clientY: 320, pointerId: 1 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("отменяет бросок ручки в корзину/«в чат», даже если под ними строка своей книги", () => {
    const onDrop = vi.fn();
    render(<HandleHarness onDrop={onDrop} />);
    const second = screen.getByRole("button", { name: "Глава 2" });
    startHandleDrag();
    // Строка своей книги лежит под координатами бывших зон слоя.
    mockRect(second, { left: 0, top: 30, width: 420, height: 400 });
    const layer = document.querySelector<HTMLElement>(
      "[data-desk-drag-layer]",
    )!;
    const trash = document.createElement("div");
    trash.dataset.drop = "trash";
    const send = document.createElement("div");
    send.dataset.drop = "send";
    layer.append(trash, send);
    mockRect(trash, { left: 200, top: 300, width: 86, height: 96 });
    mockRect(send, { left: 300, top: 40, width: 78, height: 78 });
    const restore = installElementFromPoint(() => second);
    try {
      expect(
        resolveDropTarget(220, 320, {
          kind: "chapter",
          id: "ch-1",
          handle: true,
          bookId: "book-a",
        }),
      ).toBeNull();
      expect(
        resolveDropTarget(320, 60, {
          kind: "chapter",
          id: "ch-1",
          handle: true,
          bookId: "book-a",
        }),
      ).toBeNull();

      for (const [x, y] of [
        [220, 320],
        [320, 60],
      ] as const) {
        fireEvent.pointerMove(window, { clientX: x, clientY: y, pointerId: 1 });
        expect(second).not.toHaveClass("over");
        expect(second).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
        expect(second).not.toHaveClass(DESK_INSERT_AFTER_CLASS);
        expect(trash).not.toHaveClass("over");
        expect(send).not.toHaveClass("over");
      }
      fireEvent.pointerUp(window, { clientX: 320, clientY: 60, pointerId: 1 });
      expect(onDrop).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("resolveDropTarget различает ручку и тело: insert только у ручки своей книги", () => {
    render(<HandleHarness />);
    const first = screen.getByRole("button", { name: "Глава 1" });
    const second = screen.getByRole("button", { name: "Глава 2" });
    const foreign = screen.getByRole("button", { name: "Чужая глава" });
    mockRect(first, { left: 0, top: 100, width: 200, height: 40 });
    mockRect(second, { left: 0, top: 150, width: 200, height: 40 });
    mockRect(foreign, { left: 0, top: 200, width: 200, height: 40 });

    const before = resolveDropTarget(50, 156, {
      kind: "chapter",
      id: "ch-1",
      handle: true,
      bookId: "book-a",
    });
    expect(before).toMatchObject({
      zone: "chapter",
      id: "ch-2",
      insert: "before",
    });
    expect(
      resolveDropTarget(50, 184, {
        kind: "chapter",
        id: "ch-1",
        handle: true,
        bookId: "book-a",
      })?.insert,
    ).toBe("after");
    expect(
      resolveDropTarget(50, 210, {
        kind: "chapter",
        id: "ch-1",
        handle: true,
        bookId: "book-a",
      }),
    ).toBeNull();
    expect(
      resolveDropTarget(50, 156, {
        kind: "chapter",
        id: "ch-1",
        handle: true,
        bookId: "book-b",
      }),
    ).toBeNull();
    expect(
      resolveDropTarget(50, 110, {
        kind: "chapter",
        id: "ch-1",
        handle: true,
        bookId: "book-a",
      }),
    ).toBeNull();
    expect(
      resolveDropTarget(50, 156, {
        kind: "chapter",
        id: "ch-1",
      })?.insert,
    ).toBeNull();
  });

  it("находит главу по колонке ручки при раздельных rect ручки и тела, строит ghost строки и не рисует зоны", () => {
    const onDrop = vi.fn();
    render(<HandleHarness onDrop={onDrop} />);
    const firstHandle = screen.getByRole("button", {
      name: "Переставить главу «Глава 1»",
    });
    const secondHandle = screen.getByRole("button", {
      name: "Переставить главу «Глава 2»",
    });
    const firstBody = screen.getByRole("button", { name: "Глава 1" });
    const secondBody = screen.getByRole("button", { name: "Глава 2" });
    // Реальная вёрстка 390×844: ручка — левая колонка, тело — правее.
    mockRect(firstHandle, { left: 38, top: 277, width: 44, height: 48 });
    mockRect(firstBody, { left: 86, top: 277, width: 218, height: 48 });
    mockRect(secondHandle, { left: 38, top: 333, width: 44, height: 48 });
    mockRect(secondBody, { left: 86, top: 333, width: 218, height: 48 });

    // Старт за ручку первой главы, движение вниз по её колонке (x≈60).
    pointerDown(firstHandle, 60, 300);
    fireEvent.pointerMove(window, { clientX: 60, clientY: 320, pointerId: 1 });
    const layer = document.querySelector<HTMLElement>(
      "[data-desk-drag-layer]",
    );
    expect(layer).not.toBeNull();
    // Ghost — вся строка главы (тело строки), а не плитка-ручка с точками.
    const ghost = layer?.querySelector<HTMLElement>(
      `.${DESK_DRAG_GHOST_CLASS}`,
    );
    expect(ghost).toHaveTextContent("Глава 1");
    const clone = ghost?.firstElementChild as HTMLElement | null;
    expect(clone).not.toBeNull();
    expect(clone).not.toBe(firstHandle);
    expect(clone?.querySelector('[data-icon="drag_indicator"]')).toBeNull();
    expect(clone?.textContent).not.toContain("⋮⋮");
    expect(ghost?.style.width).toBe("218px");
    expect(ghost?.style.height).toBe("48px");
    // Зоны корзины/«в чат» у ручки не рендерятся.
    expect(layer?.querySelector('[data-drop="trash"]')).toBeNull();
    expect(layer?.querySelector('[data-drop="send"]')).toBeNull();

    // Своя строка — no-op без подсветки.
    expect(firstBody).not.toHaveClass("over");
    expect(firstBody).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
    // Колонка ручки второй главы: верхняя половина — ins-before.
    fireEvent.pointerMove(window, { clientX: 60, clientY: 345, pointerId: 1 });
    expect(secondBody).toHaveClass("over", DESK_INSERT_BEFORE_CLASS);
    expect(secondBody).not.toHaveClass(DESK_INSERT_AFTER_CLASS);
    // Нижняя половина той же колонки — ins-after.
    fireEvent.pointerMove(window, { clientX: 60, clientY: 375, pointerId: 1 });
    expect(secondBody).toHaveClass("over", DESK_INSERT_AFTER_CLASS);
    expect(secondBody).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
    fireEvent.pointerUp(window, { clientX: 60, clientY: 375, pointerId: 1 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(onDrop).toHaveBeenCalledTimes(1);
    const result = onDrop.mock.calls[0]?.[0] as
      | {
          item: { kind: string; id: string; handle?: boolean };
          drop: { zone: string; id: string | null; insert: string | null };
        }
      | undefined;
    expect(result?.item).toMatchObject({
      kind: "chapter",
      id: "ch-1",
      handle: true,
    });
    expect(result?.drop).toMatchObject({
      zone: "chapter",
      id: "ch-2",
      insert: "after",
    });

    // В браузере elementFromPoint над ручкой (svg/кнопка) тоже даёт цель
    // строки своей книги, а не пустой drop.
    const restore = installElementFromPoint(() => secondHandle);
    try {
      expect(
        resolveDropTarget(60, 345, {
          kind: "chapter",
          id: "ch-1",
          handle: true,
          bookId: "book-a",
        }),
      ).toMatchObject({ zone: "chapter", id: "ch-2", insert: "before" });
    } finally {
      restore();
    }
  });
});

describe("useDeskDrag: ghost, зоны, индикаторы и автопрокрутка", () => {
  it("рисует ghost в портале с подъёмом −46 px, приглушает исходник и показывает корзину и «в чат»", () => {
    const onDrop = vi.fn();
    render(<Harness onDrop={onDrop} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    mockRect(trigger, { left: 10, top: 400, width: 180, height: 48 });

    pointerDown(trigger, 30, 420);
    // До порога drag не стартует.
    fireEvent.pointerMove(window, { clientX: 38, clientY: 420, pointerId: 1 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);

    fireEvent.pointerMove(window, { clientX: 70, clientY: 460, pointerId: 1 });
    const layer = document.querySelector<HTMLElement>(
      "[data-desk-drag-layer]",
    );
    expect(layer).not.toBeNull();
    expect(layer?.parentElement).toBe(document.body);
    const ghost = layer?.querySelector<HTMLElement>(`.${DESK_DRAG_GHOST_CLASS}`);
    expect(ghost).not.toBeNull();
    expect(ghost).toHaveTextContent("Глава 1");
    // Drag стартует в точке пересечения порога: ghost встаёт на место исходника
    // с подъёмом −46 px, затем следует за пальцем дельтой.
    expect(ghost?.style.left).toBe("10px");
    expect(ghost?.style.top).toBe(`${400 - DESK_DRAG_LIFT_PX}px`);
    expect(ghost?.style.width).toBe("180px");
    expect(ghost?.style.height).toBe("48px");
    expect(ghost).toHaveAttribute("aria-hidden", "true");
    // Клон не дублирует id/drop-атрибуты и не попадает в tab-порядок.
    expect(ghost?.querySelector("[data-drop],[data-drag],[id]")).toBeNull();
    // Ghost не наследует приглушение исходника (`drag-src` + inline opacity).
    const clone = ghost?.firstElementChild as HTMLElement | null;
    expect(clone).not.toBeNull();
    expect(clone).toHaveClass("desk-drag-ghost__content");
    expect(clone).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
    expect(clone?.style.opacity).toBe("");

    fireEvent.pointerMove(window, { clientX: 100, clientY: 500, pointerId: 1 });
    const moved = layer?.querySelector<HTMLElement>(`.${DESK_DRAG_GHOST_CLASS}`);
    expect(moved?.style.left).toBe("40px");
    expect(moved?.style.top).toBe(`${500 - 60 - DESK_DRAG_LIFT_PX}px`);

    expect(trigger).toHaveClass(DESK_DRAG_SOURCE_CLASS);
    expect(trigger.style.opacity).toBe("0.32");

    const trash = layer?.querySelector<HTMLElement>('[data-drop="trash"]');
    const send = layer?.querySelector<HTMLElement>('[data-drop="send"]');
    expect(trash).not.toBeNull();
    expect(send).not.toBeNull();
    expect(trash).toHaveTextContent("удалить");
    expect(send).toHaveTextContent("в чат");
    expect(trash).toHaveClass("desk-dropzone", "desk-dropzone--trash");
    expect(send).toHaveClass("desk-dropzone", "desk-dropzone--send");
  });

  it("определяет зоны броска и активную подсветку, а тело главы не показывает ins-before/ins-after", () => {
    const onDrop = vi.fn();
    render(<Harness onDrop={onDrop} />);
    const first = screen.getByRole("button", { name: "Глава 1" });
    const second = screen.getByRole("button", { name: "Глава 2" });
    mockRect(first, { left: 0, top: 400, width: 200, height: 44 });
    mockRect(second, { left: 0, top: 100, width: 200, height: 40 });

    const trigger = startChapterDrag();
    expect(trigger).toBe(first);
    const layer = document.querySelector<HTMLElement>("[data-desk-drag-layer]")!;
    const trash = layer.querySelector<HTMLElement>('[data-drop="trash"]')!;
    const send = layer.querySelector<HTMLElement>('[data-drop="send"]')!;
    mockRect(trash, { left: 200, top: 300, width: 86, height: 96 });
    mockRect(send, { left: 300, top: 40, width: 78, height: 78 });

    // Тело главы над строкой главы подсвечивает зону, но не показывает
    // ins-before/ins-after: порядок меняет только ручка (T-003).
    fireEvent.pointerMove(window, { clientX: 50, clientY: 110, pointerId: 1 });
    expect(second).toHaveClass("over");
    expect(second).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
    expect(second).not.toHaveClass(DESK_INSERT_AFTER_CLASS);
    expect(trash).not.toHaveClass("over");

    fireEvent.pointerMove(window, { clientX: 50, clientY: 135, pointerId: 1 });
    expect(second).toHaveClass("over");
    expect(second).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
    expect(second).not.toHaveClass(DESK_INSERT_AFTER_CLASS);

    // Корзина: подсветка --accent-soft-2 и снятие подсветки со строки.
    fireEvent.pointerMove(window, { clientX: 220, clientY: 320, pointerId: 1 });
    expect(trash).toHaveClass("over");
    expect(trash).toHaveAttribute("data-zone-active", "true");
    expect(second).not.toHaveClass("over");
    expect(second).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
    expect(second).not.toHaveClass(DESK_INSERT_AFTER_CLASS);

    // Зона «в чат».
    fireEvent.pointerMove(window, { clientX: 320, clientY: 60, pointerId: 1 });
    expect(send).toHaveClass("over");
    expect(send).toHaveAttribute("data-zone-active", "true");
    expect(trash).not.toHaveClass("over");

    fireEvent.pointerUp(window, { clientX: 320, clientY: 60, pointerId: 1 });
    expect(onDrop).toHaveBeenCalledTimes(1);
    const result = onDrop.mock.calls[0]?.[0] as
      | { item: { kind: string; id: string }; drop: { zone: string } }
      | undefined;
    expect(result?.item).toMatchObject({ kind: "chapter", id: "ch-1" });
    expect(result?.drop.zone).toBe("send");
  });

  it("книга бросается только в корзину и «В чат»: чужие зоны игнорируются и не подсвечиваются", () => {
    const onDrop = vi.fn();
    render(<Harness onDrop={onDrop} />);
    const book = screen.getByRole("button", { name: "Книга" });
    const chapter = screen.getByRole("button", { name: "Глава 2" });
    const cloud = screen.getByRole("button", { name: "Облако" });
    const drafts = screen.getByRole("button", { name: "Листы" });
    const newbook = screen.getByRole("button", { name: "Новая книга" });
    mockRect(book, { left: 0, top: 480, width: 200, height: 44 });
    mockRect(chapter, { left: 0, top: 200, width: 200, height: 44 });
    mockRect(cloud, { left: 0, top: 20, width: 200, height: 44 });
    mockRect(drafts, { left: 0, top: 400, width: 200, height: 44 });
    mockRect(newbook, { left: 0, top: 300, width: 200, height: 44 });

    pointerDown(book, 20, 20);
    fireEvent.pointerMove(window, { clientX: 29, clientY: 20, pointerId: 1 });
    const layer = document.querySelector<HTMLElement>(
      "[data-desk-drag-layer]",
    )!;
    const trash = layer.querySelector<HTMLElement>('[data-drop="trash"]')!;
    const send = layer.querySelector<HTMLElement>('[data-drop="send"]')!;
    mockRect(trash, { left: 220, top: 300, width: 86, height: 96 });
    mockRect(send, { left: 320, top: 40, width: 78, height: 78 });

    for (const [element, x, y] of [
      [chapter, 50, 220],
      [cloud, 50, 40],
      [drafts, 50, 420],
      [newbook, 50, 320],
    ] as const) {
      fireEvent.pointerMove(window, { clientX: x, clientY: y, pointerId: 1 });
      expect(element).not.toHaveClass("over");
      expect(element).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);
      expect(element).not.toHaveClass(DESK_INSERT_AFTER_CLASS);
      expect(trash).not.toHaveClass("over");
      expect(send).not.toHaveClass("over");
    }
    // Бросок на чужую зону книгу не меняет и onDrop не вызывает.
    fireEvent.pointerMove(window, { clientX: 50, clientY: 420, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 50, clientY: 420, pointerId: 1 });
    expect(onDrop).not.toHaveBeenCalled();
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();

    // Разрешённые зоны: «В чат» и корзина.
    pointerDown(book, 20, 20);
    fireEvent.pointerMove(window, { clientX: 29, clientY: 20, pointerId: 1 });
    const layer2 = document.querySelector<HTMLElement>(
      "[data-desk-drag-layer]",
    )!;
    const trash2 = layer2.querySelector<HTMLElement>('[data-drop="trash"]')!;
    const send2 = layer2.querySelector<HTMLElement>('[data-drop="send"]')!;
    mockRect(trash2, { left: 220, top: 300, width: 86, height: 96 });
    mockRect(send2, { left: 320, top: 40, width: 78, height: 78 });
    fireEvent.pointerMove(window, { clientX: 350, clientY: 70, pointerId: 1 });
    expect(send2).toHaveClass("over");
    expect(trash2).not.toHaveClass("over");
    fireEvent.pointerUp(window, { clientX: 350, clientY: 70, pointerId: 1 });
    expect(onDrop).toHaveBeenCalledTimes(1);
    const result = onDrop.mock.calls[0]?.[0] as
      | { item: { kind: string; id: string }; drop: { zone: string } }
      | undefined;
    expect(result?.item).toMatchObject({ kind: "book", id: "book-1" });
    expect(result?.drop.zone).toBe("send");
  });

  it("разрешает все семь зон броска по координатам и игнорирует скрытые/свою строку", () => {
    render(
      <div>
        <button type="button" data-drop="chapter" data-id="c1">
          c1
        </button>
        <button type="button" data-drop="book" data-id="b1">
          b1
        </button>
        <button type="button" data-drop="drafts">
          drafts
        </button>
        <button type="button" data-drop="trash">
          trash
        </button>
        <button type="button" data-drop="send">
          send
        </button>
        <button type="button" data-drop="cloud">
          cloud
        </button>
        <button type="button" data-drop="newbook">
          newbook
        </button>
        <button type="button" data-drop="book" data-id="hidden" hidden>
          hidden
        </button>
      </div>,
    );

    const specs: ReadonlyArray<[string, string]> = [
      ['[data-drop="chapter"]', "chapter"],
      ['[data-drop="book"]:not([hidden])', "book"],
      ['[data-drop="drafts"]', "drafts"],
      ['[data-drop="trash"]', "trash"],
      ['[data-drop="send"]', "send"],
      ['[data-drop="cloud"]', "cloud"],
      ['[data-drop="newbook"]', "newbook"],
    ];
    for (const [index, [selector, zone]] of specs.entries()) {
      const element = document.querySelector<HTMLElement>(selector)!;
      const top = index * 100;
      mockRect(element, { left: 0, top, width: 80, height: 80 });
      expect(resolveDropTarget(10, top + 10)?.zone).toBe(zone);
    }
    // Скрытая зона не выбирается даже в своей области (rect по умолчанию 0).
    expect(resolveDropTarget(10, 10)?.id).not.toBe("hidden");
    // Тело главы: своя строка — не цель и индикатор не появляется; на
    // чужой строке (без известной книги) цель есть, но без ins-*.
    expect(
      resolveDropTarget(10, 10, { kind: "chapter", id: "c1" }),
    ).toBeNull();
    expect(
      resolveDropTarget(10, 10, { kind: "chapter", id: "other" })?.insert,
    ).toBeNull();
    // Книга не находит чужих зон: только корзина и «в чат».
    expect(resolveDropTarget(10, 10, { kind: "book", id: "b1" })).toBeNull();
  });

  it("в браузере зоны DragLayer приоритетнее элемента под pointer-events: none", () => {
    const onDrop = vi.fn();
    render(<Harness onDrop={onDrop} />);
    const chapter = screen.getByRole("button", { name: "Глава 2" });
    mockRect(chapter, { left: 0, top: 300, width: 300, height: 120 });
    startChapterDrag();
    const layer = document.querySelector<HTMLElement>("[data-desk-drag-layer]")!;
    const trash = layer.querySelector<HTMLElement>('[data-drop="trash"]')!;
    const send = layer.querySelector<HTMLElement>('[data-drop="send"]')!;
    mockRect(trash, { left: 200, top: 300, width: 86, height: 96 });
    mockRect(send, { left: 300, top: 40, width: 78, height: 78 });
    const restore = installElementFromPoint(() => chapter);
    try {
      // Корзина/«в чат» лежат в слое с pointer-events: none, и
      // elementFromPoint возвращает строку под ними — выбирается слой.
      expect(resolveDropTarget(220, 320)?.zone).toBe("trash");
      expect(resolveDropTarget(220, 320)?.element).toBe(trash);
      expect(resolveDropTarget(320, 60)?.zone).toBe("send");
      expect(resolveDropTarget(320, 60)?.element).toBe(send);

      fireEvent.pointerMove(window, {
        clientX: 220,
        clientY: 320,
        pointerId: 1,
      });
      expect(trash).toHaveClass("over");
      expect(chapter).not.toHaveClass("over");
      fireEvent.pointerUp(window, {
        clientX: 220,
        clientY: 320,
        pointerId: 1,
      });
      expect(onDrop).toHaveBeenCalledTimes(1);
      const result = onDrop.mock.calls[0]?.[0] as
        | { drop: { zone: string; element: HTMLElement } }
        | undefined;
      expect(result?.drop.zone).toBe("trash");
      expect(result?.drop.element).toBe(trash);
    } finally {
      restore();
    }
  });

  it("в браузере вне слоя DragLayer выбирает верхний элемент под пальцем", () => {
    render(
      <div>
        <button type="button" data-drop="chapter" data-id="c1">
          <span>c1</span>
        </button>
      </div>,
    );
    const chapter = document.querySelector<HTMLElement>(
      '[data-drop="chapter"]',
    )!;
    const inner = chapter.querySelector("span")!;
    // Прямоугольник не содержит точку: результат даёт только elementFromPoint.
    mockRect(chapter, { left: 100, top: 100, width: 80, height: 80 });
    const restore = installElementFromPoint(() => inner);
    try {
      const target = resolveDropTarget(10, 10, { kind: "chapter", id: "other" });
      expect(target?.zone).toBe("chapter");
      expect(target?.element).toBe(chapter);
      expect(target?.id).toBe("c1");
    } finally {
      restore();
    }
  });

  it("автопрокручивает список у верхнего и нижнего края и не трогает вне краёв", () => {
    render(<Harness />);
    const list = screen.getByTestId("booklist");
    Object.defineProperty(list, "scrollHeight", {
      configurable: true,
      value: 1000,
    });
    Object.defineProperty(list, "clientHeight", {
      configurable: true,
      value: 200,
    });
    mockRect(list, { left: 0, top: 100, width: 300, height: 200 });
    list.scrollTop = 100;

    const topHit = autoScrollAt(50, 110, document);
    expect(topHit?.direction).toBe(-1);
    expect(list.scrollTop).toBe(84);

    const bottomHit = autoScrollAt(50, 290, document);
    expect(bottomHit?.direction).toBe(1);
    expect(list.scrollTop).toBe(100);

    // Между краями и вне горизонтальной области скролл не меняется.
    expect(autoScrollAt(50, 200, document)).toBeNull();
    expect(autoScrollAt(500, 110, document)).toBeNull();
    expect(list.scrollTop).toBe(100);

    // Верхний край не уводит scrollTop в минус.
    list.scrollTop = 4;
    expect(autoScrollAt(50, 100, document)?.delta).toBe(-16);
    expect(list.scrollTop).toBe(0);
  });

  it("автопрокручивает список во время drag у края", () => {
    render(<Harness />);
    const list = screen.getByTestId("booklist");
    Object.defineProperty(list, "scrollHeight", {
      configurable: true,
      value: 1000,
    });
    Object.defineProperty(list, "clientHeight", {
      configurable: true,
      value: 200,
    });
    mockRect(list, { left: 0, top: 100, width: 300, height: 200 });
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    mockRect(trigger, { left: 0, top: 480, width: 200, height: 44 });
    list.scrollTop = 100;

    pointerDown(trigger, 20, 20);
    fireEvent.pointerMove(window, { clientX: 50, clientY: 115, pointerId: 1 });
    // Первый pointermove запустил drag и сразу применил автопрокрутку.
    expect(list.scrollTop).toBe(84);
    fireEvent.pointerUp(window, { clientX: 50, clientY: 115, pointerId: 1 });
  });
});

describe("useDeskDrag: отмена, потеря указателя, контекстное меню и клавиатура", () => {
  it("очищает drag при Escape, pointercancel, потере указателя и размонтировании", () => {
    const { unmount } = render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    mockRect(trigger, { left: 0, top: 480, width: 200, height: 44 });
    trigger.focus();

    pointerDown(trigger, 20, 20);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    expect(trigger).toHaveClass(DESK_DRAG_SOURCE_CLASS);
    expect(trigger.style.opacity).toBe("0.32");
    expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
    expect(trigger.style.opacity).toBe("");
    expect(trigger).toHaveFocus();

    pointerDown(trigger, 20, 20);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    fireEvent.pointerCancel(window);
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);

    pointerDown(trigger, 20, 20);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    fireEvent(window, new Event("lostpointercapture"));
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);

    pointerDown(trigger, 20, 20);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    unmount();
    expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
  });

  it("контекстное меню, Shift+F10, «Меню» и долгий Enter/Space не открывают шторку и не блокируют прокрутку", () => {
    const onPrimary = vi.fn();
    render(<Harness onPrimary={onPrimary} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    expect(fireEvent.contextMenu(trigger, { button: 2 })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.keyDown(trigger, { key: "F10", shiftKey: true });
    fireEvent.keyDown(trigger, { key: "ContextMenu" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onPrimary).not.toHaveBeenCalled();

    render(
      <DeskDragProvider>
        <NoPrimaryTrigger />
      </DeskDragProvider>,
    );
    const bare = screen.getByRole("button", { name: "Без действия" });
    fireEvent.keyDown(bare, { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onPrimary).not.toHaveBeenCalled();

    const longPressRule = /\.long-press-target\s*\{([^}]*)\}/u.exec(
      COMPONENTS_CSS,
    )?.[1];
    expect(longPressRule).toBeDefined();
    expect(longPressRule).toMatch(/user-select:\s*none/u);
    expect(longPressRule).toMatch(/-webkit-touch-callout:\s*none/u);
    expect(longPressRule).not.toMatch(/touch-action:\s*none/u);
  });

  it("отключает анимации ghost/подсветки в prefers-reduced-motion, не меняя логику", () => {
    const reducedStart = COMPONENTS_CSS.indexOf(
      "@media (prefers-reduced-motion: reduce)",
    );
    expect(reducedStart).toBeGreaterThan(-1);
    const reduced = COMPONENTS_CSS.slice(reducedStart);
    expect(reduced).toContain(".drag-ghost");
    expect(reduced).toContain(".desk-dropzone");
    expect(reduced).toMatch(/\.drag-ghost,\s*\.desk-dropzone\s*\{[^}]*transition:\s*none/u);
    expect(reduced).toMatch(/animation:\s*none/u);

    const base = COMPONENTS_CSS.slice(0, reducedStart);
    expect(base).toMatch(
      /\.desk-dropzone\[data-zone-active="true"\]|\.desk-dropzone\.over/u,
    );
    expect(base).toMatch(/background-color:\s*var\(--accent-soft-2\)/u);
    expect(base).toMatch(/\.desk-dropzone--trash\s*\{[^}]*right:\s*104px/u);
    expect(base).toMatch(/\.drag-src\s*\{[^}]*opacity:\s*0\.32/u);
    expect(base).toMatch(/\.drag-ghost\s*\{[^}]*var\(--motion-state\)/u);

    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList) as typeof window.matchMedia;
    try {
      const onDrop = vi.fn();
      render(<Harness onDrop={onDrop} />);
      const trigger = startChapterDrag();
      expect(trigger).toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
      fireEvent.pointerUp(window, { clientX: 29, clientY: 20, pointerId: 1 });
      expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("не использует innerHTML/dangerouslySetInnerHTML и экспортирует единый слой", () => {
    for (const file of DRAG_SOURCES) {
      const source = readFileSync(join(SOURCE_DIR, file), "utf8");
      expect(source, file).not.toMatch(/dangerouslySetInnerHTML/);
      expect(source, file).not.toMatch(/\.(?:inner|outer)HTML\s*\+?=/);
      expect(source, file).not.toMatch(/insertAdjacentHTML|document\.write\s*\(/);
    }
    expect(typeof DragLayer).toBe("function");
    expect(typeof useLongPress).toBe("function");
  });
});

function NoPrimaryTrigger(): ReactNode {
  const { triggerProps } = useLongPress({});
  return (
    <button type="button" data-drop="chapter" {...triggerProps}>
      Без действия
    </button>
  );
}
