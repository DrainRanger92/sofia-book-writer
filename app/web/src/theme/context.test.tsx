import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TelegramContext } from "../telegram/adapter";
import { TelegramProvider } from "../telegram/context";
import { LampProvider, useLampMode } from "./context";
import { LAMP_ATTRIBUTE, LAMP_STORAGE_KEY } from "./lamp";

function setThemeColorMeta(): Element {
  document.head.innerHTML = '<meta name="theme-color" content="#f6f5f2" />';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    throw new Error("Не создан meta[name=theme-color]");
  }
  return meta;
}

function fakeTelegram(colorScheme: "light" | "dark"): TelegramContext {
  return {
    initData: "init-data-from-test",
    colorScheme,
    themeParams: {
      bg_color: colorScheme === "light" ? "#ffffff" : "#101010",
    },
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    viewportStableHeight: 0,
    ready: vi.fn(),
    expand: vi.fn(),
    requestFullscreen: vi.fn(() => false),
    isVersionAtLeast: vi.fn(() => false),
    onEvent: () => () => undefined,
    disableVerticalSwipes: vi.fn(),
    enableVerticalSwipes: vi.fn(),
    showBackButton: vi.fn(),
    onBackButton: () => () => undefined,
    openBot: vi.fn(),
    close: vi.fn(),
  };
}

function LampProbe(): ReactNode {
  const { mode, setMode, toggle } = useLampMode();
  return (
    <div>
      <span data-testid="lamp-mode">{mode}</span>
      <button
        type="button"
        aria-label="Переключить свет лампы"
        aria-pressed={mode === "evening"}
        onClick={toggle}
      >
        Лампа
      </button>
      <button type="button" onClick={() => setMode("daylight")}>
        Включить день
      </button>
      <button type="button" onClick={() => setMode("evening")}>
        Включить вечер
      </button>
    </div>
  );
}

const toggleButton = (): HTMLElement =>
  screen.getByRole("button", { name: "Переключить свет лампы" });

describe("LampProvider: режим по умолчанию и переключение", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    document.documentElement.removeAttribute(LAMP_ATTRIBUTE);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("без сохранённого значения стартует в дневной daylight и не пишет в хранилище", () => {
    const meta = setThemeColorMeta();
    render(
      <LampProvider>
        <LampProbe />
      </LampProvider>,
    );

    expect(screen.getByTestId("lamp-mode")).toHaveTextContent("daylight");
    expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("daylight");
    expect(meta).toHaveAttribute("content", "#EBE3D2");
    expect(toggleButton()).toHaveAttribute("aria-pressed", "false");
    expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.getItem(LAMP_STORAGE_KEY)).toBeNull();
  });

  it("переключает режим, обновляет атрибут и сохраняет выбор в localStorage", () => {
    const meta = setThemeColorMeta();
    render(
      <LampProvider>
        <LampProbe />
      </LampProvider>,
    );

    fireEvent.click(toggleButton());
    expect(screen.getByTestId("lamp-mode")).toHaveTextContent("evening");
    expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("evening");
    expect(meta).toHaveAttribute("content", "#18130E");
    expect(toggleButton()).toHaveAttribute("aria-pressed", "true");
    expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBe("evening");

    fireEvent.click(toggleButton());
    expect(screen.getByTestId("lamp-mode")).toHaveTextContent("daylight");
    expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("daylight");
    expect(meta).toHaveAttribute("content", "#EBE3D2");
    expect(toggleButton()).toHaveAttribute("aria-pressed", "false");
    expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBe("daylight");
  });

  it("не берёт состояние из aria-pressed: переключение идёт от режима провайдера", () => {
    render(
      <LampProvider>
        <LampProbe />
      </LampProvider>,
    );

    const button = toggleButton();
    button.setAttribute("aria-pressed", "true");
    fireEvent.click(button);

    expect(screen.getByTestId("lamp-mode")).toHaveTextContent("evening");
    expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("evening");
  });

  it("setMode записывает выбор только при явном вызове", () => {
    render(
      <LampProvider>
        <LampProbe />
      </LampProvider>,
    );
    expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Включить вечер" }));
    expect(screen.getByTestId("lamp-mode")).toHaveTextContent("evening");
    expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBe("evening");

    fireEvent.click(screen.getByRole("button", { name: "Включить день" }));
    expect(screen.getByTestId("lamp-mode")).toHaveTextContent("daylight");
    expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBe("daylight");
  });

  it("переживает повторное монтирование, перезагрузку и новую вкладку без sessionStorage", () => {
    const first = render(
      <LampProvider>
        <LampProbe />
      </LampProvider>,
    );
    fireEvent.click(toggleButton());
    expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBe("evening");
    first.unmount();

    // Новая вкладка/WebView не имеет sessionStorage, но видит localStorage.
    sessionStorage.clear();
    render(
      <LampProvider>
        <LampProbe />
      </LampProvider>,
    );
    expect(screen.getByTestId("lamp-mode")).toHaveTextContent("evening");
    expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("evening");
    expect(toggleButton()).toHaveAttribute("aria-pressed", "true");
  });

  it("при недоступном localStorage сохраняет выбор в sessionStorage и восстанавливает его", () => {
    const originalGetItem = Storage.prototype.getItem;
    const originalSetItem = Storage.prototype.setItem;
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (this: Storage, key: string) {
        if (this === globalThis.localStorage) {
          throw new Error("localStorage denied");
        }
        return originalGetItem.call(this, key);
      });
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (this === globalThis.localStorage) {
          throw new Error("localStorage denied");
        }
        originalSetItem.call(this, key, value);
      });
    try {
      const first = render(
        <LampProvider>
          <LampProbe />
        </LampProvider>,
      );
      expect(screen.getByTestId("lamp-mode")).toHaveTextContent("daylight");
      expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("daylight");

      fireEvent.click(toggleButton());
      expect(screen.getByTestId("lamp-mode")).toHaveTextContent("evening");
      expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("evening");
      expect(toggleButton()).toHaveAttribute("aria-pressed", "true");
      expect(sessionStorage.getItem(LAMP_STORAGE_KEY)).toBe("evening");
      first.unmount();

      render(
        <LampProvider>
          <LampProbe />
        </LampProvider>,
      );
      expect(screen.getByTestId("lamp-mode")).toHaveTextContent("evening");
      expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("evening");
      expect(toggleButton()).toHaveAttribute("aria-pressed", "true");
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });

  it("при недоступных localStorage и sessionStorage работает в памяти и не ломает переключение", () => {
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage denied");
      });
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage denied");
      });
    try {
      const first = render(
        <LampProvider>
          <LampProbe />
        </LampProvider>,
      );
      expect(screen.getByTestId("lamp-mode")).toHaveTextContent("daylight");
      expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("daylight");

      fireEvent.click(toggleButton());
      expect(screen.getByTestId("lamp-mode")).toHaveTextContent("evening");
      expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("evening");
      expect(toggleButton()).toHaveAttribute("aria-pressed", "true");
      first.unmount();

      render(
        <LampProvider>
          <LampProbe />
        </LampProvider>,
      );
      expect(screen.getByTestId("lamp-mode")).toHaveTextContent("daylight");
      expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("daylight");
      expect(toggleButton()).toHaveAttribute("aria-pressed", "false");
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });

  it("не делает сетевых вызовов при монтировании и переключении", () => {
    const fetchSpy = vi.fn();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const xhrOpen = vi.spyOn(XMLHttpRequest.prototype, "open");
    try {
      const view = render(
        <LampProvider>
          <LampProbe />
        </LampProvider>,
      );
      fireEvent.click(toggleButton());
      view.unmount();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(xhrOpen).not.toHaveBeenCalled();
    } finally {
      xhrOpen.mockRestore();
      globalThis.fetch = originalFetch;
    }
  });
});

describe("LampProvider: независимость от Telegram и контекст вне провайдера", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    document.documentElement.removeAttribute(LAMP_ATTRIBUTE);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("не зависит от colorScheme Telegram и не пишет data-theme", () => {
    const meta = setThemeColorMeta();
    for (const colorScheme of ["light", "dark"] as const) {
      localStorage.clear();
      sessionStorage.clear();
      document.documentElement.removeAttribute(LAMP_ATTRIBUTE);

      const view = render(
        <TelegramProvider context={fakeTelegram(colorScheme)}>
          <LampProvider>
            <LampProbe />
          </LampProvider>
        </TelegramProvider>,
      );
      expect(screen.getByTestId("lamp-mode")).toHaveTextContent("daylight");
      expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("daylight");
      expect(document.documentElement.dataset["theme"]).toBeUndefined();
      expect(meta).toHaveAttribute("content", "#EBE3D2");
      view.unmount();
    }

    const view = render(
      <TelegramProvider context={fakeTelegram("light")}>
        <LampProvider>
          <LampProbe />
        </LampProvider>
      </TelegramProvider>,
    );
    fireEvent.click(toggleButton());
    expect(screen.getByTestId("lamp-mode")).toHaveTextContent("evening");
    expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("evening");
    expect(document.documentElement.dataset["theme"]).toBeUndefined();
    view.unmount();
  });

  it("вне LampProvider даёт дневной daylight с no-op и не падает", () => {
    render(<LampProbe />);

    expect(screen.getByTestId("lamp-mode")).toHaveTextContent("daylight");
    expect(() => {
      fireEvent.click(toggleButton());
      fireEvent.click(screen.getByRole("button", { name: "Включить вечер" }));
    }).not.toThrow();
    expect(screen.getByTestId("lamp-mode")).toHaveTextContent("daylight");
    expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBeNull();
  });
});
