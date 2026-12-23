import { createElement } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TELEGRAM_EVENTS,
  createTelegramContext,
  type SofiaNativeBridge,
  type TelegramHost,
} from "./adapter";
import { TelegramProvider } from "./context";

const host = (webApp: unknown): TelegramHost =>
  ({ Telegram: { WebApp: webApp } }) as TelegramHost;

const SAFE_EDGES = [
  ["top", "--safe-top"],
  ["right", "--safe-right"],
  ["bottom", "--safe-bottom"],
  ["left", "--safe-left"],
] as const;

function rootSafeArea(): Record<string, string> {
  const style = document.documentElement.style;
  return Object.fromEntries(
    SAFE_EDGES.map(([, variable]) => [
      variable,
      style.getPropertyValue(variable),
    ]),
  );
}

function clearRootSafeArea(): void {
  for (const [, variable] of SAFE_EDGES) {
    document.documentElement.style.removeProperty(variable);
  }
}

afterEach(() => {
  clearRootSafeArea();
});

interface EmittingWebApp {
  initData?: string | undefined;
  safeAreaInset?:
    | { top?: number; right?: number; bottom?: number; left?: number }
    | undefined;
  contentSafeAreaInset?:
    | { top?: number; right?: number; bottom?: number; left?: number }
    | undefined;
  viewportHeight?: unknown;
  viewportStableHeight?: unknown;
  requestFullscreen?: (() => void) | undefined;
  isVersionAtLeast?: ((version: string) => boolean) | undefined;
  expand?: (() => void) | undefined;
  ready?: (() => void) | undefined;
  disableVerticalSwipes?: (() => void) | undefined;
  enableVerticalSwipes?: (() => void) | undefined;
  onEvent: ReturnType<typeof vi.fn>;
  offEvent: ReturnType<typeof vi.fn>;
}

function createEventWebApp(
  overrides: Partial<EmittingWebApp> = {},
): {
  readonly webApp: EmittingWebApp;
  readonly handlers: Map<string, Set<() => void>>;
  readonly emit: (event: string) => void;
} {
  const handlers = new Map<string, Set<() => void>>();
  const onEvent = vi.fn((event: string, handler: () => void) => {
    let set = handlers.get(event);
    if (!set) {
      set = new Set();
      handlers.set(event, set);
    }
    set.add(handler);
  });
  const offEvent = vi.fn((event: string, handler: () => void) => {
    handlers.get(event)?.delete(handler);
  });
  const webApp: EmittingWebApp = {
    initData: "query_id=AAE&user=%7B%22id%22%3A1%7D&hash=deadbeef",
    safeAreaInset: { top: 10, right: 0, bottom: 0, left: 0 },
    onEvent,
    offEvent,
    ...overrides,
  };
  return {
    webApp,
    handlers,
    emit: (event: string) => {
      for (const handler of [...(handlers.get(event) ?? [])]) {
        handler();
      }
    },
  };
}

describe("адаптер Telegram: браузерная заглушка", () => {
  it("без Telegram возвращает пустой initData, нулевую safe-area и высоту 0", () => {
    const context = createTelegramContext({});
    expect(context.initData).toBe("");
    expect(context.safeArea).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    expect(context.viewportStableHeight).toBe(0);
    expect(context.themeParams).toEqual({});
    expect(context.colorScheme).toBe("light");
  });

  it("не падает при вызове методов без Telegram", () => {
    const context = createTelegramContext({});
    expect(() => {
      context.ready();
      context.expand();
      expect(context.requestFullscreen()).toBe(false);
      expect(context.isVersionAtLeast("8.0")).toBe(false);
      context.disableVerticalSwipes();
      context.enableVerticalSwipes();
      context.showBackButton(true);
      context.showBackButton(false);
      context.openBot("sofia_bot");
      context.close();
      for (const event of TELEGRAM_EVENTS) {
        const unsubscribe = context.onEvent(event, () => undefined);
        expect(() => unsubscribe()).not.toThrow();
      }
    }).not.toThrow();
    const unsubscribe = context.onBackButton(() => undefined);
    expect(() => unsubscribe()).not.toThrow();
  });

  it("берёт тему из prefers-color-scheme только в заглушке", () => {
    const dark = createTelegramContext({
      matchMedia: (query) => ({ matches: query.includes("dark") }),
    });
    expect(dark.colorScheme).toBe("dark");
    expect(dark.initData).toBe("");
  });
});

describe("адаптер Telegram: window.Telegram.WebApp", () => {
  it("читает initData, тему, safe-area, back-кнопку и методы", () => {
    const ready = vi.fn();
    const expand = vi.fn();
    const show = vi.fn();
    const hide = vi.fn();
    const onClick = vi.fn();
    const offClick = vi.fn();
    const openTelegramLink = vi.fn();
    const close = vi.fn();
    const handler = vi.fn();

    const context = createTelegramContext(
      host({
        initData: "query_id=AAE&user=%7B%22id%22%3A1%7D&hash=deadbeef",
        colorScheme: "dark",
        themeParams: { bg_color: "#101010", text_color: "#ffffff", broken: 42 },
        safeAreaInset: { top: 47, bottom: 34, left: -5 },
        BackButton: { show, hide, onClick, offClick },
        ready,
        expand,
        openTelegramLink,
        close,
      }),
    );

    expect(context.initData).toBe("query_id=AAE&user=%7B%22id%22%3A1%7D&hash=deadbeef");
    expect(context.colorScheme).toBe("dark");
    expect(context.themeParams).toEqual({ bg_color: "#101010", text_color: "#ffffff" });
    expect(context.safeArea).toEqual({ top: 47, right: 0, bottom: 34, left: 0 });

    context.ready();
    expect(ready).toHaveBeenCalledTimes(1);
    context.expand();
    expect(expand).toHaveBeenCalledTimes(1);

    context.showBackButton(true);
    expect(show).toHaveBeenCalledTimes(1);
    context.showBackButton(false);
    expect(hide).toHaveBeenCalledTimes(1);

    const unsubscribe = context.onBackButton(handler);
    expect(onClick).toHaveBeenCalledWith(handler);
    expect(handler).not.toHaveBeenCalled();
    unsubscribe();
    expect(offClick).toHaveBeenCalledWith(handler);

    context.openBot("sofia_bot");
    expect(openTelegramLink).toHaveBeenCalledWith("https://t.me/sofia_bot");
    context.openBot("плохое имя");
    expect(openTelegramLink).toHaveBeenCalledTimes(1);

    context.close();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("суммирует safeAreaInset и contentSafeAreaInset, снизу берёт только safeArea.bottom", () => {
    const context = createTelegramContext(
      host({
        safeAreaInset: { top: 47, right: 4, bottom: 34, left: 6 },
        contentSafeAreaInset: { top: 58, right: 5, bottom: 20, left: 7 },
      }),
    );
    expect(context.safeArea).toEqual({ top: 105, right: 9, bottom: 34, left: 13 });
  });

  it("санитизирует отсутствующие, частичные и нечисловые поля insets в 0", () => {
    const contentOnly = createTelegramContext(
      host({
        contentSafeAreaInset: { top: 12, bottom: "8", left: 9999 },
      }),
    );
    expect(contentOnly.safeArea).toEqual({
      top: 12,
      right: 0,
      bottom: 0,
      left: 400,
    });

    const messy = createTelegramContext(
      host({
        safeAreaInset: { top: "10", right: -5, bottom: undefined, left: NaN },
        contentSafeAreaInset: {
          top: "abc",
          right: true,
          bottom: 50,
          left: 300,
        },
      }),
    );
    expect(messy.safeArea).toEqual({
      top: 10,
      right: 0,
      bottom: 0,
      left: 300,
    });

    const capped = createTelegramContext(
      host({
        safeAreaInset: { top: 300, right: 10, bottom: 500 },
        contentSafeAreaInset: { top: 300, right: 300, left: 9999 },
      }),
    );
    expect(capped.safeArea).toEqual({
      top: 400,
      right: 310,
      bottom: 400,
      left: 400,
    });

    const empty = createTelegramContext(host({}));
    expect(empty.safeArea).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it("читает viewportStableHeight безопасно: отсутствие и невалидные значения дают 0", () => {
    expect(
      createTelegramContext(host({ viewportStableHeight: 812 }))
        .viewportStableHeight,
    ).toBe(812);
    expect(
      createTelegramContext(host({ viewportStableHeight: 811.6 }))
        .viewportStableHeight,
    ).toBe(812);
    for (const bad of [
      undefined,
      null,
      0,
      -10,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "abc",
      true,
      {},
    ]) {
      expect(
        createTelegramContext(host({ viewportStableHeight: bad }))
          .viewportStableHeight,
        String(bad),
      ).toBe(0);
    }
    expect(createTelegramContext({}).viewportStableHeight).toBe(0);
  });

  it("без BackButton возвращает безопасную отписку", () => {
    const context = createTelegramContext(host({ initData: "data" }));
    const unsubscribe = context.onBackButton(() => undefined);
    expect(() => unsubscribe()).not.toThrow();
    expect(() => context.showBackButton(true)).not.toThrow();
  });
});

describe("адаптер Telegram: мост нативной оболочки", () => {
  it("мост __SOFIA_NATIVE__ приоритетнее Telegram.WebApp", () => {
    const bridgeReady = vi.fn();
    const telegramReady = vi.fn();
    const unsubscribe = vi.fn();
    const bridgeHandler = vi.fn();

    const context = createTelegramContext({
      __SOFIA_NATIVE__: {
        initData: "bridge-data",
        colorScheme: "dark",
        safeArea: { top: 20 },
        ready: bridgeReady,
        onBackButton: (handler) => {
          bridgeHandler(handler);
          return unsubscribe;
        },
      },
      Telegram: { WebApp: { initData: "telegram-data", ready: telegramReady } },
    });

    expect(context.initData).toBe("bridge-data");
    expect(context.colorScheme).toBe("dark");
    expect(context.safeArea).toEqual({ top: 20, right: 0, bottom: 0, left: 0 });

    context.ready();
    expect(bridgeReady).toHaveBeenCalledTimes(1);
    expect(telegramReady).not.toHaveBeenCalled();

    const handler = vi.fn();
    const off = context.onBackButton(handler);
    expect(bridgeHandler).toHaveBeenCalledWith(handler);
    off();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("мост __SOFIA_NATIVE__ считает insets как WebApp и читает viewportStableHeight", () => {
    const bridge: SofiaNativeBridge = {
      initData: "bridge",
      safeArea: { top: 10, right: 2, bottom: 34, left: 3 },
      contentSafeAreaInset: { top: 20, right: 4, bottom: 11, left: 5 },
      viewportStableHeight: 720.6,
    };
    const context = createTelegramContext({ __SOFIA_NATIVE__: bridge });
    expect(context.safeArea).toEqual({ top: 30, right: 6, bottom: 34, left: 8 });
    expect(context.viewportStableHeight).toBe(721);

    const partial = createTelegramContext({
      __SOFIA_NATIVE__: {
        initData: "bridge",
        safeArea: { top: 5 },
        contentSafeAreaInset: { top: "7" as unknown as number, bottom: 9 },
        viewportStableHeight: "bad" as unknown as number,
      },
    });
    expect(partial.safeArea).toEqual({ top: 12, right: 0, bottom: 0, left: 0 });
    expect(partial.viewportStableHeight).toBe(0);
  });
});

describe("адаптер Telegram: тема из themeParams", () => {
  it("выводит тёмную и светлую палитру из bg_color, если colorScheme не задан", () => {
    const dark = createTelegramContext(
      host({ themeParams: { bg_color: "#101010" } }),
    );
    expect(dark.colorScheme).toBe("dark");
    expect(dark.themeParams).toEqual({ bg_color: "#101010" });

    const light = createTelegramContext(
      host({ themeParams: { bg_color: "#ffffff" } }),
    );
    expect(light.colorScheme).toBe("light");

    // Короткая запись #rgb и запись без решётки тоже разбираются.
    expect(
      createTelegramContext(host({ themeParams: { bg_color: "#111" } })).colorScheme,
    ).toBe("dark");
    expect(
      createTelegramContext(host({ themeParams: { bg_color: "fafafa" } })).colorScheme,
    ).toBe("light");
  });

  it("colorScheme важнее themeParams, а неизвестный фон даёт светлую тему", () => {
    const context = createTelegramContext(
      host({ colorScheme: "light", themeParams: { bg_color: "#000000" } }),
    );
    expect(context.colorScheme).toBe("light");

    for (const bg_color of ["", "not-a-color", "#12345", "#gggggg"]) {
      expect(
        createTelegramContext(host({ themeParams: { bg_color } })).colorScheme,
      ).toBe("light");
    }
  });

  it("мост нативной оболочки тоже выводит тему из themeParams", () => {
    const context = createTelegramContext({
      __SOFIA_NATIVE__: { themeParams: { bg_color: "#1b1b1b" } },
    });
    expect(context.colorScheme).toBe("dark");
  });
});

describe("адаптер Telegram: полный экран и проверка версии", () => {
  it("вызывает requestFullscreen на клиенте с версией ≥ 8.0 и не вызывает expand", () => {
    const requestFullscreen = vi.fn();
    const expand = vi.fn();
    const context = createTelegramContext(
      host({
        requestFullscreen,
        expand,
        isVersionAtLeast: (version: string) => version === "8.0",
      }),
    );

    expect(context.isVersionAtLeast("8.0")).toBe(true);
    expect(context.isVersionAtLeast("8.1")).toBe(false);
    expect(context.requestFullscreen()).toBe(true);
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect(expand).not.toHaveBeenCalled();
  });

  it("полагается на наличие метода, если isVersionAtLeast отсутствует", () => {
    const requestFullscreen = vi.fn();
    const expand = vi.fn();
    const context = createTelegramContext(
      host({ requestFullscreen, expand }),
    );

    expect(context.isVersionAtLeast("8.0")).toBe(false);
    expect(context.requestFullscreen()).toBe(true);
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect(expand).not.toHaveBeenCalled();
  });

  it("делает fallback expand при старой версии, отсутствии метода и исключениях", () => {
    const oldRequest = vi.fn();
    const oldExpand = vi.fn();
    const oldVersion = createTelegramContext(
      host({
        requestFullscreen: oldRequest,
        expand: oldExpand,
        isVersionAtLeast: () => false,
      }),
    );
    expect(oldVersion.requestFullscreen()).toBe(false);
    expect(oldRequest).not.toHaveBeenCalled();
    expect(oldExpand).toHaveBeenCalledTimes(1);

    const noMethodExpand = vi.fn();
    const noMethod = createTelegramContext(
      host({
        expand: noMethodExpand,
        isVersionAtLeast: () => true,
      }),
    );
    expect(noMethod.requestFullscreen()).toBe(false);
    expect(noMethodExpand).toHaveBeenCalledTimes(1);

    const throwingExpand = vi.fn();
    const throwing = createTelegramContext(
      host({
        requestFullscreen: () => {
          throw new Error("fullscreen unavailable");
        },
        expand: throwingExpand,
        isVersionAtLeast: () => true,
      }),
    );
    expect(() => throwing.requestFullscreen()).not.toThrow();
    expect(throwing.requestFullscreen()).toBe(false);
    expect(throwingExpand).toHaveBeenCalledTimes(2);

    const brokenVersionExpand = vi.fn();
    const brokenRequest = vi.fn();
    const brokenVersion = createTelegramContext(
      host({
        requestFullscreen: brokenRequest,
        expand: brokenVersionExpand,
        isVersionAtLeast: () => {
          throw new Error("no version");
        },
      }),
    );
    expect(brokenVersion.isVersionAtLeast("8.0")).toBe(false);
    expect(brokenVersion.requestFullscreen()).toBe(false);
    expect(brokenRequest).not.toHaveBeenCalled();
    expect(brokenVersionExpand).toHaveBeenCalledTimes(1);

    const empty = createTelegramContext(host({}));
    expect(() => empty.requestFullscreen()).not.toThrow();
    expect(empty.requestFullscreen()).toBe(false);
  });

  it("мост __SOFIA_NATIVE__: отсутствующие методы безопасны, присутствующие вызываются", () => {
    const bare = createTelegramContext({
      __SOFIA_NATIVE__: { initData: "bridge" },
    });
    expect(() => {
      bare.requestFullscreen();
      bare.isVersionAtLeast("8.0");
      bare.disableVerticalSwipes();
      bare.enableVerticalSwipes();
      const unsubscribe = bare.onEvent("safeAreaChanged", () => undefined);
      unsubscribe();
    }).not.toThrow();
    expect(bare.requestFullscreen()).toBe(false);
    expect(bare.isVersionAtLeast("8.0")).toBe(false);

    const requestFullscreen = vi.fn();
    const expand = vi.fn();
    const disableVerticalSwipes = vi.fn();
    const enableVerticalSwipes = vi.fn();
    const onEvent = vi.fn();
    const offEvent = vi.fn();
    const bridge = createTelegramContext({
      __SOFIA_NATIVE__: {
        initData: "bridge",
        safeArea: { top: 5 },
        requestFullscreen,
        expand,
        isVersionAtLeast: (version: string) => version === "8.0",
        disableVerticalSwipes,
        enableVerticalSwipes,
        onEvent,
        offEvent,
      },
    });

    expect(bridge.requestFullscreen()).toBe(true);
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect(expand).not.toHaveBeenCalled();
    bridge.disableVerticalSwipes();
    bridge.enableVerticalSwipes();
    expect(disableVerticalSwipes).toHaveBeenCalledTimes(1);
    expect(enableVerticalSwipes).toHaveBeenCalledTimes(1);

    const unsubscribe = bridge.onEvent("safeAreaChanged", () => undefined);
    expect(onEvent).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(offEvent).toHaveBeenCalledTimes(1);
  });
});

describe("адаптер Telegram: события safe-area, CSS-переменные и подписки", () => {
  it("подписывает один слушатель на событие, поддерживает дубли и снимает его после последней отписки", () => {
    const { webApp, emit } = createEventWebApp();
    const context = createTelegramContext(host(webApp));
    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();
    const d = vi.fn();
    const e = vi.fn();

    const offA1 = context.onEvent("fullscreenChanged", a);
    const offA2 = context.onEvent("fullscreenChanged", a);
    const offB = context.onEvent("fullscreenChanged", b);
    const offC = context.onEvent("safeAreaChanged", c);
    const offD = context.onEvent("contentSafeAreaChanged", d);
    const offE = context.onEvent("viewportChanged", e);

    expect(webApp.onEvent).toHaveBeenCalledTimes(4);
    expect(webApp.onEvent.mock.calls.map(([event]) => event)).toEqual([
      "fullscreenChanged",
      "safeAreaChanged",
      "contentSafeAreaChanged",
      "viewportChanged",
    ]);

    emit("fullscreenChanged");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(c).not.toHaveBeenCalled();
    expect(d).not.toHaveBeenCalled();
    expect(e).not.toHaveBeenCalled();

    offA1();
    emit("fullscreenChanged");
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(2);
    expect(webApp.offEvent).not.toHaveBeenCalled();

    offA1();
    offA2();
    emit("fullscreenChanged");
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(3);
    expect(webApp.offEvent).not.toHaveBeenCalled();

    offB();
    expect(webApp.offEvent).toHaveBeenCalledTimes(1);
    expect(webApp.offEvent.mock.calls[0]?.[0]).toBe("fullscreenChanged");
    expect(typeof webApp.offEvent.mock.calls[0]?.[1]).toBe("function");

    offC();
    offD();
    offE();
    expect(webApp.offEvent).toHaveBeenCalledTimes(4);
    expect(webApp.offEvent.mock.calls.map(([event]) => event)).toEqual([
      "fullscreenChanged",
      "safeAreaChanged",
      "contentSafeAreaChanged",
      "viewportChanged",
    ]);

    emit("fullscreenChanged");
    expect(b).toHaveBeenCalledTimes(3);
    for (const event of TELEGRAM_EVENTS) {
      const unsubscribe = context.onEvent(event, () => undefined);
      unsubscribe();
    }
    expect(webApp.onEvent).toHaveBeenCalledTimes(8);
  });

  it("обновляет safe-area и CSS-переменные по safeAreaChanged, contentSafeAreaChanged и fullscreenChanged", () => {
    const { webApp, emit } = createEventWebApp();
    const context = createTelegramContext(host(webApp));
    const handler = vi.fn();
    const unsubscribe = context.onEvent("safeAreaChanged", handler);
    const fullscreenHandler = vi.fn();
    const unsubscribeFullscreen = context.onEvent(
      "fullscreenChanged",
      fullscreenHandler,
    );

    webApp.safeAreaInset = { top: 47, bottom: 34, left: -5 };
    emit("safeAreaChanged");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(context.safeArea).toEqual({ top: 47, right: 0, bottom: 34, left: 0 });
    expect(rootSafeArea()).toEqual({
      "--safe-top": "47px",
      "--safe-right": "0px",
      "--safe-bottom": "34px",
      "--safe-left": "0px",
    });

    // contentSafeAreaInset суммируется с safeAreaInset по top/right/left,
    // снизу остаётся только safeAreaInset.bottom; значения санитизируются.
    webApp.safeAreaInset = { top: 10, bottom: 20, left: 2 };
    webApp.contentSafeAreaInset = { top: 12, bottom: 8, left: 9999 };
    emit("safeAreaChanged");
    expect(context.safeArea).toEqual({
      top: 22,
      right: 0,
      bottom: 20,
      left: 400,
    });
    expect(rootSafeArea()).toEqual({
      "--safe-top": "22px",
      "--safe-right": "0px",
      "--safe-bottom": "20px",
      "--safe-left": "400px",
    });

    // fullscreenChanged тоже обновляет safe-area, переменные корня и высоту.
    webApp.safeAreaInset = { top: 3, right: 4, bottom: 5, left: 6 };
    webApp.contentSafeAreaInset = { top: 1, right: 2, bottom: 30, left: 3 };
    webApp.viewportStableHeight = 700;
    emit("fullscreenChanged");
    expect(handler).toHaveBeenCalledTimes(2);
    expect(fullscreenHandler).toHaveBeenCalledTimes(1);
    expect(context.viewportStableHeight).toBe(700);
    expect(rootSafeArea()).toEqual({
      "--safe-top": "4px",
      "--safe-right": "6px",
      "--safe-bottom": "5px",
      "--safe-left": "9px",
    });

    // viewportChanged обновляет высоту и CSS-переменные корня.
    webApp.viewportStableHeight = 640;
    emit("viewportChanged");
    expect(context.viewportStableHeight).toBe(640);
    expect(rootSafeArea()["--safe-top"]).toBe("4px");

    unsubscribe();
    unsubscribeFullscreen();
  });

  it("применяет начальный safe-area при открытии провайдера и снимает подписки при размонтировании", () => {
    clearRootSafeArea();
    const { webApp, emit } = createEventWebApp({
      safeAreaInset: { top: 47, bottom: 34 },
      contentSafeAreaInset: { top: 10, bottom: 50 },
    });
    const context = createTelegramContext(host(webApp));
    const view = render(
      createElement(TelegramProvider, {
        context,
        children: createElement("div"),
      }),
    );

    expect(rootSafeArea()).toEqual({
      "--safe-top": "57px",
      "--safe-right": "0px",
      "--safe-bottom": "34px",
      "--safe-left": "0px",
    });
    expect(webApp.onEvent).toHaveBeenCalledTimes(4);

    webApp.safeAreaInset = { top: 20, right: 7 };
    webApp.contentSafeAreaInset = { top: 5, left: 3, bottom: 40 };
    act(() => {
      emit("safeAreaChanged");
    });
    expect(rootSafeArea()["--safe-top"]).toBe("25px");
    expect(rootSafeArea()["--safe-right"]).toBe("7px");
    expect(rootSafeArea()["--safe-bottom"]).toBe("0px");
    expect(rootSafeArea()["--safe-left"]).toBe("3px");

    view.unmount();
    expect(webApp.offEvent).toHaveBeenCalledTimes(4);
  });

  it("мост __SOFIA_NATIVE__ обновляет safe-area и не падает без событий", () => {
    const handlers = new Map<string, () => void>();
    const offEvent = vi.fn((event: string, handler: () => void) => {
      if (handlers.get(event) === handler) {
        handlers.delete(event);
      }
    });
    const bridge: SofiaNativeBridge = {
      initData: "bridge",
      safeArea: { top: 5 },
      contentSafeAreaInset: { top: 2, bottom: 9 },
      viewportStableHeight: 700,
      onEvent: (event, handler) => {
        handlers.set(event, handler);
      },
      offEvent,
    };
    const context = createTelegramContext({ __SOFIA_NATIVE__: bridge });
    const handler = vi.fn();
    const unsubscribe = context.onEvent("safeAreaChanged", handler);
    expect(context.safeArea).toEqual({ top: 7, right: 0, bottom: 0, left: 0 });
    expect(context.viewportStableHeight).toBe(700);

    bridge.safeArea = { top: 20, right: 3 };
    bridge.contentSafeAreaInset = { top: 4, bottom: 15 };
    bridge.viewportStableHeight = 812;
    handlers.get("safeAreaChanged")?.();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(context.safeArea).toEqual({ top: 24, right: 3, bottom: 0, left: 0 });
    expect(context.viewportStableHeight).toBe(812);
    expect(rootSafeArea()["--safe-top"]).toBe("24px");
    expect(rootSafeArea()["--safe-right"]).toBe("3px");

    unsubscribe();
    expect(offEvent).toHaveBeenCalledTimes(1);
    expect(handlers.has("safeAreaChanged")).toBe(false);

    const noEvents = createTelegramContext({
      __SOFIA_NATIVE__: { initData: "bridge", safeArea: { bottom: 9 } },
    });
    expect(() =>
      noEvents.onEvent("contentSafeAreaChanged", () => undefined)(),
    ).not.toThrow();
  });

  it("не пишет initData и секреты в логи при вызовах и ошибках", () => {
    const spies = (["log", "warn", "info", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const secret = "query_id=SECRET&hash=deadbeef";
    const { webApp, emit } = createEventWebApp({
      initData: secret,
      requestFullscreen: () => {
        throw new Error(secret);
      },
      isVersionAtLeast: () => true,
      disableVerticalSwipes: () => {
        throw new Error(secret);
      },
      enableVerticalSwipes: () => {
        throw new Error(secret);
      },
    });
    const context = createTelegramContext(host(webApp));
    const unsubscribe = context.onEvent("fullscreenChanged", () => undefined);

    context.ready();
    expect(context.requestFullscreen()).toBe(false);
    context.disableVerticalSwipes();
    context.enableVerticalSwipes();
    emit("fullscreenChanged");
    unsubscribe();

    for (const spy of spies) {
      for (const call of spy.mock.calls) {
        const text = call.map(String).join(" ");
        expect(text).not.toContain(secret);
        expect(text).not.toContain("SECRET");
        expect(text).not.toContain("query_id=");
        expect(text).not.toContain("deadbeef");
      }
      spy.mockRestore();
    }
  });
});
