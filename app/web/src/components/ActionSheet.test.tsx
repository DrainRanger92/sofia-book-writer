import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useRef, useState, type ReactNode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ActionSheet, type ActionSheetItem } from "./index";
import {
  LONG_PRESS_CLASS,
  LONG_PRESS_DELAY_MS,
  useLongPress,
} from "../lib/use-long-press";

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

function standardItems(
  onRename: () => void = vi.fn(),
  onDelete: () => void = vi.fn(),
): ActionSheetItem[] {
  return [
    { id: "rename", label: "Переименовать", onSelect: onRename },
    {
      id: "delete",
      label: "Удалить",
      tone: "danger",
      onSelect: onDelete,
    },
  ];
}

interface LongPressHarnessProps {
  readonly withPrimaryAction?: boolean;
  readonly disabled?: boolean;
  readonly items: readonly ActionSheetItem[];
  readonly onPrimaryAction?: (() => void) | undefined;
}

function LongPressHarness({
  withPrimaryAction = true,
  disabled = false,
  items,
  onPrimaryAction,
}: LongPressHarnessProps): ReactNode {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const { triggerProps } = useLongPress({
    onOpen: () => setOpen(true),
    primaryAction: withPrimaryAction ? onPrimaryAction : undefined,
    hasPrimaryAction: withPrimaryAction,
    disabled,
  });
  return (
    <div>
      <button
        type="button"
        ref={triggerRef}
        className={`trigger ${LONG_PRESS_CLASS}`}
        {...triggerProps}
        onClick={withPrimaryAction ? onPrimaryAction : undefined}
      >
        Глава 1
      </button>
      <ActionSheet
        open={open}
        title="Глава 1"
        items={items}
        onClose={() => setOpen(false)}
        returnFocusRef={triggerRef}
      />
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

function closeWithEscape(): void {
  fireEvent.keyDown(document, { key: "Escape" });
}

describe("useLongPress: удержание и подавление click", () => {
  it("открывает шторку удержанием ≈500 мс и подавляет следующий click", async () => {
    vi.useFakeTimers();
    const onPrimary = vi.fn();
    const onRename = vi.fn();
    const onDelete = vi.fn();
    expect(LONG_PRESS_DELAY_MS).toBe(500);
    render(
      <LongPressHarness
        items={standardItems(onRename, onDelete)}
        onPrimaryAction={onPrimary}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    pointerDown(trigger);
    await advance(499);
    expect(screen.queryByRole("dialog")).toBeNull();
    await advance(1);

    const dialog = screen.getByRole("dialog", { name: "Глава 1" });
    expect(dialog).toHaveClass("sheet__panel", "theme-menu");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy ?? "")).toHaveTextContent(
      "Глава 1",
    );
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(dialog.parentElement).toHaveClass("sheet", "action-sheet");
    expect(within(dialog).getByRole("button", { name: "Закрыть" })).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Переименовать" }),
    ).toBeInTheDocument();
    const list = dialog.querySelector(".action-sheet__list");
    expect(list).not.toBeNull();
    expect(list?.querySelectorAll("svg")).toHaveLength(0);

    fireEvent.pointerUp(trigger);
    fireEvent.click(trigger);
    expect(onPrimary).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Глава 1" })).toBeInTheDocument();
    finishFakeTimers();
  });

  it("короткий тап сохраняет основное действие и не открывает шторку", async () => {
    vi.useFakeTimers();
    const onPrimary = vi.fn();
    render(
      <LongPressHarness
        items={standardItems()}
        onPrimaryAction={onPrimary}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    pointerDown(trigger);
    await advance(120);
    fireEvent.pointerUp(trigger);
    await advance(500);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(trigger);
    expect(onPrimary).toHaveBeenCalledTimes(1);
    finishFakeTimers();
  });

  it("движение больше порога, pointerup, pointerleave и pointercancel отменяют таймер", async () => {
    vi.useFakeTimers();
    const onPrimary = vi.fn();
    render(
      <LongPressHarness
        items={standardItems()}
        onPrimaryAction={onPrimary}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    pointerDown(trigger, 20, 20);
    fireEvent.pointerMove(trigger, { clientX: 31, clientY: 20 });
    await advance(600);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.pointerUp(trigger);
    fireEvent.click(trigger);
    expect(onPrimary).toHaveBeenCalledTimes(1);

    pointerDown(trigger, 20, 20);
    fireEvent.pointerLeave(trigger);
    await advance(600);
    expect(screen.queryByRole("dialog")).toBeNull();

    pointerDown(trigger, 20, 20);
    fireEvent.pointerCancel(trigger);
    await advance(600);
    expect(screen.queryByRole("dialog")).toBeNull();
    finishFakeTimers();
  });

  it("смещение ровно на порог 10 px не отменяет удержание", async () => {
    vi.useFakeTimers();
    render(
      <LongPressHarness
        items={standardItems()}
        onPrimaryAction={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    pointerDown(trigger, 20, 20);
    // Смещение на (10, 0) — ровно порог: таймер продолжает идти.
    fireEvent.pointerMove(trigger, { clientX: 30, clientY: 20 });
    await advance(500);
    expect(screen.getByRole("dialog", { name: "Глава 1" })).toBeInTheDocument();
    finishFakeTimers();
  });
});

describe("useLongPress: контекстное меню и клавиатура", () => {
  it("открывает шторку по contextmenu, ContextMenu, Shift+F10 и Enter/Space без основного действия", () => {
    const onPrimary = vi.fn();
    render(
      <LongPressHarness
        withPrimaryAction={false}
        items={standardItems()}
        onPrimaryAction={onPrimary}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    expect(fireEvent.contextMenu(trigger, { button: 2 })).toBe(false);
    expect(screen.getByRole("dialog", { name: "Глава 1" })).toBeInTheDocument();
    closeWithEscape();

    fireEvent.keyDown(trigger, { key: "ContextMenu" });
    expect(screen.getByRole("dialog", { name: "Глава 1" })).toBeInTheDocument();
    closeWithEscape();

    fireEvent.keyDown(trigger, { key: "F10", shiftKey: true });
    expect(screen.getByRole("dialog", { name: "Глава 1" })).toBeInTheDocument();
    closeWithEscape();

    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Глава 1" })).toBeInTheDocument();
    closeWithEscape();
    fireEvent.keyUp(trigger, { key: "Enter" });

    fireEvent.keyDown(trigger, { key: " " });
    expect(screen.getByRole("dialog", { name: "Глава 1" })).toBeInTheDocument();
    closeWithEscape();
    fireEvent.keyUp(trigger, { key: " " });
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it("без primaryAction короткий Enter/Space шлёт нативный click, disabled блокирует удержание", async () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    function NativePrimaryHarness({
      disabled,
    }: {
      readonly disabled: boolean;
    }): ReactNode {
      const [open, setOpen] = useState(false);
      const { triggerProps } = useLongPress({
        onOpen: () => setOpen(true),
        hasPrimaryAction: true,
        disabled,
      });
      return (
        <div>
          <button type="button" {...triggerProps} onClick={onClick}>
            Строка главы
          </button>
          <ActionSheet
            open={open}
            title="Строка главы"
            items={standardItems()}
            onClose={() => setOpen(false)}
          />
        </div>
      );
    }

    const { rerender } = render(<NativePrimaryHarness disabled={false} />);
    const trigger = screen.getByRole("button", { name: "Строка главы" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    await advance(100);
    fireEvent.keyUp(trigger, { key: "Enter" });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.keyDown(trigger, { key: "Enter" });
    await advance(500);
    expect(screen.getByRole("dialog", { name: "Строка главы" })).toBeInTheDocument();
    fireEvent.keyUp(trigger, { key: "Enter" });
    expect(onClick).toHaveBeenCalledTimes(1);
    closeWithEscape();
    await advance(0);

    rerender(<NativePrimaryHarness disabled />);
    pointerDown(trigger);
    await advance(600);
    expect(screen.queryByRole("dialog")).toBeNull();
    finishFakeTimers();
  });

  it("долгое удержание Enter/Space открывает шторку, короткое — выполняет основное действие", async () => {
    vi.useFakeTimers();
    const onPrimary = vi.fn();
    render(
      <LongPressHarness
        items={standardItems()}
        onPrimaryAction={onPrimary}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });

    fireEvent.keyDown(trigger, { key: "Enter" });
    await advance(499);
    expect(screen.queryByRole("dialog")).toBeNull();
    await advance(1);
    expect(screen.getByRole("dialog", { name: "Глава 1" })).toBeInTheDocument();
    fireEvent.keyUp(trigger, { key: "Enter" });
    expect(onPrimary).not.toHaveBeenCalled();
    closeWithEscape();
    await advance(0);

    fireEvent.keyDown(trigger, { key: " " });
    await advance(500);
    expect(screen.getByRole("dialog", { name: "Глава 1" })).toBeInTheDocument();
    fireEvent.keyUp(trigger, { key: " " });
    expect(onPrimary).not.toHaveBeenCalled();
    closeWithEscape();
    await advance(0);

    fireEvent.keyDown(trigger, { key: "Enter" });
    await advance(100);
    fireEvent.keyUp(trigger, { key: "Enter" });
    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.keyDown(trigger, { key: " " });
    await advance(100);
    fireEvent.keyUp(trigger, { key: " " });
    expect(onPrimary).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    finishFakeTimers();
  });
});

describe("ActionSheet: пункты, состояния и закрытие", () => {
  it("блокирует disabled/pending и вызывает только разрешённый пункт", () => {
    const onRename = vi.fn();
    const onDelete = vi.fn();
    const onUndo = vi.fn();
    const { rerender } = render(
      <ActionSheet
        open
        title="Глава 1"
        onClose={vi.fn()}
        items={[
          { id: "rename", label: "Переименовать", onSelect: onRename },
          {
            id: "delete",
            label: "Удалить",
            tone: "danger",
            disabled: true,
            onSelect: onDelete,
          },
          {
            id: "undo",
            label: "Отменить",
            pending: true,
            onSelect: onUndo,
          },
        ]}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Глава 1" });
    const rename = within(dialog).getByRole("button", {
      name: "Переименовать",
    });
    const remove = within(dialog).getByRole("button", { name: "Удалить" });
    const undo = within(dialog).getByRole("button", { name: "Отменить" });
    expect(rename).not.toBeDisabled();
    expect(remove).toBeDisabled();
    expect(remove).toHaveClass("action-sheet__item", "action-sheet__item--danger");
    expect(undo).toBeDisabled();
    expect(undo).toHaveAttribute("aria-busy", "true");
    expect(undo).toHaveClass("action-sheet__item--pending");

    fireEvent.click(remove);
    fireEvent.click(undo);
    expect(onDelete).not.toHaveBeenCalled();
    expect(onUndo).not.toHaveBeenCalled();
    fireEvent.click(rename);
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();
    expect(onUndo).not.toHaveBeenCalled();

    rerender(
      <ActionSheet
        open
        pending
        title="Глава 1"
        onClose={vi.fn()}
        items={standardItems(onRename, onDelete)}
      />,
    );
    const pendingDialog = screen.getByRole("dialog", { name: "Глава 1" });
    expect(
      pendingDialog.querySelector(".action-sheet__list"),
    ).toHaveAttribute("aria-busy", "true");
    const pendingList = pendingDialog.querySelector(".action-sheet__list");
    expect(pendingList).not.toBeNull();
    for (const button of within(pendingList as HTMLElement).getAllByRole(
      "button",
    )) {
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute("aria-busy", "true");
    }
    fireEvent.click(
      within(pendingDialog).getByRole("button", { name: "Переименовать" }),
    );
    expect(onRename).toHaveBeenCalledTimes(1);
  });

  it("закрывается фоном, Escape и кнопкой и возвращает фокус на триггер", () => {
    render(
      <LongPressHarness
        items={standardItems()}
        onPrimaryAction={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Глава 1" });
    trigger.focus();

    fireEvent.contextMenu(trigger);
    expect(screen.getByRole("dialog", { name: "Глава 1" })).toBeInTheDocument();
    fireEvent.click(document.querySelector(".sheet__backdrop") as Element);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.contextMenu(trigger);
    closeWithEscape();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.contextMenu(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("возвращает фокус на доступный fallback, если триггер удалён", () => {
    function FocusFallbackHarness({
      showTrigger,
    }: {
      readonly showTrigger: boolean;
    }): ReactNode {
      const [open, setOpen] = useState(false);
      const triggerRef = useRef<HTMLButtonElement | null>(null);
      return (
        <main>
          {showTrigger ? (
            <button
              type="button"
              ref={triggerRef}
              onClick={() => setOpen(true)}
            >
              Открыть действия
            </button>
          ) : null}
          <button type="button">Запасной элемент</button>
          <ActionSheet
            open={open}
            title="Глава 1"
            items={standardItems()}
            onClose={() => setOpen(false)}
            returnFocusRef={triggerRef}
          />
        </main>
      );
    }

    const { rerender } = render(<FocusFallbackHarness showTrigger />);
    const trigger = screen.getByRole("button", { name: "Открыть действия" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Глава 1" })).toBeInTheDocument();

    rerender(<FocusFallbackHarness showTrigger={false} />);
    expect(
      screen.queryByRole("button", { name: "Открыть действия" }),
    ).toBeNull();
    closeWithEscape();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Запасной элемент" })).toHaveFocus();
  });

  it("доступен: dialog/aria-modal/aria-labelledby, фокус-ловушка и перенос фокуса", () => {
    render(
      <ActionSheet
        open
        title="Книга «София»"
        onClose={vi.fn()}
        items={standardItems()}
        closeLabel="Закрыть меню действий"
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Книга «София»" });
    expect(dialog).toHaveAttribute("role", "dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const headingId = dialog.getAttribute("aria-labelledby");
    expect(headingId).toBeTruthy();
    const heading = document.getElementById(headingId ?? "");
    expect(heading?.tagName).toBe("H2");
    expect(heading).toHaveTextContent("Книга «София»");

    const close = screen.getByRole("button", {
      name: "Закрыть меню действий",
    });
    const lastItem = screen.getByRole("button", { name: "Удалить" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(close).toHaveFocus();

    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(lastItem).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(close).toHaveFocus();
  });

  it("reduced-motion не влияет на логику удержания и закрытия", async () => {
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
      render(
        <LongPressHarness
          items={standardItems()}
          onPrimaryAction={vi.fn()}
        />,
      );
      const trigger = screen.getByRole("button", { name: "Глава 1" });
      pointerDown(trigger);
      await advance(500);
      expect(
        screen.getByRole("dialog", { name: "Глава 1" }),
      ).toBeInTheDocument();
      closeWithEscape();
      await advance(0);
      expect(screen.queryByRole("dialog")).toBeNull();
      finishFakeTimers();
    } finally {
      if (vi.isFakeTimers()) {
        vi.useRealTimers();
      }
      window.matchMedia = originalMatchMedia;
    }
  });
});

describe("стили ActionSheet и зоны удержания", () => {
  it("держит список во всю ширину, зоны ≥44 px, тон, фокус и reduced-motion", () => {
    expect(rule(".long-press-target")).toMatch(/user-select:\s*none/u);
    expect(rule(".long-press-target")).toMatch(
      /-webkit-touch-callout:\s*none/u,
    );
    expect(rule(".long-press-target")).not.toMatch(/touch-action:\s*none/u);

    expect(rule(".action-sheet__list")).toMatch(/width:\s*100%/u);
    expect(rule(".action-sheet__list-item")).toMatch(/width:\s*100%/u);

    const item = rule(".action-sheet__item");
    expect(item).toMatch(/width:\s*100%/u);
    expect(item).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(item).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(item).toMatch(/border-radius:\s*var\(--radius\)/u);
    expect(item).toMatch(/font-family:\s*var\(--font-body\)/u);
    expect(item).toMatch(/text-align:\s*left/u);
    expect(item).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(item).toMatch(/transition:[\s\S]*var\(--motion-state\)/u);

    expect(rule(".action-sheet__item:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(rule(".action-sheet__item:disabled")).toMatch(
      /cursor:\s*not-allowed/u,
    );
    expect(rule(".action-sheet__item--danger")).toMatch(
      /color:\s*var\(--danger\)/u,
    );
    expect(rule(".action-sheet__item--pending:disabled")).toMatch(
      /cursor:\s*progress/u,
    );
    expect(rule(".action-sheet__item:active:not(:disabled)")).toMatch(
      /transform:\s*scale\(var\(--motion-press-scale\)\)/u,
    );

    const reduced = COMPONENTS_CSS.slice(
      COMPONENTS_CSS.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(reduced).toContain(".action-sheet__item:active:not(:disabled)");
    expect(reduced).toMatch(/transform:\s*none/u);

    for (const selector of [
      ".action-sheet__item",
      ".action-sheet__item:focus-visible",
      ".action-sheet__item--danger",
      ".long-press-target",
    ]) {
      const body = rule(selector);
      expect(body, `${selector}: hex-цвет`).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
      expect(body, `${selector}: длительность`).not.toMatch(
        /\b\d+(?:\.\d+)?m?s\b/u,
      );
    }
  });
});
