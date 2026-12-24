/**
 * e2e TMA (009/T-017, T-033): «Стол», лампа, стек оверлеев/BackButton и
 * редиректы старых глубоких ссылок.
 *
 * Сценарии идут через настоящий HTTP API на `pg-mem`, боевые маршруты
 * `web/src/routes.tsx` и фейковые внешние порты. Переключение «Лампы»
 * проверяется по `data-lamp`, `localStorage` и отсутствию запросов к
 * серверу; выбор переживает повторное монтирование TMA и новую вкладку без
 * `sessionStorage`, а недоступное хранилище не ломает переключение.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PATHS } from "../paths";
import {
  chapterTextBlock,
  createBookViaApi,
  createChapterViaApi,
  createObservedClient,
  dictateTextViaApi,
  expectCleanLogs,
  uploadAudioViaApi,
} from "./e2e-helpers";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  openTma,
  useTmaFixture,
} from "./e2e-harness";
import { fakeTelegramWithBack } from "./fakes";

const BOOK_TITLE = "Книга навигации";
const CHAPTER_TITLE = "Глава навигации";
const DRAFT_RAW = "Черновик для счётчика листов";

const fixture = useTmaFixture();

afterEach(() => {
  vi.restoreAllMocks();
});

describe("e2e TMA: «Стол», лампа, стек оверлеев и редиректы", () => {
  it("«Стол» показывает книгу, «Лампу», дневная тема по умолчанию, evening живёт в сессии без запросов", async () => {
    const f = fixture();
    const { chapterId } = await seedBook(f);
    const CHAPTER_TEXT_NAV = "Текст главы навигации.";
    await dictateTextViaApi(f.aliceClient, CHAPTER_TEXT_NAV);
    f.script.transcripts.push(DRAFT_RAW);
    await uploadAudioViaApi(f.uploader);

    // Telegram colorScheme — light, дневная тема «Бумага» — по умолчанию.
    const { client, requests } = createObservedClient(f.server, f.aliceInitData);
    const view = openTma({
      fixture: f,
      client,
      initialEntries: [PATHS.home],
    });
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(".desk-cloud__title")?.textContent).toBe(
        BOOK_TITLE,
      );
    });
    await waitFor(() => {
      expect(requests.some((entry) => entry.path === "/api/session")).toBe(true);
      expect(
        requests.some((entry) => entry.path === "/api/dictation/texts"),
      ).toBe(true);
    });

    expect(document.documentElement.getAttribute("data-lamp")).toBe("daylight");
    expect(
      document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
    ).toBe("#EBE3D2");
    const lamp = screen.getByRole("button", {
      name: "Переключить свет лампы",
    });
    expect(lamp).toHaveAttribute("aria-pressed", "false");
    expect(lamp).toHaveClass("desk-tool", "desk-tool--lamp");

    // К моменту переключения начальные запросы завершены: новых быть не должно.
    await waitFor(() => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
    });
    const requestsBeforeLamp = requests.length;
    await userEvent.setup().click(lamp);
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-lamp")).toBe(
        "evening",
      );
    });
    expect(lamp).toHaveAttribute("aria-pressed", "true");
    expect(
      document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
    ).toBe("#18130E");
    expect(window.localStorage.getItem("sofia.lamp.mode")).toBe("evening");
    if (requests.length !== requestsBeforeLamp) {
      throw new Error(
        `lamp requests: ${JSON.stringify(requests.slice(requestsBeforeLamp).map((entry) => `${entry.method} ${entry.path}`))}`,
      );
    }
    expect(requests).toHaveLength(requestsBeforeLamp);

    // Повторное открытие TMA сохраняет evening из localStorage устройства.
    view.unmount();
    const reopened = openTma({
      fixture: f,
      client,
      initialEntries: [PATHS.home],
    });
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
    });
    expect(document.documentElement.getAttribute("data-lamp")).toBe("evening");
    const reopenedLamp = screen.getByRole("button", {
      name: "Переключить свет лампы",
    });
    expect(reopenedLamp).toHaveAttribute("aria-pressed", "true");

    // Обратное переключение возвращает daylight и тоже не делает запросов.
    const requestsBeforeBack = requests.length;
    await userEvent.setup().click(reopenedLamp);
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-lamp")).toBe(
        "daylight",
      );
    });
    expect(window.localStorage.getItem("sofia.lamp.mode")).toBe("daylight");
    expect(requests).toHaveLength(requestsBeforeBack);
    reopened.unmount();

    // Основной экран `/` — «Стол», а глава открывается глубокой ссылкой.
    const chapter = openTma({
      fixture: f,
      initialEntries: [PATHS.chapter(chapterId)],
    });
    const dialog = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    expect(await within(dialog).findByText(CHAPTER_TEXT_NAV)).toBeInTheDocument();
    expect(chapterTextBlock().textContent).toBe(CHAPTER_TEXT_NAV);
    chapter.unmount();

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        CHAPTER_TEXT_NAV,
        DRAFT_RAW,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("новая вкладка без sessionStorage восстанавливает evening, а недоступное хранилище не ломает переключение", async () => {
    const f = fixture();
    await seedBook(f);
    const { client, requests } = createObservedClient(f.server, f.aliceInitData);

    const first = openTma({ fixture: f, client, initialEntries: [PATHS.home] });
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
    });
    const lamp = screen.getByRole("button", {
      name: "Переключить свет лампы",
    });
    await userEvent.setup().click(lamp);
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-lamp")).toBe("evening");
    });
    expect(window.localStorage.getItem("sofia.lamp.mode")).toBe("evening");
    first.unmount();

    // Новая вкладка/WebView: sessionStorage пуст, localStorage устройства сохранён.
    window.sessionStorage.clear();
    expect(window.localStorage.getItem("sofia.lamp.mode")).toBe("evening");
    const requestsBeforeReopen = requests.length;
    const reopened = openTma({ fixture: f, client, initialEntries: [PATHS.home] });
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    expect(document.documentElement.getAttribute("data-lamp")).toBe("evening");
    expect(
      document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
    ).toBe("#18130E");
    const reopenedLamp = screen.getByRole("button", {
      name: "Переключить свет лампы",
    });
    expect(reopenedLamp).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
    });
    const initialRequests = requests
      .slice(0, requestsBeforeReopen)
      .map((entry) => `${entry.method} ${entry.path}`);
    const reopenedRequests = requests
      .slice(requestsBeforeReopen)
      .map((entry) => `${entry.method} ${entry.path}`);
    expect(new Set(reopenedRequests)).toEqual(new Set(initialRequests));
    expect(reopenedRequests.some((entry) => /lamp|theme/u.test(entry))).toBe(false);
    reopened.unmount();

    // Недоступный localStorage: переключение уходит в sessionStorage/память и не падает.
    window.localStorage.clear();
    window.sessionStorage.clear();
    const originalGetItem = Storage.prototype.getItem;
    const originalSetItem = Storage.prototype.setItem;
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (this: Storage, key: string) {
        if (this === window.localStorage) {
          throw new Error("localStorage denied");
        }
        return originalGetItem.call(this, key);
      });
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (this === window.localStorage) {
          throw new Error("localStorage denied");
        }
        originalSetItem.call(this, key, value);
      });
    try {
      const degraded = openTma({
        fixture: f,
        client,
        initialEntries: [PATHS.home],
      });
      expect(
        await screen.findByRole("main", { name: "Стол" }),
      ).toBeInTheDocument();
      await waitFor(() => {
        expect(document.querySelector(".desk-screen")).toHaveAttribute(
          "data-desk-state",
          "ready",
        );
      });
      expect(document.documentElement.getAttribute("data-lamp")).toBe("daylight");
      const degradedLamp = screen.getByRole("button", {
        name: "Переключить свет лампы",
      });
      const requestsBeforeDegradedToggle = requests.length;
      await userEvent.setup().click(degradedLamp);
      await waitFor(() => {
        expect(document.documentElement.getAttribute("data-lamp")).toBe(
          "evening",
        );
      });
      expect(degradedLamp).toHaveAttribute("aria-pressed", "true");
      expect(requests).toHaveLength(requestsBeforeDegradedToggle);

      await userEvent.setup().click(degradedLamp);
      await waitFor(() => {
        expect(document.documentElement.getAttribute("data-lamp")).toBe(
          "daylight",
        );
      });
      expect(degradedLamp).toHaveAttribute("aria-pressed", "false");
      expect(requests).toHaveLength(requestsBeforeDegradedToggle);
      degraded.unmount();
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }

    expectCleanLogs(
      f,
      [BOOK_TITLE, CHAPTER_TITLE, ALICE_FIRST_NAME, ALICE_USERNAME, String(ALICE_TELEGRAM_ID)],
      [f.aliceInitData],
    );
  });

  it("«Листы», список книг и оверлеи закрываются BackButton только по верхнему слою", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { chapterId } = await seedBook(f);
    f.script.transcripts.push(DRAFT_RAW);
    await uploadAudioViaApi(f.uploader);

    const telegram = fakeTelegramWithBack(f.aliceInitData);
    const view = openTma({
      fixture: f,
      telegram,
      initialEntries: [PATHS.home],
    });
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(".desk-cloud__title")?.textContent).toBe(
        BOOK_TITLE,
      );
    });
    await waitFor(() => {
      expect(document.querySelector(".desk-tray__count")).toHaveTextContent("1");
    });
    expect(telegram.isBackVisible()).toBe(false);

    // Лента «Листы» раскрывается кнопкой и показывает лист.
    await user.click(
      screen.getByRole("button", { name: /Листы/u }),
    );
    expect(document.getElementById("sheets")).not.toHaveAttribute("hidden");
    await waitFor(() => {
      expect(document.querySelector(".desk-sheets__open")).not.toBeNull();
    });
    await user.click(document.querySelector<HTMLElement>(".desk-sheets__open")!);
    const sheetDialog = await screen.findByRole("dialog", {
      name: "Без названия",
    });
    expect(sheetDialog).toHaveAttribute("aria-modal", "true");
    expect(telegram.isBackVisible()).toBe(true);

    // BackButton закрывает только верхний оверлей листа, лента остаётся.
    telegram.pressBack();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.getElementById("sheets")).not.toHaveAttribute("hidden");
    expect(view.router.state.location.pathname).toBe(PATHS.home);

    // Список книг раскрывается облачком; строка главы открывает оверлей главы.
    await user.click(document.querySelector<HTMLElement>(".desk-cloud")!);
    await waitFor(() => {
      expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    });
    await user.click(
      await screen.findByRole("button", { name: `1. ${CHAPTER_TITLE}` }),
    );
    const chapterDialog = await screen.findByRole("dialog", {
      name: CHAPTER_TITLE,
    });
    expect(within(chapterDialog).getByRole("button", { name: "Назад" })).toBeInTheDocument();
    expect(telegram.isBackVisible()).toBe(true);

    telegram.pressBack();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    expect(view.router.state.location.pathname).toBe(PATHS.home);

    // Шторка записи по /dictation закрывается BackButton и возвращает на /.
    await view.router.navigate(PATHS.dictation);
    const recordDialog = await screen.findByRole("dialog", {
      name: "Новая запись",
    });
    expect(recordDialog).toBeInTheDocument();
    await waitFor(() => {
      expect(telegram.isBackVisible()).toBe(true);
    });
    telegram.pressBack();
    await waitFor(() => {
      expect(
        screen.queryAllByRole("dialog").map(
          (node) => node.querySelector(".desk-overlay__title")?.textContent,
        ),
      ).toEqual([]);
    });
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(PATHS.home);
    });
    await waitFor(() => {
      expect(telegram.isBackVisible()).toBe(false);
    });

    expect(chapterId).toBeTruthy();
    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        DRAFT_RAW,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("старые пути /books*, /chapters, /edits и /desk редиректят на состояния «Стола»", async () => {
    const f = fixture();
    const { bookId, chapterId } = await seedBook(f);

    const view = openTma({ fixture: f, initialEntries: ["/books"] });
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(PATHS.toc);
    });
    await waitFor(() => {
      expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    });

    for (const path of [
      `/books/${bookId}/chapters`,
      `/books/${bookId}`,
      "/chapters",
    ]) {
      await view.router.navigate(path);
      await waitFor(() => {
        expect(view.router.state.location.pathname).toBe(PATHS.toc);
      });
    }

    await view.router.navigate("/books/not-a-uuid/chapters");
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(PATHS.toc);
    });

    await view.router.navigate(PATHS.dictate(chapterId));
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(PATHS.dictation);
    });
    expect(
      await screen.findByRole("dialog", { name: "Новая запись" }),
    ).toBeInTheDocument();

    for (const path of ["/edits", "/desk", "/unknown/route"]) {
      await view.router.navigate(path);
      await waitFor(() => {
        expect(view.router.state.location.pathname).toBe(PATHS.home);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    }

    await view.router.navigate("/chapters/not-a-uuid");
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(PATHS.home);
    });

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("startapp=newbook один раз открывает форму «Новая книга», очищает URL и не создаёт книгу", async () => {
    const f = fixture();
    await seedBook(f);
    const { client, requests } = createObservedClient(
      f.server,
      f.aliceInitData,
    );
    const replaceState = vi.spyOn(window.history, "replaceState");
    const view = openTma({
      fixture: f,
      client,
      initialEntries: ["/?startapp=newbook"],
    });
    const dialog = await screen.findByRole("dialog", { name: "Новая книга" });
    expect(within(dialog).getByLabelText("Название книги")).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
      expect(replaceState).toHaveBeenCalledWith(expect.anything(), "", "/");
    });
    expect(window.location.search).toBe("");
    expect(view.router.state.location.pathname).toBe(PATHS.home);
    expect(document.getElementById("booklist")).toHaveAttribute("hidden");
    expect(requests.every((entry) => entry.method === "GET")).toBe(true);

    // Закрытие формы и ре-рендер не открывают её снова.
    const user = userEvent.setup();
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Новая книга" }),
      ).getByRole("button", { name: "Отмена" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await user.click(screen.getByRole("button", { name: "Книги и главы" }));
    await waitFor(() => {
      expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      replaceState.mock.calls.filter(
        (call) => typeof call[2] === "string" && call[2] !== "",
      ),
    ).toHaveLength(1);
    view.unmount();

    // «Перезагрузка» без параметра открывает обычный «Стол».
    const reloaded = openTma({
      fixture: f,
      client,
      initialEntries: [PATHS.home],
    });
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    reloaded.unmount();

    // Новый запуск TMA по той же кнопке снова применяет действие.
    const reopened = openTma({
      fixture: f,
      client,
      initialEntries: ["/?tgWebAppStartParam=newbook"],
    });
    expect(
      await screen.findByRole("dialog", { name: "Новая книга" }),
    ).toBeInTheDocument();
    expect(reopened.router.state.location.pathname).toBe(PATHS.home);

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("неизвестный стартовый параметр игнорируется и не меняет URL и «Стол»", async () => {
    const f = fixture();
    await seedBook(f);
    const replaceState = vi.spyOn(window.history, "replaceState");
    const view = openTma({
      fixture: f,
      initialEntries: ["/?startapp=unknown&foo=bar#top"],
    });
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.getElementById("booklist")).toHaveAttribute("hidden");
    expect(
      replaceState.mock.calls.filter(
        (call) => typeof call[2] === "string" && call[2] !== "",
      ),
    ).toEqual([]);
    expect(view.router.state.location.pathname).toBe(PATHS.home);
    expect(view.router.state.location.search).toBe(
      "?startapp=unknown&foo=bar",
    );
    expect(window.location.pathname).toBe("/");

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });
});

async function seedBook(
  f: ReturnType<typeof fixture>,
): Promise<{ bookId: string; chapterId: string }> {
  const book = await createBookViaApi(f.aliceClient, BOOK_TITLE);
  const structure = await createChapterViaApi(
    f.aliceClient,
    book.id,
    CHAPTER_TITLE,
  );
  const chapter = structure.chapters[0];
  if (chapter === undefined) {
    throw new Error("e2e: глава не создана");
  }
  return { bookId: book.id, chapterId: chapter.id };
}
