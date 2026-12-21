import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { ApiClient, ApiError, notifyUnauthorized } from "./api/client";
import type { TelegramContext } from "./telegram/adapter";
import { LAMP_STORAGE_KEY } from "./theme/lamp";
import { TEST_SESSION_CHAPTER_ID, sessionInfoBody } from "./test/session";

const TEST_INIT_DATA = "test-init-data";

const fakeContext = (initData: string): TelegramContext => ({
  initData,
  colorScheme: "light",
  themeParams: {},
  safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
  ready: vi.fn(),
  expand: vi.fn(),
  showBackButton: vi.fn(),
  onBackButton: () => () => undefined,
  openBot: vi.fn(),
  close: vi.fn(),
});

const fakeResponse = (body: string, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  }) as Response;

const createClient = (fetchImpl: typeof fetch, initData: string): ApiClient =>
  new ApiClient({ getInitData: () => initData, fetchImpl });

const requestUrl = (call: readonly unknown[] | undefined): string =>
  String(call?.[0] ?? "");

describe("App: корень приложения", () => {
  it("открывает «Оглавление», запрашивает сессию, показывает шапку и переключает лампу без сети", async () => {
    window.history.replaceState({}, "", "/toc");
    const telegram = fakeContext(TEST_INIT_DATA);
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === "/api/session") {
        return fakeResponse(sessionInfoBody());
      }
      return fakeResponse('{"books":[],"activeBookId":null}');
    });
    render(
      <App telegram={telegram} client={createClient(fetchMock, TEST_INIT_DATA)} />,
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "Оглавление" }),
    ).toBeInTheDocument();
    expect(telegram.ready).toHaveBeenCalledTimes(1);
    expect(telegram.expand).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const urls = fetchMock.mock.calls.map(requestUrl).sort();
    expect(urls).toEqual(["/api/books", "/api/session"]);

    // Шапка берёт название активной книги из ответа сессии.
    const header = document.querySelector("header");
    expect(header).toHaveClass("tma-header", "theme-header");
    expect(await screen.findByText("Тихая книга")).toHaveClass(
      "tma-header__book",
      "theme-desk-ink",
    );
    expect(header?.textContent).toBe("Тихая книгаЛампа");
    const menuButton = screen.getByRole("button", {
      name: "Открыть меню блокнота",
    });
    expect(menuButton).toHaveClass("tma-header__menu", "theme-desk-btn");
    expect(menuButton).toHaveAttribute("aria-expanded", "false");
    expect(menuButton).toHaveAttribute("aria-haspopup", "dialog");
    expect(menuButton).toHaveAttribute("aria-controls", "binding-drawer");
    const lamp = screen.getByRole("button", {
      name: "Переключить свет лампы",
    });
    expect(lamp).toHaveTextContent("Лампа");
    // Дневная тема «Бумага» — по умолчанию, вечер включается лампой.
    expect(lamp).toHaveAttribute("aria-pressed", "false");
    expect(lamp).toHaveClass("theme-desk-btn");
    expect(lamp).not.toHaveClass("lamp-toggle-on");
    expect(lamp.querySelector(".lamp-toggle__icon")).toHaveClass(
      "theme-desk-icon",
    );
    expect(document.documentElement).toHaveAttribute("data-lamp", "daylight");

    // Переключение лампы локальное: data-lamp меняется, сеть не вызывается.
    fireEvent.click(lamp);
    expect(lamp).toHaveAttribute("aria-pressed", "true");
    expect(lamp).toHaveClass("lamp-toggle-on");
    expect(lamp).not.toHaveClass("theme-desk-btn");
    expect(document.documentElement).toHaveAttribute("data-lamp", "evening");
    expect(sessionStorage.getItem(LAMP_STORAGE_KEY)).toBe("evening");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // initData не попадает в разметку.
    expect(document.documentElement.outerHTML).not.toContain(TEST_INIT_DATA);

    act(() => {
      notifyUnauthorized(
        new ApiError(401, "unauthorized", "Откройте мини-приложение из бота."),
      );
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Откройте из бота" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Открыть меню блокнота" }),
    ).toBeNull();
  });

  it("при ошибке сессии показывает фолбэк «София» и не ломает экран", async () => {
    window.history.replaceState({}, "", "/toc");
    const telegram = fakeContext(TEST_INIT_DATA);
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === "/api/session") {
        return fakeResponse(
          '{"error":{"code":"internal_error","message":"Сервер временно недоступен."}}',
          500,
        );
      }
      return fakeResponse('{"books":[],"activeBookId":null}');
    });
    render(
      <App telegram={telegram} client={createClient(fetchMock, TEST_INIT_DATA)} />,
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "Оглавление" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("София")).toHaveClass("tma-header__book");
    expect(document.querySelector("header")).toHaveClass(
      "tma-header",
      "theme-header",
    );
    expect(screen.getByRole("button", { name: "Открыть меню блокнота" })).toHaveClass(
      "theme-desk-btn",
    );
    expect(
      screen.queryByRole("link", { name: "Книги" }),
    ).toBeNull();
  });

  it("открывает меню-переплёт «корешком» и кнопкой, показывает книгу, подпись и не раскрывает initData", async () => {
    window.history.replaceState({}, "", "/toc");
    const telegram = fakeContext(TEST_INIT_DATA);
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === "/api/session") {
        return fakeResponse(sessionInfoBody());
      }
      if (url === "/api/dictation/texts") {
        return fakeResponse(JSON.stringify({ items: [] }));
      }
      return fakeResponse('{"books":[],"activeBookId":null}');
    });
    render(
      <App telegram={telegram} client={createClient(fetchMock, TEST_INIT_DATA)} />,
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "Оглавление" }),
    ).toBeInTheDocument();
    const menuButton = await screen.findByRole("button", {
      name: "Открыть меню блокнота",
    });
    const spine = screen.getByRole("button", { name: "Раскрыть переплёт" });
    expect(spine).toHaveClass("app-layout__spine");
    expect(spine).toBeEmptyDOMElement();

    fireEvent.click(spine);
    const dialog = await screen.findByRole("dialog", {
      name: "Навигация по блокноту",
    });
    expect(dialog).toHaveClass(
      "binding-drawer__panel",
      "notebook-spine",
      "theme-menu",
    );
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(within(dialog).getByText("Блокнот · Sofia")).toBeInTheDocument();
    expect(
      within(dialog).getByText("Тихая книга", {
        selector: ".binding-drawer__title",
      }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("link", { name: "Первая глава" }),
    ).toHaveAttribute("href", `/chapters/${TEST_SESSION_CHAPTER_ID}`);
    expect(within(dialog).getByText("Лист")).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "Переключайтесь между листами — активный всегда подсвечен лампой.",
      ),
    ).toBeInTheDocument();
    expect(
      await within(dialog).findByText("0"),
    ).toHaveClass("binding-drawer__count", "theme-active-badge");
    expect(document.documentElement.outerHTML).not.toContain(TEST_INIT_DATA);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(menuButton).toHaveFocus();

    fireEvent.click(menuButton);
    await screen.findByRole("dialog", { name: "Навигация по блокноту" });
    fireEvent.click(screen.getByRole("button", { name: "Закрыть меню" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(menuButton).toHaveFocus();
    expect(document.documentElement.outerHTML).not.toContain(TEST_INIT_DATA);
  });

  it("без initData не запрашивает данные и сразу просит открыть из бота", async () => {
    window.history.replaceState({}, "", "/toc");
    const telegram = fakeContext("");
    const fetchMock = vi.fn<typeof fetch>();

    render(<App telegram={telegram} client={createClient(fetchMock, "")} />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Откройте из бота" }),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
