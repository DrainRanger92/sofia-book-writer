import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LONG_PRESS_CLASS,
  LONG_PRESS_DELAY_MS,
  TOUCH_DRAG_HOLD_MS,
  useLongPress,
} from "./use-long-press";

const COMPONENTS_CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

const rule = (selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(
    COMPONENTS_CSS,
  );
  if (!match?.[1]) {
    throw new Error(`В components.css нет правила ${selector}`);
  }
  return match[1];
};

interface HarnessProps {
  readonly primaryAction?: (() => void) | undefined;
  readonly disabled?: boolean;
  readonly onDragStart?:
    | ((info: { trigger: HTMLElement; pointerId: number | undefined; clientX: number; clientY: number }) => void)
    | undefined;
  readonly onDragMove?:
    | ((info: { pointerId: number | undefined; clientX: number; clientY: number }) => void)
    | undefined;
  readonly onDragEnd?:
    | ((info: { pointerId: number | undefined; clientX: number; clientY: number }) => void)
    | undefined;
  readonly onDragCancel?: (() => void) | undefined;
}

function Harness({
  primaryAction,
  disabled = false,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDragCancel,
}: HarnessProps): ReactNode {
  const { triggerProps } = useLongPress({
    primaryAction,
    disabled,
    dragThresholdPx: 8,
    onDragStart,
    onDragMove,
    onDragEnd,
    onDragCancel,
  });
  return (
    <div>
      <button
        type="button"
        className={`trigger ${LONG_PRESS_CLASS}`}
        {...triggerProps}
        onClick={primaryAction}
      >
        Глава 1
      </button>
      <button type="button" data-testid="other">
        Другая
      </button>
    </div>
  );
}

function pointerDown(
  target: Element,
  x = 20,
  y = 20,
  pointerId = 1,
  pointerType = "mouse",
): void {
  fireEvent.pointerDown(target, {
    button: 0,
    isPrimary: true,
    pointerId,
    pointerType,
    clientX: x,
    clientY: y,
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

function finishFakeTimers(): void {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useLongPress: удержание без меню и основное действие", () => {
  it("долгое нажатие 500 мс без смещения не открывает шторку и не начинает drag", async () => {
    vi.useFakeTimers();
    const onPrimary = vi.fn();
    const onDragStart = vi.fn();
    render(<Harness primaryAction={onPrimary} onDragStart={onDragStart} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    expect(trigger).toHaveClass("long-press-target");
    expect(LONG_PRESS_DELAY_MS).toBe(500);

    pointerDown(trigger);
    await advance(LONG_PRESS_DELAY_MS);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onDragStart).not.toHaveBeenCalled();
    expect(onPrimary).not.toHaveBeenCalled();

    fireEvent.pointerUp(trigger);
    fireEvent.click(trigger);
    expect(onPrimary).toHaveBeenCalledTimes(1);
    finishFakeTimers();
  });

  it("смещение до порога не начинает drag, больше порога — начинает и завершается", () => {
    const onDragStart = vi.fn();
    const onDragMove = vi.fn();
    const onDragEnd = vi.fn();
    render(
      <Harness
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    pointerDown(trigger, 20, 20);
    fireEvent.pointerMove(trigger, { clientX: 28, clientY: 20 });
    expect(onDragStart).not.toHaveBeenCalled();

    fireEvent.pointerMove(trigger, { clientX: 29, clientY: 20 });
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(onDragMove).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(trigger, { clientX: 51, clientY: 20, pointerId: 1 });
    expect(onDragEnd).toHaveBeenCalledTimes(1);
    expect(onDragEnd.mock.calls[0]?.[0]).toMatchObject({
      clientX: 51,
      clientY: 20,
    });
  });

  it("короткий тап и Enter/Space выполняют основное действие без меню", () => {
    const onPrimary = vi.fn();
    render(<Harness primaryAction={onPrimary} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    pointerDown(trigger);
    fireEvent.pointerUp(trigger);
    fireEvent.click(trigger);
    expect(onPrimary).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyUp(trigger, { key: "Enter" });
    expect(onPrimary).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(trigger, { key: " " });
    fireEvent.keyUp(trigger, { key: " " });
    expect(onPrimary).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("contextmenu, Shift+F10 и «Меню» не открывают шторку и не добавляют альтернатив", () => {
    const onPrimary = vi.fn();
    render(<Harness primaryAction={onPrimary} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    expect(fireEvent.contextMenu(trigger, { button: 2 })).toBe(true);
    expect(fireEvent.keyDown(trigger, { key: "ContextMenu" })).toBe(true);
    expect(fireEvent.keyDown(trigger, { key: "F10", shiftKey: true })).toBe(
      true,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onPrimary).not.toHaveBeenCalled();
  });
});

describe("useLongPress: drag, отмены и очистка", () => {
  it("pointercancel, потеря указателя, Escape, blur и pointerleave очищают drag", () => {
    const onDragStart = vi.fn();
    const onDragCancel = vi.fn();
    const { unmount } = render(
      <Harness
        onDragStart={onDragStart}
        onDragCancel={onDragCancel}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    pointerDown(trigger);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    expect(onDragStart).toHaveBeenCalledTimes(1);
    fireEvent.pointerCancel(trigger, { pointerId: 1 });
    expect(onDragCancel).toHaveBeenCalledTimes(1);

    pointerDown(trigger);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    fireEvent(window, new Event("lostpointercapture"));
    expect(onDragCancel).toHaveBeenCalledTimes(2);

    pointerDown(trigger);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onDragCancel).toHaveBeenCalledTimes(3);

    pointerDown(trigger);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    fireEvent.blur(window);
    expect(onDragCancel).toHaveBeenCalledTimes(4);

    pointerDown(trigger);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    unmount();
    expect(onDragCancel).toHaveBeenCalledTimes(5);
  });

  it("disabled отменяет активный drag и не запускает жест", () => {
    const onDragStart = vi.fn();
    const onDragCancel = vi.fn();
    const onPrimary = vi.fn();
    const { rerender } = render(
      <Harness
        primaryAction={onPrimary}
        onDragStart={onDragStart}
        onDragCancel={onDragCancel}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    pointerDown(trigger);
    fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
    expect(onDragStart).toHaveBeenCalledTimes(1);

    rerender(
      <Harness
        primaryAction={onPrimary}
        disabled
        onDragStart={onDragStart}
        onDragCancel={onDragCancel}
      />,
    );
    expect(onDragCancel).toHaveBeenCalledTimes(1);

    rerender(
      <Harness
        primaryAction={onPrimary}
        disabled={false}
        onDragStart={onDragStart}
        onDragCancel={onDragCancel}
      />,
    );
    pointerDown(trigger);
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyUp(trigger, { key: "Enter" });
    expect(onDragStart).toHaveBeenCalledTimes(1);
  });

  it("touch-путь начинает drag после короткого удержания 180–200 мс, подъёма и смещения >8 px", async () => {
    vi.useFakeTimers();
    const onDragStart = vi.fn();
    const onDropCancel = vi.fn();
    render(
      <Harness onDragStart={onDragStart} onDragCancel={onDropCancel} />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    expect(TOUCH_DRAG_HOLD_MS).toBeGreaterThanOrEqual(180);
    expect(TOUCH_DRAG_HOLD_MS).toBeLessThanOrEqual(200);
    expect(TOUCH_DRAG_HOLD_MS).toBeLessThan(LONG_PRESS_DELAY_MS);

    pointerDown(trigger, 20, 20, 1, "touch");
    expect(trigger).not.toHaveAttribute("data-lift");
    await advance(TOUCH_DRAG_HOLD_MS - 1);
    expect(trigger).not.toHaveAttribute("data-lift");
    await advance(1);
    // По удержанию включается видимое состояние подъёма ещё до движения.
    expect(trigger).toHaveAttribute("data-lift", "true");
    expect(trigger).toHaveAttribute("aria-grabbed", "true");
    expect(onDragStart).not.toHaveBeenCalled();

    fireEvent.pointerMove(window, {
      clientX: 29,
      clientY: 20,
      pointerId: 1,
      pointerType: "touch",
    });
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveAttribute("data-lift", "true");

    fireEvent.pointerUp(window, {
      clientX: 29,
      clientY: 20,
      pointerId: 1,
      pointerType: "touch",
    });
    expect(trigger).not.toHaveAttribute("data-lift");
    expect(trigger).not.toHaveAttribute("aria-grabbed");
    finishFakeTimers();
  });

  it("быстрый touch-свайп >8 px до удержания — прокрутка: drag не стартует, preventDefault нет, удержание отменяется", async () => {
    vi.useFakeTimers();
    const onDragStart = vi.fn();
    render(<Harness onDragStart={onDragStart} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    const touch = (x: number, y: number) => ({
      identifier: 1,
      clientX: x,
      clientY: y,
      pageX: x,
      pageY: y,
    });

    pointerDown(trigger, 20, 20, 1, "touch");
    fireEvent.touchStart(trigger, {
      touches: [touch(20, 20)],
      targetTouches: [touch(20, 20)],
      changedTouches: [touch(20, 20)],
    });
    await advance(60);
    const moveAllowed = fireEvent.touchMove(window, {
      touches: [touch(60, 20)],
      targetTouches: [touch(60, 20)],
      changedTouches: [touch(60, 20)],
    });
    expect(moveAllowed).toBe(true);
    expect(onDragStart).not.toHaveBeenCalled();
    expect(trigger).not.toHaveAttribute("data-lift");
    expect(trigger).not.toHaveAttribute("aria-grabbed");
    expect(screen.queryByRole("dialog")).toBeNull();
    // Удержание отменено: ожидание дальше порога не запускает drag.
    await advance(TOUCH_DRAG_HOLD_MS + 500);
    expect(onDragStart).not.toHaveBeenCalled();
    expect(trigger).not.toHaveAttribute("data-lift");

    pointerDown(trigger, 20, 20, 1, "touch");
    await advance(TOUCH_DRAG_HOLD_MS + 500);
    expect(onDragStart).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    // Удержание без движения показывает подъём, но drag не стартует.
    expect(trigger).toHaveAttribute("data-lift", "true");
    fireEvent.pointerUp(trigger, { pointerId: 1, pointerType: "touch" });
    expect(trigger).not.toHaveAttribute("data-lift");
    finishFakeTimers();
  });

  it("после удержания и смещения >8 px touchmove подавляется через preventDefault", async () => {
    vi.useFakeTimers();
    const onDragStart = vi.fn();
    render(<Harness onDragStart={onDragStart} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    const touch = (x: number, y: number) => ({
      identifier: 1,
      clientX: x,
      clientY: y,
      pageX: x,
      pageY: y,
    });
    pointerDown(trigger, 20, 20, 1, "touch");
    fireEvent.touchStart(trigger, {
      touches: [touch(20, 20)],
      targetTouches: [touch(20, 20)],
      changedTouches: [touch(20, 20)],
    });
    await advance(TOUCH_DRAG_HOLD_MS);
    const moveAllowed = fireEvent.touchMove(window, {
      touches: [touch(40, 20)],
      targetTouches: [touch(40, 20)],
      changedTouches: [touch(40, 20)],
    });
    expect(moveAllowed).toBe(false);
    expect(onDragStart).toHaveBeenCalledTimes(1);
    fireEvent.touchEnd(window, {
      touches: [],
      targetTouches: [],
      changedTouches: [touch(40, 20)],
    });
    expect(trigger).not.toHaveAttribute("data-lift");
    finishFakeTimers();
  });

  it("мышь/десктоп начинает drag сразу при смещении >8 px без удержания и без подъёма", () => {
    const onDragStart = vi.fn();
    render(<Harness onDragStart={onDragStart} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    pointerDown(trigger, 20, 20, 1, "mouse");
    fireEvent.pointerMove(window, {
      clientX: 29,
      clientY: 20,
      pointerId: 1,
      pointerType: "mouse",
    });
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(trigger).not.toHaveAttribute("data-lift");
    expect(trigger).not.toHaveAttribute("aria-grabbed");
  });

  it("отмены и очистка снимают видимое состояние подъёма", async () => {
    vi.useFakeTimers();
    const onDragCancel = vi.fn();
    render(<Harness onDragStart={vi.fn()} onDragCancel={onDragCancel} />);
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    const startLifted = async (): Promise<void> => {
      pointerDown(trigger, 20, 20, 1, "touch");
      await advance(TOUCH_DRAG_HOLD_MS);
      expect(trigger).toHaveAttribute("data-lift", "true");
    };

    await startLifted();
    fireEvent.pointerCancel(trigger, { pointerId: 1, pointerType: "touch" });
    expect(trigger).not.toHaveAttribute("data-lift");
    expect(trigger).not.toHaveAttribute("aria-grabbed");

    await startLifted();
    fireEvent.touchCancel(window, {
      touches: [],
      targetTouches: [],
      changedTouches: [
        { identifier: 1, clientX: 20, clientY: 20, pageX: 20, pageY: 20 },
      ],
    });
    expect(trigger).not.toHaveAttribute("data-lift");

    await startLifted();
    fireEvent.pointerMove(window, {
      clientX: 29,
      clientY: 20,
      pointerId: 1,
      pointerType: "touch",
    });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(trigger).not.toHaveAttribute("data-lift");
    expect(onDragCancel).toHaveBeenCalled();

    await startLifted();
    fireEvent.blur(window);
    expect(trigger).not.toHaveAttribute("data-lift");

    await startLifted();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    try {
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(trigger).not.toHaveAttribute("data-lift");
      expect(trigger).not.toHaveAttribute("aria-grabbed");
    } finally {
      delete (document as unknown as { visibilityState?: unknown })
        .visibilityState;
    }
    finishFakeTimers();
  });

  it("интерактивные дочерние элементы не запускают drag и обрабатывают свой клик", () => {
    const onChildClick = vi.fn();
    function WithChild(): ReactNode {
      const { triggerProps } = useLongPress({
        onDragStart: vi.fn(),
        onDragMove: vi.fn(),
        onDragEnd: vi.fn(),
      });
      return (
        <div data-testid="source" {...triggerProps}>
          <button type="button" onClick={onChildClick}>
            Карандаш
          </button>
          <input aria-label="Поле" />
        </div>
      );
    }
    render(<WithChild />);
    const source = screen.getByTestId("source");
    const child = screen.getByRole("button", { name: "Карандаш" });
    const input = screen.getByRole("textbox", { name: "Поле" });

    pointerDown(child, 10, 10);
    fireEvent.pointerMove(window, { clientX: 40, clientY: 10, pointerId: 1 });
    expect(source).not.toHaveClass("drag-src");
    fireEvent.click(child);
    expect(onChildClick).toHaveBeenCalledTimes(1);

    pointerDown(input, 10, 10);
    fireEvent.pointerMove(window, { clientX: 40, clientY: 10, pointerId: 1 });
    expect(source).not.toHaveClass("drag-src");
    expect(input).toHaveValue("");
  });
});

describe("useLongPress: reduced-motion и стили зоны удержания", () => {
  it("reduced-motion не влияет на логику основного действия", () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      const onPrimary = vi.fn();
      render(<Harness primaryAction={onPrimary} />);
      const trigger = screen.getByRole("button", { name: "Глава 1" });
      fireEvent.keyDown(trigger, { key: "Enter" });
      fireEvent.keyUp(trigger, { key: "Enter" });
      expect(onPrimary).toHaveBeenCalledTimes(1);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("зона удержания отключает выделение и callout, но не touch-action", () => {
    expect(rule(".long-press-target")).toMatch(/user-select:\s*none/u);
    expect(rule(".long-press-target")).toMatch(
      /-webkit-touch-callout:\s*none/u,
    );
    expect(rule(".long-press-target")).not.toMatch(/touch-action:\s*none/u);
  });

  it("подъём оформлен токенами «Рукописи» и отключает трансформацию в reduced-motion", () => {
    const lift = rule('.long-press-target[data-lift="true"]');
    expect(lift).toMatch(/box-shadow:\s*var\(--shadow-md\)/u);
    expect(lift).toMatch(/transform:\s*scale\(1\.02\)/u);
    expect(lift).toMatch(/transition:/u);
    expect(lift).toMatch(/var\(--motion-state\)/u);
    expect(lift).not.toMatch(/\d+ms/u);

    const reducedStart = COMPONENTS_CSS.indexOf(
      "@media (prefers-reduced-motion: reduce)",
    );
    expect(reducedStart).toBeGreaterThan(-1);
    const reduced = COMPONENTS_CSS.slice(reducedStart);
    expect(reduced).toMatch(
      /\.long-press-target\[data-lift="true"\]\s*\{[^}]*transition:\s*none/u,
    );
    expect(reduced).toMatch(
      /\.long-press-target\[data-lift="true"\]\s*\{[^}]*transform:\s*none/u,
    );
  });
});
