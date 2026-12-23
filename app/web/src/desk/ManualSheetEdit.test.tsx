/**
 * Контракт ручной правки листа «Стола» (T-022): состав и дословные тексты,
 * пустой запрет, несохранённый выход и панель подтверждения, успех/тост и
 * возврат на лист, PATCH с variant/expectedText/expectedUpdatedAt и
 * Idempotency-Key, 409 sheet_changed с повтором по актуальной версии и
 * копированием, сеть/ошибка и сохранение ввода, Ctrl/Cmd+Z, длинный текст и
 * узкий экран, отсутствие innerHTML и вызовов ИИ.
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
import { ToastHost, type ToastMessage } from "../components/ToastHost";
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
import { MANUAL_SHEET_EMPTY_MESSAGE, ManualSheetEdit } from "./ManualSheetEdit";
import {
  MANUAL_SHEET_CONFIRM_EXIT_DISCARD,
  MANUAL_SHEET_CONFIRM_EXIT_MESSAGE,
  MANUAL_SHEET_CONFIRM_EXIT_SAVE,
  MANUAL_SHEET_CONFLICT_HINT,
  MANUAL_SHEET_CONFLICT_MESSAGE,
  MANUAL_SHEET_COPY_DONE_MESSAGE,
  MANUAL_SHEET_COPY_FAILED_MESSAGE,
  MANUAL_SHEET_COPY_LABEL,
  MANUAL_SHEET_LOAD_LOADING,
  MANUAL_SHEET_NOT_FOUND,
  MANUAL_SHEET_NOT_FOUND_MESSAGE,
  MANUAL_SHEET_PLACEHOLDER,
  MANUAL_SHEET_RETRY_LABEL,
  MANUAL_SHEET_SAVED_TOAST,
  MANUAL_SHEET_TITLE,
  type SheetClipboard,
} from "./ManualSheetEdit";
import { SheetOverlay, SHEET_OVERLAY_EDIT_LABEL } from "./SheetOverlay";
import type { SheetTextVariant } from "./sheetFormat";

const SOURCE = readFileSync(
  join(import.meta.dirname, "ManualSheetEdit.tsx"),
  "utf8",
);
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
const UPDATED_AT = CREATED_AT;
const SUBTITLE = "Поезд · 12 марта · 14:05";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface ManualHarnessProps {
  readonly server: DraftsFakeServer;
  readonly textId: string;
  readonly openTitle?: string;
  readonly queryClient?: ReturnType<typeof createAppQueryClient>;
  readonly clipboard?: SheetClipboard | null;
  readonly fetchImpl?: typeof fetch;
}

function ManualTriggers({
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
      <button
        type="button"
        onClick={(event) => {
          overlays.open(`manual-sheet:${textId}`, {
            title: MANUAL_SHEET_TITLE,
            closeKind: "back",
            returnFocus: event.currentTarget,
          });
        }}
      >
        Открыть правку
      </button>
      <output data-testid="stack-state">
        {overlays.stack.map((entry) => entry.id).join(",")}
      </output>
    </main>
  );
}

function ManualHarness({
  server,
  textId,
  openTitle = "Поезд",
  queryClient,
  clipboard,
  fetchImpl,
}: ManualHarnessProps): ReactNode {
  const [qc] = useState(() => queryClient ?? createAppQueryClient());
  const [client] = useState(
    () =>
      new ApiClient({
        getInitData: () => TEST_INIT_DATA,
        fetchImpl: fetchImpl ?? (server.fetch as typeof fetch),
      }),
  );
  const [telegram] = useState(() => fakeTelegramWithBack(TEST_INIT_DATA));
  const variantsRef = useRef<Record<string, SheetTextVariant>>({});
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastSeqRef = useRef(0);
  const showToast = (text: string): void => {
    toastSeqRef.current += 1;
    setToast({ id: `manual-toast-${String(toastSeqRef.current)}`, text });
  };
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
                  />
                );
              }
              if (entry.id.startsWith("manual-sheet:")) {
                const id = entry.id.slice("manual-sheet:".length);
                return (
                  <ManualSheetEdit
                    textId={id}
                    overlayId={entry.id}
                    variant={variantsRef.current[id]}
                    onToast={showToast}
                    clipboard={clipboard}
                  />
                );
              }
              return null;
            }}
          >
            <ManualTriggers textId={textId} title={openTitle} />
          </DeskOverlayStack>
          <ToastHost
            toast={toast}
            onDismiss={(id) => {
              setToast((current) => (current?.id === id ? null : current));
            }}
          />
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>
  );
}

function renderManual(options: Partial<ManualHarnessProps> = {}) {
  const server = options.server ?? new DraftsFakeServer();
  if (server.items.length === 0 && !server.details.has(DRAFT_TEXT_ID_1)) {
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Сырой текст листа.",
      formattedText: "Готовый текст листа.",
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: UPDATED_AT,
    });
  }
  const result = render(
    <ManualHarness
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

async function openManualFromSheet(
  sheetTitle = "Поезд",
): Promise<{ sheet: HTMLElement; manual: HTMLElement }> {
  const sheet = await openSheet(sheetTitle);
  const edit = await within(sheet).findByRole("button", {
    name: SHEET_OVERLAY_EDIT_LABEL,
  });
  fireEvent.click(edit);
  const manual = await screen.findByRole("dialog", {
    name: MANUAL_SHEET_TITLE,
  });
  await within(manual).findByPlaceholderText(MANUAL_SHEET_PLACEHOLDER);
  return { sheet, manual };
}

function textareaOf(dialog: HTMLElement): HTMLTextAreaElement {
  return within(dialog).getByPlaceholderText(
    MANUAL_SHEET_PLACEHOLDER,
  ) as HTMLTextAreaElement;
}

beforeEach(() => {
  window.history.replaceState(null, "", "/desk");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/desk");
});

describe("ManualSheetEdit: состав, тексты и открытие из листа", () => {
  it("открывает «Правка листа» с подзаголовком, placeholder и кнопками «Отмена»/«Сохранить»", async () => {
    renderManual();
    const { manual } = await openManualFromSheet();
    expect(screen.getByTestId("stack-state")).toHaveTextContent(
      `sheet:${DRAFT_TEXT_ID_1},manual-sheet:${DRAFT_TEXT_ID_1}`,
    );
    expect(within(manual).getByText(SUBTITLE)).toHaveClass("manual-sheet__sub");
    const input = textareaOf(manual);
    expect(input).toHaveValue("Готовый текст листа.");
    expect(input).toHaveClass("desk-field__control", "manual-sheet__input");
    expect(
      within(manual).getByRole("button", { name: "Отмена" }),
    ).toBeInTheDocument();
    expect(
      within(manual).getByRole("button", { name: "Сохранить" }),
    ).toBeInTheDocument();
    expect(within(manual).getByRole("button", { name: "Назад" })).toBeInTheDocument();
    expect(within(manual).queryByRole("button", { name: "Удалить" })).toBeNull();
    expect(within(manual).queryByText("ИИ-правка")).toBeNull();
    expect(within(manual).queryByText("Применить")).toBeNull();
    expect(within(manual).queryByText("Сгенерировать")).toBeNull();
    expect(input).not.toHaveAttribute("style");
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML/u);
  });

  it("подставляет «Лист» в подзаголовок, если у листа нет названия", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: null,
      rawText: "Текст без названия.",
      formattedText: "Готовый без названия.",
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: UPDATED_AT,
    });
    renderManual({ server, openTitle: "Без названия" });
    const { manual } = await openManualFromSheet("Без названия");
    expect(
      within(manual).getByText("Лист · 12 марта · 14:05"),
    ).toBeInTheDocument();
  });

  it("не вызывает ИИ и запрашивает только детали листа и PATCH текста", async () => {
    const { server } = renderManual();
    const { manual } = await openManualFromSheet();
    fireEvent.change(textareaOf(manual), {
      target: { value: "Новый готовый текст." },
    });
    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeNull();
    });
    const urls = server.calls.map((call) => call.path);
    expect(urls.some((url) => url.includes("/api/edits"))).toBe(false);
    expect(urls.some((url) => url.includes("/api/dictation/audio"))).toBe(false);
    expect(urls.some((url) => url.includes("/format"))).toBe(false);
    expect(
      server.calls.filter((call) => call.path === `/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`),
    ).toHaveLength(1);
  });
});

describe("ManualSheetEdit: пустой текст и несохранённый выход", () => {
  it("не сохраняет пустой/пробельный текст и показывает «Лист не может быть пустым»", async () => {
    const { server } = renderManual();
    const { manual } = await openManualFromSheet();
    const input = textareaOf(manual);
    fireEvent.change(input, { target: { value: "   \n  " } });
    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));
    const alert = await within(manual).findByRole("alert");
    expect(alert).toHaveTextContent(MANUAL_SHEET_EMPTY_MESSAGE);
    expect(input).toHaveValue("   \n  ");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", alert.id);
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`, "PATCH"),
    ).toHaveLength(0);
    expect(screen.getByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "Непустой текст." } });
    expect(within(manual).queryByRole("alert")).toBeNull();
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  it("выходит без изменений сразу, без панели подтверждения", async () => {
    const { server } = renderManual();
    const { manual } = await openManualFromSheet();
    fireEvent.click(within(manual).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Поезд" })).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: MANUAL_SHEET_CONFIRM_EXIT_MESSAGE }),
    ).toBeNull();
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`, "PATCH"),
    ).toHaveLength(0);
  });

  it("при изменённом тексте «Отмена», «‹» и Escape дают панель «Сохранить изменения?»", async () => {
    const { server } = renderManual();
    let { manual } = await openManualFromSheet();
    fireEvent.change(textareaOf(manual), {
      target: { value: "Изменённый текст." },
    });
    fireEvent.click(within(manual).getByRole("button", { name: "Отмена" }));
    const confirm = await screen.findByRole("group", {
      name: MANUAL_SHEET_CONFIRM_EXIT_MESSAGE,
    });
    expect(
      within(confirm).getByRole("button", { name: MANUAL_SHEET_CONFIRM_EXIT_SAVE }),
    ).toBeInTheDocument();
    expect(
      within(confirm).getByRole("button", { name: MANUAL_SHEET_CONFIRM_EXIT_DISCARD }),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeInTheDocument();
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`, "PATCH"),
    ).toHaveLength(0);
    fireEvent.click(
      within(confirm).getByRole("button", {
        name: MANUAL_SHEET_CONFIRM_EXIT_DISCARD,
      }),
    );
    expect(screen.queryByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Поезд" })).toBeInTheDocument();
    expect(server.details.get(DRAFT_TEXT_ID_1)?.formattedText).toBe(
      "Готовый текст листа.",
    );

    // Escape при новом изменении тоже открывает панель, а не теряет текст.
    fireEvent.click(
      await within(screen.getByRole("dialog", { name: "Поезд" })).findByRole(
        "button",
        { name: SHEET_OVERLAY_EDIT_LABEL },
      ),
    );
    manual = await screen.findByRole("dialog", { name: MANUAL_SHEET_TITLE });
    await within(manual).findByPlaceholderText(MANUAL_SHEET_PLACEHOLDER);
    fireEvent.change(textareaOf(manual), {
      target: { value: "Ещё изменение." },
    });
    fireEvent.keyDown(document, { key: "Escape" });
    const escapeConfirm = await screen.findByRole("group", {
      name: MANUAL_SHEET_CONFIRM_EXIT_MESSAGE,
    });
    expect(screen.getByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeInTheDocument();
    expect(textareaOf(manual)).toHaveValue("Ещё изменение.");
    // «Сохранить» на панели сохраняет и возвращает на лист.
    fireEvent.click(
      within(escapeConfirm).getByRole("button", {
        name: MANUAL_SHEET_CONFIRM_EXIT_SAVE,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeNull();
    });
    expect(screen.getByRole("dialog", { name: "Поезд" })).toBeInTheDocument();
    expect(server.details.get(DRAFT_TEXT_ID_1)?.formattedText).toBe(
      "Ещё изменение.",
    );
  });

  it("«‹» в шапке при изменённом тексте показывает панель и не закрывает слой", async () => {
    const { server } = renderManual();
    const { manual } = await openManualFromSheet();
    fireEvent.change(textareaOf(manual), {
      target: { value: "Черновик правки." },
    });
    fireEvent.click(within(manual).getByRole("button", { name: "Назад" }));
    expect(
      await screen.findByRole("group", {
        name: MANUAL_SHEET_CONFIRM_EXIT_MESSAGE,
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeInTheDocument();
    expect(textareaOf(manual)).toHaveValue("Черновик правки.");
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`, "PATCH"),
    ).toHaveLength(0);
  });
});

describe("ManualSheetEdit: сохранение, PATCH и кэши", () => {
  it("сохраняет formatted с expectedText/expectedUpdatedAt, блокирует кнопки, тост и возврат на лист", async () => {
    const server = new DraftsFakeServer();
    const detail = server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Сырой текст листа.",
      formattedText: "Готовый текст листа.",
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: UPDATED_AT,
    });
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(dictationTextsListQueryKey(""), {
      items: [listItemFromDraftDetail(detail)],
    });
    queryClient.setQueryData(["search", "поезд"], {
      query: "поезд",
      groups: { sheets: [], chapters: [], books: [] },
    });
    const gate = deferred<void>();
    server.editGate = gate;
    renderManual({ server, queryClient });
    const { manual } = await openManualFromSheet();
    const input = textareaOf(manual);
    fireEvent.change(input, {
      target: { value: "Исправленный форматированный текст." },
    });
    const save = within(manual).getByRole("button", { name: "Сохранить" });
    const cancel = within(manual).getByRole("button", { name: "Отмена" });
    fireEvent.click(save);
    await waitFor(() => {
      expect(save).toBeDisabled();
    });
    expect(cancel).toBeDisabled();
    expect(save).toHaveAttribute("aria-busy", "true");
    expect(input).toHaveAttribute("readonly");
    fireEvent.click(save);
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`, "PATCH"),
    ).toHaveLength(1);
    // Escape во время запроса не закрывает слой и не открывает подтверждение.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: MANUAL_SHEET_CONFIRM_EXIT_MESSAGE }),
    ).toBeNull();

    await act(async () => {
      gate.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeNull();
    });
    const sheet = await screen.findByRole("dialog", { name: "Поезд" });
    expect(
      await within(sheet).findByText("Исправленный форматированный текст."),
    ).toBeInTheDocument();
    expect(await screen.findByText(MANUAL_SHEET_SAVED_TOAST)).toBeInTheDocument();
    expect(screen.getByText(MANUAL_SHEET_SAVED_TOAST).closest(".desk-toast")).toHaveAttribute(
      "role",
      "status",
    );
    expect(screen.getByTestId("stack-state")).toHaveTextContent(
      `sheet:${DRAFT_TEXT_ID_1}`,
    );

    const call = server.callsTo(
      `/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`,
      "PATCH",
    )[0]!;
    expect(call.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(JSON.parse(call.body ?? "{}")).toEqual({
      variant: "formatted",
      text: "Исправленный форматированный текст.",
      expectedText: "Готовый текст листа.",
      expectedUpdatedAt: UPDATED_AT,
    });
    expect(server.details.get(DRAFT_TEXT_ID_1)?.rawText).toBe(
      "Сырой текст листа.",
    );
    expect(server.details.get(DRAFT_TEXT_ID_1)?.formattedText).toBe(
      "Исправленный форматированный текст.",
    );
    expect(
      queryClient.getQueryState(dictationTextsListQueryKey(""))?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(["search", "поезд"])?.isInvalidated,
    ).toBe(true);
    expect(
      server.calls.some((entry) => entry.path.includes("/api/edits")),
    ).toBe(false);
  });

  it("сохраняет raw для выбранного «Как сказал» и не затирает formatted", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Сырой текст листа.",
      formattedText: "Готовый текст листа.",
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: UPDATED_AT,
    });
    renderManual({ server });
    const sheet = await openSheet();
    fireEvent.click(
      await within(sheet).findByRole("tab", { name: "Как сказал" }),
    );
    fireEvent.click(
      await within(sheet).findByRole("button", { name: SHEET_OVERLAY_EDIT_LABEL }),
    );
    const manual = await screen.findByRole("dialog", {
      name: MANUAL_SHEET_TITLE,
    });
    const input = textareaOf(manual);
    expect(input).toHaveValue("Сырой текст листа.");
    fireEvent.change(input, { target: { value: "Новый сырой текст." } });
    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeNull();
    });
    const call = server.callsTo(
      `/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`,
      "PATCH",
    )[0]!;
    expect(JSON.parse(call.body ?? "{}")).toEqual({
      variant: "raw",
      text: "Новый сырой текст.",
      expectedText: "Сырой текст листа.",
      expectedUpdatedAt: UPDATED_AT,
    });
    expect(server.details.get(DRAFT_TEXT_ID_1)?.rawText).toBe(
      "Новый сырой текст.",
    );
    expect(server.details.get(DRAFT_TEXT_ID_1)?.formattedText).toBe(
      "Готовый текст листа.",
    );
    const returned = await screen.findByRole("dialog", { name: "Поезд" });
    expect(await within(returned).findByText("Новый сырой текст.")).toBeInTheDocument();
    expect(
      within(returned).getByRole("tab", { name: "Как сказал" }),
    ).toHaveAttribute("aria-selected", "true");
  });
});

describe("ManualSheetEdit: 409, сеть и копирование", () => {
  it("409 sheet_changed сохраняет ввод, даёт скопировать и повторить с актуальной версией", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Старый текст.",
      formattedText: null,
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: UPDATED_AT,
    });
    const writeText = vi.fn(async () => undefined);
    renderManual({ server, clipboard: { writeText } });
    const { manual } = await openManualFromSheet();
    const input = textareaOf(manual);
    fireEvent.change(input, { target: { value: "Мой текст." } });
    const externalUpdatedAt = localIso(2025, 2, 12, 14, 6);
    server.externalEdit(DRAFT_TEXT_ID_1, {
      rawText: "Чужой новый текст.",
      updatedAt: externalUpdatedAt,
    });

    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));
    const alert = await within(manual).findByRole("alert");
    expect(alert).toHaveTextContent(MANUAL_SHEET_CONFLICT_MESSAGE);
    expect(alert).toHaveTextContent(MANUAL_SHEET_CONFLICT_HINT);
    expect(input).toHaveValue("Мой текст.");
    expect(server.details.get(DRAFT_TEXT_ID_1)?.rawText).toBe(
      "Чужой новый текст.",
    );
    const firstCalls = server.callsTo(
      `/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`,
      "PATCH",
    );
    expect(firstCalls).toHaveLength(1);
    const firstKey = firstCalls[0]!.headers.get("Idempotency-Key");
    expect(firstKey).toMatch(UUID_PATTERN);
    expect(within(manual).getByRole("button", { name: MANUAL_SHEET_RETRY_LABEL })).toBeEnabled();
    expect(within(manual).getByRole("button", { name: MANUAL_SHEET_COPY_LABEL })).toBeEnabled();

    fireEvent.click(
      within(manual).getByRole("button", { name: MANUAL_SHEET_COPY_LABEL }),
    );
    expect(writeText).toHaveBeenCalledWith("Мой текст.");
    expect(
      await within(manual).findByText(MANUAL_SHEET_COPY_DONE_MESSAGE),
    ).toBeInTheDocument();
    expect(input).toHaveValue("Мой текст.");
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`, "PATCH"),
    ).toHaveLength(1);

    fireEvent.click(
      within(manual).getByRole("button", { name: MANUAL_SHEET_RETRY_LABEL }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeNull();
    });
    const sheet = await screen.findByRole("dialog", { name: "Поезд" });
    expect(await within(sheet).findByText("Мой текст.")).toBeInTheDocument();
    expect(server.details.get(DRAFT_TEXT_ID_1)?.rawText).toBe("Мой текст.");
    const patchCalls = server.callsTo(
      `/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`,
      "PATCH",
    );
    expect(patchCalls).toHaveLength(2);
    expect(patchCalls[1]!.headers.get("Idempotency-Key")).not.toBe(firstKey);
    expect(JSON.parse(patchCalls[1]!.body ?? "{}")).toEqual({
      variant: "raw",
      text: "Мой текст.",
      expectedText: "Чужой новый текст.",
      expectedUpdatedAt: externalUpdatedAt,
    });
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}`, "GET").length,
    ).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText(MANUAL_SHEET_SAVED_TOAST)).toBeInTheDocument();
  });

  it("сетевая ошибка сохраняет ввод, повтор идёт с тем же ключом, копирование сообщает о сбое", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Сырой текст листа.",
      formattedText: "Готовый текст листа.",
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: UPDATED_AT,
    });
    server.editFailOnce = true;
    const writeText = vi
      .fn<SheetClipboard["writeText"]>()
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValue(undefined);
    renderManual({ server, clipboard: { writeText } });
    const { manual } = await openManualFromSheet();
    const input = textareaOf(manual);
    fireEvent.change(input, { target: { value: "Текст после сбоя сети." } });
    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));
    const alert = await within(manual).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Нет соединения с сервером. Проверьте сеть.",
    );
    expect(input).toHaveValue("Текст после сбоя сети.");
    expect(within(manual).getByRole("button", { name: MANUAL_SHEET_RETRY_LABEL })).toBeEnabled();

    fireEvent.click(
      within(manual).getByRole("button", { name: MANUAL_SHEET_COPY_LABEL }),
    );
    expect(
      await within(manual).findByText(MANUAL_SHEET_COPY_FAILED_MESSAGE),
    ).toBeInTheDocument();
    expect(input).toHaveValue("Текст после сбоя сети.");
    fireEvent.click(
      within(manual).getByRole("button", { name: MANUAL_SHEET_COPY_LABEL }),
    );
    expect(
      await within(manual).findByText(MANUAL_SHEET_COPY_DONE_MESSAGE),
    ).toBeInTheDocument();
    expect(writeText).toHaveBeenNthCalledWith(1, "Текст после сбоя сети.");
    expect(writeText).toHaveBeenNthCalledWith(2, "Текст после сбоя сети.");

    fireEvent.click(
      within(manual).getByRole("button", { name: MANUAL_SHEET_RETRY_LABEL }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: MANUAL_SHEET_TITLE })).toBeNull();
    });
    const patchCalls = server.callsTo(
      `/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`,
      "PATCH",
    );
    expect(patchCalls).toHaveLength(2);
    expect(patchCalls[0]!.headers.get("Idempotency-Key")).toBe(
      patchCalls[1]!.headers.get("Idempotency-Key"),
    );
    expect(server.details.get(DRAFT_TEXT_ID_1)?.formattedText).toBe(
      "Текст после сбоя сети.",
    );
  });
});

describe("ManualSheetEdit: состояния, Ctrl/Cmd+Z и узкий экран", () => {
  it("показывает Loading, 404 и ошибку загрузки с повтором", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Сырой текст листа.",
      formattedText: null,
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: UPDATED_AT,
    });
    const gate = deferred<void>();
    const fetchImpl: typeof fetch = async (input, init) => {
      await gate.promise;
      return server.fetch(input, init);
    };
    const first = renderManual({ server, fetchImpl });
    fireEvent.click(screen.getByRole("button", { name: "Открыть правку" }));
    const dialog = await screen.findByRole("dialog", { name: MANUAL_SHEET_TITLE });
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      MANUAL_SHEET_LOAD_LOADING,
    );
    await act(async () => {
      gate.resolve();
    });
    expect(await within(dialog).findByPlaceholderText(MANUAL_SHEET_PLACEHOLDER)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    first.unmount();

    const queryClient = createAppQueryClient();
    server.detailErrors.set(
      DRAFT_TEXT_ID_1,
      apiError(503, "tma_unavailable", "Сервис временно недоступен."),
    );
    renderManual({ server, queryClient });
    fireEvent.click(screen.getByRole("button", { name: "Открыть правку" }));
    let errorDialog = await screen.findByRole("dialog", { name: MANUAL_SHEET_TITLE });
    const alert = await within(errorDialog).findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    server.detailErrors.delete(DRAFT_TEXT_ID_1);
    fireEvent.click(within(alert).getByRole("button", { name: "Повторить" }));
    expect(
      await within(errorDialog).findByPlaceholderText(MANUAL_SHEET_PLACEHOLDER),
    ).toBeInTheDocument();
    fireEvent.click(within(errorDialog).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    queryClient.removeQueries({
      queryKey: dictationTextQueryKey(DRAFT_TEXT_ID_1),
    });
    server.detailErrors.set(
      DRAFT_TEXT_ID_1,
      apiError(404, "not_found", "Не найдено."),
    );
    fireEvent.click(screen.getByRole("button", { name: "Открыть правку" }));
    errorDialog = await screen.findByRole("dialog", { name: MANUAL_SHEET_TITLE });
    expect(await within(errorDialog).findByText(MANUAL_SHEET_NOT_FOUND)).toBeInTheDocument();
    expect(
      within(errorDialog).getByText(MANUAL_SHEET_NOT_FOUND_MESSAGE),
    ).toBeInTheDocument();
    expect(
      within(errorDialog).queryByRole("button", { name: "Повторить" }),
    ).toBeNull();
  });

  it("не перехватывает Ctrl/Cmd+Z и сохраняет длинный текст без стилей и обрезки", async () => {
    const longText = `Длинный текст листа ${"абзац ".repeat(500)}`.trim();
    const longTitle = `Очень длинное название ${"книга ".repeat(40)}`.trim();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: longTitle,
      rawText: longText,
      formattedText: null,
      formatStatus: "ready",
      createdAt: CREATED_AT,
      updatedAt: UPDATED_AT,
    });
    const { container } = renderManual({ server, openTitle: longTitle });
    const { manual } = await openManualFromSheet(longTitle);
    const input = textareaOf(manual);
    expect(input.value).toBe(longText);
    expect(within(manual).getByText(`${longTitle} · 12 марта · 14:05`)).toHaveClass(
      "manual-sheet__sub",
    );

    for (const init of [
      { key: "z", ctrlKey: true },
      { key: "z", metaKey: true },
    ]) {
      const event = new KeyboardEvent("keydown", {
        ...init,
        bubbles: true,
        cancelable: true,
      });
      let result: boolean | null = null;
      act(() => {
        result = input.dispatchEvent(event);
      });
      expect(result).toBe(true);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input);
    }
    fireEvent.change(input, { target: { value: "Изменённый длинный текст." } });
    expect(input).toHaveValue("Изменённый длинный текст.");
    expect(container.querySelector("[style]")).toBeNull();
    expect(input).not.toHaveAttribute("style");

    const inputRule = cssRule(".manual-sheet__input");
    expect(inputRule).toMatch(/min-width:\s*0/u);
    expect(inputRule).toMatch(/min-height:\s*220px/u);
    expect(inputRule).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(inputRule).toMatch(/resize:\s*vertical/u);
    expect(cssRule(".manual-sheet")).toMatch(/min-width:\s*0/u);
    expect(cssRule(".manual-sheet__sub")).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(cssRule(".manual-sheet__actions")).toMatch(
      /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/u,
    );
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML/u);
  });
});
