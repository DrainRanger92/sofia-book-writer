import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { Header } from "../components/Header";
import { createTelegramContext, type TelegramContext } from "./adapter";
import { TelegramProvider, useTelegram } from "./context";

const fakeContext = (overrides: Partial<TelegramContext> = {}): TelegramContext => ({
  initData: "init-data-from-test",
  colorScheme: "dark",
  themeParams: { bg_color: "#101010" },
  safeArea: { top: 1, right: 2, bottom: 3, left: 4 },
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

  it("обновляет safe-area в контексте и CSS-переменные по событиям и отписывается при размонтировании", () => {
    const handlers = new Map<string, () => void>();
    const offEvent = vi.fn();
    const webApp: {
      initData: string;
      safeAreaInset: {
        top?: number;
        right?: number;
        bottom?: number;
        left?: number;
      };
      onEvent: (event: string, handler: () => void) => void;
      offEvent: typeof offEvent;
    } = {
      initData: "test-init-data",
      safeAreaInset: { top: 10 },
      onEvent: (event: string, handler: () => void) => {
        handlers.set(event, handler);
      },
      offEvent,
    };
    const context = createTelegramContext({
      Telegram: { WebApp: webApp },
    });

    function SafeAreaProbe(): ReactNode {
      const telegram = useTelegram();
      return (
        <span data-testid="safe-area-dynamic">
          {`${telegram.safeArea.top}/${telegram.safeArea.right}/${telegram.safeArea.bottom}/${telegram.safeArea.left}`}
        </span>
      );
    }

    const view = render(
      <TelegramProvider context={context}>
        <SafeAreaProbe />
      </TelegramProvider>,
    );
    expect(screen.getByTestId("safe-area-dynamic")).toHaveTextContent("10/0/0/0");
    expect(
      document.documentElement.style.getPropertyValue("--safe-top"),
    ).toBe("10px");
    expect(offEvent).not.toHaveBeenCalled();

    webApp.safeAreaInset = { top: 47, bottom: 34 };
    act(() => {
      handlers.get("safeAreaChanged")?.();
    });
    expect(screen.getByTestId("safe-area-dynamic")).toHaveTextContent("47/0/34/0");
    expect(
      document.documentElement.style.getPropertyValue("--safe-top"),
    ).toBe("47px");
    expect(
      document.documentElement.style.getPropertyValue("--safe-bottom"),
    ).toBe("34px");

    view.unmount();
    expect(offEvent).toHaveBeenCalledTimes(3);
    document.documentElement.style.removeProperty("--safe-top");
    document.documentElement.style.removeProperty("--safe-right");
    document.documentElement.style.removeProperty("--safe-bottom");
    document.documentElement.style.removeProperty("--safe-left");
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
