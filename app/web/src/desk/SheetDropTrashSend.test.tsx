/**
 * Drop-действия листа «Стола»: корзина и «в чат» (T-030).
 *
 * Проверяются подтверждение «Удалить лист «…»?» с «Отмена»/«Удалить»,
 * удаление только после подтверждения и без отката, обновление ленты/кэшей,
 * ошибки `503`/сеть с повтором и сохранением листа, защита от двойного
 * удаления, открытие шторки экспорта с целью-листом и возврат фокуса.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { dictationTextsListQueryKey } from "../api/dictation-texts";
import { createAppQueryClient } from "../api/query";
import { TelegramProvider } from "../telegram/context";
import { apiError, deferred, fakeTelegramWithBack, TEST_INIT_DATA } from "../test/fakes";
import { DRAFT_TEXT_ID_1 } from "../test/drafts-fakes";
import { SheetDropFakeServer, defaultDropBooks } from "../test/desk-drop-fakes";
import { EXPORT_OVERLAY_TITLE } from "./ChapterOverlay";
import { DeskScreen } from "./DeskScreen";
import { DESK_PATH } from "./paths";
import {
  SHEET_DROP_DELETED_TOAST,
  SHEET_DROP_TRASH_CANCEL_LABEL,
  SHEET_DROP_TRASH_CONFIRM_LABEL,
} from "./sheetDropActions";
import { sheetDeleteConfirmMessage } from "./SheetOverlay";

function mockRect(
  element: Element,
  rect: { left: number; top: number; width: number; height: number },
): void {
  const full: DOMRect = {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => ({}),
  };
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(full);
}

function renderDesk(server: SheetDropFakeServer) {
  const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: server.fetch as typeof fetch,
  });
  const queryClient = createAppQueryClient();
  const result = render(
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[DESK_PATH]}>
            <DeskScreen />
          </MemoryRouter>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
  return { ...result, queryClient, server };
}

function makeServer(options: { withSheet?: boolean } = {}): SheetDropFakeServer {
  const defaults = defaultDropBooks();
  const server = new SheetDropFakeServer(defaults);
  if (options.withSheet !== false) {
    server.addDefaultSheet({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Сырой текст поезда.",
      formattedText: "Готовый текст поезда.",
      formatStatus: "ready",
    });
  }
  return server;
}

async function loadSheetCard(title: string): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: /^Листы/u }));
  return screen.findByRole("button", { name: `Открыть лист «${title}»` });
}

function startSheetDrag(source: HTMLElement): void {
  expect(source).toHaveAttribute("data-drag", "sheet");
  expect(source).toHaveClass("long-press-target");
  mockRect(source, { left: 10, top: 400, width: 240, height: 72 });
  fireEvent.pointerDown(source, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 30,
    clientY: 420,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 70, clientY: 380 });
  expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
  // Мышь начинает drag сразу при >8 px, без короткого удержания и подъёма.
  expect(source).toHaveClass("drag-src");
  expect(source).not.toHaveAttribute("data-lift");
}

function dropOnLayerZone(
  zone: "trash" | "send",
  rect: { left: number; top: number; width: number; height: number },
): void {
  const element = document.querySelector<HTMLElement>(
    `[data-drop="${zone}"]`,
  );
  expect(element).not.toBeNull();
  mockRect(element!, rect);
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  expect(element).toHaveClass("over");
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

function dropSheetTrash(source: HTMLElement): void {
  startSheetDrag(source);
  dropOnLayerZone("trash", { left: 200, top: 300, width: 86, height: 96 });
}

function dropSheetSend(source: HTMLElement): void {
  startSheetDrag(source);
  dropOnLayerZone("send", { left: 300, top: 40, width: 78, height: 78 });
}

beforeEach(() => {
  window.history.replaceState(null, "", DESK_PATH);
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", DESK_PATH);
});

describe("Drop листа в корзину: подтверждение и удаление", () => {
  it("открывает «Удалить лист «…»?», удаляет только после подтверждения, без отката и обновляет кэши", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    const source = await loadSheetCard("Поезд");
    queryClient.setQueryData(["search", "поезд"], {
      query: "поезд",
      groups: { sheets: [], chapters: [], books: [] },
    });

    dropSheetTrash(source);

    const message = sheetDeleteConfirmMessage("Поезд");
    expect(message).toBe("Удалить лист «Поезд»?");
    let confirm = await screen.findByRole("group", { name: message });
    expect(confirm).toHaveClass("confirm-bar", "confirm-bar--danger");
    expect(
      within(confirm).getByRole("button", {
        name: SHEET_DROP_TRASH_CANCEL_LABEL,
      }),
    ).toBeInTheDocument();
    expect(
      within(confirm).getByRole("button", {
        name: SHEET_DROP_TRASH_CONFIRM_LABEL,
      }),
    ).toBeInTheDocument();
    expect(server.deleteCalls()).toHaveLength(0);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
    // Фокус в подтверждении; отмена возвращает его на исходник.
    expect(
      within(confirm)
        .getByRole("button", { name: SHEET_DROP_TRASH_CANCEL_LABEL })
        .contains(document.activeElement) ||
        document.activeElement ===
          within(confirm).getByRole("button", {
            name: SHEET_DROP_TRASH_CANCEL_LABEL,
          }),
    ).toBe(true);

    fireEvent.click(
      within(confirm).getByRole("button", {
        name: SHEET_DROP_TRASH_CANCEL_LABEL,
      }),
    );
    expect(
      screen.queryByRole("group", { name: message }),
    ).toBeNull();
    expect(server.deleteCalls()).toHaveLength(0);
    expect(source).toHaveFocus();
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);

    // Подтверждённое удаление с защитой от двойного клика.
    const gate = deferred<void>();
    server.base.deleteGate = gate;
    dropSheetTrash(source);
    confirm = await screen.findByRole("group", { name: message });
    const deleteButton = within(confirm).getByRole("button", {
      name: SHEET_DROP_TRASH_CONFIRM_LABEL,
    });
    fireEvent.click(deleteButton);
    fireEvent.click(deleteButton);
    await waitFor(() => {
      expect(server.deleteCalls()).toHaveLength(1);
    });
    expect(deleteButton).toBeDisabled();
    gate.resolve();
    server.base.deleteGate = null;
    await screen.findByText(SHEET_DROP_DELETED_TOAST);

    expect(server.deleteCalls()).toHaveLength(1);
    const deleteCall = server.deleteCalls()[0];
    expect(deleteCall?.method).toBe("DELETE");
    expect(deleteCall?.path).toBe(`/api/dictation/texts/${DRAFT_TEXT_ID_1}`);
    expect(deleteCall?.headers.get("Idempotency-Key")).toBeNull();
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
    // Удаление без undo: у тоста нет действия «Отменить».
    expect(screen.queryByRole("button", { name: "Отменить" })).toBeNull();
    expect(
      queryClient
        .getQueryData<{ items: { id: string }[] }>(
          dictationTextsListQueryKey(""),
        )
        ?.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
    expect(
      queryClient.getQueryState(["search", "поезд"])?.isInvalidated,
    ).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Открыть лист «Поезд»" }),
    ).toBeNull();
  });

  it("503 и сетевая ошибка сохраняют лист и подтверждение, повтор удаляет его", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    const source = await loadSheetCard("Поезд");
    queryClient.setQueryData(["search", "поезд"], {
      query: "поезд",
      groups: { sheets: [], chapters: [], books: [] },
    });
    server.base.deleteErrors.set(
      DRAFT_TEXT_ID_1,
      apiError(503, "tma_unavailable", "Сервис временно недоступен."),
    );

    dropSheetTrash(source);
    const message = sheetDeleteConfirmMessage("Поезд");
    let confirm = await screen.findByRole("group", { name: message });
    fireEvent.click(
      within(confirm).getByRole("button", {
        name: SHEET_DROP_TRASH_CONFIRM_LABEL,
      }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    expect(screen.getByRole("group", { name: message })).toBeInTheDocument();
    expect(server.deleteCalls()).toHaveLength(1);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
    expect(
      await screen.findByRole("button", { name: "Открыть лист «Поезд»" }),
    ).toBeInTheDocument();
    expect(
      queryClient
        .getQueryData<{ items: { id: string }[] }>(
          dictationTextsListQueryKey(""),
        )
        ?.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);

    // Сетевая ошибка при повторе: лист и подтверждение на месте.
    server.base.deleteErrors.delete(DRAFT_TEXT_ID_1);
    server.base.deleteFailOnce = true;
    confirm = screen.getByRole("group", { name: message });
    fireEvent.click(
      within(confirm).getByRole("button", {
        name: SHEET_DROP_TRASH_CONFIRM_LABEL,
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Нет соединения с сервером. Проверьте сеть.",
    );
    expect(screen.getByRole("group", { name: message })).toBeInTheDocument();
    expect(server.deleteCalls()).toHaveLength(2);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);

    // Успешный повтор удаляет лист.
    confirm = screen.getByRole("group", { name: message });
    fireEvent.click(
      within(confirm).getByRole("button", {
        name: SHEET_DROP_TRASH_CONFIRM_LABEL,
      }),
    );
    await screen.findByText(SHEET_DROP_DELETED_TOAST);
    expect(server.deleteCalls()).toHaveLength(3);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
    expect(screen.queryByRole("group", { name: message })).toBeNull();
    expect(
      queryClient
        .getQueryData<{ items: { id: string }[] }>(
          dictationTextsListQueryKey(""),
        )
        ?.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
  });
});

describe("Drop листа в зону «в чат»: шторка экспорта", () => {
  it("открывает шторку экспорта с целью-листом, не отправляет файл и возвращает фокус", async () => {
    const backSpy = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined);
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard("Поезд");

    dropSheetSend(source);

    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    expect(dialog.contains(document.activeElement)).toBe(true);
    await waitFor(() => {
      expect(
        document.querySelector(".export-sheet__preview")?.textContent ?? "",
      ).toContain("Будет отправлен: ");
    });
    const preview =
      document.querySelector(".export-sheet__preview")?.textContent ?? "";
    expect(preview).toMatch(/\.md$/u);
    expect(within(dialog).getByText("Формат")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Отправить файл" }),
    ).toBeInTheDocument();
    expect(server.calls.some((call) => call.path === "/api/export")).toBe(
      false,
    );
    // Сегмент «Что отправить» для листа скрыт.
    expect(within(dialog).queryByText("Что отправить")).toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: EXPORT_OVERLAY_TITLE }),
    ).toBeNull();
    await waitFor(() => {
      expect(source).toHaveFocus();
    });
    expect(backSpy).toHaveBeenCalled();
  });

  it("повторный drop в «в чат» не открывает второй слой экспорта", async () => {
    vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    const server = makeServer();
    renderDesk(server);
    const source = await loadSheetCard("Поезд");
    dropSheetSend(source);
    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    // Пока шторка открыта, повторный drop того же листа невозможен: drag
    // отменяется при открытии оверлея, а история содержит один слой.
    expect(window.history.state).toMatchObject({
      sofiaDeskOverlayDepth: 1,
    });
    await waitFor(() => {
      expect(
        document.querySelector(".export-sheet__preview")?.textContent ?? "",
      ).toContain("Будет отправлен: ");
    });
    expect(document.querySelectorAll(".desk-overlay__panel")).toHaveLength(1);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(dialog).toBeInTheDocument();
    expect(server.calls.filter((call) => call.path === "/api/export")).toHaveLength(
      0,
    );
  });
});
