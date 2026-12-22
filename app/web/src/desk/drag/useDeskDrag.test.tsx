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
  readonly onOpen: (trigger: HTMLElement | null) => void;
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
  onOpen,
  onPrimary,
  disabled,
}: DragButtonProps): ReactNode {
  const { triggerProps } = useDeskDrag({
    kind,
    id,
    title,
    onOpen,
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
  readonly onOpen?: (trigger: HTMLElement | null) => void;
  readonly onPrimary?: () => void;
  readonly onDrop?: Parameters<typeof DeskDragProvider>[0]["onDrop"];
  readonly disabled?: boolean;
}

function Harness({
  onOpen = vi.fn(),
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
          onOpen={onOpen}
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
          onOpen={onOpen}
          onPrimary={onPrimary}
          disabled={disabled}
        />
        <DragButton
          kind="chapter"
          id="ch-2"
          title="Глава 2"
          label="Глава 2"
          drop="chapter"
          onOpen={onOpen}
          onPrimary={onPrimary}
          disabled={disabled}
        />
        <DragButton
          kind="sheet"
          id="sheet-1"
          title="Лист"
          label="Лист"
          onOpen={onOpen}
          onPrimary={onPrimary}
          disabled={disabled}
        />
      </div>
    </DeskDragProvider>
  );
}

function startChapterDrag(chapter = "Глава 1"): HTMLElement {
  const trigger = screen.getByRole("button", { name: chapter });
  mockRect(trigger, { left: 0, top: 480, width: 200, height: 44 });
  pointerDown(trigger, 20, 20);
  fireEvent.pointerMove(window, { clientX: 29, clientY: 20, pointerId: 1 });
  return trigger;
}

describe("useDeskDrag: long-press 520 мс и отмена", () => {
  it("открывает шторку через 520 мс без смещения и подавляет следующий click", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      const onPrimary = vi.fn();
      render(<Harness onOpen={onOpen} onPrimary={onPrimary} />);
      const trigger = screen.getByRole("button", { name: "Глава 1" });
      expect(DESK_DRAG_LONG_PRESS_MS).toBe(520);
      expect(DESK_DRAG_THRESHOLD_PX).toBe(8);

      pointerDown(trigger, 20, 20);
      await advance(519);
      expect(onOpen).not.toHaveBeenCalled();
      await advance(1);
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onOpen).toHaveBeenCalledWith(trigger);

      fireEvent.pointerUp(trigger);
      fireEvent.click(trigger);
      expect(onPrimary).not.toHaveBeenCalled();
      expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();

      // Следующий указатель сбрасывает подавление: обычный клик снова работает.
      pointerDown(trigger, 20, 20);
      fireEvent.pointerUp(trigger);
      fireEvent.click(trigger);
      expect(onPrimary).toHaveBeenCalledTimes(1);
    } finally {
      finishFakeTimers();
    }
  });

  it("игнорирует события второго указателя: long-press первого не отменяется и drag не стартует", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      const onPrimary = vi.fn();
      render(<Harness onOpen={onOpen} onPrimary={onPrimary} />);
      const trigger = screen.getByRole("button", { name: "Глава 1" });

      pointerDown(trigger, 20, 20, 1);
      // Второй палец далеко за порогом двигается, отпускается и отменяется.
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
      await advance(DESK_DRAG_LONG_PRESS_MS);
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onOpen).toHaveBeenCalledWith(trigger);
      expect(onPrimary).not.toHaveBeenCalled();
    } finally {
      finishFakeTimers();
    }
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

    // Первый указатель завершает жест как обычно.
    fireEvent.pointerMove(window, { clientX: 50, clientY: 110, pointerId: 1 });
    expect(target).toHaveClass("over", DESK_INSERT_BEFORE_CLASS);
    fireEvent.pointerUp(window, { clientX: 50, clientY: 110, pointerId: 1 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(onDrop).toHaveBeenCalledTimes(1);
    const result = onDrop.mock.calls[0]?.[0] as
      | { drop: { zone: string; id: string | null; insert: string | null } }
      | undefined;
    expect(result?.drop).toMatchObject({
      zone: "chapter",
      id: "ch-2",
      insert: "before",
    });
  });

  it("отменяет long-press при движении больше 8 px, pointerup, pointercancel, pointerleave и blur", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      render(<Harness onOpen={onOpen} />);
      const trigger = screen.getByRole("button", { name: "Глава 1" });

      // Смещение ровно 8 px удержание не отменяет.
      pointerDown(trigger, 20, 20);
      fireEvent.pointerMove(trigger, { clientX: 28, clientY: 20 });
      await advance(520);
      expect(onOpen).toHaveBeenCalledTimes(1);

      // Движение больше порога переводит в drag и отменяет long-press.
      onOpen.mockClear();
      mockRect(trigger, { left: 0, top: 0, width: 200, height: 44 });
      pointerDown(trigger, 20, 20);
      fireEvent.pointerMove(window, { clientX: 29, clientY: 20, pointerId: 1 });
      await advance(600);
      expect(onOpen).not.toHaveBeenCalled();
      expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
      fireEvent.pointerUp(window, { clientX: 29, clientY: 20, pointerId: 1 });
      expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();

      pointerDown(trigger, 20, 20);
      fireEvent.pointerUp(trigger);
      await advance(600);
      expect(onOpen).not.toHaveBeenCalled();

      pointerDown(trigger, 20, 20);
      fireEvent.pointerCancel(trigger);
      await advance(600);
      expect(onOpen).not.toHaveBeenCalled();

      pointerDown(trigger, 20, 20);
      fireEvent.pointerLeave(trigger);
      await advance(600);
      expect(onOpen).not.toHaveBeenCalled();

      pointerDown(trigger, 20, 20);
      fireEvent.blur(window);
      await advance(600);
      expect(onOpen).not.toHaveBeenCalled();
    } finally {
      finishFakeTimers();
    }
  });

  it("короткий тап и Enter/Space сохраняют основное действие", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      const onPrimary = vi.fn();
      render(<Harness onOpen={onOpen} onPrimary={onPrimary} />);
      const trigger = screen.getByRole("button", { name: "Глава 1" });

      pointerDown(trigger, 20, 20);
      await advance(120);
      fireEvent.pointerUp(trigger);
      fireEvent.click(trigger);
      expect(onPrimary).toHaveBeenCalledTimes(1);
      expect(onOpen).not.toHaveBeenCalled();

      fireEvent.keyDown(trigger, { key: "Enter" });
      fireEvent.keyUp(trigger, { key: "Enter" });
      expect(onPrimary).toHaveBeenCalledTimes(2);
      expect(onOpen).not.toHaveBeenCalled();

      fireEvent.keyDown(trigger, { key: " " });
      fireEvent.keyUp(trigger, { key: " " });
      expect(onPrimary).toHaveBeenCalledTimes(3);

      // Долгий Enter (520 мс) открывает шторку, не выполняя основное действие.
      fireEvent.keyDown(trigger, { key: "Enter" });
      await advance(520);
      expect(onOpen).toHaveBeenCalledTimes(1);
      fireEvent.keyUp(trigger, { key: "Enter" });
      expect(onPrimary).toHaveBeenCalledTimes(3);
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

  it("определяет зоны броска и показывает ins-before/ins-after и активную подсветку", () => {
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

    // Верхняя половина строки главы — ins-before.
    fireEvent.pointerMove(window, { clientX: 50, clientY: 110, pointerId: 1 });
    expect(second).toHaveClass("over", DESK_INSERT_BEFORE_CLASS);
    expect(second).not.toHaveClass(DESK_INSERT_AFTER_CLASS);
    expect(trash).not.toHaveClass("over");

    // Нижняя половина — ins-after.
    fireEvent.pointerMove(window, { clientX: 50, clientY: 135, pointerId: 1 });
    expect(second).toHaveClass("over", DESK_INSERT_AFTER_CLASS);
    expect(second).not.toHaveClass(DESK_INSERT_BEFORE_CLASS);

    // Корзина: подсветка --accent-soft-2 и снятие индикаторов со строки.
    fireEvent.pointerMove(window, { clientX: 220, clientY: 320, pointerId: 1 });
    expect(trash).toHaveClass("over");
    expect(trash).toHaveAttribute("data-zone-active", "true");
    expect(second).not.toHaveClass("over");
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
    // Своя же строка не даёт индикатор вставки.
    expect(
      resolveDropTarget(10, 10, { kind: "chapter", id: "c1" })?.insert,
    ).toBeNull();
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
      const target = resolveDropTarget(10, 10, { kind: "chapter", id: "c1" });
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
    const onOpen = vi.fn();
    const { unmount } = render(<Harness onOpen={onOpen} />);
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

  it("предотвращает нативное контекстное меню, открывает шторку по Shift+F10/«Меню» и не блокирует прокрутку", () => {
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    expect(fireEvent.contextMenu(trigger, { button: 2 })).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(trigger);

    fireEvent.keyDown(trigger, { key: "F10", shiftKey: true });
    expect(onOpen).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(trigger, { key: "ContextMenu" });
    expect(onOpen).toHaveBeenCalledTimes(3);

    // Долгое удержание Enter без основного действия открывает шторку.
    const onPrimary = vi.fn();
    render(
      <DeskDragProvider>
        <NoPrimaryTrigger onOpen={onOpen} />
      </DeskDragProvider>,
    );
    const bare = screen.getByRole("button", { name: "Без действия" });
    fireEvent.keyDown(bare, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledTimes(4);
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

function NoPrimaryTrigger({
  onOpen,
}: {
  readonly onOpen: (trigger: HTMLElement | null) => void;
}): ReactNode {
  const { triggerProps } = useLongPress({ onOpen });
  return (
    <button type="button" data-drop="chapter" {...triggerProps}>
      Без действия
    </button>
  );
}
