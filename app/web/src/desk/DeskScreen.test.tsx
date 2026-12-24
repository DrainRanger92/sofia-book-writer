import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient } from "../api/query";
import { OFFLINE_BANNER_TEXT } from "../components/OfflineBanner";
import { routes } from "../routes";
import {
  DraftsFakeServer,
  listItemFromDraftDetail,
} from "../test/drafts-fakes";
import { TelegramProvider } from "../telegram/context";
import type { TelegramContext } from "../telegram/adapter";
import { LampProvider } from "../theme/context";
import { FakeMediaRecorder } from "../test/dictation-fakes";
import { createRecordSheetTestDeps } from "../test/record-fakes";
import {
  apiError,
  fakeTelegramWithBack,
  jsonResponse,
  TEST_INIT_DATA,
} from "../test/fakes";
import {
  DESK_CLOUD_LABEL,
  DESK_HINTS_EMPTY,
  DESK_HINTS_WITH_RECORDS,
  DESK_LOAD_ERROR,
  DESK_TRAY_EMPTY,
  DESK_TRAY_LABEL,
} from "./DeskScreen";
import {
  RECORD_PAUSE_LABEL,
  RECORD_RESUME_LABEL,
  RECORD_START_LABEL,
} from "./RecordSheet";
import { DESK_PATH } from "./paths";
import { DeskScreen, type DeskScreenProps } from "./DeskScreen";

const SESSION_TITLE = "Тихая книга";
const SESSION_BODY = {
  activeBook: { id: "11111111-1111-4111-8111-111111111111", title: SESSION_TITLE },
  activeChapter: null,
  botUsername: "sofia_test_bot",
  ownerId: "owner-secret-123",
};

const TEXT_ID = "33333333-3333-4333-8333-333333333333";
const CHAPTER_A = "44444444-4444-4444-8444-444444444444";
const CHAPTER_B = "55555555-5555-4555-8555-555555555555";

const SESSION_BOOKS_BODY = {
  books: [
    {
      id: SESSION_BODY.activeBook.id,
      title: SESSION_TITLE,
      isActive: true,
      createdAt: "2026-03-12T10:00:00.000Z",
    },
  ],
  activeBookId: SESSION_BODY.activeBook.id,
};

const SESSION_STRUCTURE_BODY = {
  book: SESSION_BOOKS_BODY.books[0],
  activeChapterId: null,
  chapters: [],
  totalWords: 0,
};

function makeTextItem(overrides: Record<string, unknown> = {}) {
  return {
    id: TEXT_ID,
    title: null,
    state: "unconfirmed",
    formatStatus: "idle",
    preview: "Текст записи",
    hasFormatted: false,
    target: null,
    createdAt: "2026-03-12T10:00:00.000Z",
    updatedAt: "2026-03-12T10:00:00.000Z",
    ...overrides,
  };
}

interface TestClientOptions {
  readonly session?: () => Promise<Response> | Response;
  readonly texts?: () => Promise<Response> | Response;
  readonly structure?: () => Promise<Response> | Response;
  readonly getInitData?: () => string;
}

function makeTestClient(options: TestClientOptions = {}) {
  const calls: string[] = [];
  const client = new ApiClient({
    getInitData: options.getInitData ?? (() => TEST_INIT_DATA),
    fetchImpl: async (input) => {
      const url = String(input);
      calls.push(url);
      if (url === "/api/session") {
        return options.session
          ? options.session()
          : jsonResponse(SESSION_BODY);
      }
      if (url === "/api/dictation/texts" || url.startsWith("/api/dictation/texts?")) {
        return options.texts
          ? options.texts()
          : jsonResponse({ items: [] });
      }
      if (url === "/api/books") {
        return jsonResponse(SESSION_BOOKS_BODY);
      }
      if (url === `/api/books/${SESSION_BODY.activeBook.id}/chapters`) {
        return options.structure
          ? options.structure()
          : jsonResponse(SESSION_STRUCTURE_BODY);
      }
      throw new Error(`Неожиданный запрос: ${url}`);
    },
  });
  return { client, calls };
}

function renderDesk(options: {
  client?: ApiClient;
  telegram?: TelegramContext;
  props?: DeskScreenProps;
  initialEntry?: string;
} = {}) {
  const telegram = options.telegram ?? fakeTelegramWithBack(TEST_INIT_DATA);
  const client = options.client ?? makeTestClient().client;
  const queryClient = createAppQueryClient();
  const result = render(
    <LampProvider>
      <TelegramProvider context={telegram}>
        <ApiClientProvider client={client}>
          <QueryClientProvider client={queryClient}>
            <MemoryRouter initialEntries={[options.initialEntry ?? DESK_PATH]}>
              <DeskScreen {...options.props} />
            </MemoryRouter>
          </QueryClientProvider>
        </ApiClientProvider>
      </TelegramProvider>
    </LampProvider>,
  );
  return { ...result, telegram, queryClient };
}

beforeEach(() => {
  window.history.replaceState(null, "", DESK_PATH);
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", DESK_PATH);
});

describe("DeskScreen: зоны, подсказки и тема", () => {
  it("рендерит зоны стола, дословные подписи и слоты без системной строки статуса", async () => {
    renderDesk();
    await screen.findByText(DESK_HINTS_EMPTY[0]);
    expect(document.querySelector(".desk-cloud__title")).toHaveTextContent(
      SESSION_TITLE,
    );

    const main = screen.getByRole("main", { name: "Стол" });
    expect(main).toHaveClass("desk", "desk-screen");
    expect(main).toHaveAttribute("data-desk-state", "ready");

    const cloud = screen.getByRole("button", { name: "Книги и главы" });
    expect(cloud).toHaveAttribute("aria-expanded", "false");
    expect(cloud).toHaveAttribute("aria-controls", "booklist");
    expect(screen.getByText(DESK_CLOUD_LABEL)).toBeInTheDocument();
    expect(document.querySelectorAll(".desk-cloud__paper")).toHaveLength(3);

    const lamp = screen.getByRole("button", {
      name: "Переключить свет лампы",
    });
    const search = screen.getByRole("button", { name: "Поиск" });
    expect(lamp).toHaveClass("desk-tool", "desk-tool--lamp");
    expect(search).toHaveClass("desk-tool", "desk-tool--search");
    expect(
      lamp.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const tray = screen.getByRole("button", { name: DESK_TRAY_LABEL });
    expect(tray).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("▴")).toBeInTheDocument();
    expect(document.querySelector(".desk-tray__count")).toBeNull();

    expect(screen.getByRole("button", { name: "Диктовать" })).toHaveClass(
      "desk-mic",
    );

    const midhint = document.getElementById("midhint");
    expect(midhint).not.toBeNull();
    expect(midhint).not.toHaveAttribute("hidden");
    for (const hint of DESK_HINTS_EMPTY) {
      expect(within(midhint!).getByText(hint)).toBeInTheDocument();
    }

    for (const [slot, id] of [
      ["offline", "offlineBar"],
      ["toast", "toast"],
      ["confirm", "confirm"],
    ] as const) {
      const slotElement = document.getElementById(id);
      expect(slotElement, id).not.toBeNull();
      expect(slotElement).toHaveAttribute("data-slot", slot);
    }
    expect(screen.queryByText("12:00")).toBeNull();
    expect(screen.queryByText("5G ▮")).toBeNull();
    expect(document.querySelector(".status")).toBeNull();
  });

  it("показывает подсказки стола с записями и счётчик «Листов»", async () => {
    const { client } = makeTestClient({
      texts: () =>
        jsonResponse({
          items: [
            makeTextItem({ id: TEXT_ID, title: "Запись о поезде" }),
            makeTextItem({
              id: "44444444-4444-4444-8444-444444444444",
              title: null,
            }),
          ],
        }),
    });
    renderDesk({ client });
    expect(
      await screen.findByText(DESK_HINTS_WITH_RECORDS[0]),
    ).toBeInTheDocument();
    for (const hint of DESK_HINTS_WITH_RECORDS) {
      expect(screen.getByText(hint)).toBeInTheDocument();
    }
    expect(screen.queryByText(DESK_HINTS_EMPTY[0])).toBeNull();
    expect(document.querySelector(".desk-tray__count")).toHaveTextContent("2");

    fireEvent.click(screen.getByRole("button", { name: /Листы/u }));
    const panel = document.getElementById("sheets");
    expect(panel).not.toHaveAttribute("hidden");
    expect(within(panel!).getByText("Запись о поезде")).toBeInTheDocument();
    expect(within(panel!).getByText("Без названия")).toBeInTheDocument();
  });

  it("заполняет слоты офлайн-плашки, тоста и панели подтверждения", async () => {
    const onToastDismiss = vi.fn();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    renderDesk({
      props: {
        offline: true,
        toast: { id: "toast-1", text: "Сохранено" },
        onToastDismiss,
        confirm: {
          message: "Удалить «Глава 1»?",
          confirmLabel: "Удалить",
          tone: "danger",
          onConfirm,
          onCancel,
        },
      },
    });
    await screen.findByText(DESK_HINTS_EMPTY[0]);

    expect(screen.getByText(OFFLINE_BANNER_TEXT)).toHaveClass("offline-banner");
    expect(
      screen.getByText("Нет сети · всё сохраняется локально и отправится позже"),
    ).toBeInTheDocument();
    expect(screen.getByText("Сохранено")).toBeInTheDocument();

    const confirm = screen.getByRole("group", {
      name: "Удалить «Глава 1»?",
    });
    expect(confirm).toHaveClass("confirm-bar", "confirm-bar--danger");
    fireEvent.click(within(confirm).getByRole("button", { name: "Отмена" }));
    fireEvent.click(within(confirm).getByRole("button", { name: "Удалить" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("переключает тему лампой через useLampMode на токенах data-lamp", async () => {
    renderDesk();
    await screen.findByText(DESK_HINTS_EMPTY[0]);
    await waitFor(() => {
      expect(document.documentElement).toHaveAttribute("data-lamp", "daylight");
    });
    const lamp = screen.getByRole("button", {
      name: "Переключить свет лампы",
    });
    expect(lamp).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(lamp);
    await waitFor(() => {
      expect(document.documentElement).toHaveAttribute("data-lamp", "evening");
    });
    expect(lamp).toHaveAttribute("aria-pressed", "true");
    expect(lamp).toHaveClass("desk-tool--lamp");

    fireEvent.click(lamp);
    await waitFor(() => {
      expect(document.documentElement).toHaveAttribute("data-lamp", "daylight");
    });
    expect(lamp).toHaveAttribute("aria-pressed", "false");
  });

  it("не делает сетевых запросов при переключении темы", async () => {
    const testClient = makeTestClient();
    renderDesk({ client: testClient.client });
    await screen.findByText(DESK_HINTS_EMPTY[0]);
    const callsBefore = testClient.calls.length;
    fireEvent.click(
      screen.getByRole("button", { name: "Переключить свет лампы" }),
    );
    await waitFor(() => {
      expect(document.documentElement).toHaveAttribute("data-lamp", "evening");
    });
    expect(testClient.calls.length).toBe(callsBefore);
  });
});

describe("DeskScreen: оверлеи, раскрытие и скрытие зон", () => {
  it("лупа открывает оверлей поиска, микрофон — шторку записи, закрытие возвращает фокус", async () => {
    vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    const pushSpy = vi.spyOn(window.history, "pushState");
    renderDesk();
    await screen.findByText(DESK_HINTS_EMPTY[0]);

    const search = screen.getByRole("button", { name: "Поиск" });
    search.focus();
    fireEvent.click(search);
    const searchDialog = await screen.findByRole("dialog", {
      name: "Поиск",
    });
    expect(searchDialog).toHaveAttribute("aria-modal", "true");
    expect(searchDialog.contains(document.activeElement)).toBe(true);
    expect(
      searchDialog.querySelector('[data-overlay-content="search"]'),
    ).not.toBeNull();
    expect(pushSpy).toHaveBeenCalled();

    fireEvent.click(
      within(searchDialog).getByRole("button", { name: "Назад" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(search).toHaveFocus();

    const mic = screen.getByRole("button", { name: "Диктовать" });
    mic.focus();
    fireEvent.click(mic);
    const recordDialog = await screen.findByRole("dialog", {
      name: "Новая запись",
    });
    expect(recordDialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(
      within(recordDialog).getByRole("button", { name: "Закрыть" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mic).toHaveFocus();
  });

  it("облачко и «Листы» управляют раскрытием и скрывают лупу/лампу и подсказку", async () => {
    renderDesk();
    await screen.findByText(DESK_HINTS_EMPTY[0]);
    const cloud = screen.getByRole("button", { name: "Книги и главы" });
    const tray = screen.getByRole("button", { name: DESK_TRAY_LABEL });
    const midhint = document.getElementById("midhint")!;
    const tools = document.querySelector<HTMLElement>(".desk-screen__tools")!;

    fireEvent.click(cloud);
    expect(cloud).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    expect(midhint).toHaveAttribute("hidden");
    expect(tools).toHaveAttribute("hidden");
    expect(screen.queryByRole("button", { name: "Поиск" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Переключить свет лампы" }),
    ).toBeNull();

    fireEvent.click(cloud);
    expect(cloud).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("booklist")).toHaveAttribute("hidden");
    expect(midhint).not.toHaveAttribute("hidden");
    expect(tools).not.toHaveAttribute("hidden");

    fireEvent.click(cloud);
    fireEvent.click(screen.getByRole("button", { name: "свернуть ▴" }));
    expect(cloud).toHaveAttribute("aria-expanded", "false");
    expect(midhint).not.toHaveAttribute("hidden");

    fireEvent.click(tray);
    expect(tray).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById("sheets")).not.toHaveAttribute("hidden");
    expect(midhint).toHaveAttribute("hidden");
    expect(tools).not.toHaveAttribute("hidden");
    expect(screen.getByRole("button", { name: "Поиск" })).toBeInTheDocument();

    fireEvent.click(tray);
    expect(tray).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("sheets")).toHaveAttribute("hidden");
    expect(midhint).not.toHaveAttribute("hidden");
  });

  it("скрывает лупу и лампу готовым пропсом перетаскивания", async () => {
    renderDesk({ props: { dragging: true } });
    await screen.findByText(DESK_HINTS_EMPTY[0]);
    const main = screen.getByRole("main", { name: "Стол" });
    expect(main).toHaveAttribute("data-dragging", "true");
    expect(main).toHaveClass("desk-screen--dragging");
    const tools = document.querySelector<HTMLElement>(".desk-screen__tools");
    expect(tools).toHaveAttribute("hidden");
    expect(screen.queryByRole("button", { name: "Поиск" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Переключить свет лампы" }),
    ).toBeNull();
    expect(document.getElementById("midhint")).not.toHaveAttribute("hidden");
  });
});

describe("DeskScreen: состояния loading/empty/error", () => {
  it("показывает Loading, затем дословные подсказки после ответа", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { client } = makeTestClient({
      session: async () => {
        await gate;
        return jsonResponse(SESSION_BODY);
      },
      texts: async () => {
        await gate;
        return jsonResponse({ items: [] });
      },
    });
    renderDesk({ client });
    const midhint = document.getElementById("midhint")!;
    expect(within(midhint).getByRole("status")).toHaveTextContent(
      "Загрузка стола…",
    );
    expect(screen.getByRole("main", { name: "Стол" })).toHaveAttribute(
      "data-desk-state",
      "loading",
    );
    await act(async () => {
      release();
    });
    expect(await screen.findByText(DESK_HINTS_EMPTY[0])).toBeInTheDocument();
  });

  it("показывает ErrorState с русской ошибкой и повтором", async () => {
    const calls: string[] = [];
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: async (input) => {
        calls.push(String(input));
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      },
    });
    renderDesk({ client });
    const midhint = document.getElementById("midhint")!;
    const alert = await within(midhint).findByRole("alert");
    expect(alert).toHaveTextContent(DESK_LOAD_ERROR);
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    const retry = within(midhint).getByRole("button", { name: "Повторить" });
    const callsBefore = calls.length;
    fireEvent.click(retry);
    await waitFor(() => {
      expect(calls.length).toBeGreaterThan(callsBefore);
    });
  });

  it("показывает EmptyState «Листов нет — нажмите микрофон.» в пустой ленте", async () => {
    renderDesk();
    await screen.findByText(DESK_HINTS_EMPTY[0]);
    fireEvent.click(screen.getByRole("button", { name: DESK_TRAY_LABEL }));
    const panel = document.getElementById("sheets")!;
    expect(within(panel).getByText(DESK_TRAY_EMPTY)).toBeInTheDocument();
    expect(panel.querySelector(".state--empty")).not.toBeNull();
  });
});

describe("DeskScreen: оверлей листа и ручная правка", () => {
  it("открывает лист из ленты, сохраняет ручную правку с тостом «Сохранено» и возвращает на лист", async () => {
    const server = new DraftsFakeServer();
    const detail = server.addText({
      id: TEXT_ID,
      title: "Поезд",
      rawText: "Сырой текст поезда.",
      formattedText: "Готовый текст поезда.",
      formatStatus: "ready",
      createdAt: "2025-03-12T14:05:00.000Z",
      updatedAt: "2025-03-12T14:05:00.000Z",
    });
    expect(listItemFromDraftDetail(detail).title).toBe("Поезд");
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url === "/api/session") {
          return jsonResponse(SESSION_BODY);
        }
        if (url === "/api/books") {
          return jsonResponse(SESSION_BOOKS_BODY);
        }
        if (url === `/api/books/${SESSION_BODY.activeBook.id}/chapters`) {
          return jsonResponse(SESSION_STRUCTURE_BODY);
        }
        return server.fetch(input, init);
      },
    });
    renderDesk({ client });
    await screen.findByText(DESK_HINTS_WITH_RECORDS[0]);
    fireEvent.click(screen.getByRole("button", { name: /Листы/u }));
    const open = await screen.findByRole("button", {
      name: "Открыть лист «Поезд»",
    });
    open.focus();
    fireEvent.click(open);

    const sheet = await screen.findByRole("dialog", { name: "Поезд" });
    expect(await within(sheet).findByText("Готовый текст поезда.")).toBeInTheDocument();
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Править текст" }),
    );
    const manual = await screen.findByRole("dialog", { name: "Правка листа" });
    const input = within(manual).getByPlaceholderText(
      "Текст листа. Абзацы разделяйте пустой строкой…",
    );
    fireEvent.change(input, { target: { value: "Новый текст поезда." } });
    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Правка листа" })).toBeNull();
    });
    expect(await screen.findByText("Сохранено")).toBeInTheDocument();
    const returned = await screen.findByRole("dialog", { name: "Поезд" });
    expect(await within(returned).findByText("Новый текст поезда.")).toBeInTheDocument();
    expect(server.details.get(TEXT_ID)?.formattedText).toBe("Новый текст поезда.");

    fireEvent.click(within(returned).getByRole("button", { name: "Назад" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("DeskScreen: маршрут, мобильные классы и приватность", () => {
  it("открывается основным маршрутом / без старой оболочки", async () => {
    const routePaths = routes.flatMap(function paths(
      route: (typeof routes)[number],
    ): string[] {
      return [
        ...(route.path === undefined ? [] : [route.path]),
        ...(route.children ?? []).flatMap(paths),
      ];
    });
    for (const path of ["/", "/desk", "/toc", "/drafts"]) {
      expect(routePaths).toContain(path);
    }
    const layout = routes.find((route) =>
      route.children?.some((child) => child.path === "/"),
    );
    expect(layout).toBeDefined();
    const layoutChildren = (
      layout?.element as
        | { readonly props?: { readonly children?: unknown } }
        | undefined
    )?.props?.children as { readonly type?: unknown } | undefined;
    expect(layoutChildren?.type).toBe(DeskScreen);

    const { client } = makeTestClient();
    const router = createMemoryRouter(routes, { initialEntries: ["/"] });
    render(
      <LampProvider>
        <TelegramProvider context={fakeTelegramWithBack(TEST_INIT_DATA)}>
          <ApiClientProvider client={client}>
            <QueryClientProvider client={createAppQueryClient()}>
              <RouterProvider router={router} />
            </QueryClientProvider>
          </ApiClientProvider>
        </TelegramProvider>
      </LampProvider>,
    );
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
    expect(document.querySelector(".app-layout")).toBeNull();
    expect(document.querySelector(".tma-header")).toBeNull();
  });

  it("задаёт safe-area, мобильные классы и reduced-motion в компонентном CSS", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../styles/components.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const body = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`.replace(/\\ /gu, " "), "u").exec(
        css,
      );
      if (!match?.[1]) {
        throw new Error(`Нет правила ${selector}`);
      }
      return match[1];
    };

    const screenRule = body(".desk-screen");
    expect(screenRule).toMatch(/display:\s*flex/u);
    expect(screenRule).toMatch(/flex-direction:\s*column/u);
    for (const edge of ["top", "right", "bottom", "left"]) {
      expect(screenRule).toContain(`var(--safe-${edge})`);
    }
    expect(screenRule).toMatch(/max-width:\s*var\(--content-max\)/u);
    expect(screenRule).toMatch(/overflow-x:\s*hidden/u);

    const tool = body(".desk-tool");
    expect(tool).toMatch(/width:\s*var\(--tap-round\)/u);
    expect(tool).toMatch(/height:\s*var\(--tap-round\)/u);
    expect(tool).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(tool).toMatch(/min-height:\s*var\(--tap-min\)/u);

    const mic = body(".desk-mic");
    expect(mic).toMatch(/width:\s*86px/u);
    expect(mic).toMatch(/height:\s*86px/u);
    expect(mic).toMatch(/background-color:\s*var\(--accent\)/u);

    const panel = body(".desk-tray__panel");
    expect(panel).toMatch(/width:\s*268px/u);
    expect(panel).toMatch(/max-height:\s*372px/u);

    for (const selector of [
      ".desk-cloud__title",
      ".desk-booklist__title",
      ".desk-tray__button",
      ".desk-midhint p",
      ".desk-overlay__title",
    ]) {
      expect(body(selector), selector).toMatch(/overflow-wrap:\s*anywhere/u);
    }

    const reducedStart = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(reducedStart).toBeGreaterThan(-1);
    expect(body(".desk-screen[data-dragging=\"true\"] .desk-mic")).toMatch(
      /opacity:\s*0\.25/u,
    );
    expect(css).toMatch(
      /\.desk-screen\[data-dragging="true"\]\s+\.desk-screen__tools[\s\S]*?display:\s*none/u,
    );
    const reduced = css.slice(reducedStart);
    for (const selector of [
      ".desk-screen",
      ".desk-overlay__panel",
      ".desk-overlay__backdrop",
    ]) {
      expect(reduced, selector).toContain(selector);
    }
    expect(reduced).toMatch(/animation:\s*none/u);
    expect(reduced).toContain(".desk-tool:active");
    expect(reduced).toContain(".desk-mic:active");
  });

  it("не выводит initData/ownerId в DOM и консоль", async () => {
    const consoleSpies = (["log", "warn", "info", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const telegram: TelegramContext = {
      ...fakeTelegramWithBack("test-init-data-secret"),
      ownerScope: "v1-owner-scope-secret",
    };
    const { client } = makeTestClient({
      getInitData: () => "test-init-data-secret",
    });
    renderDesk({ telegram, client });
    await screen.findByText(DESK_HINTS_EMPTY[0]);
    fireEvent.click(screen.getByRole("button", { name: "Поиск" }));
    await screen.findByRole("dialog", { name: "Поиск" });
    const html = document.documentElement.outerHTML;
    expect(html).not.toContain("test-init-data-secret");
    expect(html).not.toContain("v1-owner-scope-secret");
    expect(html).not.toContain("owner-secret-123");
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        expect(call.map(String).join(" ")).not.toMatch(
          /test-init-data-secret|v1-owner-scope-secret|owner-secret-123/u,
        );
      }
    }
  });

  it("перетаскивание показывает ghost/зоны и очищается при открытии оверлея", async () => {
    vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    renderDesk();
    await screen.findByText(DESK_HINTS_EMPTY[0]);
    fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
    const titleNode = await screen.findByText(SESSION_TITLE, {
      selector: ".desk-book__title",
    });
    const head = titleNode.closest("button");
    expect(head).not.toBeNull();
    const headElement = head as HTMLButtonElement;
    expect(headElement).toHaveAttribute("data-drag", "book");
    expect(headElement).toHaveAttribute("data-drop", "book");
    expect(headElement).toHaveAttribute("data-id", SESSION_BODY.activeBook.id);
    vi.spyOn(headElement, "getBoundingClientRect").mockReturnValue({
      x: 10,
      y: 20,
      left: 10,
      top: 20,
      width: 300,
      height: 52,
      right: 310,
      bottom: 72,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(headElement, {
      button: 0,
      isPrimary: true,
      pointerId: 1,
      clientX: 20,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      clientX: 40,
      clientY: 30,
      pointerId: 1,
    });

    const main = screen.getByRole("main", { name: "Стол" });
    expect(main).toHaveAttribute("data-dragging", "true");
    expect(main).toHaveClass("desk-screen--dragging");
    expect(screen.queryByRole("button", { name: "Поиск" })).toBeNull();
    const layer = document.querySelector<HTMLElement>(
      "[data-desk-drag-layer]",
    );
    expect(layer).not.toBeNull();
    expect(layer?.parentElement).toBe(document.body);
    const ghost = layer?.querySelector<HTMLElement>(".drag-ghost");
    expect(ghost).toHaveTextContent(SESSION_TITLE);
    expect(ghost?.style.top).toBe(`${20 - 46}px`);
    const clone = ghost?.firstElementChild as HTMLElement | null;
    expect(clone).not.toBeNull();
    expect(clone).not.toHaveClass("drag-src");
    expect(clone?.style.opacity).toBe("");
    expect(layer?.querySelector('[data-drop="trash"]')).toHaveTextContent(
      "удалить",
    );
    expect(layer?.querySelector('[data-drop="send"]')).toHaveTextContent(
      "в чат",
    );
    expect(headElement).toHaveClass("drag-src");
    expect(headElement.style.opacity).toBe("0.32");

    // Открытие оверлея поверх «Стола» очищает drag и восстанавливает исходник.
    fireEvent.click(screen.getByRole("button", { name: "Диктовать" }));
    const recordDialog = await screen.findByRole("dialog", {
      name: "Новая запись",
    });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(headElement).not.toHaveClass("drag-src");
    expect(headElement.style.opacity).toBe("");
    expect(main).not.toHaveAttribute("data-dragging");
    fireEvent.click(
      within(recordDialog).getByRole("button", { name: "Закрыть" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("перетаскивание главы подсвечивает строку без ins-before/ins-after и очищается по pointerup", async () => {
    const structure = {
      ...SESSION_STRUCTURE_BODY,
      activeChapterId: CHAPTER_A,
      totalWords: 4,
      chapters: [
        { id: CHAPTER_A, title: "Начало", position: 0, wordCount: 2 },
        { id: CHAPTER_B, title: "Конец", position: 1, wordCount: 2 },
      ],
    };
    renderDesk({
      client: makeTestClient({
        structure: () => jsonResponse(structure),
      }).client,
    });
    await screen.findByText(DESK_HINTS_EMPTY[0]);
    fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
    const first = await screen.findByRole("button", {
      name: "1. Начало",
    });
    const second = screen.getByRole("button", { name: "2. Конец" });
    expect(first.tagName).toBe("BUTTON");
    expect(first).toHaveAttribute("data-drag", "chapter");
    expect(first).toHaveAttribute("data-drop", "chapter");
    expect(first).toHaveAttribute("data-id", CHAPTER_A);
    expect(second).toHaveAttribute("data-drop", "chapter");
    expect(second).toHaveAttribute("data-id", CHAPTER_B);

    const rect = (top: number): DOMRect => ({
      x: 0,
      y: top,
      left: 0,
      top,
      width: 300,
      height: 44,
      right: 300,
      bottom: top + 44,
      toJSON: () => ({}),
    });
    vi.spyOn(first, "getBoundingClientRect").mockReturnValue(rect(200));
    vi.spyOn(second, "getBoundingClientRect").mockReturnValue(rect(260));

    fireEvent.pointerDown(first, {
      button: 0,
      isPrimary: true,
      pointerId: 1,
      clientX: 20,
      clientY: 210,
    });
    fireEvent.pointerMove(window, {
      clientX: 40,
      clientY: 210,
      pointerId: 1,
    });
    const ghost = document.querySelector(".drag-ghost");
    expect(ghost).toHaveTextContent("1. Начало");
    expect(document.querySelector('[data-drop="trash"]')).not.toBeNull();
    expect(document.querySelector('[data-drop="send"]')).not.toBeNull();

    // Тело главы на строку своей книги — no-op: ни подсветки, ни вставки.
    fireEvent.pointerMove(window, {
      clientX: 50,
      clientY: 265,
      pointerId: 1,
    });
    expect(second).not.toHaveClass("over");
    expect(second).not.toHaveClass("ins-before");
    expect(second).not.toHaveClass("ins-after");
    expect(first).not.toHaveClass("over");

    fireEvent.pointerMove(window, {
      clientX: 50,
      clientY: 300,
      pointerId: 1,
    });
    expect(second).not.toHaveClass("over");
    expect(second).not.toHaveClass("ins-before");
    expect(second).not.toHaveClass("ins-after");

    fireEvent.pointerUp(window, {
      clientX: 50,
      clientY: 300,
      pointerId: 1,
    });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(first).not.toHaveClass("drag-src");
    expect(second).not.toHaveClass("over");
    expect(second).not.toHaveClass("ins-before");
    expect(second).not.toHaveClass("ins-after");
  });

  it("не использует innerHTML/dangerouslySetInnerHTML в исходниках каркаса", () => {
    for (const file of ["DeskScreen.tsx", "DeskOverlayStack.tsx"]) {
      const source = readFileSync(join(import.meta.dirname, file), "utf8");
      expect(source, file).not.toMatch(
        /innerHTML|dangerouslySetInnerHTML|outerHTML/,
      );
    }
  });
});

describe("DeskScreen: общий поток микрофона сеанса", () => {
  it("передаёт микрофон сеанса в шторку записи: закрытие и возврат переиспользуют поток без track.stop()", async () => {
    const deps = await createRecordSheetTestDeps();
    const globalWithRecorder = globalThis as { MediaRecorder?: unknown };
    const originalRecorder = globalWithRecorder.MediaRecorder;
    globalWithRecorder.MediaRecorder = FakeMediaRecorder;
    try {
      renderDesk({
        props: {
          microphone: deps.media.microphone,
          recordSheetProps: {
            recordings: deps.api,
            ...(deps.outbox === undefined ? {} : { outbox: deps.outbox }),
            ownerScope: deps.ownerScope,
          },
        },
      });
      await screen.findByText(DESK_HINTS_EMPTY[0]);

      fireEvent.click(screen.getByRole("button", { name: "Диктовать" }));
      const firstDialog = await screen.findByRole("dialog", {
        name: "Новая запись",
      });
      fireEvent.click(
        within(firstDialog).getByRole("button", { name: RECORD_START_LABEL }),
      );
      expect(
        await within(firstDialog).findByRole("button", {
          name: RECORD_PAUSE_LABEL,
        }),
      ).toBeInTheDocument();
      expect(deps.media.constraints).toHaveLength(1);
      const track = deps.media.streams[0]?.tracks[0];
      expect(track?.stopped).toBe(false);

      fireEvent.click(
        within(firstDialog).getByRole("button", { name: "Закрыть" }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(deps.media.constraints).toHaveLength(1);
      expect(track?.stopped).toBe(false);

      // Возврат в шторку в том же сеансе восстанавливает запись и продолжает
      // её на том же потоке микрофона.
      fireEvent.click(screen.getByRole("button", { name: "Диктовать" }));
      const secondDialog = await screen.findByRole("dialog", {
        name: "Новая запись",
      });
      fireEvent.click(
        await within(secondDialog).findByRole("button", {
          name: RECORD_RESUME_LABEL,
        }),
      );
      expect(
        await within(secondDialog).findByRole("button", {
          name: RECORD_PAUSE_LABEL,
        }),
      ).toBeInTheDocument();
      expect(deps.media.constraints).toHaveLength(1);
      expect(deps.media.streams).toHaveLength(1);
      expect(deps.media.instances().at(-1)?.stream).toBe(deps.media.streams[0]);
      expect(track?.stopped).toBe(false);

      fireEvent.click(
        within(secondDialog).getByRole("button", { name: "Закрыть" }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(track?.stopped).toBe(false);
      deps.media.microphone.release();
      expect(track?.stopped).toBe(true);
    } finally {
      if (originalRecorder === undefined) {
        delete globalWithRecorder.MediaRecorder;
      } else {
        globalWithRecorder.MediaRecorder = originalRecorder;
      }
    }
  });
});

describe("DeskScreen: стартовый параметр TMA", () => {
  it("startapp=newbook открывает форму «Новая книга» поверх «Стола» и очищает URL один раз", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    const baseline = makeTestClient();
    const baselineView = renderDesk({ client: baseline.client });
    await screen.findByRole("main", { name: "Стол" });
    await waitFor(() => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
    });
    const baselineCalls = [...baseline.calls].sort();
    expect(baselineCalls.length).toBeGreaterThan(0);
    baselineView.unmount();

    const testClient = makeTestClient();
    const view = renderDesk({
      client: testClient.client,
      initialEntry: "/?startapp=newbook&foo=bar#top",
    });
    const dialog = await screen.findByRole("dialog", { name: "Новая книга" });
    expect(within(dialog).getByLabelText("Название книги")).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
    });
    expect(document.getElementById("booklist")).toHaveAttribute("hidden");
    expect(screen.getByRole("button", { name: "Книги и главы" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await waitFor(() => {
      expect(replaceState).toHaveBeenCalledWith(
        expect.anything(),
        "",
        "/?foo=bar#top",
      );
    });
    expect(window.location.pathname).toBe("/");
    expect(window.location.search).toBe("?foo=bar");
    expect(window.location.hash).toBe("#top");
    expect([...testClient.calls].sort()).toEqual(baselineCalls);

    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Новая книга" })).getByRole(
        "button",
        { name: "Отмена" },
      ),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    // Закрытие и последующий ре-рендер (раскрытие списка) не применяют
    // стартовый параметр повторно.
    fireEvent.click(screen.getByRole("button", { name: "Книги и главы" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Книги и главы" })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      replaceState.mock.calls.filter(
        (call) => typeof call[2] === "string" && call[2] !== "",
      ),
    ).toHaveLength(1);
    view.unmount();

    // Перезагрузка без параметра открывает обычный «Стол».
    const reloaded = renderDesk({
      client: testClient.client,
      initialEntry: DESK_PATH,
    });
    await screen.findByRole("main", { name: "Стол" });
    await waitFor(() => {
      expect(document.querySelector(".desk-screen")).toHaveAttribute(
        "data-desk-state",
        "ready",
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    reloaded.unmount();

    // Новый запуск TMA по той же кнопке снова применяет действие.
    renderDesk({
      client: testClient.client,
      initialEntry: "/?startapp=newbook",
    });
    expect(
      await screen.findByRole("dialog", { name: "Новая книга" }),
    ).toBeInTheDocument();
  });

  it("startapp=mybooks раскрывает список книг как /toc без смены пути и очищает URL", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    const { client, calls } = makeTestClient();
    renderDesk({
      client,
      initialEntry: "/?tgWebAppStartParam=mybooks&foo=bar#top",
    });
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(replaceState).toHaveBeenCalledWith(
        expect.anything(),
        "",
        "/?foo=bar#top",
      );
    });
    expect(window.location.pathname).toBe("/");
    expect(window.location.search).toBe("?foo=bar");
    expect(window.location.hash).toBe("#top");
    expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    expect(screen.getByRole("button", { name: "Книги и главы" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(calls).toContain("/api/books");
      expect(calls.some((url) => url.endsWith("/chapters"))).toBe(true);
    });
  });

  it("игнорирует отсутствующий, пустой и неизвестный стартовый параметр", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    for (const entry of ["/?startapp=unknown&foo=bar", "/?startapp="]) {
      const { client } = makeTestClient();
      const view = renderDesk({ client, initialEntry: entry });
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
      view.unmount();
    }
  });
});
