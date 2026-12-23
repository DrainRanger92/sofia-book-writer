/**
 * Инлайн-переименование листа в карточке ленты «Листы» (specs/013-sofia-desk-simplify
 * plan.md §2.5, T-005): карандаш и поле на месте, `blur`/`Enter`/`compositionend`,
 * `Escape`, пустое → `null`, неизменённое без запроса, успех и кэши, ошибка с
 * сохранением ввода и повтором, отсутствие открытия листа/drag при работе с
 * карандашом и полем. Сеть, токены и `.env` не используются.
 */
import { useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DictationTextListItem } from "@contracts";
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
  DRAFT_TEXT_ID_2,
  DraftsFakeServer,
} from "../test/drafts-fakes";
import { DeskOverlayStack } from "./DeskOverlayStack";
import { DeskDragProvider } from "./drag/DeskDragContext";
import {
  SHEET_RENAME_FAILED_MESSAGE,
  SHEET_RENAME_INPUT_LABEL,
  sheetRenameLabel,
} from "./InlineRename";
import {
  DESK_SHEET_FALLBACK_TITLE,
  SheetsRibbon,
  sheetTitle,
} from "./SheetsRibbon";

function localIso(
  year: number,
  monthIndex: number,
  day: number,
  hours: number,
  minutes: number,
): string {
  return new Date(year, monthIndex, day, hours, minutes, 0, 0).toISOString();
}

function RibbonHarness({ server }: { readonly server: DraftsFakeServer }): ReactNode {
  const [open, setOpen] = useState(true);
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
      </DeskOverlayStack>
    </DeskDragProvider>
  );
}

function renderRename(server: DraftsFakeServer) {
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
          <RibbonHarness server={server} />
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
  return { ...result, server, queryClient };
}

function cardOf(id: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(`[data-sheet-id="${id}"]`);
  if (!card) {
    throw new Error(`Нет карточки ${id}`);
  }
  return card;
}

async function waitForCard(id: string): Promise<HTMLElement> {
  return waitFor(() => cardOf(id));
}

function addSheet(
  server: DraftsFakeServer,
  overrides: Partial<DictationTextListItem> & { id: string },
): void {
  const createdAt = localIso(2020, 0, 12, 10, 0);
  server.addText({
    title: null,
    rawText: "Текст листа.",
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  });
}

function patchCalls(server: DraftsFakeServer, id = DRAFT_TEXT_ID_1) {
  return server.callsTo(`/api/dictation/texts/${id}`, "PATCH");
}

async function openEditor(card: HTMLElement, title: string): Promise<HTMLElement> {
  fireEvent.click(
    within(card).getByRole("button", { name: sheetRenameLabel(title) }),
  );
  const input = await within(card).findByRole("textbox", {
    name: SHEET_RENAME_INPUT_LABEL,
  });
  return input;
}

beforeEach(() => {
  window.history.replaceState(null, "", "/desk");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/desk");
});

describe("SheetsRibbon: карандаш и инлайн-переименование листа", () => {
  it("показывает карандаш вне кнопки открытия, поле на месте и отменяет Escape без запроса", async () => {
    const server = new DraftsFakeServer();
    addSheet(server, { id: DRAFT_TEXT_ID_1, title: "Поезд" });
    addSheet(server, { id: DRAFT_TEXT_ID_2, title: null });
    renderRename(server);

    const card = await waitForCard(DRAFT_TEXT_ID_1);
    const openButton = await within(card).findByRole("button", {
      name: "Открыть лист «Поезд»",
    });
    const pencil = within(card).getByRole("button", {
      name: sheetRenameLabel("Поезд"),
    });
    expect(pencil).toHaveAttribute("type", "button");
    expect(pencil.querySelector('svg[data-icon="edit"]')).not.toBeNull();
    expect(pencil.closest("button")).toBe(pencil);
    expect(openButton.contains(pencil)).toBe(false);
    expect(document.querySelector("button button")).toBeNull();
    expect(
      within(await waitForCard(DRAFT_TEXT_ID_2)).getByRole("button", {
        name: sheetRenameLabel(DESK_SHEET_FALLBACK_TITLE),
      }),
    ).toBeInTheDocument();

    // Нажатие карандаша и движение указателя не открывают лист и не запускают drag.
    fireEvent.pointerDown(pencil, {
      button: 0,
      isPrimary: true,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });
    fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 80,
      clientY: 60,
    });
    expect(document.querySelector(".desk-drag-layer")).toBeNull();
    expect(pencil).not.toHaveAttribute("data-lift");
    fireEvent.pointerUp(window, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 80,
      clientY: 60,
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(pencil);
    const input = await within(card).findByRole("textbox", {
      name: SHEET_RENAME_INPUT_LABEL,
    });
    expect(input).toHaveValue("Поезд");
    expect(input).toHaveFocus();
    expect(input).toHaveProperty("selectionStart", 0);
    expect(input).toHaveProperty("selectionEnd", "Поезд".length);
    expect(within(card).queryByRole("button", { name: "Сохранить" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    // Ввод в поле не открывает лист и не запускает drag карточки.
    fireEvent.pointerDown(input, {
      button: 0,
      isPrimary: true,
      pointerId: 2,
      pointerType: "mouse",
      clientX: 30,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 2,
      pointerType: "mouse",
      clientX: 90,
      clientY: 80,
    });
    expect(document.querySelector(".desk-drag-layer")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.pointerUp(window, {
      pointerId: 2,
      pointerType: "mouse",
      clientX: 90,
      clientY: 80,
    });

    fireEvent.change(input, { target: { value: "Черновик" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(
      within(card).queryByRole("textbox", { name: SHEET_RENAME_INPUT_LABEL }),
    ).toBeNull();
    expect(within(card).getByText("Поезд", { selector: ".desk-sheets__title" })).toBeInTheDocument();
    expect(patchCalls(server)).toHaveLength(0);
    expect(
      within(card).getByRole("button", { name: "Открыть лист «Поезд»" }),
    ).toHaveFocus();

    // Для title = null поле пустое.
    const emptyInput = await openEditor(
      cardOf(DRAFT_TEXT_ID_2),
      DESK_SHEET_FALLBACK_TITLE,
    );
    expect(emptyInput).toHaveValue("");
    fireEvent.keyDown(emptyInput, { key: "Escape" });
    expect(
      within(cardOf(DRAFT_TEXT_ID_2)).queryByRole("textbox", {
        name: SHEET_RENAME_INPUT_LABEL,
      }),
    ).toBeNull();
  });

  it("сохраняет по blur с trim, обновляет кэши и карточку и возвращает фокус", async () => {
    const server = new DraftsFakeServer();
    addSheet(server, { id: DRAFT_TEXT_ID_1, title: "  Поезд  " });
    const { queryClient } = renderRename(server);

    const card = await waitForCard(DRAFT_TEXT_ID_1);
    const input = await openEditor(card, "Поезд");
    fireEvent.change(input, { target: { value: "  Новый лист  " } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(patchCalls(server)).toHaveLength(1);
    });
    const call = patchCalls(server)[0]!;
    expect(call.method).toBe("PATCH");
    expect(call.path).toBe(`/api/dictation/texts/${DRAFT_TEXT_ID_1}`);
    expect(call.body).toBe(JSON.stringify({ title: "Новый лист" }));
    expect(call.headers.get("Idempotency-Key")).toBeNull();

    await waitFor(() => {
      expect(
        within(card).queryByRole("textbox", { name: SHEET_RENAME_INPUT_LABEL }),
      ).toBeNull();
    });
    expect(
      within(card).getByText("Новый лист", { selector: ".desk-sheets__title" }),
    ).toBeInTheDocument();
    expect(
      within(card).getByRole("button", { name: "Открыть лист «Новый лист»" }),
    ).toHaveFocus();
    const list = queryClient.getQueryData<{
      items: readonly DictationTextListItem[];
    }>(dictationTextsListQueryKey(""));
    expect(list?.items.find((item) => item.id === DRAFT_TEXT_ID_1)?.title).toBe(
      "Новый лист",
    );
    const detail = queryClient.getQueryData<{
      text: { readonly title: string | null };
    }>(dictationTextQueryKey(DRAFT_TEXT_ID_1));
    expect(detail?.text.title).toBe("Новый лист");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Enter с пустым значением шлёт null и показывает фолбэк, неизменённое не отправляется, compositionend сохраняет", async () => {
    const server = new DraftsFakeServer();
    addSheet(server, { id: DRAFT_TEXT_ID_1, title: "Поезд" });
    renderRename(server);

    const card = await waitForCard(DRAFT_TEXT_ID_1);
    // Неизменённое значение закрывает поле без запроса.
    let input = await openEditor(card, "Поезд");
    fireEvent.blur(input);
    await waitFor(() => {
      expect(
        within(card).queryByRole("textbox", { name: SHEET_RENAME_INPUT_LABEL }),
      ).toBeNull();
    });
    expect(patchCalls(server)).toHaveLength(0);
    expect(
      within(card).getByRole("button", { name: "Открыть лист «Поезд»" }),
    ).toHaveFocus();

    // Пробельное/пустое значение сохраняется как null.
    input = await openEditor(card, "Поезд");
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(patchCalls(server)).toHaveLength(1);
    });
    expect(patchCalls(server)[0]?.body).toBe(JSON.stringify({ title: null }));
    await waitFor(() => {
      expect(
        within(card).queryByRole("textbox", { name: SHEET_RENAME_INPUT_LABEL }),
      ).toBeNull();
    });
    expect(sheetTitle({ title: null })).toBe(DESK_SHEET_FALLBACK_TITLE);
    expect(
      within(card).getByText(DESK_SHEET_FALLBACK_TITLE, {
        selector: ".desk-sheets__title",
      }),
    ).toBeInTheDocument();

    // compositionend завершает ввод и тоже сохраняет.
    input = await openEditor(card, DESK_SHEET_FALLBACK_TITLE);
    expect(input).toHaveValue("");
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "  Лист IME  " } });
    fireEvent.compositionEnd(input);
    await waitFor(() => {
      expect(patchCalls(server)).toHaveLength(2);
    });
    expect(patchCalls(server)[1]?.body).toBe(
      JSON.stringify({ title: "Лист IME" }),
    );
    await waitFor(() => {
      expect(
        within(card).getByText("Лист IME", { selector: ".desk-sheets__title" }),
      ).toBeInTheDocument();
    });
  });

  it("повторные blur/Enter во время запроса не создают дублей", async () => {
    const server = new DraftsFakeServer();
    addSheet(server, { id: DRAFT_TEXT_ID_1, title: "Поезд" });
    const gate = deferred<void>();
    server.renameGate = gate;
    renderRename(server);

    const card = await waitForCard(DRAFT_TEXT_ID_1);
    const input = await openEditor(card, "Поезд");
    fireEvent.change(input, { target: { value: "  Дубль  " } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(patchCalls(server)).toHaveLength(1);
    });
    expect(input).toHaveAttribute("aria-busy", "true");
    expect(input).toHaveAttribute("readonly");
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(patchCalls(server)).toHaveLength(1);
    expect(input).toHaveValue("  Дубль  ");

    await act(async () => {
      gate.resolve();
    });
    await waitFor(() => {
      expect(
        within(card).queryByRole("textbox", { name: SHEET_RENAME_INPUT_LABEL }),
      ).toBeNull();
    });
    expect(
      within(card).getByText("Дубль", { selector: ".desk-sheets__title" }),
    ).toBeInTheDocument();
    expect(patchCalls(server)).toHaveLength(1);
  });

  it("ошибка 404 сохраняет ввод, показывает русскую ошибку и разрешает повтор по Enter", async () => {
    const server = new DraftsFakeServer();
    addSheet(server, { id: DRAFT_TEXT_ID_1, title: "Поезд" });
    server.renameError = apiError(404, "not_found", "Не найдено.");
    renderRename(server);

    const card = await waitForCard(DRAFT_TEXT_ID_1);
    const input = await openEditor(card, "Поезд");
    fireEvent.change(input, { target: { value: "После сбоя" } });
    fireEvent.blur(input);

    const alert = await within(card).findByRole("alert");
    expect(alert).toHaveTextContent("Не найдено.");
    expect(input).toHaveValue("После сбоя");
    expect(
      within(card).getByRole("textbox", { name: SHEET_RENAME_INPUT_LABEL }),
    ).toBeInTheDocument();
    expect(patchCalls(server)).toHaveLength(1);

    server.renameError = null;
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(patchCalls(server)).toHaveLength(2);
    });
    expect(patchCalls(server)[1]?.body).toBe(
      JSON.stringify({ title: "После сбоя" }),
    );
    await waitFor(() => {
      expect(
        within(card).queryByRole("textbox", { name: SHEET_RENAME_INPUT_LABEL }),
      ).toBeNull();
    });
    expect(
      within(card).getByText("После сбоя", { selector: ".desk-sheets__title" }),
    ).toBeInTheDocument();
    expect(within(card).queryByRole("alert")).toBeNull();
  });

  it("ошибки 409/503 и сеть сохраняют ввод и показывают русскую ошибку с повтором", async () => {
    for (const [status, code, message] of [
      [409, "conflict", "Лист уже изменён."],
      [503, "tma_unavailable", "Сервис временно недоступен."],
    ] as const) {
      const server = new DraftsFakeServer();
      addSheet(server, { id: DRAFT_TEXT_ID_1, title: "Поезд" });
      server.renameError = apiError(status, code, message);
      const { unmount } = renderRename(server);
      const card = await waitForCard(DRAFT_TEXT_ID_1);
      const input = await openEditor(card, "Поезд");
      fireEvent.change(input, { target: { value: "Новое имя" } });
      fireEvent.blur(input);
      const alert = await within(card).findByRole("alert");
      expect(alert).toHaveTextContent(message);
      expect(input).toHaveValue("Новое имя");
      server.renameError = null;
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => {
        expect(patchCalls(server)).toHaveLength(2);
      });
      await waitFor(() => {
        expect(
          within(card).queryByRole("textbox", {
            name: SHEET_RENAME_INPUT_LABEL,
          }),
        ).toBeNull();
      });
      expect(
        within(card).getByText("Новое имя", { selector: ".desk-sheets__title" }),
      ).toBeInTheDocument();
      unmount();
    }

    const server = new DraftsFakeServer();
    addSheet(server, { id: DRAFT_TEXT_ID_1, title: "Поезд" });
    server.renameFailOnce = true;
    renderRename(server);
    const card = await waitForCard(DRAFT_TEXT_ID_1);
    const input = await openEditor(card, "Поезд");
    fireEvent.change(input, { target: { value: "Сеть" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = await within(card).findByRole("alert");
    expect(alert).toHaveTextContent("Нет соединения с сервером. Проверьте сеть.");
    expect(input).toHaveValue("Сеть");
    expect(SHEET_RENAME_FAILED_MESSAGE).toBe(
      "Не удалось переименовать лист. Попробуйте ещё раз.",
    );
    fireEvent.blur(input);
    await waitFor(() => {
      expect(patchCalls(server)).toHaveLength(2);
    });
    await waitFor(() => {
      expect(
        within(card).getByText("Сеть", { selector: ".desk-sheets__title" }),
      ).toBeInTheDocument();
    });
  });

  it("обычный тап по карточке по-прежнему открывает лист, а не редактирует название", async () => {
    const server = new DraftsFakeServer();
    addSheet(server, { id: DRAFT_TEXT_ID_1, title: "Поезд" });
    renderRename(server);
    const card = await waitForCard(DRAFT_TEXT_ID_1);
    fireEvent.click(card);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(
      within(card).queryByRole("textbox", { name: SHEET_RENAME_INPUT_LABEL }),
    ).toBeNull();
    expect(patchCalls(server)).toHaveLength(0);
  });
});
