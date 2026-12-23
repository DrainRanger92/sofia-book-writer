import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { ApiClient, ApiError, notifyUnauthorized } from "./api/client";
import {
  VIEWPORT_STABLE_HEIGHT_VARIABLE,
  createTelegramContext,
  type TelegramContext,
} from "./telegram/adapter";
import { LAMP_STORAGE_KEY } from "./theme/lamp";
import { TEST_SESSION_CHAPTER_ID, sessionInfoBody } from "./test/session";
import { apiError, fakeTelegramWithBack, jsonResponse } from "./test/fakes";

const TEST_INIT_DATA = "test-init-data";
const BOOK_ID = "11111111-1111-4111-8111-111111111111";

const fakeContext = (
  initData: string,
  overrides: Partial<TelegramContext> = {},
): TelegramContext => ({
  initData,
  colorScheme: "light",
  themeParams: {},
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
  ...overrides,
});

const createClient = (fetchImpl: typeof fetch, initData: string): ApiClient =>
  new ApiClient({ getInitData: () => initData, fetchImpl });

const requestUrl = (call: readonly unknown[] | undefined): string =>
  String(call?.[0] ?? "");

const BOOK = {
  id: BOOK_ID,
  title: "Тихая книга",
  isActive: true,
  createdAt: "2026-02-14T10:00:00.000Z",
};

const booksBody = JSON.stringify({
  books: [BOOK],
  activeBookId: BOOK_ID,
});

const structureBody = JSON.stringify({
  book: BOOK,
  activeChapterId: TEST_SESSION_CHAPTER_ID,
  chapters: [
    {
      id: TEST_SESSION_CHAPTER_ID,
      title: "Первая глава",
      position: 0,
      wordCount: 2,
    },
  ],
  totalWords: 2,
});

const chapterBody = JSON.stringify({
  book: BOOK,
  chapter: {
    id: TEST_SESSION_CHAPTER_ID,
    title: "Первая глава",
    position: 0,
    text: "Текст главы.",
    wordCount: 2,
    updatedAt: "2026-02-14T10:00:00.000Z",
  },
  activeChapterId: TEST_SESSION_CHAPTER_ID,
});

function deskFetch(options: { sessionError?: boolean } = {}) {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && url === "/api/session") {
      return options.sessionError === true
        ? apiError(500, "internal_error", "Сервер временно недоступен.")
        : jsonResponse(JSON.parse(sessionInfoBody()));
    }
    if (method === "GET" && url === "/api/books") {
      return jsonResponse(JSON.parse(booksBody));
    }
    if (method === "GET" && url === `/api/books/${BOOK_ID}/chapters`) {
      return jsonResponse(JSON.parse(structureBody));
    }
    if (method === "GET" && url === `/api/chapters/${TEST_SESSION_CHAPTER_ID}`) {
      return jsonResponse(JSON.parse(chapterBody));
    }
    if (method === "POST" && url === `/api/chapters/${TEST_SESSION_CHAPTER_ID}/activate`) {
      return jsonResponse({
        structure: JSON.parse(structureBody),
        activeChapterId: TEST_SESSION_CHAPTER_ID,
      });
    }
    if (method === "GET" && url === "/api/dictation/texts") {
      return jsonResponse({ items: [] });
    }
    return apiError(404, "not_found", "Не найдено.");
  });
}

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, "", "/");
  document.documentElement.style.removeProperty(VIEWPORT_STABLE_HEIGHT_VARIABLE);
  for (const variable of [
    "--safe-top",
    "--safe-right",
    "--safe-bottom",
    "--safe-left",
  ]) {
    document.documentElement.style.removeProperty(variable);
  }
  vi.restoreAllMocks();
});

describe("App: корень приложения после cutover", () => {
  it("освобождает поток микрофона при pagehide и размонтировании корня, а не при открытии экрана", async () => {
    window.history.replaceState({}, "", "/");
    const release = vi.fn();
    const microphone = {
      available: true,
      acquire: vi.fn(async () => {
        throw new Error("поток не запрашивается без записи");
      }),
      invalidate: vi.fn(),
      release,
    };
    const view = render(
      <App
        telegram={fakeContext(TEST_INIT_DATA)}
        client={createClient(deskFetch(), TEST_INIT_DATA)}
        microphone={microphone}
      />,
    );
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    expect(release).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("pagehide"));
    expect(release).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("открывает «Стол» на /, запрашивает сессию и переключает лампу без сети", async () => {
    window.history.replaceState({}, "", "/");
    const telegram = fakeContext(TEST_INIT_DATA);
    const fetchMock = deskFetch();
    render(
      <App telegram={telegram} client={createClient(fetchMock, TEST_INIT_DATA)} />,
    );

    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    expect(telegram.ready).toHaveBeenCalledTimes(1);
    expect(telegram.requestFullscreen).toHaveBeenCalledTimes(1);
    expect(telegram.expand).not.toHaveBeenCalled();
    expect(
      vi.mocked(telegram.ready).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(telegram.requestFullscreen).mock.invocationCallOrder[0] ?? 0,
    );
    expect(
      fetchMock.mock.calls.map(requestUrl),
    ).toEqual(
      expect.arrayContaining(["/api/session", "/api/dictation/texts"]),
    );
    // Старой оболочки и меню-переплёта больше нет.
    expect(document.querySelector(".tma-header")).toBeNull();
    expect(document.querySelector(".app-layout")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Открыть меню блокнота" }),
    ).toBeNull();

    const lamp = screen.getByRole("button", {
      name: "Переключить свет лампы",
    });
    expect(lamp).toHaveAttribute("aria-pressed", "false");
    expect(lamp).toHaveClass("desk-tool", "desk-tool--lamp");
    expect(document.documentElement).toHaveAttribute("data-lamp", "daylight");

    const callsBeforeLamp = fetchMock.mock.calls.length;
    fireEvent.click(lamp);
    expect(lamp).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement).toHaveAttribute("data-lamp", "evening");
    expect(window.localStorage.getItem(LAMP_STORAGE_KEY)).toBe("evening");
    expect(fetchMock.mock.calls).toHaveLength(callsBeforeLamp);

    expect(document.documentElement.outerHTML).not.toContain(TEST_INIT_DATA);

    act(() => {
      notifyUnauthorized(
        new ApiError(401, "unauthorized", "Откройте мини-приложение из бота."),
      );
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Откройте из бота" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("main", { name: "Стол" })).toBeNull();
  });

  it("при ошибке сессии показывает состояние ошибки «Стола» с повтором и не ломает экран", async () => {
    window.history.replaceState({}, "", "/");
    const telegram = fakeContext(TEST_INIT_DATA);
    const fetchMock = deskFetch({ sessionError: true });
    render(
      <App telegram={telegram} client={createClient(fetchMock, TEST_INIT_DATA)} />,
    );

    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    expect(
      await screen.findByText("Не удалось загрузить стол"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Повторить" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(TEST_INIT_DATA);
  });

  it("открывает оверлей главы глубокой ссылкой, закрывает его BackButton и не раскрывает initData", async () => {
    window.history.replaceState(
      {},
      "",
      `/chapters/${TEST_SESSION_CHAPTER_ID}`,
    );
    const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
    const fetchMock = deskFetch();
    render(
      <App telegram={telegram} client={createClient(fetchMock, TEST_INIT_DATA)} />,
    );

    expect(
      await screen.findByRole("dialog", { name: "Первая глава" }),
    ).toBeInTheDocument();
    expect(telegram.isBackVisible()).toBe(true);
    expect(document.documentElement.outerHTML).not.toContain(TEST_INIT_DATA);

    act(() => {
      telegram.pressBack();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(window.location.pathname).toBe("/");
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    await waitFor(() => {
      expect(telegram.isBackVisible()).toBe(false);
    });
    expect(document.documentElement.outerHTML).not.toContain(TEST_INIT_DATA);
  });

  it("без initData не запрашивает данные и сразу просит открыть из бота", async () => {
    window.history.replaceState({}, "", "/");
    const telegram = fakeContext("");
    const fetchMock = vi.fn<typeof fetch>();

    render(<App telegram={telegram} client={createClient(fetchMock, "")} />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Откройте из бота" }),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("после ready просит полный экран, а на старом клиенте откатывается на expand", async () => {
    window.history.replaceState({}, "", "/");
    const supportedCalls: string[] = [];
    const supportedWebApp = {
      initData: TEST_INIT_DATA,
      ready: vi.fn(() => {
        supportedCalls.push("ready");
      }),
      requestFullscreen: vi.fn(() => {
        supportedCalls.push("fullscreen");
      }),
      isVersionAtLeast: vi.fn((version: string) => version === "8.0"),
      expand: vi.fn(() => {
        supportedCalls.push("expand");
      }),
    };
    const supported = createTelegramContext({
      Telegram: { WebApp: supportedWebApp },
    });
    const view = render(
      <App
        telegram={supported}
        client={createClient(deskFetch(), TEST_INIT_DATA)}
      />,
    );
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    expect(supportedCalls).toEqual(["ready", "fullscreen"]);
    expect(supportedWebApp.requestFullscreen).toHaveBeenCalledTimes(1);
    expect(supportedWebApp.expand).not.toHaveBeenCalled();
    view.unmount();

    const oldCalls: string[] = [];
    const oldWebApp = {
      initData: TEST_INIT_DATA,
      ready: vi.fn(() => {
        oldCalls.push("ready");
      }),
      expand: vi.fn(() => {
        oldCalls.push("expand");
      }),
      requestFullscreen: vi.fn(),
      isVersionAtLeast: vi.fn(() => false),
    };
    const unsupported = createTelegramContext({
      Telegram: { WebApp: oldWebApp },
    });
    render(
      <App
        telegram={unsupported}
        client={createClient(deskFetch(), TEST_INIT_DATA)}
      />,
    );
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    expect(oldCalls).toEqual(["ready", "expand"]);
    expect(oldWebApp.requestFullscreen).not.toHaveBeenCalled();
  });

  it("применяет высоту из viewportStableHeight, обновляет её по событиям и снимает для fallback 100dvh", async () => {
    window.history.replaceState({}, "", "/");
    const spies = (["log", "warn", "info", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );

    const withHeight = fakeContext(TEST_INIT_DATA, {
      viewportStableHeight: 812,
    });
    const first = render(
      <App
        telegram={withHeight}
        client={createClient(deskFetch(), TEST_INIT_DATA)}
      />,
    );
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    expect(
      document.documentElement.style.getPropertyValue(
        VIEWPORT_STABLE_HEIGHT_VARIABLE,
      ),
    ).toBe("812px");
    first.unmount();
    expect(
      document.documentElement.style.getPropertyValue(
        VIEWPORT_STABLE_HEIGHT_VARIABLE,
      ),
    ).toBe("");

    // Отсутствующее/невалидное значение снимает переменную — работает 100dvh.
    document.documentElement.style.setProperty(
      VIEWPORT_STABLE_HEIGHT_VARIABLE,
      "700px",
    );
    const fallback = render(
      <App
        telegram={fakeContext(TEST_INIT_DATA, { viewportStableHeight: 0 })}
        client={createClient(deskFetch(), TEST_INIT_DATA)}
      />,
    );
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    expect(
      document.documentElement.style.getPropertyValue(
        VIEWPORT_STABLE_HEIGHT_VARIABLE,
      ),
    ).toBe("");
    fallback.unmount();

    // Динамическое обновление по viewportChanged, fullscreenChanged и resize.
    const handlers = new Map<string, () => void>();
    const offEvent = vi.fn();
    const webApp: {
      initData: string;
      viewportStableHeight?: number;
      onEvent: (event: string, handler: () => void) => void;
      offEvent: typeof offEvent;
    } = {
      initData: TEST_INIT_DATA,
      viewportStableHeight: 700,
      onEvent: (event, handler) => {
        handlers.set(event, handler);
      },
      offEvent,
    };
    const dynamic = createTelegramContext({ Telegram: { WebApp: webApp } });
    const view = render(
      <App
        telegram={dynamic}
        client={createClient(deskFetch(), TEST_INIT_DATA)}
      />,
    );
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    expect(
      document.documentElement.style.getPropertyValue(
        VIEWPORT_STABLE_HEIGHT_VARIABLE,
      ),
    ).toBe("700px");

    webApp.viewportStableHeight = 812;
    act(() => {
      handlers.get("viewportChanged")?.();
    });
    expect(
      document.documentElement.style.getPropertyValue(
        VIEWPORT_STABLE_HEIGHT_VARIABLE,
      ),
    ).toBe("812px");

    webApp.viewportStableHeight = 760;
    act(() => {
      handlers.get("fullscreenChanged")?.();
    });
    expect(
      document.documentElement.style.getPropertyValue(
        VIEWPORT_STABLE_HEIGHT_VARIABLE,
      ),
    ).toBe("760px");

    webApp.viewportStableHeight = 640;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(
      document.documentElement.style.getPropertyValue(
        VIEWPORT_STABLE_HEIGHT_VARIABLE,
      ),
    ).toBe("640px");

    view.unmount();
    expect(offEvent).toHaveBeenCalledTimes(4);
    expect(
      document.documentElement.style.getPropertyValue(
        VIEWPORT_STABLE_HEIGHT_VARIABLE,
      ),
    ).toBe("");
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it("в браузере без Telegram открывается на безопасной заглушке без падений", async () => {
    window.history.replaceState({}, "", "/");
    const browser = createTelegramContext({});
    const fetchMock = vi.fn<typeof fetch>();
    expect(() =>
      render(<App telegram={browser} client={createClient(fetchMock, "")} />),
    ).not.toThrow();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Откройте из бота" }),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
