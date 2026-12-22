import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TelegramProvider } from "../telegram/context";
import { fakeTelegramWithBack } from "../test/fakes";
import {
  DESK_OVERLAY_HISTORY_KEY,
  DeskOverlayStack,
  useDeskOverlays,
  type DeskOverlayEntry,
} from "./DeskOverlayStack";

const SOURCE = readFileSync(
  join(import.meta.dirname, "DeskOverlayStack.tsx"),
  "utf8",
);

function OverlayControls(): ReactNode {
  const overlays = useDeskOverlays();
  return (
    <div className="test-overlay-controls">
      <button
        type="button"
        onClick={() => {
          overlays.open("second", { title: "Второй", closeKind: "back" });
        }}
      >
        Открыть второй
      </button>
      <button
        type="button"
        onClick={() => {
          overlays.replace("replaced", { title: "Замена", closeKind: "close" });
        }}
      >
        Заменить слой
      </button>
      <button
        type="button"
        onClick={() => {
          overlays.closeAll();
        }}
      >
        Закрыть все
      </button>
    </div>
  );
}

function StackHarness(): ReactNode {
  const overlays = useDeskOverlays();
  return (
    <main>
      <output data-testid="stack">
        {overlays.stack.map((entry) => entry.id).join(",")}
      </output>
      <button
        type="button"
        onClick={(event) => {
          overlays.open("first", {
            title: "Поиск",
            closeKind: "back",
            returnFocus: event.currentTarget,
          });
        }}
      >
        Открыть первый
      </button>
    </main>
  );
}

function renderStack(
  renderOverlay?: (entry: DeskOverlayEntry) => ReactNode,
  children?: ReactNode,
) {
  const telegram = fakeTelegramWithBack("test-init-data");
  const result = render(
    <TelegramProvider context={telegram}>
      <DeskOverlayStack
        renderOverlay={
          renderOverlay ?? (() => <p>Содержимое оверлея</p>)
        }
      >
        {children ?? <StackHarness />}
      </DeskOverlayStack>
    </TelegramProvider>,
  );
  return { ...result, telegram };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/desk");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/desk");
});

describe("DeskOverlayStack: стек, история и фокус", () => {
  it("открывает слой, хранит верхний, синхронизирует историю и возвращает фокус на триггер", async () => {
    const backSpy = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined);
    const pushSpy = vi.spyOn(window.history, "pushState");
    renderStack((entry) => (
      <>
        <p data-top={entry.id}>Содержимое {entry.id}</p>
        <OverlayControls />
      </>
    ));

    expect(screen.getByTestId("stack")).toHaveTextContent("");
    const trigger = screen.getByRole("button", { name: "Открыть первый" });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("dialog", { name: "Поиск" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveClass("desk-overlay__panel");
    const labelledBy = dialog.getAttribute("aria-labelledby") ?? "";
    expect(document.getElementById(labelledBy)).toHaveTextContent("Поиск");
    expect(screen.getByTestId("stack")).toHaveTextContent("first");
    expect(document.querySelector(".desk-overlay-stack__content")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(pushSpy).toHaveBeenCalled();
    expect(window.history.state).toMatchObject({
      [DESK_OVERLAY_HISTORY_KEY]: 1,
    });

    fireEvent.click(within(dialog).getByRole("button", { name: "Назад" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("stack")).toHaveTextContent("");
    expect(
      document.querySelector(".desk-overlay-stack__content"),
    ).not.toHaveAttribute("aria-hidden");
    expect(trigger).toHaveFocus();
    expect(backSpy).toHaveBeenCalledTimes(1);
  });

  it("закрывает только верхний слой через Escape, фон и Telegram BackButton", async () => {
    vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    const { telegram } = renderStack((entry) => (
      <>
        <p data-top={entry.id}>Содержимое {entry.id}</p>
        <OverlayControls />
      </>
    ));
    const trigger = screen.getByRole("button", { name: "Открыть первый" });
    fireEvent.click(trigger);
    fireEvent.click(
      await screen.findByRole("button", { name: "Открыть второй" }),
    );

    expect(
      await screen.findByRole("dialog", { name: "Второй" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("stack")).toHaveTextContent("first,second");
    expect(window.history.state).toMatchObject({
      [DESK_OVERLAY_HISTORY_KEY]: 2,
    });

    // Escape закрывает только верхний слой, под ним остаётся «Поиск».
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      await screen.findByRole("dialog", { name: "Поиск" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Второй" })).toBeNull();
    expect(screen.getByTestId("stack")).toHaveTextContent("first");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);

    // Фон закрывает только верхний слой.
    fireEvent.click(screen.getByRole("button", { name: "Открыть второй" }));
    const second = await screen.findByRole("dialog", { name: "Второй" });
    fireEvent.click(
      second.parentElement!.querySelector(".desk-overlay__backdrop")!,
    );
    expect(
      await screen.findByRole("dialog", { name: "Поиск" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("stack")).toHaveTextContent("first");

    // Telegram BackButton закрывает верхний слой и снимается на пустом стейке.
    fireEvent.click(screen.getByRole("button", { name: "Открыть второй" }));
    expect(
      await screen.findByRole("dialog", { name: "Второй" }),
    ).toBeInTheDocument();
    expect(telegram.isBackVisible()).toBe(true);
    act(() => {
      telegram.pressBack();
    });
    expect(
      await screen.findByRole("dialog", { name: "Поиск" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("stack")).toHaveTextContent("first");
    expect(telegram.isBackVisible()).toBe(true);
    act(() => {
      telegram.pressBack();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("stack")).toHaveTextContent("");
    expect(telegram.isBackVisible()).toBe(false);
  });

  it("заменяет верхний слой без новой записи истории и сохраняет возврат фокуса", async () => {
    vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    const pushSpy = vi.spyOn(window.history, "pushState");
    renderStack(() => <OverlayControls />);
    const trigger = screen.getByRole("button", { name: "Открыть первый" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(
      await screen.findByRole("dialog", { name: "Поиск" }),
    ).toBeInTheDocument();
    const pushesBefore = pushSpy.mock.calls.length;

    fireEvent.click(screen.getByRole("button", { name: "Заменить слой" }));
    const replaced = await screen.findByRole("dialog", { name: "Замена" });
    expect(screen.getByTestId("stack")).toHaveTextContent("replaced");
    expect(replaceSpy).toHaveBeenCalled();
    expect(pushSpy).toHaveBeenCalledTimes(pushesBefore);
    expect(window.history.state).toMatchObject({
      [DESK_OVERLAY_HISTORY_KEY]: 1,
    });
    expect(replaced.contains(document.activeElement)).toBe(true);

    fireEvent.click(within(replaced).getByRole("button", { name: "Закрыть" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("по popstate уменьшает стек до глубины из истории и возвращает фокус", async () => {
    vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    renderStack((entry) => (
      <>
        <p data-top={entry.id}>Содержимое {entry.id}</p>
        <OverlayControls />
      </>
    ));
    const trigger = screen.getByRole("button", { name: "Открыть первый" });
    fireEvent.click(trigger);
    fireEvent.click(
      await screen.findByRole("button", { name: "Открыть второй" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Второй" }),
    ).toBeInTheDocument();

    act(() => {
      window.history.replaceState(
        { [DESK_OVERLAY_HISTORY_KEY]: 1 },
        "",
        "/desk",
      );
      window.dispatchEvent(
        new PopStateEvent("popstate", { state: window.history.state }),
      );
    });
    expect(
      await screen.findByRole("dialog", { name: "Поиск" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("stack")).toHaveTextContent("first");

    act(() => {
      window.history.replaceState(null, "", "/desk");
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("stack")).toHaveTextContent("");
    expect(trigger).toHaveFocus();
  });

  it("возвращает фокус на доступный fallback, если триггер исчез, и ловит Tab", async () => {
    const goSpy = vi
      .spyOn(window.history, "go")
      .mockImplementation(() => undefined);
    function FallbackHarness(): ReactNode {
      const overlays = useDeskOverlays();
      const [showTrigger, setShowTrigger] = useState(true);
      const triggerRef = { current: null as HTMLButtonElement | null };
      const fallbackRef = { current: null as HTMLButtonElement | null };
      return (
        <main>
          {showTrigger ? (
            <button
              type="button"
              ref={(element) => {
                triggerRef.current = element;
              }}
              onClick={() => {
                const trigger = triggerRef.current;
                setShowTrigger(false);
                overlays.open("first", {
                  title: "Первый",
                  closeKind: "back",
                  returnFocus: trigger,
                  fallbackFocus: fallbackRef.current,
                });
              }}
            >
              Исчезающий триггер
            </button>
          ) : null}
          <button
            type="button"
            ref={(element) => {
              fallbackRef.current = element;
            }}
          >
            Запасной фокус
          </button>
        </main>
      );
    }

    renderStack(
      () => (
        <div>
          <button type="button">Поле один</button>
          <button type="button">Поле два</button>
          <OverlayControls />
        </div>
      ),
      <FallbackHarness />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Исчезающий триггер" }));
    const dialog = await screen.findByRole("dialog", { name: "Первый" });
    expect(
      screen.queryByRole("button", { name: "Исчезающий триггер" }),
    ).toBeNull();

    // Фокус-ловушка: Tab с последнего элемента уходит на первый, Shift+Tab — обратно.
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>("button:not([disabled])"),
    );
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    act(() => {
      last.focus();
    });
    fireEvent.keyDown(document, { key: "Tab" });
    expect(first).toHaveFocus();
    act(() => {
      first.focus();
    });
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();

    fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть все" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Запасной фокус" })).toHaveFocus();
    expect(goSpy).toHaveBeenCalled();
  });

  it("закрывает все слои и возвращает фокус на триггер нижнего слоя", async () => {
    vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    const goSpy = vi
      .spyOn(window.history, "go")
      .mockImplementation(() => undefined);
    renderStack((entry) => (
      <>
        <p data-top={entry.id}>Содержимое {entry.id}</p>
        <OverlayControls />
      </>
    ));
    const trigger = screen.getByRole("button", { name: "Открыть первый" });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(
      await screen.findByRole("button", { name: "Открыть второй" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Второй" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("stack")).toHaveTextContent("first,second");

    fireEvent.click(screen.getByRole("button", { name: "Закрыть все" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("stack")).toHaveTextContent("");
    expect(trigger).toHaveFocus();
    expect(goSpy).toHaveBeenCalledWith(-2);
  });

  it("не делает второй history.back при быстром закрытии и добирает запись по popstate", async () => {
    const backSpy = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined);
    const goSpy = vi
      .spyOn(window.history, "go")
      .mockImplementation(() => undefined);
    renderStack((entry) => (
      <>
        <p data-top={entry.id}>Содержимое {entry.id}</p>
        <OverlayControls />
      </>
    ));
    const trigger = screen.getByRole("button", { name: "Открыть первый" });
    fireEvent.click(trigger);
    fireEvent.click(
      await screen.findByRole("button", { name: "Открыть второй" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Второй" }),
    ).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("stack")).toHaveTextContent("first");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("stack")).toHaveTextContent("");
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveFocus();

    act(() => {
      window.dispatchEvent(
        new PopStateEvent("popstate", {
          state: { [DESK_OVERLAY_HISTORY_KEY]: 1 },
        }),
      );
    });
    expect(goSpy).toHaveBeenCalledWith(-1);
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    });
    expect(goSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("stack")).toHaveTextContent("");
  });

  it("не перехватывает BackButton старого экрана, пока стек оверлеев пуст", () => {
    const telegram = fakeTelegramWithBack("test-init-data");
    const oldHandler = vi.fn();
    telegram.showBackButton(true);
    const unsubscribe = telegram.onBackButton(oldHandler);
    render(
      <TelegramProvider context={telegram}>
        <DeskOverlayStack renderOverlay={() => null}>
          <main>
            <button type="button">Старый экран</button>
          </main>
        </DeskOverlayStack>
      </TelegramProvider>,
    );
    expect(telegram.isBackVisible()).toBe(true);
    act(() => {
      telegram.pressBack();
    });
    expect(oldHandler).toHaveBeenCalledTimes(1);
    expect(telegram.isBackVisible()).toBe(true);
    unsubscribe();
  });

  it("не использует innerHTML/dangerouslySetInnerHTML в исходнике стека", () => {
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML/);
  });
});
