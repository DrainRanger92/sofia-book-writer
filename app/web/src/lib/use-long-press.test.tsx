import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  LONG_PRESS_CLASS,
  LONG_PRESS_DELAY_MS,
  useLongPress,
  type UseLongPressOptions,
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

interface LongPressHarnessProps {
  readonly withPrimaryAction?: boolean;
  readonly disabled?: boolean;
  readonly onOpen?: UseLongPressOptions["onOpen"];
  readonly onPrimaryAction?: (() => void) | undefined;
}

function LongPressHarness({
  withPrimaryAction = true,
  disabled = false,
  onOpen = vi.fn(),
  onPrimaryAction,
}: LongPressHarnessProps): ReactNode {
  const { triggerProps } = useLongPress({
    onOpen,
    primaryAction: withPrimaryAction ? onPrimaryAction : undefined,
    hasPrimaryAction: withPrimaryAction,
    disabled,
  });
  return (
    <div>
      <button
        type="button"
        className={`trigger ${LONG_PRESS_CLASS}`}
        {...triggerProps}
        onClick={withPrimaryAction ? onPrimaryAction : undefined}
      >
        Глава 1
      </button>
    </div>
  );
}

function NativePrimaryHarness({
  disabled,
  onOpen,
  onClick,
}: {
  readonly disabled: boolean;
  readonly onOpen: UseLongPressOptions["onOpen"];
  readonly onClick: () => void;
}): ReactNode {
  const { triggerProps } = useLongPress({
    onOpen,
    hasPrimaryAction: true,
    disabled,
  });
  return (
    <div>
      <button type="button" {...triggerProps} onClick={onClick}>
        Строка главы
      </button>
    </div>
  );
}

function pointerDown(target: Element, x = 20, y = 20): void {
  fireEvent.pointerDown(target, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: x,
    clientY: y,
  });
}

async function flushZeroTimers(): Promise<void> {
  // jsdom при переводе фокуса планирует служебный setTimeout(0); несколько
  // тактов с микротасками гарантированно сливают его после эффектов React.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(0);
    });
  }
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await flushZeroTimers();
}

/** Завершает тест с фейковыми часами: сливает служебные таймеры jsdom и возвращает реальные. */
function finishFakeTimers(): void {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
}

describe("useLongPress: удержание и подавление click", () => {
  it("открывает скрытые действия удержанием ≈500 мс и подавляет следующий click", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const onPrimary = vi.fn();
    expect(LONG_PRESS_DELAY_MS).toBe(500);
    render(
      <LongPressHarness onOpen={onOpen} onPrimaryAction={onPrimary} />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    expect(trigger).toHaveClass("long-press-target");
    pointerDown(trigger);
    await advance(499);
    expect(onOpen).not.toHaveBeenCalled();
    await advance(1);

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(trigger);

    fireEvent.pointerUp(trigger);
    fireEvent.click(trigger);
    expect(onPrimary).not.toHaveBeenCalled();
    finishFakeTimers();
  });

  it("короткий тап сохраняет основное действие и не открывает скрытые действия", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const onPrimary = vi.fn();
    render(
      <LongPressHarness onOpen={onOpen} onPrimaryAction={onPrimary} />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    pointerDown(trigger);
    await advance(120);
    fireEvent.pointerUp(trigger);
    await advance(500);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    expect(onPrimary).toHaveBeenCalledTimes(1);
    finishFakeTimers();
  });

  it("движение больше порога, pointerup, pointerleave и pointercancel отменяют таймер", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const onPrimary = vi.fn();
    render(
      <LongPressHarness onOpen={onOpen} onPrimaryAction={onPrimary} />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    pointerDown(trigger, 20, 20);
    fireEvent.pointerMove(trigger, { clientX: 31, clientY: 20 });
    await advance(600);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.pointerUp(trigger);
    fireEvent.click(trigger);
    expect(onPrimary).toHaveBeenCalledTimes(1);

    pointerDown(trigger, 20, 20);
    fireEvent.pointerLeave(trigger);
    await advance(600);
    expect(onOpen).not.toHaveBeenCalled();

    pointerDown(trigger, 20, 20);
    fireEvent.pointerCancel(trigger);
    await advance(600);
    expect(onOpen).not.toHaveBeenCalled();
    finishFakeTimers();
  });

  it("смещение ровно на порог 10 px не отменяет удержание", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    render(
      <LongPressHarness onOpen={onOpen} onPrimaryAction={vi.fn()} />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    pointerDown(trigger, 20, 20);
    // Смещение на (10, 0) — ровно порог: таймер продолжает идти.
    fireEvent.pointerMove(trigger, { clientX: 30, clientY: 20 });
    await advance(500);
    expect(onOpen).toHaveBeenCalledTimes(1);
    finishFakeTimers();
  });
});

describe("useLongPress: контекстное меню и клавиатура", () => {
  it("открывает скрытые действия по contextmenu, ContextMenu, Shift+F10 и Enter/Space без основного действия", () => {
    const onOpen = vi.fn();
    const onPrimary = vi.fn();
    render(
      <LongPressHarness
        withPrimaryAction={false}
        onOpen={onOpen}
        onPrimaryAction={onPrimary}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    expect(fireEvent.contextMenu(trigger, { button: 2 })).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(trigger, { key: "ContextMenu" });
    expect(onOpen).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(trigger, { key: "F10", shiftKey: true });
    expect(onOpen).toHaveBeenCalledTimes(3);

    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledTimes(4);
    fireEvent.keyUp(trigger, { key: "Enter" });

    fireEvent.keyDown(trigger, { key: " " });
    expect(onOpen).toHaveBeenCalledTimes(5);
    fireEvent.keyUp(trigger, { key: " " });
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it("без primaryAction короткий Enter/Space шлёт нативный click, disabled блокирует удержание", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const onClick = vi.fn();
    const { rerender } = render(
      <NativePrimaryHarness
        disabled={false}
        onOpen={onOpen}
        onClick={onClick}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Строка главы" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    await advance(100);
    fireEvent.keyUp(trigger, { key: "Enter" });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.keyDown(trigger, { key: "Enter" });
    await advance(500);
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.keyUp(trigger, { key: "Enter" });
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <NativePrimaryHarness disabled onOpen={onOpen} onClick={onClick} />,
    );
    pointerDown(trigger);
    await advance(600);
    expect(onOpen).toHaveBeenCalledTimes(1);
    finishFakeTimers();
  });

  it("долгое удержание Enter/Space открывает скрытые действия, короткое — выполняет основное действие", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const onPrimary = vi.fn();
    render(
      <LongPressHarness onOpen={onOpen} onPrimaryAction={onPrimary} />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    fireEvent.keyDown(trigger, { key: "Enter" });
    await advance(499);
    expect(onOpen).not.toHaveBeenCalled();
    await advance(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.keyUp(trigger, { key: "Enter" });
    expect(onPrimary).not.toHaveBeenCalled();

    fireEvent.keyDown(trigger, { key: " " });
    await advance(500);
    expect(onOpen).toHaveBeenCalledTimes(2);
    fireEvent.keyUp(trigger, { key: " " });
    expect(onPrimary).not.toHaveBeenCalled();

    fireEvent.keyDown(trigger, { key: "Enter" });
    await advance(100);
    fireEvent.keyUp(trigger, { key: "Enter" });
    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(trigger, { key: " " });
    await advance(100);
    fireEvent.keyUp(trigger, { key: " " });
    expect(onPrimary).toHaveBeenCalledTimes(2);
    expect(onOpen).toHaveBeenCalledTimes(2);
    finishFakeTimers();
  });
});

describe("useLongPress: reduced-motion и стили зоны удержания", () => {
  it("reduced-motion не влияет на логику удержания", async () => {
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
      vi.useFakeTimers();
      const onOpen = vi.fn();
      render(
        <LongPressHarness onOpen={onOpen} onPrimaryAction={vi.fn()} />,
      );
      const trigger = screen.getByRole("button", { name: "Глава 1" });
      pointerDown(trigger);
      await advance(500);
      expect(onOpen).toHaveBeenCalledTimes(1);
      finishFakeTimers();
    } finally {
      if (vi.isFakeTimers()) {
        vi.useRealTimers();
      }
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
});
