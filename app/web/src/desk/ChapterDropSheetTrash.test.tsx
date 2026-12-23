/**
 * Drop-действия главы «Стола»: возврат листом, корзина и альтернативы без
 * drag (specs/011-sofia-desk, T-031).
 *
 * Проверяются `to-sheet` (`removeChapter`) с тостом «Отменить» (6,5 с) и
 * откатом через `POST /api/operations/:id/undo`, конфликт отката/ошибки без
 * потери текста, подтверждение удаления «Удалить «…»?» без undo с обновлением
 * активных сущностей/кэшей, ошибки/`404`/`503` корзины, доступность действий
 * в шторке с клавиатуры/фокуса и отсутствие `innerHTML`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterStructure, ChapterTextResponse } from "@contracts";
import {
  CHAPTER_TO_SHEET_EMPTY_MESSAGE,
  UNDO_OPERATION_CONFLICT_MESSAGE,
} from "../../../src/api/contracts.js";
import { dictationTextsListQueryKey } from "../api/dictation-texts";
import { queryKeys } from "../api/query";
import { TOAST_ACTION_DURATION_MS } from "../components/ToastHost";
import { apiError, deferred } from "../test/fakes";
import {
  ACTION_BOOK_A,
  ACTION_CHAPTER_A1,
  ACTION_CHAPTER_A2,
} from "../test/desk-actions-fakes";
import {
  ACTION_CHAPTER_A3,
  UNAVAILABLE,
  UUID_PATTERN,
  chapterButton,
  chapterHandleButton,
  dropChapterHandleOnForbiddenRect,
  dropChapterOnChapter,
  dropChapterOnRect,
  findServerChapter,
  makeServer,
  openBooks,
  renderDesk,
  seedChapterCache,
  serverChapters,
} from "../test/chapter-drop-helpers";
import { EXPORT_OVERLAY_TITLE } from "./ChapterOverlay";
import {
  CHAPTER_DROP_CANCEL_LABEL,
  CHAPTER_DROP_DELETED_TOAST,
  CHAPTER_DROP_DELETE_LABEL,
  CHAPTER_DROP_NOT_FOUND_MESSAGE,
  CHAPTER_DROP_RETRY_LABEL,
  CHAPTER_DROP_TO_SHEET_TOAST,
  CHAPTER_DROP_TO_SHEET_UNDO_DONE_TOAST,
  CHAPTER_DROP_TO_SHEET_UNDO_LABEL,
  chapterDeleteConfirmMessage,
} from "./chapterDropActions";
import { DESK_PATH } from "./paths";

beforeEach(() => {
  window.history.replaceState(null, "", DESK_PATH);
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", DESK_PATH);
});

describe("Drop главы: возврат листом", () => {
  it("drop на ленту «Листы» вызывает to-sheet с removeChapter, кладёт лист, показывает «Отменить» на 6,5 с и откатывает", async () => {
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    seedChapterCache(queryClient, server, ACTION_CHAPTER_A1);
    const first = chapterButton(1, "Первая глава");

    dropChapterOnRect(first, "[data-drop='drafts']", {
      left: 0,
      top: 400,
      width: 300,
      height: 80,
    });

    await screen.findByText(CHAPTER_DROP_TO_SHEET_TOAST);
    expect(
      setTimeoutSpy.mock.calls.some(
        ([, delay]) => delay === TOAST_ACTION_DURATION_MS,
      ),
    ).toBe(true);
    expect(TOAST_ACTION_DURATION_MS).toBe(6500);
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`,
      "POST",
    );
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ removeChapter: true });
    expect(calls[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);

    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A2, ACTION_CHAPTER_A3]);
    expect(server.items).toHaveLength(1);
    expect(server.items[0]).toMatchObject({
      title: "Первая глава",
      preview: "Текст первой главы.",
    });
    const structure = queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(ACTION_BOOK_A),
    );
    expect(structure?.chapters.map((chapter) => chapter.id)).toEqual([
      ACTION_CHAPTER_A2,
      ACTION_CHAPTER_A3,
    ]);
    expect(structure?.activeChapterId).toBeNull();
    expect(
      queryClient.getQueryData(queryKeys.chapter(ACTION_CHAPTER_A1)),
    ).toBeUndefined();
    expect(
      queryClient
        .getQueryData<{ items: { title: string | null }[] }>(
          dictationTextsListQueryKey(""),
        )
        ?.items[0]?.title,
    ).toBe("Первая глава");
    expect(
      queryClient.getQueryData<{ activeChapter: { id: string } | null }>(
        queryKeys.session,
      )?.activeChapter,
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Листы/u }));
    const card = await screen.findByRole("button", {
      name: "Открыть лист «Первая глава»",
    });
    expect(card).toBeInTheDocument();

    const operationId = server.lastOperationId ?? "";
    expect(operationId).toMatch(UUID_PATTERN);
    const undoButton = screen.getByRole("button", {
      name: CHAPTER_DROP_TO_SHEET_UNDO_LABEL,
    });
    fireEvent.click(undoButton);

    await screen.findByText(CHAPTER_DROP_TO_SHEET_UNDO_DONE_TOAST);
    const undoCall = server.callsToPath(
      `/api/operations/${operationId}/undo`,
      "POST",
    );
    expect(undoCall).toHaveLength(1);
    expect(undoCall[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A1, ACTION_CHAPTER_A2, ACTION_CHAPTER_A3]);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.position),
    ).toEqual([0, 1, 2]);
    expect(server.activeChapterByBook.get(ACTION_BOOK_A)).toBe(
      ACTION_CHAPTER_A1,
    );
    expect(server.items).toHaveLength(0);
    const restored = queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(ACTION_BOOK_A),
    );
    expect(restored?.chapters.map((chapter) => chapter.id)).toEqual([
      ACTION_CHAPTER_A1,
      ACTION_CHAPTER_A2,
      ACTION_CHAPTER_A3,
    ]);
    expect(restored?.activeChapterId).toBe(ACTION_CHAPTER_A1);
    expect(
      queryClient.getQueryData<ChapterTextResponse>(
        queryKeys.chapter(ACTION_CHAPTER_A1),
      )?.chapter.text,
    ).toBe("Текст первой главы.");
    await waitFor(() => {
      const session = queryClient.getQueryData<{
        activeChapter: { id: string } | null;
      }>(queryKeys.session);
      expect(session?.activeChapter?.id).toBe(ACTION_CHAPTER_A1);
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Открыть лист «Первая глава»" }),
      ).toBeNull();
    });
  });

  it("409/ошибка to-sheet не теряет текст главы и повторяет с тем же ключом", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    seedChapterCache(queryClient, server, ACTION_CHAPTER_A1);
    let failed = false;
    server.override = (call) => {
      if (
        !failed &&
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`
      ) {
        failed = true;
        return apiError(409, "chapter_empty", CHAPTER_TO_SHEET_EMPTY_MESSAGE);
      }
      return undefined;
    };
    const first = chapterButton(1, "Первая глава");

    dropChapterOnRect(first, "[data-drop='drafts']", {
      left: 0,
      top: 400,
      width: 300,
      height: 80,
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(CHAPTER_TO_SHEET_EMPTY_MESSAGE);
    expect(server.items).toHaveLength(0);
    expect(findServerChapter(server, ACTION_CHAPTER_A1)?.text).toBe(
      "Текст первой главы.",
    );
    expect(
      queryClient.getQueryData<ChapterTextResponse>(
        queryKeys.chapter(ACTION_CHAPTER_A1),
      )?.chapter.text,
    ).toBe("Текст первой главы.");
    expect(
      queryClient
        .getQueryData<ChapterStructure>(queryKeys.structure(ACTION_BOOK_A))
        ?.chapters.some((chapter) => chapter.id === ACTION_CHAPTER_A1),
    ).toBe(true);

    fireEvent.click(
      screen.getByRole("button", { name: CHAPTER_DROP_RETRY_LABEL }),
    );
    await screen.findByText(CHAPTER_DROP_TO_SHEET_TOAST);
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`,
      "POST",
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.headers.get("Idempotency-Key")).toBe(
      calls[1]?.headers.get("Idempotency-Key"),
    );
    expect(server.items).toHaveLength(1);
    expect(server.items[0]?.preview).toBe("Текст первой главы.");
  });

  it("конфликт отката «Отменить» показывает русскую ошибку и не теряет лист с текстом", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    const first = chapterButton(1, "Первая глава");

    dropChapterOnRect(first, "[data-drop='drafts']", {
      left: 0,
      top: 400,
      width: 300,
      height: 80,
    });
    await screen.findByText(CHAPTER_DROP_TO_SHEET_TOAST);
    const operationId = server.lastOperationId ?? "";
    const operation = server.operations.get(operationId);
    expect(operation).toBeDefined();
    if (operation) {
      operation.conflict = true;
    }

    fireEvent.click(
      screen.getByRole("button", {
        name: CHAPTER_DROP_TO_SHEET_UNDO_LABEL,
      }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(UNDO_OPERATION_CONFLICT_MESSAGE);
    expect(
      server.callsToPath(`/api/operations/${operationId}/undo`, "POST"),
    ).toHaveLength(1);
    expect(
      queryClient
        .getQueryData<ChapterStructure>(queryKeys.structure(ACTION_BOOK_A))
        ?.chapters.some((chapter) => chapter.id === ACTION_CHAPTER_A1),
    ).toBe(false);
    expect(server.items).toHaveLength(1);
    expect(server.items[0]).toMatchObject({
      title: "Первая глава",
      preview: "Текст первой главы.",
    });
  });
});

describe("Drop главы: корзина", () => {
  it("открывает «Удалить «…»?», отмена возвращает фокус, удаление — только после подтверждения, без undo и с обновлением кэшей", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    seedChapterCache(queryClient, server, ACTION_CHAPTER_A1);
    const source = chapterButton(1, "Первая глава");
    const message = chapterDeleteConfirmMessage("Первая глава");
    expect(message).toBe("Удалить «Первая глава»?");

    dropChapterOnRect(source, '[data-drop="trash"]', {
      left: 200,
      top: 300,
      width: 86,
      height: 96,
    });

    let confirm = await screen.findByRole("group", { name: message });
    expect(confirm).toHaveClass("confirm-bar", "confirm-bar--danger");
    const cancel = within(confirm).getByRole("button", {
      name: CHAPTER_DROP_CANCEL_LABEL,
    });
    const remove = within(confirm).getByRole("button", {
      name: CHAPTER_DROP_DELETE_LABEL,
    });
    expect(cancel).toBeEnabled();
    expect(remove).toHaveClass("desk-button--danger");
    expect(document.activeElement).toBe(cancel);
    expect(
      server.callsToPath(`/api/chapters/${ACTION_CHAPTER_A1}`, "DELETE"),
    ).toHaveLength(0);
    expect(
      serverChapters(server, ACTION_BOOK_A).some(
        (chapter) => chapter.id === ACTION_CHAPTER_A1,
      ),
    ).toBe(true);

    fireEvent.click(cancel);
    expect(screen.queryByRole("group", { name: message })).toBeNull();
    expect(source).toHaveFocus();
    expect(
      server.callsToPath(`/api/chapters/${ACTION_CHAPTER_A1}`, "DELETE"),
    ).toHaveLength(0);

    const gate = deferred<void>();
    server.before = async (call) => {
      if (
        call.method === "DELETE" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}`
      ) {
        await gate.promise;
      }
    };
    dropChapterOnRect(source, '[data-drop="trash"]', {
      left: 200,
      top: 300,
      width: 86,
      height: 96,
    });
    confirm = await screen.findByRole("group", { name: message });
    const removeButton = within(confirm).getByRole("button", {
      name: CHAPTER_DROP_DELETE_LABEL,
    });
    fireEvent.click(removeButton);
    fireEvent.click(removeButton);
    await waitFor(() => {
      expect(
        server.callsToPath(`/api/chapters/${ACTION_CHAPTER_A1}`, "DELETE"),
      ).toHaveLength(1);
    });
    expect(removeButton).toBeDisabled();
    gate.resolve();
    server.before = null;

    await screen.findByText(CHAPTER_DROP_DELETED_TOAST);
    const deleteCall = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}`,
      "DELETE",
    )[0];
    expect(deleteCall?.method).toBe("DELETE");
    expect(deleteCall?.headers.get("Idempotency-Key")).toBeNull();
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A2, ACTION_CHAPTER_A3]);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.position),
    ).toEqual([0, 1]);
    expect(
      queryClient.getQueryData(queryKeys.chapter(ACTION_CHAPTER_A1)),
    ).toBeUndefined();
    expect(
      queryClient.getQueryData<ChapterStructure>(queryKeys.structure(ACTION_BOOK_A))
        ?.chapters.map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A2, ACTION_CHAPTER_A3]);
    expect(
      queryClient.getQueryData<ChapterStructure>(queryKeys.structure(ACTION_BOOK_A))
        ?.activeChapterId,
    ).toBeNull();
    await waitFor(() => {
      const session = queryClient.getQueryData<{
        activeChapter: { id: string } | null;
      }>(queryKeys.session);
      expect(session?.activeChapter).toBeNull();
    });
    expect(screen.queryByRole("group", { name: message })).toBeNull();
    expect(
      screen.queryByRole("button", { name: CHAPTER_DROP_TO_SHEET_UNDO_LABEL }),
    ).toBeNull();
  });

  it("503/сеть при удалении оставляет подтверждение и главу, повтор удаляет", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const source = chapterButton(1, "Первая глава");
    let failed = false;
    server.override = (call) => {
      if (
        !failed &&
        call.method === "DELETE" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}`
      ) {
        failed = true;
        return apiError(503, "tma_unavailable", UNAVAILABLE);
      }
      return undefined;
    };
    const message = chapterDeleteConfirmMessage("Первая глава");

    dropChapterOnRect(source, '[data-drop="trash"]', {
      left: 200,
      top: 300,
      width: 86,
      height: 96,
    });
    let confirm = await screen.findByRole("group", { name: message });
    fireEvent.click(
      within(confirm).getByRole("button", { name: CHAPTER_DROP_DELETE_LABEL }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(UNAVAILABLE);
    confirm = screen.getByRole("group", { name: message });
    expect(
      serverChapters(server, ACTION_BOOK_A).some(
        (chapter) => chapter.id === ACTION_CHAPTER_A1,
      ),
    ).toBe(true);
    await waitFor(() => {
      expect(
        within(screen.getByRole("group", { name: message })).getByRole(
          "button",
          { name: CHAPTER_DROP_DELETE_LABEL },
        ),
      ).toBeEnabled();
    });
    fireEvent.click(
      within(confirm).getByRole("button", { name: CHAPTER_DROP_DELETE_LABEL }),
    );
    await screen.findByText(CHAPTER_DROP_DELETED_TOAST);
    expect(
      server.callsToPath(`/api/chapters/${ACTION_CHAPTER_A1}`, "DELETE"),
    ).toHaveLength(2);
    expect(
      serverChapters(server, ACTION_BOOK_A).some(
        (chapter) => chapter.id === ACTION_CHAPTER_A1,
      ),
    ).toBe(false);
  });

  it("404 при удалении показывает «Не найдено.» и обновляет кэши", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    seedChapterCache(queryClient, server, ACTION_CHAPTER_A1);
    server.override = (call) => {
      if (
        call.method === "DELETE" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}`
      ) {
        const chapters = (server.chaptersByBook.get(ACTION_BOOK_A) ?? []).filter(
          (chapter) => chapter.id !== ACTION_CHAPTER_A1,
        );
        server.chaptersByBook.set(ACTION_BOOK_A, chapters);
        return apiError(404, "not_found", CHAPTER_DROP_NOT_FOUND_MESSAGE);
      }
      return undefined;
    };
    const source = chapterButton(1, "Первая глава");

    dropChapterOnRect(source, '[data-drop="trash"]', {
      left: 200,
      top: 300,
      width: 86,
      height: 96,
    });
    const message = chapterDeleteConfirmMessage("Первая глава");
    const confirm = await screen.findByRole("group", { name: message });
    fireEvent.click(
      within(confirm).getByRole("button", { name: CHAPTER_DROP_DELETE_LABEL }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(CHAPTER_DROP_NOT_FOUND_MESSAGE);
    expect(screen.queryByRole("group", { name: message })).toBeNull();
    expect(
      queryClient.getQueryData(queryKeys.chapter(ACTION_CHAPTER_A1)),
    ).toBeUndefined();
    expect(
      queryClient
        .getQueryData<ChapterStructure>(queryKeys.structure(ACTION_BOOK_A))
        ?.chapters.some((chapter) => chapter.id === ACTION_CHAPTER_A1),
    ).toBe(false);
  });
});

describe("Drop главы: границы и отсутствие шторки действий", () => {
  it("контекстное меню, Shift+F10 и «Меню» не открывают шторку, фокус остаётся на строке, innerHTML нет", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const source = chapterButton(1, "Первая глава");
    source.focus();

    expect(fireEvent.contextMenu(source, { button: 2 })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fireEvent.keyDown(source, { key: "ContextMenu" })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fireEvent.keyDown(source, { key: "F10", shiftKey: true })).toBe(
      true,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(source).toHaveFocus();

    for (const file of [
      "chapterDropActions.tsx",
      "bookDropActions.tsx",
      "actionCache.ts",
      "DeskScreen.tsx",
    ]) {
      const sourceText = readFileSync(join(import.meta.dirname, file), "utf8");
      expect(sourceText, file).not.toMatch(
        /innerHTML|dangerouslySetInnerHTML|outerHTML/u,
      );
    }
    const extra = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`,
      "POST",
    );
    expect(extra).toHaveLength(0);
    expect(
      server.callsToPath(`/api/chapters/${ACTION_CHAPTER_A1}`, "DELETE"),
    ).toHaveLength(0);
  });

  it("drop тела главы на строку своей книги не показывает ins-before/ins-after и не удаляет/не переставляет главу", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const beforeIds = serverChapters(server, ACTION_BOOK_A).map(
      (chapter) => chapter.id,
    );
    const first = chapterButton(1, "Первая глава");
    const second = chapterButton(2, "Вторая глава");

    dropChapterOnChapter(
      first,
      second,
      "after",
      {
        left: 0,
        top: 200,
        width: 300,
        height: 44,
      },
      false,
    );

    expect(server.moveMethodCalls(ACTION_CHAPTER_A1)).toHaveLength(0);
    expect(
      server.callsToPath(`/api/chapters/${ACTION_CHAPTER_A1}`, "DELETE"),
    ).toHaveLength(0);
    expect(server.items).toHaveLength(0);
    expect(serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id)).toEqual(
      beforeIds,
    );
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("drop главы в «В чат» открывает шторку экспорта главы, облачко книги ничего не меняет", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    const source = chapterButton(1, "Первая глава");
    const beforeStructure = JSON.stringify(
      queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A)),
    );
    dropChapterOnRect(source, '[data-drop="cloud"]', {
      left: 0,
      top: 100,
      width: 200,
      height: 72,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      JSON.stringify(queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A))),
    ).toBe(beforeStructure);

    dropChapterOnRect(source, '[data-drop="send"]', {
      left: 300,
      top: 300,
      width: 78,
      height: 78,
    });
    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    expect(dialog).toBeInTheDocument();
    await waitFor(() => {
      expect(
        dialog.querySelector(".export-sheet__preview")?.textContent ?? "",
      ).toContain("Будет отправлен: ");
    });
    expect(
      server.calls.filter(
        (call) => call.method === "POST" || call.method === "DELETE",
      ),
    ).toHaveLength(0);
    expect(
      JSON.stringify(queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A))),
    ).toBe(beforeStructure);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A1, ACTION_CHAPTER_A2, ACTION_CHAPTER_A3]);
  });
});

describe("Ручка главы: корзина, «В чат» и «Листы» не срабатывают", () => {
  it("drop ручки в корзину, «В чат», облачко и ленту «Листы» ничего не удаляет, не экспортирует и не возвращает листом", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    seedChapterCache(queryClient, server, ACTION_CHAPTER_A1);
    const handle = chapterHandleButton("Первая глава");
    const beforeStructure = JSON.stringify(
      queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A)),
    );
    const beforeCalls = server.calls.length;

    for (const target of [
      {
        selector: '[data-drop="trash"]',
        rect: { left: 600, top: 600, width: 86, height: 96 },
      },
      {
        selector: '[data-drop="send"]',
        rect: { left: 700, top: 700, width: 78, height: 78 },
      },
      {
        selector: '[data-drop="cloud"]',
        rect: { left: 0, top: 100, width: 300, height: 96 },
      },
      {
        selector: '[data-drop="drafts"]',
        rect: { left: 0, top: 400, width: 300, height: 80 },
      },
    ] as const) {
      dropChapterHandleOnForbiddenRect(handle, target.selector, target.rect);
      expect(screen.queryByRole("group")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(server.calls).toHaveLength(beforeCalls);
    }

    expect(server.items).toHaveLength(0);
    expect(
      server.callsToPath(`/api/chapters/${ACTION_CHAPTER_A1}`, "DELETE"),
    ).toHaveLength(0);
    expect(
      server.callsToPath(
        `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`,
        "POST",
      ),
    ).toHaveLength(0);
    expect(findServerChapter(server, ACTION_CHAPTER_A1)?.text).toBe(
      "Текст первой главы.",
    );
    expect(
      JSON.stringify(queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A))),
    ).toBe(beforeStructure);
  });
});
