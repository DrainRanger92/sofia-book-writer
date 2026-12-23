import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  TOUCH_DRAG_HOLD_MS,
  useLongPress,
} from "../../lib/use-long-press";
import {
  DESK_DRAG_LONG_PRESS_MS,
  DESK_DRAG_SOURCE_CLASS,
  DESK_DRAG_THRESHOLD_PX,
  type DeskDragKind,
} from "./dragGeometry";
import { DeskDragProvider } from "./DeskDragContext";
import { useDeskDrag } from "./useDeskDrag";

const SOURCE_DIR = import.meta.dirname;
const COMPONENTS_CSS = readFileSync(
  join(SOURCE_DIR, "../../styles/components.css"),
  "utf8",
);

function advance(ms: number): Promise<void> {
  return act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

function finishFakeTimers(): void {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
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

interface PointLike {
  readonly identifier: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly pageX: number;
  readonly pageY: number;
}

function touchPoint(x: number, y: number, identifier = 1): PointLike {
  return {
    identifier,
    clientX: x,
    clientY: y,
    pageX: x,
    pageY: y,
  };
}

function touchStart(
  target: Element | Window,
  x: number,
  y: number,
  identifier = 1,
): void {
  const touch = touchPoint(x, y, identifier);
  fireEvent.touchStart(target, {
    touches: [touch],
    targetTouches: [touch],
    changedTouches: [touch],
  });
}

function touchMove(
  target: Element | Window,
  x: number,
  y: number,
  identifier = 1,
): boolean {
  const touch = touchPoint(x, y, identifier);
  return fireEvent.touchMove(target, {
    touches: [touch],
    targetTouches: [touch],
    changedTouches: [touch],
  });
}

function touchEnd(
  target: Element | Window,
  x: number,
  y: number,
  identifier = 1,
): void {
  const touch = touchPoint(x, y, identifier);
  fireEvent.touchEnd(target, {
    touches: [],
    targetTouches: [],
    changedTouches: [touch],
  });
}

function touchCancel(
  target: Element | Window,
  x: number,
  y: number,
  identifier = 1,
): void {
  const touch = touchPoint(x, y, identifier);
  fireEvent.touchCancel(target, {
    touches: [],
    targetTouches: [],
    changedTouches: [touch],
  });
}

function pointerDown(
  target: Element,
  x: number,
  y: number,
  pointerId = 1,
  pointerType = "mouse",
): boolean {
  return fireEvent.pointerDown(target, {
    button: 0,
    isPrimary: true,
    pointerId,
    pointerType,
    clientX: x,
    clientY: y,
  });
}

function pointerMove(
  target: Element | Window,
  x: number,
  y: number,
  pointerId = 1,
  pointerType = "mouse",
): boolean {
  return fireEvent.pointerMove(target, {
    pointerId,
    pointerType,
    clientX: x,
    clientY: y,
  });
}

function pointerUp(
  target: Element | Window,
  x: number,
  y: number,
  pointerId = 1,
  pointerType = "mouse",
): void {
  fireEvent.pointerUp(target, {
    pointerId,
    pointerType,
    clientX: x,
    clientY: y,
  });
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
}: DragButtonProps): ReactNode {
  const { triggerProps } = useDeskDrag({
    kind,
    id,
    title,
    onOpen,
    primaryAction: onPrimary,
  });
  return (
    <button
      type="button"
      className={`desk-book__chapter long-press-target ${className ?? ""}`}
      data-drag={kind}
      data-id={id}
      data-drop={drop}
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
}

function Harness({
  onOpen = vi.fn(),
  onPrimary = vi.fn(),
  onDrop,
}: HarnessProps): ReactNode {
  return (
    <DeskDragProvider onDrop={onDrop}>
      <div className="desk-booklist" data-desk-scroll="booklist">
        <DragButton
          kind="book"
          id="book-1"
          title="Книга"
          label="Книга"
          drop="book"
          className="desk-book__head"
          onOpen={onOpen}
          onPrimary={onPrimary}
        />
        <DragButton
          kind="chapter"
          id="ch-1"
          title="Глава 1"
          label="Глава 1"
          drop="chapter"
          onOpen={onOpen}
          onPrimary={onPrimary}
        />
        <DragButton
          kind="chapter"
          id="ch-2"
          title="Глава 2"
          label="Глава 2"
          drop="chapter"
          onOpen={onOpen}
          onPrimary={onPrimary}
        />
      </div>
    </DeskDragProvider>
  );
}

function dragLayer(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-desk-drag-layer]");
}

function prepareTrigger(label = "Глава 1"): HTMLElement {
  const trigger = screen.getByRole("button", { name: label });
  mockRect(trigger, { left: 0, top: 480, width: 200, height: 44 });
  return trigger;
}

function prepareTarget(label = "Глава 2"): HTMLElement {
  const target = screen.getByRole("button", { name: label });
  mockRect(target, { left: 0, top: 100, width: 200, height: 40 });
  return target;
}

function spyTouchMoveListeners(): {
  readonly addSpy: ReturnType<typeof vi.spyOn>;
  readonly removeSpy: ReturnType<typeof vi.spyOn>;
  readonly added: () => EventListener | null;
  readonly removed: (listener: EventListener | null) => boolean;
  readonly addedPassiveFalse: () => boolean;
} {
  const addSpy = vi.spyOn(window, "addEventListener");
  const removeSpy = vi.spyOn(window, "removeEventListener");
  return {
    addSpy,
    removeSpy,
    added: () => {
      const call = addSpy.mock.calls.find(([type]) => type === "touchmove");
      return (call?.[1] as EventListener | undefined) ?? null;
    },
    removed: (listener) =>
      listener !== null &&
      removeSpy.mock.calls.some(
        ([type, handler]) => type === "touchmove" && handler === listener,
      ),
    addedPassiveFalse: () =>
      addSpy.mock.calls.some(
        ([type, , options]) =>
          type === "touchmove" &&
          typeof options === "object" &&
          options !== null &&
          (options as AddEventListenerOptions).passive === false,
      ),
  };
}

describe("useDeskDrag: touch-путь и сохранение прокрутки", () => {
  it("задаёт короткое удержание 150–250 мс ниже порога меню 520 мс", () => {
    expect(TOUCH_DRAG_HOLD_MS).toBeGreaterThanOrEqual(150);
    expect(TOUCH_DRAG_HOLD_MS).toBeLessThanOrEqual(250);
    expect(TOUCH_DRAG_HOLD_MS).toBeLessThan(DESK_DRAG_LONG_PRESS_MS);
    expect(DESK_DRAG_THRESHOLD_PX).toBe(8);
  });

  it("быстрый свайп >8 px до удержания не начинает drag, не вызывает preventDefault и отменяет long-press", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      const onDrop = vi.fn();
      render(<Harness onOpen={onOpen} onDrop={onDrop} />);
      const trigger = prepareTrigger();
      const listeners = spyTouchMoveListeners();
      try {
        pointerDown(trigger, 20, 20, 1, "touch");
        await advance(80);
        // Свайп на 30 px раньше короткого удержания — это прокрутка.
        const notPrevented = pointerMove(window, 50, 20, 1, "touch");
        expect(notPrevented).toBe(true);
        expect(dragLayer()).toBeNull();
        expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);

        await advance(DESK_DRAG_LONG_PRESS_MS + 100);
        expect(onOpen).not.toHaveBeenCalled();
        expect(onDrop).not.toHaveBeenCalled();
        expect(dragLayer()).toBeNull();
        expect(listeners.removed(listeners.added())).toBe(true);
      } finally {
        listeners.addSpy.mockRestore();
        listeners.removeSpy.mockRestore();
      }
    } finally {
      finishFakeTimers();
    }
  });

  it("быстрый touch-свайп >8 px до удержания не вызывает preventDefault на touchmove", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      render(<Harness onOpen={onOpen} />);
      const trigger = prepareTrigger();
      touchStart(trigger, 20, 20, 1);
      await advance(80);
      expect(touchMove(trigger, 55, 20, 1)).toBe(true);
      expect(dragLayer()).toBeNull();
      expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      await advance(DESK_DRAG_LONG_PRESS_MS + 100);
      expect(onOpen).not.toHaveBeenCalled();
      touchEnd(window, 55, 20, 1);
    } finally {
      finishFakeTimers();
    }
  });

  it("удержание 150–250 мс + смещение >8 px начинает drag и подавляет прокрутку non-passive touchmove/preventDefault", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      const onDrop = vi.fn();
      const onPrimary = vi.fn();
      render(
        <Harness onOpen={onOpen} onDrop={onDrop} onPrimary={onPrimary} />,
      );
      const trigger = prepareTrigger();
      const target = prepareTarget();
      const listeners = spyTouchMoveListeners();
      try {
        pointerDown(trigger, 20, 20, 1, "touch");
        touchStart(trigger, 20, 20, 1);
        await advance(TOUCH_DRAG_HOLD_MS - 1);
        expect(dragLayer()).toBeNull();

        await advance(1);
        expect(listeners.addedPassiveFalse()).toBe(true);
        // Смещение >8 px после короткого удержания переводит жест в drag;
        // touchmove подавляет прокрутку через non-passive preventDefault.
        pointerMove(window, 29, 20, 1, "touch");
        expect(dragLayer()).not.toBeNull();
        expect(trigger).toHaveClass(DESK_DRAG_SOURCE_CLASS);
        expect(trigger.style.opacity).toBe("0.32");

        // Дальнейший touchmove двигает ghost и тоже предотвращается.
        expect(touchMove(window, 50, 110, 1)).toBe(false);
        expect(dragLayer()).not.toBeNull();
        expect(target).toHaveClass("over", "ins-before");

        touchEnd(window, 50, 110, 1);
        expect(dragLayer()).toBeNull();
        expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
        expect(onDrop).toHaveBeenCalledTimes(1);
        expect(onOpen).not.toHaveBeenCalled();
        fireEvent.click(trigger);
        expect(onPrimary).not.toHaveBeenCalled();
        expect(listeners.removed(listeners.added())).toBe(true);
        // После завершения drag touchmove больше не перехватывается.
        expect(touchMove(window, 60, 120, 1)).toBe(true);
      } finally {
        listeners.addSpy.mockRestore();
        listeners.removeSpy.mockRestore();
      }
    } finally {
      finishFakeTimers();
    }
  });

  it("удержание 150–250 мс + смещение >8 px работает и на чистом touch-пути без pointerdown", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      render(<Harness onOpen={onOpen} />);
      const trigger = prepareTrigger();
      touchStart(trigger, 20, 20, 1);
      await advance(TOUCH_DRAG_HOLD_MS);
      expect(touchMove(trigger, 34, 20, 1)).toBe(false);
      expect(dragLayer()).not.toBeNull();
      expect(trigger).toHaveClass(DESK_DRAG_SOURCE_CLASS);
      touchEnd(window, 34, 20, 1);
      expect(dragLayer()).toBeNull();
      expect(onOpen).not.toHaveBeenCalled();
    } finally {
      finishFakeTimers();
    }
  });

  it("долгое нажатие 520 мс на таче без смещения открывает шторку, короткий тап сохраняет основное действие", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      const onPrimary = vi.fn();
      render(<Harness onOpen={onOpen} onPrimary={onPrimary} />);
      const trigger = prepareTrigger();

      pointerDown(trigger, 20, 20, 1, "touch");
      touchStart(trigger, 20, 20, 1);
      await advance(TOUCH_DRAG_HOLD_MS);
      await advance(DESK_DRAG_LONG_PRESS_MS - TOUCH_DRAG_HOLD_MS - 1);
      expect(onOpen).not.toHaveBeenCalled();
      await advance(1);
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onOpen).toHaveBeenCalledWith(trigger);
      expect(dragLayer()).toBeNull();

      pointerUp(trigger, 20, 20, 1, "touch");
      touchEnd(trigger, 20, 20, 1);
      fireEvent.click(trigger);
      expect(onPrimary).not.toHaveBeenCalled();

      // Короткий тап на таче сохраняет основное действие.
      pointerDown(trigger, 20, 20, 1, "touch");
      touchStart(trigger, 20, 20, 1);
      await advance(100);
      pointerUp(trigger, 20, 20, 1, "touch");
      touchEnd(trigger, 20, 20, 1);
      fireEvent.click(trigger);
      expect(onPrimary).toHaveBeenCalledTimes(1);

      // Чистый touch-путь без pointerdown тоже открывает меню через 520 мс.
      onOpen.mockClear();
      touchStart(trigger, 20, 20, 1);
      await advance(DESK_DRAG_LONG_PRESS_MS);
      expect(onOpen).toHaveBeenCalledTimes(1);
      touchEnd(trigger, 20, 20, 1);
    } finally {
      finishFakeTimers();
    }
  });

  it("touchcancel, pointercancel, touchend, Escape и размонтирование очищают drag и слушатели", async () => {
    const startTouchDrag = async (
      trigger: HTMLElement,
      onDrop = vi.fn(),
    ): Promise<void> => {
      pointerDown(trigger, 20, 20, 1, "touch");
      touchStart(trigger, 20, 20, 1);
      await advance(TOUCH_DRAG_HOLD_MS);
      pointerMove(window, 32, 20, 1, "touch");
      expect(dragLayer()).not.toBeNull();
      expect(onDrop).not.toHaveBeenCalled();
    };

    vi.useFakeTimers();
    try {
      const { unmount } = render(<Harness />);
      const trigger = prepareTrigger();

      // touchcancel
      let listeners = spyTouchMoveListeners();
      await startTouchDrag(trigger);
      touchCancel(window, 32, 20, 1);
      expect(dragLayer()).toBeNull();
      expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(listeners.removed(listeners.added())).toBe(true);
      expect(touchMove(window, 40, 20, 1)).toBe(true);
      listeners.addSpy.mockRestore();
      listeners.removeSpy.mockRestore();

      // pointercancel
      listeners = spyTouchMoveListeners();
      await startTouchDrag(trigger);
      fireEvent.pointerCancel(window, {
        pointerId: 1,
        pointerType: "touch",
        clientX: 32,
        clientY: 20,
      });
      expect(dragLayer()).toBeNull();
      expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(listeners.removed(listeners.added())).toBe(true);
      expect(touchMove(window, 40, 20, 1)).toBe(true);
      listeners.addSpy.mockRestore();
      listeners.removeSpy.mockRestore();

      // Escape
      listeners = spyTouchMoveListeners();
      await startTouchDrag(trigger);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(dragLayer()).toBeNull();
      expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(listeners.removed(listeners.added())).toBe(true);
      expect(touchMove(window, 40, 20, 1)).toBe(true);
      listeners.addSpy.mockRestore();
      listeners.removeSpy.mockRestore();

      // touchend без активного drag отменяет long-press и снимает слушатели.
      listeners = spyTouchMoveListeners();
      touchStart(trigger, 20, 20, 1);
      await advance(100);
      touchEnd(window, 20, 20, 1);
      expect(listeners.removed(listeners.added())).toBe(true);
      await advance(DESK_DRAG_LONG_PRESS_MS + 100);
      listeners.addSpy.mockRestore();
      listeners.removeSpy.mockRestore();

      // Размонтирование во время активного touch-drag.
      listeners = spyTouchMoveListeners();
      await startTouchDrag(trigger);
      unmount();
      expect(dragLayer()).toBeNull();
      expect(trigger).not.toHaveClass(DESK_DRAG_SOURCE_CLASS);
      expect(listeners.removed(listeners.added())).toBe(true);
      expect(touchMove(window, 40, 20, 1)).toBe(true);
      listeners.addSpy.mockRestore();
      listeners.removeSpy.mockRestore();
    } finally {
      finishFakeTimers();
    }
  });

  it("не меняет мышь: drag стартует по >8 px без короткого удержания, второй указатель игнорируется", () => {
    const onDrop = vi.fn();
    render(<Harness onDrop={onDrop} />);
    const trigger = prepareTrigger();
    const target = prepareTarget();

    pointerDown(trigger, 20, 20, 1, "mouse");
    // Мышь не ждёт 150–250 мс.
    pointerMove(window, 29, 20, 1, "mouse");
    expect(dragLayer()).not.toBeNull();
    expect(trigger).toHaveClass(DESK_DRAG_SOURCE_CLASS);

    // Второй указатель (второй палец) не двигает и не завершает drag.
    const ghost = dragLayer()?.querySelector<HTMLElement>(".drag-ghost");
    const left = ghost?.style.left;
    const top = ghost?.style.top;
    pointerDown(trigger, 160, 340, 2, "touch");
    pointerMove(window, 160, 340, 2, "touch");
    pointerUp(window, 160, 340, 2, "touch");
    fireEvent.pointerCancel(window, { pointerId: 2, pointerType: "touch" });
    expect(dragLayer()).not.toBeNull();
    expect(ghost?.style.left).toBe(left);
    expect(ghost?.style.top).toBe(top);
    expect(onDrop).not.toHaveBeenCalled();

    pointerMove(window, 50, 110, 1, "mouse");
    expect(target).toHaveClass("over", "ins-before");
    pointerUp(window, 50, 110, 1, "mouse");
    expect(dragLayer()).toBeNull();
    expect(onDrop).toHaveBeenCalledTimes(1);
  });

  it("второй touch-указатель не мешает короткому удержанию и drag первого", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      render(<Harness onOpen={onOpen} />);
      const trigger = prepareTrigger();
      pointerDown(trigger, 20, 20, 1, "touch");
      touchStart(trigger, 20, 20, 1);
      // Второй палец касается и двигается далеко за порогом.
      const first = touchPoint(20, 20, 1);
      const second = touchPoint(200, 200, 2);
      fireEvent.touchStart(trigger, {
        touches: [first, second],
        targetTouches: [first, second],
        changedTouches: [second],
      });
      await advance(100);
      pointerMove(window, 200, 200, 2, "touch");
      fireEvent.touchMove(window, {
        touches: [first, second],
        targetTouches: [first, second],
        changedTouches: [second],
      });
      expect(dragLayer()).toBeNull();
      expect(onOpen).not.toHaveBeenCalled();

      // Первый указатель после удержания начинает drag.
      await advance(TOUCH_DRAG_HOLD_MS - 100);
      pointerMove(window, 29, 20, 1, "touch");
      expect(dragLayer()).not.toBeNull();
      pointerUp(window, 29, 20, 1, "touch");
      touchEnd(window, 29, 20, 1);
      expect(dragLayer()).toBeNull();
    } finally {
      finishFakeTimers();
    }
  });

  it("не использует touch-action: none на drag-источниках и сохраняет manipulation", () => {
    expect(COMPONENTS_CSS).not.toMatch(/touch-action:\s*none/u);
    for (const selector of [
      ".desk-book__head",
      ".desk-book__chapter",
      ".desk-sheets__open",
    ]) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      const rule = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(
        COMPONENTS_CSS,
      )?.[1];
      expect(rule, selector).toBeDefined();
      expect(rule).toMatch(/touch-action:\s*manipulation/u);
    }
  });
});

function PlainLongPressTrigger({
  onOpen,
  onPrimary,
}: {
  readonly onOpen: (trigger: HTMLElement | null) => void;
  readonly onPrimary?: () => void;
}): ReactNode {
  const { triggerProps } = useLongPress({
    onOpen,
    primaryAction: onPrimary,
  });
  return (
    <button type="button" {...triggerProps} onClick={onPrimary}>
      Без drag
    </button>
  );
}

describe("useLongPress: touch-события без drag", () => {
  it("долгое нажатие 500 мс касанием открывает меню, короткий тап сохраняет основное действие", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      const onPrimary = vi.fn();
      render(<PlainLongPressTrigger onOpen={onOpen} onPrimary={onPrimary} />);
      const trigger = screen.getByRole("button", { name: "Без drag" });

      touchStart(trigger, 20, 20, 1);
      await advance(499);
      expect(onOpen).not.toHaveBeenCalled();
      await advance(1);
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onOpen).toHaveBeenCalledWith(trigger);
      touchEnd(trigger, 20, 20, 1);
      fireEvent.click(trigger);
      expect(onPrimary).not.toHaveBeenCalled();

      touchStart(trigger, 20, 20, 1);
      await advance(100);
      touchEnd(trigger, 20, 20, 1);
      fireEvent.click(trigger);
      expect(onPrimary).toHaveBeenCalledTimes(1);
    } finally {
      finishFakeTimers();
    }
  });

  it("короткий touch-свайп отменяет long-press, а touchcancel/pointercancel его сбрасывают", async () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      render(<PlainLongPressTrigger onOpen={onOpen} />);
      const trigger = screen.getByRole("button", { name: "Без drag" });

      touchStart(trigger, 20, 20, 1);
      await advance(100);
      touchMove(trigger, 40, 20, 1);
      await advance(DESK_DRAG_LONG_PRESS_MS + 100);
      expect(onOpen).not.toHaveBeenCalled();
      touchEnd(trigger, 40, 20, 1);

      touchStart(trigger, 20, 20, 1);
      await advance(100);
      touchCancel(trigger, 20, 20, 1);
      await advance(DESK_DRAG_LONG_PRESS_MS + 100);
      expect(onOpen).not.toHaveBeenCalled();

      touchStart(trigger, 20, 20, 1);
      await advance(100);
      touchEnd(trigger, 20, 20, 1);
      await advance(DESK_DRAG_LONG_PRESS_MS + 100);
      expect(onOpen).not.toHaveBeenCalled();
    } finally {
      finishFakeTimers();
    }
  });
});
