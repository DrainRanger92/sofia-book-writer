/**
 * Контракт оверлея листа «Стола» (T-022): состав и дословные тексты, сегменты
 * «Отформатировал»/«Как сказал», failed-плашка с повтором, удаление с
 * подтверждением и отменой, состояния загрузки/404/ошибки, длинный текст и
 * узкий экран, фокус/Escape/фон/возврат фокуса, отсутствие innerHTML.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useRef, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import {
  dictationTextQueryKey,
  dictationTextsListQueryKey,
} from "../api/dictation-texts";
import { createAppQueryClient } from "../api/query";
import { TelegramProvider } from "../telegram/context";
import {
  apiError,
  deferred,
  fakeTelegramWithBack,
  TEST_INIT_DATA,
} from "../test/fakes";
import {
  DRAFT_TEXT_ID_1,
  DraftsFakeServer,
  listItemFromDraftDetail,
} from "../test/drafts-fakes";
import { DeskOverlayStack, useDeskOverlays } from "./DeskOverlayStack";
import { SheetOverlay } from "./SheetOverlay";
import {
  DESK_SHEET_FALLBACK_TITLE,
  DESK_SHEET_RETRY_LABEL,
  sheetTitle,
} from "./SheetsRibbon";
import {
  SHEET_OVERLAY_BACK_ARIA,
  SHEET_OVERLAY_DELETE_ARIA,
  SHEET_OVERLAY_DELETE_FAILED_MESSAGE,
  SHEET_OVERLAY_EDIT_LABEL,
  SHEET_OVERLAY_FAILED_NOTE,
  SHEET_OVERLAY_FORMATTED,
  SHEET_OVERLAY_LOADING,
  SHEET_OVERLAY_NOT_FOUND,
  SHEET_OVERLAY_NOT_FOUND_MESSAGE,
  SHEET_OVERLAY_RAW,
  SHEET_OVERLAY_RETRY_FAILED_MESSAGE,
  SHEET_OVERLAY_SHARE_LABEL,
  SHEET_OVERLAY_TITLE_ATTACH,
  sheetDeleteConfirmMessage,
} from "./SheetOverlay";
import type { SheetTextVariant } from "./sheetFormat";

const SOURCE = readFileSync(join(import.meta.dirname, "SheetOverlay.tsx"), "utf8");
const CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`.replace(/\\ /gu, " "), "u").exec(
    CSS,
  );
  if (!match?.[1]) {
    throw new Error(`Нет правила ${selector}`);
  }
  return match[1];
}

function localIso(
  year: number,
  monthIndex: number,
  day: number,
  hours: number,
  minutes: number,
): string {
  return new Date(year, monthIndex, day, hours, minutes, 0, 0).toISOString();
}

const CREATED_AT = localIso(2025, 2, 12, 14, 5);
const SUBTITLE = "12 марта · 14:05";

interface SheetHarnessProps {
  readonly server: DraftsFakeServer;
  readonly textId: string;
  readonly openTitle?: string;
  readonly fetchImpl?: typeof fetch;
  readonly queryClient?: ReturnType<typeof createAppQueryClient>;
  readonly onAttach?: (textId: string) => void;
  readonly onShare?: (textId: string) => void;
  readonly onDeleted?: (textId: string) => void;
  readonly initialVariant?: SheetTextVariant;
}

function StackStatus(): ReactNode {
  const overlays = useDeskOverlays();
  return (
    <output data-testid="stack-state">
      {overlays.stack.map((entry) => entry.id).join(",")}
    </output>
  );
}

function SheetTriggers({
  textId,
  title,
}: {
  readonly textId: string;
  readonly title: string;
}): ReactNode {
  const overlays = useDeskOverlays();
  return (
    <main>
      <button
        type="button"
        onClick={(event) => {
          overlays.open(`sheet:${textId}`, {
            title,
            closeKind: "back",
            returnFocus: event.currentTarget,
          });
        }}
      >
        Открыть лист
      </button>
      <StackStatus />
    </main>
  );
}

function SheetHarness({
  server,
  textId,
  openTitle = "Поезд",
  fetchImpl,
  queryClient,
  onAttach,
  onShare,
  onDeleted,
  initialVariant,
}: SheetHarnessProps): ReactNode {
  const [qc] = useState(() => queryClient ?? createAppQueryClient());
  const [client] = useState(
    () =>
      new ApiClient({
        getInitData: () => TEST_INIT_DATA,
        fetchImpl: fetchImpl ?? (server.fetch as typeof fetch),
      }),
  );
  const [telegram] = useState(() => fakeTelegramWithBack(TEST_INIT_DATA));
  const variantsRef = useRef<Record<string, SheetTextVariant>>(
    initialVariant ? { [textId]: initialVariant } : {},
  );
  return (
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={qc}>
          <DeskOverlayStack
            renderOverlay={(entry) => {
              if (entry.id.startsWith("sheet:")) {
                const id = entry.id.slice("sheet:".length);
                return (
                  <SheetOverlay
                    textId={id}
                    fallbackTitle={entry.title}
                    selectedVariant={variantsRef.current[id]}
                    onVariantChange={(variant) => {
                      variantsRef.current[id] = variant;
                    }}
                    onAttach={onAttach}
                    onShare={onShare}
                    onDeleted={onDeleted}
                  />
                );
              }
              if (entry.id.startsWith("manual-sheet:")) {
                return <div data-testid="manual-marker" />;
              }
              return null;
            }}
          >
            <SheetTriggers textId={textId} title={openTitle} />
          </DeskOverlayStack>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>
  );
}

function renderSheet(options: Partial<SheetHarnessProps> = {}) {
  const server = options.server ?? new DraftsFakeServer();
  if (server.items.length === 0 && !server.details.has(DRAFT_TEXT_ID_1)) {
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Сырой текст листа.",
      formattedText: "Отформатированный текст листа.",
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
  }
  const result = render(
    <SheetHarness
      {...options}
      server={server}
      textId={options.textId ?? DRAFT_TEXT_ID_1}
      openTitle={options.openTitle ?? "Поезд"}
    />,
  );
  return { ...result, server };
}

async function openSheet(title = "Поезд"): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: "Открыть лист" }));
  return screen.findByRole("dialog", { name: title });
}

beforeEach(() => {
  window.history.replaceState(null, "", "/desk");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/desk");
});

describe("SheetOverlay: состав, сегменты и дословные тексты", () => {
  it("показывает шапку «‹»/название/удаление, подзаголовок, сегмент, текст и действия", async () => {
    const { server } = renderSheet();
    fireEvent.click(screen.getByRole("button", { name: "Открыть лист" }));
    const dialog = await screen.findByRole("dialog", { name: "Поезд" });

    const header = dialog.querySelector<HTMLElement>(".desk-overlay__header")!;
    expect(
      within(header).getByRole("button", { name: SHEET_OVERLAY_BACK_ARIA }),
    ).toBeInTheDocument();
    expect(within(header).getByRole("heading", { name: "Поезд" })).toBeInTheDocument();
    expect(
      within(header).getByRole("button", { name: SHEET_OVERLAY_DELETE_ARIA }),
    ).toBeInTheDocument();

    expect(await within(dialog).findByText(SUBTITLE)).toHaveClass(
      "sheet-overlay__sub",
    );
    const formattedTab = within(dialog).getByRole("tab", {
      name: SHEET_OVERLAY_FORMATTED,
    });
    const rawTab = within(dialog).getByRole("tab", { name: SHEET_OVERLAY_RAW });
    expect(formattedTab).toHaveAttribute("aria-selected", "true");
    expect(rawTab).toHaveAttribute("aria-selected", "false");
    expect(
      await within(dialog).findByText("Отформатированный текст листа."),
    ).toHaveClass("sheet-overlay__text");

    fireEvent.click(rawTab);
    expect(
      await within(dialog).findByText("Сырой текст листа."),
    ).toHaveClass("sheet-overlay__text");
    expect(
      within(dialog).getByRole("tab", { name: SHEET_OVERLAY_RAW }),
    ).toHaveAttribute("aria-selected", "true");

    fireEvent.click(
      within(dialog).getByRole("tab", { name: SHEET_OVERLAY_FORMATTED }),
    );
    expect(
      await within(dialog).findByText("Отформатированный текст листа."),
    ).toBeInTheDocument();

    fireEvent.click(
      within(dialog).getByRole("button", { name: SHEET_OVERLAY_TITLE_ATTACH }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: SHEET_OVERLAY_EDIT_LABEL }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("stack-state")).toHaveTextContent(
        `sheet:${DRAFT_TEXT_ID_1},manual-sheet:${DRAFT_TEXT_ID_1}`,
      );
    });
    expect(
      await screen.findByRole("dialog", { name: "Правка листа" }),
    ).toBeInTheDocument();

    expect(server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}`, "GET").length).toBe(1);
  });

  it("показывает фолбэк «Без названия» и вызывает действия прикрепления/отправки", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: null,
      rawText: "Текст без названия.",
      formattedText: null,
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    const onAttach = vi.fn();
    const onShare = vi.fn();
    renderSheet({
      server,
      openTitle: DESK_SHEET_FALLBACK_TITLE,
      onAttach,
      onShare,
    });
    fireEvent.click(screen.getByRole("button", { name: "Открыть лист" }));
    const dialog = await screen.findByRole("dialog", {
      name: DESK_SHEET_FALLBACK_TITLE,
    });
    expect(
      await within(dialog).findByText("Текст без названия."),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("tab", { name: SHEET_OVERLAY_FORMATTED }),
    ).toBeDisabled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: SHEET_OVERLAY_TITLE_ATTACH }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: SHEET_OVERLAY_SHARE_LABEL }),
    );
    expect(onAttach).toHaveBeenCalledWith(DRAFT_TEXT_ID_1);
    expect(onShare).toHaveBeenCalledWith(DRAFT_TEXT_ID_1);
    expect(
      within(dialog).getByRole("button", { name: SHEET_OVERLAY_TITLE_ATTACH }),
    ).toHaveClass("desk-button", "desk-button--sheet");
    expect(
      within(dialog).getByRole("button", { name: SHEET_OVERLAY_EDIT_LABEL }),
    ).toHaveClass("desk-button", "desk-button--ghost");
    expect(
      within(dialog).getByRole("button", { name: SHEET_OVERLAY_SHARE_LABEL }),
    ).toHaveClass("desk-button", "desk-button--ghost");
    expect(within(dialog).queryByText("ИИ-правка")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Сохранить" })).toBeNull();
    // В шапке открытого листа карандаша переименования нет.
    expect(
      within(dialog).queryByRole("button", { name: /Переименовать/u }),
    ).toBeNull();
    expect(dialog.querySelector('[data-icon="edit"]')).toBeNull();
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(sheetTitle({ title: null })).toBe(DESK_SHEET_FALLBACK_TITLE);
  });

  it("задаёт PT Serif 17,5 px, pre-wrap и прокрутку текста листа в CSS", () => {
    const text = cssRule(".sheet-overlay__text");
    expect(text).toMatch(/font-family:\s*var\(--font-prose\)/u);
    expect(text).toMatch(/font-size:\s*var\(--font-size-prose\)/u);
    expect(text).toMatch(/white-space:\s*pre-wrap/u);
    expect(text).toMatch(/overflow-y:\s*auto/u);
    expect(text).toMatch(/min-height:\s*0/u);
    expect(text).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(text).not.toMatch(/-webkit-line-clamp|overflow:\s*hidden/u);
    expect(cssRule(".sheet-overlay")).toMatch(/min-width:\s*0/u);
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML/u);
  });
});

describe("SheetOverlay: failed-плашка и повтор форматирования", () => {
  it("при failed скрывает сегмент, показывает плашку и сырой текст, повторяет без потери текста", async () => {
    const server = new DraftsFakeServer();
    server.formatResponseStatus = "ready";
    server.formattedText = "Готовый после повтора текст.";
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Сломанный лист",
      rawText: "Сырой распознанный текст.",
      formattedText: null,
      formatStatus: "failed",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    const gate = deferred<void>();
    server.formatGate = gate;
    renderSheet({ server, openTitle: "Сломанный лист" });
    fireEvent.click(screen.getByRole("button", { name: "Открыть лист" }));
    const dialog = await screen.findByRole("dialog", { name: "Сломанный лист" });

    expect(
      await within(dialog).findByText(SHEET_OVERLAY_FAILED_NOTE),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("tab")).toBeNull();
    expect(within(dialog).queryByText(SHEET_OVERLAY_FORMATTED)).toBeNull();
    expect(within(dialog).getByText("Сырой распознанный текст.")).toBeInTheDocument();
    const retry = within(dialog).getByRole("button", {
      name: DESK_SHEET_RETRY_LABEL,
    });
    fireEvent.click(retry);
    await waitFor(() => {
      expect(retry).toBeDisabled();
    });
    expect(retry).toHaveAttribute("aria-busy", "true");
    expect(
      within(dialog).getByText("Сырой распознанный текст."),
    ).toBeInTheDocument();
    fireEvent.click(retry);
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}/format`),
    ).toHaveLength(1);

    await act(async () => {
      gate.resolve();
    });
    await waitFor(() => {
      expect(within(dialog).queryAllByRole("tab")).toHaveLength(2);
    });
    expect(
      await within(dialog).findByText("Готовый после повтора текст."),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByText(SHEET_OVERLAY_FAILED_NOTE),
    ).toBeNull();
    const call = server.callsTo(
      `/api/dictation/texts/${DRAFT_TEXT_ID_1}/format`,
    )[0]!;
    expect(call.method).toBe("POST");
    expect(call.headers.get("Idempotency-Key")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
    );
    expect(server.details.get(DRAFT_TEXT_ID_1)?.rawText).toBe(
      "Сырой распознанный текст.",
    );
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}`, "DELETE"),
    ).toHaveLength(0);
  });

  it("показывает русскую ошибку повтора и оставляет сырой текст", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Сломанный лист",
      rawText: "Сырой текст.",
      formatStatus: "failed",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    server.formatError = apiError(
      503,
      "tma_unavailable",
      "Сервис временно недоступен.",
    );
    renderSheet({ server, openTitle: "Сломанный лист" });
    const dialog = await openSheet("Сломанный лист");
    const retry = await within(dialog).findByRole("button", {
      name: DESK_SHEET_RETRY_LABEL,
    });
    fireEvent.click(retry);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    expect(
      within(dialog).getByRole("button", { name: DESK_SHEET_RETRY_LABEL }),
    ).toBeEnabled();
    expect(within(dialog).getByText("Сырой текст.")).toBeInTheDocument();
    expect(SHEET_OVERLAY_RETRY_FAILED_MESSAGE).toBe(
      "Не удалось повторить. Попробуйте ещё раз.",
    );
  });
});

describe("SheetOverlay: удаление с подтверждением", () => {
  it("открывает подтверждение, отменяет и удаляет с обновлением кэшей и закрытием", async () => {
    const server = new DraftsFakeServer();
    const detail = server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Текст поезда.",
      formattedText: "Готовый текст поезда.",
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(dictationTextsListQueryKey(""), {
      items: [listItemFromDraftDetail(detail)],
    });
    queryClient.setQueryData(["search", "поезд"], {
      query: "поезд",
      groups: { sheets: [], chapters: [], books: [] },
    });
    const onDeleted = vi.fn();
    renderSheet({ server, queryClient, onDeleted });
    const dialog = await openSheet("Поезд");
    expect(
      await within(dialog).findByText("Готовый текст поезда."),
    ).toBeInTheDocument();

    fireEvent.click(
      within(dialog).getByRole("button", { name: SHEET_OVERLAY_DELETE_ARIA }),
    );
    const confirm = await screen.findByRole("group", {
      name: sheetDeleteConfirmMessage("Поезд"),
    });
    expect(confirm).toHaveClass("confirm-bar", "confirm-bar--danger");
    expect(within(confirm).getByRole("button", { name: "Отмена" })).toBeInTheDocument();
    expect(within(confirm).getByRole("button", { name: "Удалить" })).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("group", { name: sheetDeleteConfirmMessage("Поезд") })).toBeNull();
    expect(server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}`, "DELETE")).toHaveLength(0);

    const gate = deferred<void>();
    server.deleteGate = gate;
    fireEvent.click(
      within(dialog).getByRole("button", { name: SHEET_OVERLAY_DELETE_ARIA }),
    );
    const secondConfirm = await screen.findByRole("group", {
      name: sheetDeleteConfirmMessage("Поезд"),
    });
    fireEvent.click(
      within(secondConfirm).getByRole("button", { name: "Удалить" }),
    );
    await waitFor(() => {
      expect(
        within(secondConfirm).getByRole("button", { name: "Удалить" }),
      ).toBeDisabled();
    });
    expect(
      within(secondConfirm).getByRole("button", { name: "Отмена" }),
    ).toBeDisabled();
    await act(async () => {
      gate.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(onDeleted).toHaveBeenCalledWith(DRAFT_TEXT_ID_1);
    const deleteCalls = server.callsTo(
      `/api/dictation/texts/${DRAFT_TEXT_ID_1}`,
      "DELETE",
    );
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0]?.headers.get("Idempotency-Key")).toBeNull();
    expect(server.details.has(DRAFT_TEXT_ID_1)).toBe(false);
    expect(
      queryClient.getQueryData<{ items: unknown[] }>(dictationTextsListQueryKey("")),
    ).toEqual({ items: [] });
    expect(
      queryClient.getQueryState(dictationTextsListQueryKey(""))?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(["search", "поезд"])?.isInvalidated,
    ).toBe(true);
    expect(queryClient.getQueryData(dictationTextQueryKey(DRAFT_TEXT_ID_1))).toBeUndefined();
  });

  it("при ошибке удаления оставляет оверлей и подтверждение, при 404 показывает «Не найдено.»", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Текст поезда.",
      formatStatus: "failed",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    server.deleteErrors.set(
      DRAFT_TEXT_ID_1,
      apiError(503, "tma_unavailable", "Сервис временно недоступен."),
    );
    renderSheet({ server });
    let dialog = await openSheet("Поезд");
    fireEvent.click(
      within(dialog).getByRole("button", { name: SHEET_OVERLAY_DELETE_ARIA }),
    );
    fireEvent.click(
      within(
        await screen.findByRole("group", {
          name: sheetDeleteConfirmMessage("Поезд"),
        }),
      ).getByRole("button", { name: "Удалить" }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    expect(
      screen.getByRole("group", { name: sheetDeleteConfirmMessage("Поезд") }),
    ).toBeInTheDocument();
    expect(SHEET_OVERLAY_DELETE_FAILED_MESSAGE).toBe(
      "Не удалось удалить лист. Попробуйте ещё раз.",
    );

    server.deleteErrors.set(
      DRAFT_TEXT_ID_1,
      apiError(404, "not_found", "Не найдено."),
    );
    const retryConfirm = screen.getByRole("group", {
      name: sheetDeleteConfirmMessage("Поезд"),
    });
    fireEvent.click(within(retryConfirm).getByRole("button", { name: "Удалить" }));
    expect(
      await within(dialog).findByText(SHEET_OVERLAY_NOT_FOUND),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(SHEET_OVERLAY_NOT_FOUND_MESSAGE),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: sheetDeleteConfirmMessage("Поезд") }),
    ).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Повторить" })).toBeNull();
    dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
  });
});

describe("SheetOverlay: состояния загрузки/404/ошибки и фокус", () => {
  it("показывает Loading во время загрузки деталей", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Текст поезда.",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    const gate = deferred<void>();
    const fetchImpl: typeof fetch = async (input, init) => {
      await gate.promise;
      return server.fetch(input, init);
    };
    renderSheet({ server, fetchImpl });
    fireEvent.click(screen.getByRole("button", { name: "Открыть лист" }));
    const dialog = await screen.findByRole("dialog", { name: "Поезд" });
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      SHEET_OVERLAY_LOADING,
    );
    await act(async () => {
      gate.resolve();
    });
    expect(await within(dialog).findByText("Текст поезда.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("status")).toBeNull();
  });

  it("показывает ErrorState с повтором и «Не найдено.» без повтора", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Текст поезда.",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    server.detailErrors.set(
      DRAFT_TEXT_ID_1,
      apiError(503, "tma_unavailable", "Сервис временно недоступен."),
    );
    const queryClient = createAppQueryClient();
    renderSheet({ server, queryClient });
    fireEvent.click(screen.getByRole("button", { name: "Открыть лист" }));
    let dialog = await screen.findByRole("dialog", { name: "Поезд" });
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    server.detailErrors.delete(DRAFT_TEXT_ID_1);
    fireEvent.click(within(alert).getByRole("button", { name: "Повторить" }));
    expect(await within(dialog).findByText("Текст поезда.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: SHEET_OVERLAY_BACK_ARIA }));
    expect(screen.queryByRole("dialog")).toBeNull();
    queryClient.removeQueries({
      queryKey: dictationTextQueryKey(DRAFT_TEXT_ID_1),
    });

    server.detailErrors.set(
      DRAFT_TEXT_ID_1,
      apiError(404, "not_found", "Не найдено."),
    );
    fireEvent.click(screen.getByRole("button", { name: "Открыть лист" }));
    dialog = await screen.findByRole("dialog", { name: "Поезд" });
    expect(await within(dialog).findByText(SHEET_OVERLAY_NOT_FOUND)).toBeInTheDocument();
    expect(
      within(dialog).getByText(SHEET_OVERLAY_NOT_FOUND_MESSAGE),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Повторить" })).toBeNull();
  });

  it("закрывается Escape/фоном и возвращает фокус на триггер", async () => {
    const backSpy = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined);
    renderSheet();
    const trigger = screen.getByRole("button", { name: "Открыть лист" });
    trigger.focus();
    fireEvent.click(trigger);
    let dialog = await screen.findByRole("dialog", { name: "Поезд" });
    await within(dialog).findByText("Отформатированный текст листа.");
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    dialog = await screen.findByRole("dialog", { name: "Поезд" });
    const backdrop = dialog.parentElement!.querySelector(".desk-overlay__backdrop")!;
    fireEvent.click(backdrop);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
    expect(backSpy).toHaveBeenCalled();
  });

  it("показывает длинный текст целиком и не создаёт горизонтальных стилей", async () => {
    const longText = `Очень длинный текст листа ${"слово ".repeat(400)}`.trim();
    const longTitle = `Длинное название ${"лист ".repeat(40)}`.trim();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: longTitle,
      rawText: longText,
      formattedText: null,
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    const { container } = renderSheet({ server, openTitle: longTitle });
    const dialog = await openSheet(longTitle);
    expect(await within(dialog).findByText(longText)).toHaveClass(
      "sheet-overlay__text",
    );
    expect(dialog.querySelector(".sheet-overlay__text")).not.toHaveAttribute(
      "style",
    );
    expect(container.querySelector("[style]")).toBeNull();
    expect(JSON.stringify(server.calls)).not.toContain(longText);
  });
});
