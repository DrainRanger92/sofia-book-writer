import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DictationTextListItem } from "@contracts";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { dictationTextsQueryKey } from "../api/dictation-texts";
import { createAppQueryClient } from "../api/query";
import { TelegramProvider } from "../telegram/context";
import {
  apiError,
  deferred,
  fakeTelegramWithBack,
  TEST_INIT_DATA,
} from "../test/fakes";
import {
  DraftsFakeServer,
  DRAFT_TEXT_ID_1,
  DRAFT_TEXT_ID_2,
  DRAFT_TEXT_ID_3,
  listItemFromDraftDetail,
} from "../test/drafts-fakes";
import { DeskOverlayStack } from "./DeskOverlayStack";
import { DeskDragProvider } from "./drag/DeskDragContext";
import { TOUCH_DRAG_HOLD_MS } from "../lib/use-long-press";
import {
  advanceTimers,
  beginTouchHold,
  dragLayer,
  mockRect,
  touchDragMove,
  touchRelease,
} from "../test/desk-touch-helpers";
import {
  DESK_SHEET_FAILED_TEXT,
  DESK_SHEET_FALLBACK_TITLE,
  DESK_SHEET_FORMATTING,
  DESK_SHEET_RETRY_LABEL,
  DESK_SHEETS_LOADING,
  DESK_SHEETS_LOAD_ERROR,
  DESK_SHEETS_POLL_INTERVAL_MS,
  DESK_SHEETS_RETRY_FAILED_MESSAGE,
  DESK_TRAY_EMPTY,
  DESK_TRAY_LABEL,
  SheetsRibbon,
  formatSheetTime,
  groupSheetsByDate,
  sheetDateGroupLabel,
  sheetRenameLabel,
  sheetTitle,
  sortSheets,
} from "./SheetsRibbon";

const SOURCE = readFileSync(
  join(import.meta.dirname, "SheetsRibbon.tsx"),
  "utf8",
);

function localIso(
  year: number,
  monthIndex: number,
  day: number,
  hours: number,
  minutes: number,
): string {
  return new Date(year, monthIndex, day, hours, minutes, 0, 0).toISOString();
}

function makeItem(
  overrides: Partial<DictationTextListItem> & { id: string },
): DictationTextListItem {
  return {
    title: null,
    state: "unconfirmed",
    formatStatus: "idle",
    preview: "Текст листа",
    hasFormatted: false,
    target: null,
    createdAt: localIso(2026, 2, 12, 14, 5),
    updatedAt: localIso(2026, 2, 12, 14, 5),
    ...overrides,
  };
}

function RibbonHarness({
  initialOpen,
  server,
}: {
  initialOpen: boolean;
  server: DraftsFakeServer;
}): ReactNode {
  const [open, setOpen] = useState(initialOpen);
  return (
    <DeskDragProvider>
      <DeskOverlayStack
        renderOverlay={(entry) => (
          <div data-testid="overlay-body" data-overlay-id={entry.id} />
        )}
      >
        <SheetsRibbon
          open={open}
          onToggle={() => {
            setOpen((value) => !value);
          }}
        />
        <output data-testid="server-ref">{server.calls.length}</output>
      </DeskOverlayStack>
    </DeskDragProvider>
  );
}

interface RenderRibbonOptions {
  readonly server?: DraftsFakeServer;
  readonly initialOpen?: boolean;
}

function renderRibbon(options: RenderRibbonOptions = {}) {
  const server = options.server ?? new DraftsFakeServer();
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: server.fetch as typeof fetch,
  });
  const queryClient = createAppQueryClient();
  const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
  const result = render(
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <RibbonHarness
            initialOpen={options.initialOpen ?? false}
            server={server}
          />
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
  return { ...result, server, queryClient, telegram };
}

function cardOf(id: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(
    `[data-sheet-id="${id}"]`,
  );
  if (!card) {
    throw new Error(`Нет карточки ${id}`);
  }
  return card;
}

const CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`.replace(/\\ /gu, " "),"u").exec(
    CSS,
  );
  if (!match?.[1]) {
    throw new Error(`Нет правила ${selector}`);
  }
  return match[1];
}

beforeEach(() => {
  window.history.replaceState(null, "", "/desk");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/desk");
});

describe("SheetsRibbon: состав, дословные тексты и состояния", () => {
  it("показывает кнопку «Листы» с шевроном и скрытым счётчиком, открывает панель и пустое состояние", async () => {
    const server = new DraftsFakeServer();
    renderRibbon({ server });

    const trayButton = await screen.findByRole("button", {
      name: DESK_TRAY_LABEL,
    });
    expect(trayButton).toHaveClass("desk-tray__button");
    expect(trayButton).toHaveAttribute("aria-expanded", "false");
    expect(trayButton).toHaveAttribute("aria-controls", "sheets");
    expect(screen.getByText("▴")).toHaveAttribute("aria-hidden", "true");
    expect(document.querySelector(".desk-tray__count")).toBeNull();

    const panel = document.getElementById("sheets")!;
    expect(panel).toHaveAttribute("hidden");
    expect(panel).toHaveClass("desk-tray__panel");
    expect(panel).toHaveAttribute("aria-label", DESK_TRAY_LABEL);
    expect(document.getElementById("tray")).toHaveAttribute(
      "data-drop",
      "drafts",
    );

    fireEvent.click(trayButton);
    expect(trayButton).toHaveAttribute("aria-expanded", "true");
    expect(panel).not.toHaveAttribute("hidden");
    expect(document.getElementById("tray")).toHaveClass(
      "desk-tray",
      "desk-tray--open",
    );
    expect(within(panel).getByText(DESK_TRAY_EMPTY)).toBeInTheDocument();
    expect(panel.querySelector(".state--empty")).not.toBeNull();
    expect(within(panel).queryByRole("alert")).toBeNull();
    expect(within(panel).queryByRole("status")).toBeNull();
    expect(within(panel).queryByRole("button")).toBeNull();

    fireEvent.click(trayButton);
    expect(trayButton).toHaveAttribute("aria-expanded", "false");
    expect(panel).toHaveAttribute("hidden");

    expect(DESK_TRAY_LABEL).toBe("Листы");
    expect(DESK_TRAY_EMPTY).toBe("Листов нет — нажмите микрофон.");
    expect(DESK_SHEET_FALLBACK_TITLE).toBe("Без названия");
    expect(DESK_SHEET_FORMATTING).toBe("форматируется…");
    expect(DESK_SHEET_FAILED_TEXT).toBe("не удалось расшифровать");
    expect(DESK_SHEET_RETRY_LABEL).toBe("Повторить");
    expect(DESK_SHEETS_LOADING).toBe("Загрузка листов…");
    expect(DESK_SHEETS_LOAD_ERROR).toBe(
      "Не удалось загрузить листы. Попробуйте ещё раз.",
    );
    expect(DESK_SHEETS_RETRY_FAILED_MESSAGE).toBe(
      "Не удалось повторить. Попробуйте ещё раз.",
    );
  });

  it("показывает Loading, затем список с счётчиком, а ошибка даёт русский текст и повтор", async () => {
    const server = new DraftsFakeServer();
    const gate = deferred<void>();
    server.listGates.set("", gate);
    renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    expect(within(panel).getByRole("status")).toHaveTextContent(
      DESK_SHEETS_LOADING,
    );
    expect(document.querySelector(".desk-tray__count")).toBeNull();
    expect(panel.querySelector(".state--empty")).toBeNull();

    act(() => {
      gate.resolve();
    });
    expect(await within(panel).findByText(DESK_TRAY_EMPTY)).toBeInTheDocument();
    expect(within(panel).queryByRole("status")).toBeNull();
    expect(server.listCalls()).toHaveLength(1);
    expect(server.listCalls()[0]?.url).toBe("/api/dictation/texts");
    expect(server.queryOf(server.listCalls()[0]!)).toBeNull();
  });

  it("показывает ошибку списка русским текстом с повтором без лишних элементов", async () => {
    const server = new DraftsFakeServer();
    server.listError = apiError(
      503,
      "tma_unavailable",
      "Сервис временно недоступен.",
    );
    renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    const alert = await within(panel).findByRole("alert");
    expect(alert).toHaveTextContent("Не удалось загрузить");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    expect(panel.querySelector(".state--error")).not.toBeNull();
    expect(within(panel).queryByRole("status")).toBeNull();
    expect(document.querySelector(".desk-tray__count")).toBeNull();

    server.listError = null;
    fireEvent.click(within(panel).getByRole("button", { name: "Повторить" }));
    expect(
      await within(panel).findByText(DESK_TRAY_EMPTY),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(server.listCalls().length).toBeGreaterThanOrEqual(2);
    });
  });

  it("показывает счётчик при наличии листов и карточки с названием, текстом и временем", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Запись о поезде",
      rawText: "Длинный текст про поезд и вокзал.",
      createdAt: localIso(2020, 0, 12, 9, 0),
      updatedAt: localIso(2020, 0, 12, 9, 0),
    });
    server.addText({
      id: DRAFT_TEXT_ID_2,
      title: null,
      rawText: "Текст без названия",
      createdAt: localIso(2020, 0, 12, 14, 5),
      updatedAt: localIso(2020, 0, 12, 14, 5),
    });
    server.addText({
      id: DRAFT_TEXT_ID_3,
      title: "  ",
      rawText: "Пробельное название",
      createdAt: localIso(2020, 0, 12, 18, 30),
      updatedAt: localIso(2020, 0, 12, 18, 30),
    });
    renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    expect(await within(panel).findByText("Запись о поезде")).toBeInTheDocument();
    expect(document.querySelector(".desk-tray__count")).toHaveTextContent("3");
    expect(
      screen.getByRole("button", { name: /Листы/u }),
    ).toHaveAttribute("aria-expanded", "true");

    expect(
      within(cardOf(DRAFT_TEXT_ID_1)).getByText("Запись о поезде"),
    ).toHaveClass("desk-sheets__title");
    expect(
      within(cardOf(DRAFT_TEXT_ID_1)).getByText(
        "Длинный текст про поезд и вокзал.",
      ),
    ).toHaveClass("desk-sheets__text");
    expect(
      within(cardOf(DRAFT_TEXT_ID_1)).getByText("09:00"),
    ).toHaveClass("desk-sheets__meta");
    expect(
      within(cardOf(DRAFT_TEXT_ID_2)).getByText(DESK_SHEET_FALLBACK_TITLE),
    ).toBeInTheDocument();
    expect(
      within(cardOf(DRAFT_TEXT_ID_2)).getByText("14:05"),
    ).toBeInTheDocument();
    expect(
      within(cardOf(DRAFT_TEXT_ID_3)).getByText(DESK_SHEET_FALLBACK_TITLE),
    ).toBeInTheDocument();
    expect(
      document.querySelectorAll(".desk-sheets__group-title"),
    ).toHaveLength(1);
    const openButton = within(cardOf(DRAFT_TEXT_ID_1)).getByRole("button", {
      name: "Открыть лист «Запись о поезде»",
    });
    expect(openButton).toBeInTheDocument();
    const pencil = within(cardOf(DRAFT_TEXT_ID_1)).getByRole("button", {
      name: sheetRenameLabel("Запись о поезде"),
    });
    expect(pencil).toHaveAttribute("type", "button");
    expect(pencil.querySelector('svg[data-icon="edit"]')).not.toBeNull();
    expect(pencil.closest("button")).toBe(pencil);
    expect(openButton.contains(pencil)).toBe(false);
    expect(document.querySelector("button button")).toBeNull();
    expect(
      within(cardOf(DRAFT_TEXT_ID_2)).getByRole("button", {
        name: sheetRenameLabel(DESK_SHEET_FALLBACK_TITLE),
      }),
    ).toBeInTheDocument();
  });
});

describe("SheetsRibbon: группы дат, сортировка и статусы", () => {
  it("группирует по датам «Сегодня», «Вчера», «12 марта» и сортирует новые первыми", () => {
    const now = new Date(2026, 2, 14, 12, 0);
    const earlier = makeItem({
      id: DRAFT_TEXT_ID_1,
      title: "Раньше",
      createdAt: localIso(2026, 2, 14, 9, 0),
    });
    const later = makeItem({
      id: DRAFT_TEXT_ID_2,
      title: "Позже",
      createdAt: localIso(2026, 2, 14, 14, 5),
    });
    const yesterday = makeItem({
      id: DRAFT_TEXT_ID_3,
      title: "Вчера",
      createdAt: localIso(2026, 2, 13, 9, 7),
    });
    const older = makeItem({
      id: "44444444-4444-4444-8444-444444444444",
      title: "Март",
      createdAt: localIso(2026, 2, 12, 18, 30),
    });

    expect(sheetDateGroupLabel(later.createdAt, now)).toBe("Сегодня");
    expect(sheetDateGroupLabel(yesterday.createdAt, now)).toBe("Вчера");
    expect(sheetDateGroupLabel(older.createdAt, now)).toBe("12 марта");
    expect(formatSheetTime(later.createdAt)).toBe("14:05");
    expect(sheetTitle({ title: null })).toBe("Без названия");
    expect(sheetTitle({ title: "  " })).toBe("Без названия");
    expect(sheetTitle({ title: " Поезд " })).toBe("Поезд");

    const sorted = sortSheets([earlier, older, yesterday, later]);
    expect(sorted.map((item) => item.id)).toEqual([
      later.id,
      earlier.id,
      yesterday.id,
      older.id,
    ]);

    const groups = groupSheetsByDate([earlier, older, yesterday, later], now);
    expect(groups.map((group) => group.label)).toEqual([
      "Сегодня",
      "Вчера",
      "12 марта",
    ]);
    expect(groups[0]?.items.map((item) => item.id)).toEqual([
      later.id,
      earlier.id,
    ]);
  });

  it("рисует sticky-заголовки групп и сортирует новые листы первыми в «Сегодня»", async () => {
    const server = new DraftsFakeServer();
    const now = new Date();
    const todayEarlier = localIso(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      9,
      0,
    );
    const todayLater = localIso(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      14,
      5,
    );
    const yesterday = localIso(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - 1,
      10,
      15,
    );
    const march12 = localIso(2000, 2, 12, 18, 30);

    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Утренний лист",
      rawText: "Утро.",
      createdAt: todayEarlier,
      updatedAt: todayEarlier,
    });
    server.addText({
      id: DRAFT_TEXT_ID_2,
      title: "Дневной лист",
      rawText: "День.",
      createdAt: todayLater,
      updatedAt: todayLater,
    });
    server.addText({
      id: DRAFT_TEXT_ID_3,
      title: "Вчерашний лист",
      rawText: "Вчера.",
      createdAt: yesterday,
      updatedAt: yesterday,
    });
    server.addText({
      id: "44444444-4444-4444-8444-444444444444",
      title: "Мартовский лист",
      rawText: "Март.",
      createdAt: march12,
      updatedAt: march12,
    });
    renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    expect(await within(panel).findByText("Утренний лист")).toBeInTheDocument();
    const headers = Array.from(
      panel.querySelectorAll<HTMLElement>(".desk-sheets__group-title"),
    );
    expect(headers.map((header) => header.textContent)).toEqual([
      "Сегодня",
      "Вчера",
      "12 марта",
    ]);
    for (const header of headers) {
      expect(header).toHaveClass("desk-sheets__group-title");
      expect(header.closest(".desk-sheets__group")).not.toBeNull();
    }

    const todayCards = Array.from(
      panel.querySelectorAll<HTMLElement>(
        ".desk-sheets__group:first-child .desk-sheets__card",
      ),
    );
    expect(todayCards).toHaveLength(2);
    expect(todayCards[0]).toHaveTextContent("Дневной лист");
    expect(todayCards[1]).toHaveTextContent("Утренний лист");
    expect(todayCards[0]).toHaveTextContent("14:05");
    expect(todayCards[1]).toHaveTextContent("09:00");
  });

  it("показывает статусы «форматируется…», ошибку с «Повторить» и время в мете", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "В очереди",
      rawText: "Текст в очереди.",
      formatStatus: "queued",
      createdAt: localIso(2020, 0, 11, 10, 0),
      updatedAt: localIso(2020, 0, 11, 10, 0),
    });
    server.addText({
      id: DRAFT_TEXT_ID_2,
      title: "Выполняется",
      rawText: "Текст выполняется.",
      formatStatus: "running",
      createdAt: localIso(2020, 0, 11, 10, 1),
      updatedAt: localIso(2020, 0, 11, 10, 1),
    });
    server.addText({
      id: DRAFT_TEXT_ID_3,
      title: "Ошибка",
      rawText: "Сырой распознанный текст при ошибке.",
      formatStatus: "failed",
      createdAt: localIso(2020, 0, 11, 10, 2),
      updatedAt: localIso(2020, 0, 11, 10, 2),
    });
    renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    expect(await within(panel).findByText("В очереди")).toBeInTheDocument();

    const queuedCard = cardOf(DRAFT_TEXT_ID_1);
    expect(
      within(queuedCard).getByText(DESK_SHEET_FORMATTING),
    ).toBeInTheDocument();
    expect(within(queuedCard).queryByText("10:00")).toBeNull();

    const runningCard = cardOf(DRAFT_TEXT_ID_2);
    expect(
      within(runningCard).getByText(DESK_SHEET_FORMATTING),
    ).toBeInTheDocument();
    expect(within(runningCard).queryByText("10:01")).toBeNull();

    const failedCard = cardOf(DRAFT_TEXT_ID_3);
    expect(failedCard).toHaveClass(
      "desk-sheets__card",
      "desk-sheets__card--failed",
    );
    expect(
      within(failedCard).getByText("Сырой распознанный текст при ошибке."),
    ).toBeInTheDocument();
    expect(
      failedCard.querySelector(".desk-sheets__meta--error"),
    ).toHaveTextContent("не удалось расшифровать · Повторить");
    expect(
      within(failedCard).queryByText("10:02"),
    ).toBeNull();
    expect(
      within(failedCard).getByRole("button", { name: "Повторить" }),
    ).toBeInTheDocument();
  });
});

describe("SheetsRibbon: повтор форматирования и опрос", () => {
  it("«Повторить» блокирует кнопку на время запроса, шлёт Idempotency-Key и не теряет сырой текст", async () => {
    const server = new DraftsFakeServer();
    server.formatResponseStatus = "ready";
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Сломанный лист",
      rawText: "Уже распознанный текст.",
      formatStatus: "failed",
      createdAt: localIso(2020, 0, 11, 10, 2),
      updatedAt: localIso(2020, 0, 11, 10, 2),
    });
    const gate = deferred<void>();
    server.formatGate = gate;
    renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    expect(await within(panel).findByText("Сломанный лист")).toBeInTheDocument();
    const card = cardOf(DRAFT_TEXT_ID_1);
    const retry = within(card).getByRole("button", { name: "Повторить" });
    fireEvent.click(retry);

    await waitFor(() => {
      expect(retry).toBeDisabled();
    });
    expect(retry).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      within(card).getByText("Уже распознанный текст."),
    ).toBeInTheDocument();
    fireEvent.click(retry);
    expect(server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}/format`)).toHaveLength(1);

    await act(async () => {
      gate.resolve();
    });
    await waitFor(() => {
      expect(
        within(card).queryByRole("button", { name: "Повторить" }),
      ).toBeNull();
    });
    expect(within(card).getByText("10:02")).toBeInTheDocument();
    expect(
      within(card).getByText("Уже распознанный текст."),
    ).toBeInTheDocument();

    const formatCalls = server.callsTo(
      `/api/dictation/texts/${DRAFT_TEXT_ID_1}/format`,
    );
    expect(formatCalls).toHaveLength(1);
    const formatCall = formatCalls[0]!;
    expect(formatCall.method).toBe("POST");
    expect(formatCall.headers.get("Idempotency-Key")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
    );
    expect(formatCall.headers.get("X-Telegram-Init-Data")).toBe(TEST_INIT_DATA);
    expect(formatCall.body).toBe("{}");
    expect(
      server.calls.some((call) => call.method === "DELETE"),
    ).toBe(false);
    expect(server.details.get(DRAFT_TEXT_ID_1)?.rawText).toBe(
      "Уже распознанный текст.",
    );
    await waitFor(() => {
      expect(server.listCalls().length).toBeGreaterThanOrEqual(2);
    });
  });

  it("показывает русскую ошибку повтора и позволяет повторить с тем же ключом", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Сломанный лист",
      rawText: "Сырой текст.",
      formatStatus: "failed",
      createdAt: localIso(2020, 0, 11, 10, 2),
      updatedAt: localIso(2020, 0, 11, 10, 2),
    });
    server.formatError = apiError(
      503,
      "tma_unavailable",
      "Сервис временно недоступен.",
    );
    renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    expect(await within(panel).findByText("Сломанный лист")).toBeInTheDocument();
    const card = cardOf(DRAFT_TEXT_ID_1);
    fireEvent.click(within(card).getByRole("button", { name: "Повторить" }));

    const alert = await within(card).findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    const retry = within(card).getByRole("button", { name: "Повторить" });
    expect(retry).toBeEnabled();
    expect(
      within(card).getByText("не удалось расшифровать ·", { exact: false }),
    ).toBeInTheDocument();

    server.formatError = null;
    server.formatResponseStatus = "ready";
    fireEvent.click(retry);
    await waitFor(() => {
      expect(within(card).getByText("10:02")).toBeInTheDocument();
    });
    expect(within(card).queryByRole("alert")).toBeNull();
    expect(within(card).getByText("Сырой текст.")).toBeInTheDocument();

    const formatCalls = server.callsTo(
      `/api/dictation/texts/${DRAFT_TEXT_ID_1}/format`,
    );
    expect(formatCalls).toHaveLength(2);
    const [first, second] = formatCalls;
    expect(first?.headers.get("Idempotency-Key")).toBe(
      second?.headers.get("Idempotency-Key"),
    );
  });

  it("показывает русскую запасную ошибку при сетевом сбое повтора", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Сломанный лист",
      rawText: "Сырой текст.",
      formatStatus: "failed",
      createdAt: localIso(2020, 0, 11, 10, 2),
      updatedAt: localIso(2020, 0, 11, 10, 2),
    });
    server.formatFailOnce = true;
    renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    expect(await within(panel).findByText("Сломанный лист")).toBeInTheDocument();
    const card = cardOf(DRAFT_TEXT_ID_1);
    fireEvent.click(within(card).getByRole("button", { name: "Повторить" }));
    const alert = await within(card).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Нет соединения с сервером. Проверьте сеть.",
    );
    expect(
      within(card).getByRole("button", { name: "Повторить" }),
    ).toBeEnabled();
  });

  it("опрос обновляет статусы без перезагрузки и останавливается после готовности", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Форматируется",
      rawText: "Текст для форматирования.",
      formatStatus: "queued",
      createdAt: localIso(2020, 0, 11, 10, 0),
      updatedAt: localIso(2020, 0, 11, 10, 0),
    });
    renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    expect(await within(panel).findByText("Форматируется")).toBeInTheDocument();
    expect(
      within(cardOf(DRAFT_TEXT_ID_1)).getByText(DESK_SHEET_FORMATTING),
    ).toBeInTheDocument();
    expect(server.listCalls()).toHaveLength(1);

    const detail = server.details.get(DRAFT_TEXT_ID_1)!;
    const ready = {
      ...detail,
      formatStatus: "ready" as const,
      formattedText: "Отформатированный текст.",
    };
    server.details.set(DRAFT_TEXT_ID_1, ready);
    server.items[0] = listItemFromDraftDetail(ready);

    expect(
      await within(cardOf(DRAFT_TEXT_ID_1)).findByText("10:00", undefined, {
        timeout: DESK_SHEETS_POLL_INTERVAL_MS + 2_000,
      }),
    ).toBeInTheDocument();
    const callsAfterReady = server.listCalls().length;
    expect(callsAfterReady).toBeGreaterThanOrEqual(2);

    await new Promise((resolve) => {
      setTimeout(resolve, DESK_SHEETS_POLL_INTERVAL_MS + 150);
    });
    expect(server.listCalls().length).toBe(callsAfterReady);
  }, 15_000);

  it("инвалидация кэша обновляет статусы листов без перезагрузки", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Готовый лист",
      rawText: "Готовый текст.",
      formatStatus: "ready",
      createdAt: localIso(2020, 0, 11, 10, 0),
      updatedAt: localIso(2020, 0, 11, 10, 0),
    });
    const { queryClient } = renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    expect(await within(panel).findByText("Готовый лист")).toBeInTheDocument();
    expect(
      within(cardOf(DRAFT_TEXT_ID_1)).getByText("10:00"),
    ).toBeInTheDocument();

    const detail = server.details.get(DRAFT_TEXT_ID_1)!;
    const failed = {
      ...detail,
      formatStatus: "failed" as const,
    };
    server.details.set(DRAFT_TEXT_ID_1, failed);
    server.items[0] = listItemFromDraftDetail(failed);

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: dictationTextsQueryKey });
    });

    expect(
      await within(cardOf(DRAFT_TEXT_ID_1)).findByRole("button", {
        name: "Повторить",
      }),
    ).toBeInTheDocument();
    expect(
      within(cardOf(DRAFT_TEXT_ID_1)).getByText(
        "не удалось расшифровать ·",
        { exact: false },
      ),
    ).toBeInTheDocument();
    expect(
      within(cardOf(DRAFT_TEXT_ID_1)).queryByText("10:00"),
    ).toBeNull();
  });
});

describe("SheetsRibbon: открытие листа и узкий экран", () => {
  it("тап по карточке открывает будущий оверлей листа и возвращает фокус при закрытии", async () => {
    const backSpy = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined);
    const pushSpy = vi.spyOn(window.history, "pushState");
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Текст поезда.",
      createdAt: localIso(2020, 0, 11, 10, 0),
      updatedAt: localIso(2020, 0, 11, 10, 0),
    });
    server.addText({
      id: DRAFT_TEXT_ID_2,
      title: null,
      rawText: "Без названия.",
      createdAt: localIso(2020, 0, 11, 10, 1),
      updatedAt: localIso(2020, 0, 11, 10, 1),
    });
    renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    expect(await within(panel).findByText("Поезд")).toBeInTheDocument();
    const openButton = within(cardOf(DRAFT_TEXT_ID_1)).getByRole("button", {
      name: "Открыть лист «Поезд»",
    });
    openButton.focus();
    fireEvent.click(cardOf(DRAFT_TEXT_ID_1));

    const dialog = await screen.findByRole("dialog", { name: "Поезд" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(
      within(dialog).getByTestId("overlay-body"),
    ).toHaveAttribute("data-overlay-id", `sheet:${DRAFT_TEXT_ID_1}`);
    expect(pushSpy).toHaveBeenCalled();
    expect(backSpy).not.toHaveBeenCalled();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Назад" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(openButton).toHaveFocus();
    expect(backSpy).toHaveBeenCalled();

    const plainOpen = within(cardOf(DRAFT_TEXT_ID_2)).getByRole("button", {
      name: `Открыть лист «${DESK_SHEET_FALLBACK_TITLE}»`,
    });
    fireEvent.click(plainOpen);
    expect(
      await screen.findByRole("dialog", { name: DESK_SHEET_FALLBACK_TITLE }),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("overlay-body"),
    ).toHaveAttribute("data-overlay-id", `sheet:${DRAFT_TEXT_ID_2}`);
  });

  it("карточка листа — drag-источник целиком: удержание с подъёмом, ghost и зоны, а «Повторить» не запускает drag", async () => {
    const server = new DraftsFakeServer();
    server.formatResponseStatus = "ready";
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Сбойный лист",
      rawText: "Сырой текст.",
      formatStatus: "failed",
      createdAt: localIso(2020, 0, 11, 10, 0),
      updatedAt: localIso(2020, 0, 11, 10, 0),
    });
    renderRibbon({ server, initialOpen: true });
    const panel = document.getElementById("sheets")!;
    expect(await within(panel).findByText("Сбойный лист")).toBeInTheDocument();
    const card = cardOf(DRAFT_TEXT_ID_1);
    const openButton = within(card).getByRole("button", {
      name: "Открыть лист «Сбойный лист»",
    });
    expect(openButton).toHaveAttribute("data-drag", "sheet");
    expect(openButton).toHaveAttribute("data-id", DRAFT_TEXT_ID_1);
    expect(openButton).toHaveClass("desk-sheets__open", "long-press-target");
    // У листа нет ручки порядка `⋮⋮`: drag идёт за карточку целиком.
    expect(card.querySelector("[data-drag-handle]")).toBeNull();
    expect(card.querySelector(".desk-book__grip")).toBeNull();
    expect(card.querySelector('[data-icon="drag_indicator"]')).toBeNull();
    expect(within(openButton).getByText("Сбойный лист")).toHaveClass(
      "desk-sheets__title",
    );
    expect(within(openButton).getByText("Сырой текст.")).toHaveClass(
      "desk-sheets__text",
    );

    try {
      vi.useFakeTimers();
      mockRect(openButton, { left: 10, top: 400, width: 240, height: 72 });
      await beginTouchHold(openButton, 30, 420, TOUCH_DRAG_HOLD_MS);
      expect(openButton).toHaveAttribute("data-lift", "true");
      expect(openButton).toHaveAttribute("aria-grabbed", "true");
      expect(dragLayer()).toBeNull();
      const move = touchDragMove(60, 420);
      expect(move.touchMoveAllowed).toBe(false);
      const layer = dragLayer();
      expect(layer).not.toBeNull();
      expect(
        layer?.querySelector('[data-drop="trash"]'),
      ).toHaveTextContent("удалить");
      expect(layer?.querySelector('[data-drop="send"]')).toHaveTextContent(
        "в чат",
      );
      const ghost = layer?.querySelector<HTMLElement>(".drag-ghost");
      expect(ghost).toHaveTextContent("Сбойный лист");
      expect(ghost).toHaveAttribute("data-lift", "true");
      touchRelease(60, 420);
      expect(dragLayer()).toBeNull();
      expect(openButton).not.toHaveAttribute("data-lift");
      expect(openButton).not.toHaveAttribute("aria-grabbed");

      // Кнопка «Повторить» — интерактивный элемент карточки: drag не
      // запускает и обрабатывает собственный клик.
      const retry = within(card).getByRole("button", { name: "Повторить" });
      mockRect(retry, { left: 20, top: 480, width: 90, height: 44 });
      fireEvent.pointerDown(retry, {
        button: 0,
        isPrimary: true,
        pointerId: 2,
        pointerType: "mouse",
        clientX: 30,
        clientY: 490,
      });
      fireEvent.pointerMove(window, {
        pointerId: 2,
        pointerType: "mouse",
        clientX: 70,
        clientY: 490,
      });
      expect(dragLayer()).toBeNull();
      expect(retry).not.toHaveAttribute("data-lift");
      fireEvent.pointerUp(window, {
        pointerId: 2,
        pointerType: "mouse",
        clientX: 70,
        clientY: 490,
      });
      await advanceTimers(0);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }

    fireEvent.click(
      within(card).getByRole("button", { name: "Повторить" }),
    );
    await waitFor(() => {
      expect(
        server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}/format`),
      ).toHaveLength(1);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("панель 268×до 372 px, sticky-заголовки, две строки и зоны ≥44 px без горизонтальной прокрутки", () => {
    const panel = cssRule(".desk-tray__panel");
    expect(panel).toMatch(/width:\s*268px/u);
    expect(panel).toMatch(/max-height:\s*372px/u);
    expect(panel).toMatch(/max-width:\s*100%/u);
    expect(panel).toMatch(/overflow-x:\s*hidden/u);
    expect(panel).toMatch(/overflow-y:\s*auto/u);

    const groupTitle = cssRule(".desk-sheets__group-title");
    expect(groupTitle).toMatch(/position:\s*sticky/u);
    expect(groupTitle).toMatch(/top:\s*0/u);
    expect(groupTitle).toMatch(/background-color:\s*var\(--surface\)/u);

    expect(cssRule(".desk-sheets__list")).toMatch(/min-width:\s*0/u);
    expect(cssRule(".desk-sheets__card")).toMatch(/min-width:\s*0/u);
    expect(cssRule(".desk-sheets__open")).toMatch(
      /min-height:\s*var\(--tap-min\)/u,
    );
    expect(cssRule(".desk-sheets__open")).toMatch(/width:\s*100%/u);
    expect(cssRule(".desk-sheets__open")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".desk-sheets__card")).toMatch(/position:\s*relative/u);
    expect(cssRule(".desk-sheets__rename")).toMatch(
      /position:\s*absolute/u,
    );
    expect(cssRule(".desk-rename-button")).toMatch(
      /min-width:\s*var\(--tap-min\)/u,
    );
    expect(cssRule(".desk-rename-button")).toMatch(
      /min-height:\s*var\(--tap-min\)/u,
    );
    expect(cssRule(".desk-sheets__title")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".desk-sheets__text")).toMatch(
      /-webkit-line-clamp:\s*2/u,
    );
    expect(cssRule(".desk-sheets__text")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    const retry = cssRule(".desk-sheets__retry");
    expect(retry).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(retry).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(cssRule(".desk-sheets__meta--error")).toMatch(
      /padding:\s*0 var\(--space-3\)/u,
    );
    expect(CSS).toContain(".desk-sheets__open:focus-visible");
    expect(CSS).toContain(".desk-sheets__retry:focus-visible");
  });

  it("длинные названия и текст переносятся, не обрезаются кодом и не логируют текст", async () => {
    const longTitle = `Очень длинное название листа ${"слово ".repeat(40)}`.trim();
    const longText = `Очень длинный текст листа ${"фраза ".repeat(120)}`.trim();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: longTitle,
      rawText: longText,
      createdAt: localIso(2020, 0, 11, 10, 0),
      updatedAt: localIso(2020, 0, 11, 10, 0),
    });
    const logSpies = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const { container } = renderRibbon({ server, initialOpen: true });

    const panel = document.getElementById("sheets")!;
    expect(await within(panel).findByText(longTitle)).toBeInTheDocument();
    expect(
      within(panel).getByText(longText.slice(0, 200).trim()),
    ).toHaveClass("desk-sheets__text");
    expect(cardOf(DRAFT_TEXT_ID_1)).toHaveClass("desk-sheets__card");
    expect(container.querySelector("[style]")).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(TEST_INIT_DATA);
    for (const spy of logSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML/u);
    expect(SOURCE).not.toMatch(/console\.(?:log|info|warn|error|debug)/u);
  });
});
