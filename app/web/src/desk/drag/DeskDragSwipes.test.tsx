import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { createTelegramContext, type TelegramContext } from "../../telegram/adapter";
import { TelegramProvider } from "../../telegram/context";
import { DeskDragProvider } from "./DeskDragContext";
import { useDeskDrag } from "./useDeskDrag";

interface SwipeTelegram {
  readonly context: TelegramContext;
  readonly disable: ReturnType<typeof vi.fn>;
  readonly enable: ReturnType<typeof vi.fn>;
}

function createSwipeTelegram(
  options: { readonly throwOnDisable?: boolean; readonly throwOnEnable?: boolean } = {},
): SwipeTelegram {
  const disable = vi.fn(() => {
    if (options.throwOnDisable === true) {
      throw new Error("disable failed");
    }
  });
  const enable = vi.fn(() => {
    if (options.throwOnEnable === true) {
      throw new Error("enable failed");
    }
  });
  const context = createTelegramContext({
    Telegram: {
      WebApp: {
        initData: "test-init-data",
        safeAreaInset: { top: 0 },
        disableVerticalSwipes: disable,
        enableVerticalSwipes: enable,
      },
    },
  });
  return { context, disable, enable };
}

interface DragRowProps {
  readonly onOpen?: (trigger: HTMLElement | null) => void;
}

function DragRow({ onOpen = vi.fn() }: DragRowProps): ReactNode {
  const { triggerProps } = useDeskDrag({
    kind: "chapter",
    id: "ch-1",
    title: "Глава 1",
    onOpen,
  });
  return (
    <button
      type="button"
      className="long-press-target"
      data-drop="chapter"
      {...triggerProps}
    >
      Глава 1
    </button>
  );
}

function renderDrag(telegram: TelegramContext): {
  readonly row: HTMLElement;
  readonly unmount: () => void;
} {
  const view = render(
    <TelegramProvider context={telegram}>
      <DeskDragProvider>
        <div className="desk-booklist" data-desk-scroll="booklist">
          <DragRow />
        </div>
      </DeskDragProvider>
    </TelegramProvider>,
  );
  return { row: screen.getByRole("button", { name: "Глава 1" }), unmount: view.unmount };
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

function startMouseDrag(row: HTMLElement): void {
  pointerDown(row, 20, 20);
  fireEvent.pointerMove(window, { clientX: 31, clientY: 20, pointerId: 1 });
  expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
}

function endMouseDrag(): void {
  fireEvent.pointerUp(window, { clientX: 31, clientY: 20, pointerId: 1 });
}

const cleanupVisibility = (): void => {
  delete (document as unknown as { visibilityState?: unknown }).visibilityState;
};

afterEach(() => {
  cleanupVisibility();
  document.documentElement.style.removeProperty("--safe-top");
  document.documentElement.style.removeProperty("--safe-right");
  document.documentElement.style.removeProperty("--safe-bottom");
  document.documentElement.style.removeProperty("--safe-left");
});

describe("DeskDragProvider: disableVerticalSwipes только на время активного drag", () => {
  it("не вызывает disable/enable глобально при старте, тапе и меню", () => {
    const { context, disable, enable } = createSwipeTelegram();
    const { row } = renderDrag(context);

    expect(disable).not.toHaveBeenCalled();
    expect(enable).not.toHaveBeenCalled();

    pointerDown(row);
    fireEvent.pointerUp(row);
    fireEvent.click(row);
    fireEvent.contextMenu(row);
    expect(disable).not.toHaveBeenCalled();
    expect(enable).not.toHaveBeenCalled();
  });

  it("отключает вертикальные свайпы при старте drag и включает при завершении", () => {
    const { context, disable, enable } = createSwipeTelegram();
    const { row } = renderDrag(context);

    startMouseDrag(row);
    expect(disable).toHaveBeenCalledTimes(1);
    expect(enable).not.toHaveBeenCalled();

    // Движения во время drag не дёргают методы повторно.
    fireEvent.pointerMove(window, { clientX: 50, clientY: 80, pointerId: 1 });
    expect(disable).toHaveBeenCalledTimes(1);
    expect(enable).not.toHaveBeenCalled();

    endMouseDrag();
    expect(disable).toHaveBeenCalledTimes(1);
    expect(enable).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();

    startMouseDrag(row);
    expect(disable).toHaveBeenCalledTimes(2);
    endMouseDrag();
    expect(enable).toHaveBeenCalledTimes(2);
  });

  it("включает свайпы при Escape, blur, скрытии вкладки и размонтировании", () => {
    const { context, disable, enable } = createSwipeTelegram();

    const escapeView = renderDrag(context);
    startMouseDrag(escapeView.row);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(enable).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    escapeView.unmount();

    const blurView = renderDrag(context);
    startMouseDrag(blurView.row);
    fireEvent(window, new Event("blur"));
    expect(enable).toHaveBeenCalledTimes(2);
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    blurView.unmount();

    const visibilityView = renderDrag(context);
    startMouseDrag(visibilityView.row);
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(enable).toHaveBeenCalledTimes(3);
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    visibilityView.unmount();
    cleanupVisibility();

    const unmountView = renderDrag(context);
    startMouseDrag(unmountView.row);
    expect(disable).toHaveBeenCalledTimes(4);
    expect(enable).toHaveBeenCalledTimes(3);
    unmountView.unmount();
    expect(enable).toHaveBeenCalledTimes(4);
    expect(disable).toHaveBeenCalledTimes(4);
  });

  it("не падает при исключениях методов свайпов и всё равно очищает состояние", () => {
    const { context, disable, enable } = createSwipeTelegram({
      throwOnDisable: true,
      throwOnEnable: true,
    });
    const { row, unmount } = renderDrag(context);

    expect(() => startMouseDrag(row)).not.toThrow();
    expect(disable).toHaveBeenCalledTimes(1);
    expect(enable).not.toHaveBeenCalled();

    expect(() => endMouseDrag()).not.toThrow();
    expect(enable).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();

    expect(() => startMouseDrag(row)).not.toThrow();
    expect(() => unmount()).not.toThrow();
    expect(disable).toHaveBeenCalledTimes(2);
    expect(enable).toHaveBeenCalledTimes(2);
  });
});
