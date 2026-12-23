import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Header } from "../components/Header";
import { createTelegramContext, type TelegramContext } from "./adapter";
import { TelegramProvider, useTelegram } from "./context";

const fakeContext = (overrides: Partial<TelegramContext> = {}): TelegramContext => ({
  initData: "init-data-from-test",
  colorScheme: "dark",
  themeParams: { bg_color: "#101010" },
  safeArea: { top: 1, right: 2, bottom: 3, left: 4 },
  viewportStableHeight: 0,
  ready: () => undefined,
  expand: () => undefined,
  requestFullscreen: () => false,
  isVersionAtLeast: () => false,
  onEvent: () => () => undefined,
  disableVerticalSwipes: () => undefined,
  enableVerticalSwipes: () => undefined,
  showBackButton: () => undefined,
  onBackButton: () => () => undefined,
  openBot: () => undefined,
  close: () => undefined,
  ...overrides,
});

function Probe(): ReactNode {
  const telegram = useTelegram();
  return (
    <span data-testid="init-data">{telegram.initData}</span>
  );
}

afterEach(() => {
  for (const variable of [
    "--safe-top",
    "--safe-right",
    "--safe-bottom",
    "--safe-left",
    "--viewport-stable-height",
  ]) {
    document.documentElement.style.removeProperty(variable);
  }
  vi.restoreAllMocks();
});

const setThemeColorMeta = (): Element => {
  document.head.innerHTML = '<meta name="theme-color" content="#f6f5f2" />';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    throw new Error("Не создан meta[name=theme-color]");
  }
  return meta;
};

describe("TelegramProvider", () => {
  it("отдаёт экранам initData и не применяет colorScheme Telegram к документу", () => {
    const meta = setThemeColorMeta();
    render(
      <TelegramProvider context={fakeContext()}>
        <Probe />
      </TelegramProvider>,
    );

    expect(screen.getByTestId("init-data")).toHaveTextContent("init-data-from-test");
    // Режим по умолчанию — Evening Lamp из :root, а не тема Telegram.
    expect(document.documentElement.dataset["theme"]).toBeUndefined();
    expect(document.documentElement.dataset["lamp"]).toBeUndefined();
    expect(meta).toHaveAttribute("content", "#f6f5f2");
  });

  it("не переключает палитру на светлую по colorScheme light", () => {
    const meta = setThemeColorMeta();
    render(
      <TelegramProvider context={fakeContext({ colorScheme: "light", initData: "" })}>
        <Probe />
      </TelegramProvider>,
    );

    expect(document.documentElement.dataset["theme"]).toBeUndefined();
    expect(document.documentElement.dataset["lamp"]).toBeUndefined();
    expect(meta).toHaveAttribute("content", "#f6f5f2");
    expect(screen.getByTestId("init-data")).toHaveTextContent("");
  });
});

describe("TelegramProvider: тема не управляет режимом и safe-area", () => {
  it("не применяет light/dark из themeParams к data-theme, data-lamp и meta theme-color", () => {
    const meta = setThemeColorMeta();

    const dark = createTelegramContext({
      Telegram: { WebApp: { themeParams: { bg_color: "#101010" } } },
    });
    expect(dark.colorScheme).toBe("dark");
    const darkRender = render(
      <TelegramProvider context={dark}>
        <Probe />
      </TelegramProvider>,
    );
    expect(document.documentElement.dataset["theme"]).toBeUndefined();
    expect(document.documentElement.dataset["lamp"]).toBeUndefined();
    expect(meta).toHaveAttribute("content", "#f6f5f2");
    darkRender.unmount();

    const light = createTelegramContext({
      Telegram: {
        WebApp: { colorScheme: "light", themeParams: { bg_color: "#ffffff" } },
      },
    });
    expect(light.colorScheme).toBe("light");
    render(
      <TelegramProvider context={light}>
        <Probe />
      </TelegramProvider>,
    );
    expect(document.documentElement.dataset["theme"]).toBeUndefined();
    expect(document.documentElement.dataset["lamp"]).toBeUndefined();
    expect(meta).toHaveAttribute("content", "#f6f5f2");
  });

  it("отдаёт экранам safe-area из Telegram", () => {
    const context = createTelegramContext({
      Telegram: {
        WebApp: {
          initData: "test-init-data",
          safeAreaInset: { top: 47, bottom: 34 },
        },
      },
    });

    function SafeAreaProbe(): ReactNode {
      const telegram = useTelegram();
      return (
        <span data-testid="safe-area">
          {`${telegram.safeArea.top}/${telegram.safeArea.right}/${telegram.safeArea.bottom}/${telegram.safeArea.left}`}
        </span>
      );
    }

    render(
      <TelegramProvider context={context}>
        <SafeAreaProbe />
      </TelegramProvider>,
    );
    expect(screen.getByTestId("safe-area")).toHaveTextContent("47/0/34/0");
  });

  it("обновляет safe-area, viewportStableHeight и CSS-переменные по событиям и resize, отписывается при размонтировании", () => {
    const handlers = new Map<string, () => void>();
    const offEvent = vi.fn();
    const webApp: {
      initData: string;
      safeAreaInset?: {
        top?: number;
        right?: number;
        bottom?: number;
        left?: number;
      };
      contentSafeAreaInset?: {
        top?: number;
        right?: number;
        bottom?: number;
        left?: number;
      };
      viewportStableHeight?: number;
      onEvent: (event: string, handler: () => void) => void;
      offEvent: typeof offEvent;
    } = {
      initData: "test-init-data",
      safeAreaInset: { top: 10, bottom: 20 },
      contentSafeAreaInset: { top: 5, bottom: 50 },
      viewportStableHeight: 700,
      onEvent: (event: string, handler: () => void) => {
        handlers.set(event, handler);
      },
      offEvent,
    };
    const context = createTelegramContext({
      Telegram: { WebApp: webApp },
    });

    function Probe(): ReactNode {
      const telegram = useTelegram();
      return (
        <>
          <span data-testid="safe-area-dynamic">
            {`${telegram.safeArea.top}/${telegram.safeArea.right}/${telegram.safeArea.bottom}/${telegram.safeArea.left}`}
          </span>
          <span data-testid="viewport-height">
            {String(telegram.viewportStableHeight)}
          </span>
        </>
      );
    }

    const view = render(
      <TelegramProvider context={context}>
        <Probe />
      </TelegramProvider>,
    );
    expect(screen.getByTestId("safe-area-dynamic")).toHaveTextContent("15/0/20/0");
    expect(screen.getByTestId("viewport-height")).toHaveTextContent("700");
    expect(
      document.documentElement.style.getPropertyValue("--safe-top"),
    ).toBe("15px");
    expect(
      document.documentElement.style.getPropertyValue("--safe-bottom"),
    ).toBe("20px");
    expect([...handlers.keys()].sort()).toEqual([
      "contentSafeAreaChanged",
      "fullscreenChanged",
      "safeAreaChanged",
      "viewportChanged",
    ]);
    expect(offEvent).not.toHaveBeenCalled();

    webApp.safeAreaInset = { top: 47, bottom: 34 };
    webApp.contentSafeAreaInset = { top: 5, left: 2 };
    webApp.viewportStableHeight = 812;
    act(() => {
      handlers.get("safeAreaChanged")?.();
    });
    expect(screen.getByTestId("safe-area-dynamic")).toHaveTextContent("52/0/34/2");
    expect(screen.getByTestId("viewport-height")).toHaveTextContent("812");
    expect(
      document.documentElement.style.getPropertyValue("--safe-top"),
    ).toBe("52px");
    expect(
      document.documentElement.style.getPropertyValue("--safe-bottom"),
    ).toBe("34px");
    expect(
      document.documentElement.style.getPropertyValue("--safe-left"),
    ).toBe("2px");

    // fullscreenChanged тоже обновляет safe-area и высоту.
    webApp.safeAreaInset = { top: 1, bottom: 2 };
    webApp.contentSafeAreaInset = {};
    webApp.viewportStableHeight = 760;
    act(() => {
      handlers.get("fullscreenChanged")?.();
    });
    expect(screen.getByTestId("safe-area-dynamic")).toHaveTextContent("1/0/2/0");
    expect(screen.getByTestId("viewport-height")).toHaveTextContent("760");

    // Изменение размеров окна перечитывает значения без события Telegram.
    webApp.safeAreaInset = { top: 8, bottom: 4 };
    webApp.viewportStableHeight = 640;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(screen.getByTestId("safe-area-dynamic")).toHaveTextContent("8/0/4/0");
    expect(screen.getByTestId("viewport-height")).toHaveTextContent("640");
    expect(
      document.documentElement.style.getPropertyValue("--safe-top"),
    ).toBe("8px");

    // Повторный рендер не создаёт дублей подписок.
    view.rerender(
      <TelegramProvider context={context}>
        <Probe />
      </TelegramProvider>,
    );
    expect(handlers.size).toBe(4);
    expect(offEvent).not.toHaveBeenCalled();

    view.unmount();
    expect(offEvent).toHaveBeenCalledTimes(4);

    // После размонтирования слушатели сняты: resize не меняет DOM.
    webApp.safeAreaInset = { top: 99 };
    webApp.viewportStableHeight = 300;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(
      document.documentElement.style.getPropertyValue("--safe-top"),
    ).not.toBe("99px");
  });

  it("возвращает viewportStableHeight = 0 при отсутствии/невалидном значении и не пишет диагностику", () => {
    const spies = (["log", "warn", "info", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const invalidWebApps: readonly unknown[] = [
      {},
      { viewportStableHeight: 0 },
      { viewportStableHeight: -1 },
      { viewportStableHeight: Number.NaN },
      { viewportStableHeight: "abc" },
    ];
    for (const webApp of invalidWebApps) {
      const context = createTelegramContext({
        Telegram: { WebApp: webApp as { initData?: string } },
      });
      function HeightProbe(): ReactNode {
        const telegram = useTelegram();
        return (
          <span data-testid="viewport-height">
            {String(telegram.viewportStableHeight)}
          </span>
        );
      }
      const view = render(
        <TelegramProvider context={context}>
          <HeightProbe />
        </TelegramProvider>,
      );
      expect(screen.getByTestId("viewport-height")).toHaveTextContent("0");
      view.unmount();
    }
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it("подписывается на contentSafeAreaChanged и viewportChanged без дублей и снимает подписки", () => {
    const handlers = new Map<string, () => void>();
    const offEvent = vi.fn();
    const webApp = {
      initData: "test-init-data",
      safeAreaInset: { top: 3, bottom: 9 },
      contentSafeAreaInset: { top: 4, bottom: 20 },
      onEvent: (event: string, handler: () => void) => {
        handlers.set(event, handler);
      },
      offEvent,
    };
    const context = createTelegramContext({ Telegram: { WebApp: webApp } });
    const view = render(
      <TelegramProvider context={context}>
        <Probe />
      </TelegramProvider>,
    );
    expect(webApp.onEvent).toBeTypeOf("function");
    expect([...handlers.keys()].sort()).toEqual([
      "contentSafeAreaChanged",
      "fullscreenChanged",
      "safeAreaChanged",
      "viewportChanged",
    ]);
    act(() => {
      handlers.get("contentSafeAreaChanged")?.();
    });
    expect(
      document.documentElement.style.getPropertyValue("--safe-top"),
    ).toBe("7px");
    expect(
      document.documentElement.style.getPropertyValue("--safe-bottom"),
    ).toBe("9px");
    view.unmount();
    expect(offEvent).toHaveBeenCalledTimes(4);
  });
});

describe("TelegramProvider: BackButton и приватность", () => {
  it("передаёт BackButton шапке, снимает подписку и не выводит initData", () => {
    const marker = "init-data-marker-from-context";
    const handlers = new Set<() => void>();
    let unsubscribed = 0;
    const context = fakeContext({
      initData: marker,
      onBackButton: (handler) => {
        handlers.add(handler);
        return () => {
          handlers.delete(handler);
          unsubscribed += 1;
        };
      },
    });
    const view = render(
      <TelegramProvider context={context}>
        <MemoryRouter initialEntries={["/chapters/1"]}>
          <Header title="Глава" backTo="/" />
        </MemoryRouter>
      </TelegramProvider>,
    );

    expect(screen.getByRole("heading", { name: "Глава" })).toBeInTheDocument();
    expect(handlers.size).toBe(1);

    act(() => {
      for (const handler of [...handlers]) {
        handler();
      }
    });
    expect(document.documentElement.outerHTML).not.toContain(marker);
    view.unmount();
    expect(handlers.size).toBe(0);
    expect(unsubscribed).toBeGreaterThanOrEqual(1);
  });
});
