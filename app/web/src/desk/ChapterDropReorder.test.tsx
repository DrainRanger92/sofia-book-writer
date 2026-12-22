/**
 * Drop-действия главы «Стола»: перестановка внутри книги и перенос в другую
 * книгу (specs/011-sofia-desk, T-031).
 *
 * Проверяются `POST /api/chapters/:chapterId/move` для `ins-before`/`ins-after`
 * (многошагово, край/исходная позиция, ошибка/откат), `move-to-book` с
 * `Idempotency-Key`, тостом «Глава перенесена в «<книга>»», повтором с тем же
 * ключом при `409`/сети и обновлением книг/структур/сессии.
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterStructure, ChapterTextResponse } from "@contracts";
import { queryKeys } from "../api/query";
import { InMemoryOutboxStorage } from "../offline/outbox";
import { apiError } from "../test/fakes";
import {
  ACTION_BOOK_A,
  ACTION_BOOK_B,
  ACTION_CHAPTER_A1,
  ACTION_CHAPTER_A2,
  ACTION_CHAPTER_B1,
} from "../test/desk-actions-fakes";
import {
  ACTION_CHAPTER_A3,
  CONFLICT_MESSAGE,
  UNAVAILABLE,
  UUID_PATTERN,
  bookHead,
  chapterButton,
  dropChapterOnChapter,
  dropChapterOnElement,
  flushMicrotasks,
  makeServer,
  openBooks,
  renderDesk,
  seedChapterCache,
  serverChapters,
  TEST_OWNER_SCOPE,
} from "../test/chapter-drop-helpers";
import {
  ACTION_SHEET_MOVE_DOWN_TOAST,
  ACTION_SHEET_MOVE_FAILED_MESSAGE,
  ACTION_SHEET_MOVE_UP_TOAST,
} from "./ActionSheet";
import { CHAPTER_DROP_RETRY_LABEL } from "./chapterDropActions";
import { moveBookToastText } from "./MoveBookSheet";
import { DESK_OFFLINE_TOAST, DESK_ONLINE_SENT_TOAST } from "./offline";
import { DESK_PATH } from "./paths";

beforeEach(() => {
  window.history.replaceState(null, "", DESK_PATH);
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", DESK_PATH);
});

describe("Drop главы: перестановка внутри книги", () => {
  it("drop после нижней главы идёт многошаговым move, показывает ins-after и обновляет структуру/главу/сессию", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    seedChapterCache(queryClient, server, ACTION_CHAPTER_A1);
    const first = chapterButton(1, "Первая глава");
    const third = chapterButton(3, "Третья глава");

    dropChapterOnChapter(first, third, "after", {
      left: 0,
      top: 320,
      width: 300,
      height: 44,
    });

    await screen.findByText(ACTION_SHEET_MOVE_DOWN_TOAST);
    const moveCalls = server.moveMethodCalls(ACTION_CHAPTER_A1);
    expect(moveCalls).toHaveLength(2);
    expect(moveCalls.map((call) => JSON.parse(call.body ?? "{}"))).toEqual([
      { direction: "down" },
      { direction: "down" },
    ]);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A2, ACTION_CHAPTER_A3, ACTION_CHAPTER_A1]);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.position),
    ).toEqual([0, 1, 2]);

    const structure = queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(ACTION_BOOK_A),
    );
    expect(structure?.chapters.map((chapter) => chapter.id)).toEqual([
      ACTION_CHAPTER_A2,
      ACTION_CHAPTER_A3,
      ACTION_CHAPTER_A1,
    ]);
    expect(structure?.chapters.map((chapter) => chapter.position)).toEqual([
      0, 1, 2,
    ]);
    expect(
      queryClient.getQueryData<ChapterTextResponse>(
        queryKeys.chapter(ACTION_CHAPTER_A1),
      )?.chapter.position,
    ).toBe(2);
    expect(
      queryClient.getQueryState(queryKeys.chapter(ACTION_CHAPTER_A1))
        ?.isInvalidated,
    ).toBe(true);
    await waitFor(() => {
      const session = queryClient.getQueryData<{
        activeChapter: { id: string; position: number } | null;
      }>(queryKeys.session);
      expect(session?.activeChapter?.id).toBe(ACTION_CHAPTER_A1);
      expect(session?.activeChapter?.position).toBe(2);
    });
  });

  it("drop до верхней главы поднимает многошагово через move с тостом «Глава поднята выше»", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    const first = chapterButton(1, "Первая глава");
    const third = chapterButton(3, "Третья глава");

    dropChapterOnChapter(third, first, "before", {
      left: 0,
      top: 200,
      width: 300,
      height: 44,
    });

    await screen.findByText(ACTION_SHEET_MOVE_UP_TOAST);
    expect(server.moveMethodCalls(ACTION_CHAPTER_A3)).toHaveLength(2);
    expect(
      server
        .moveMethodCalls(ACTION_CHAPTER_A3)
        .map((call) => JSON.parse(call.body ?? "{}")),
    ).toEqual([{ direction: "up" }, { direction: "up" }]);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A3, ACTION_CHAPTER_A1, ACTION_CHAPTER_A2]);
    expect(
      queryClient
        .getQueryData<ChapterStructure>(queryKeys.structure(ACTION_BOOK_A))
        ?.chapters.map((chapter) => chapter.position),
    ).toEqual([0, 1, 2]);
  });

  it("drop в исходную позицию и на край не шлёт move и не меняет данные", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    const first = chapterButton(1, "Первая глава");
    const second = chapterButton(2, "Вторая глава");
    const third = chapterButton(3, "Третья глава");
    const beforeStructure = JSON.stringify(
      queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A)),
    );

    // Первая уже стоит до второй — порядок не меняется.
    dropChapterOnChapter(first, second, "before", {
      left: 0,
      top: 200,
      width: 300,
      height: 44,
    });
    // Третья уже стоит после второй — край тоже не меняет порядок.
    dropChapterOnChapter(third, second, "after", {
      left: 0,
      top: 300,
      width: 300,
      height: 44,
    });
    await flushMicrotasks();

    expect(server.calls.filter((call) => call.path.endsWith("/move"))).toHaveLength(0);
    expect(
      JSON.stringify(queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A))),
    ).toBe(beforeStructure);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A1, ACTION_CHAPTER_A2, ACTION_CHAPTER_A3]);
    expect(document.querySelector(".toast-host")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ошибка многошагового move откатывает частичный сдвиг и показывает прежнюю ошибку без изменения кэшей", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    seedChapterCache(queryClient, server, ACTION_CHAPTER_A1);
    const beforeStructure = JSON.stringify(
      queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A)),
    );
    let attempts = 0;
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/move`
      ) {
        attempts += 1;
        if (attempts === 2) {
          return apiError(503, "tma_unavailable", UNAVAILABLE);
        }
      }
      return undefined;
    };
    const first = chapterButton(1, "Первая глава");
    const third = chapterButton(3, "Третья глава");

    dropChapterOnChapter(first, third, "after", {
      left: 0,
      top: 320,
      width: 300,
      height: 44,
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(UNAVAILABLE);
    // Первый шаг вниз, упавший второй и откат вверх возвращают прежний порядок.
    expect(server.moveMethodCalls(ACTION_CHAPTER_A1)).toHaveLength(3);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A1, ACTION_CHAPTER_A2, ACTION_CHAPTER_A3]);
    expect(
      JSON.stringify(queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A))),
    ).toBe(beforeStructure);
    expect(
      queryClient.getQueryData<ChapterTextResponse>(
        queryKeys.chapter(ACTION_CHAPTER_A1),
      )?.chapter.position,
    ).toBe(0);
  });

  it("неудачный откат частичного move инвалидирует structure и подтягивает порядок с сервера", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    seedChapterCache(queryClient, server, ACTION_CHAPTER_A1);
    let attempts = 0;
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/move`
      ) {
        attempts += 1;
        if (attempts >= 2) {
          return apiError(503, "tma_unavailable", UNAVAILABLE);
        }
      }
      return undefined;
    };
    const first = chapterButton(1, "Первая глава");
    const third = chapterButton(3, "Третья глава");

    dropChapterOnChapter(first, third, "after", {
      left: 0,
      top: 320,
      width: 300,
      height: 44,
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(UNAVAILABLE);
    // Первый шаг вниз прошёл, второй упал, обратный откат вверх тоже упал —
    // сервер остался в промежуточном порядке, а кэш не должен врать.
    expect(server.moveMethodCalls(ACTION_CHAPTER_A1)).toHaveLength(3);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A2, ACTION_CHAPTER_A1, ACTION_CHAPTER_A3]);
    await waitFor(() => {
      expect(
        queryClient
          .getQueryData<ChapterStructure>(queryKeys.structure(ACTION_BOOK_A))
          ?.chapters.map((chapter) => chapter.id),
      ).toEqual([ACTION_CHAPTER_A2, ACTION_CHAPTER_A1, ACTION_CHAPTER_A3]);
    });
    expect(
      queryClient.getQueryState(queryKeys.chapter(ACTION_CHAPTER_A1))
        ?.isInvalidated,
    ).toBe(true);
  });

  it("сетевая ошибка move сохраняет перестановку в очереди и досылает её при возврате сети", async () => {
    const server = makeServer();
    const storage = new InMemoryOutboxStorage();
    const { queryClient } = renderDesk(server, {
      storage,
      isOnline: () => true,
      eventTarget: window,
    });
    await openBooks();
    const beforeStructure = JSON.stringify(
      queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A)),
    );
    let failing = true;
    server.override = (call) => {
      if (
        failing &&
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A3}/move`
      ) {
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };
    const first = chapterButton(1, "Первая глава");
    const third = chapterButton(3, "Третья глава");

    // Обрыв без события `offline`: перестановка не падает ошибкой, а встаёт в
    // очередь двумя шагами с ключами идемпотентности.
    dropChapterOnChapter(third, first, "before", {
      left: 0,
      top: 200,
      width: 300,
      height: 44,
    });

    expect(await screen.findByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A1, ACTION_CHAPTER_A2, ACTION_CHAPTER_A3]);
    expect(
      JSON.stringify(queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A))),
    ).toBe(beforeStructure);

    const queued = await waitFor(async () => {
      const records = await storage.list(TEST_OWNER_SCOPE);
      expect(records).toHaveLength(2);
      return records;
    });
    expect(queued.map((record) => record.kind)).toEqual([
      "moveChapter",
      "moveChapter",
    ]);
    expect(queued.map((record) => record.payload)).toEqual([
      { chapterId: ACTION_CHAPTER_A3, direction: "up" },
      { chapterId: ACTION_CHAPTER_A3, direction: "up" },
    ]);
    expect(queued.map((record) => record.status)).toEqual([
      "pending",
      "pending",
    ]);
    expect(queued[0]?.idempotencyKey).toMatch(UUID_PATTERN);
    expect(queued[1]?.idempotencyKey).toMatch(UUID_PATTERN);
    expect(queued[0]?.idempotencyKey).not.toBe(queued[1]?.idempotencyKey);

    failing = false;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
      ).toEqual([ACTION_CHAPTER_A3, ACTION_CHAPTER_A1, ACTION_CHAPTER_A2]);
    });
    expect(await storage.list(TEST_OWNER_SCOPE)).toHaveLength(0);
    const moves = server.moveMethodCalls(ACTION_CHAPTER_A3);
    expect(moves.map((call) => JSON.parse(call.body ?? "{}"))).toEqual([
      { direction: "up" },
      { direction: "up" },
      { direction: "up" },
    ]);
    expect(queued[0]?.idempotencyKey).toBe(
      moves[1]?.headers.get("Idempotency-Key"),
    );
    expect(queued[1]?.idempotencyKey).toBe(
      moves[2]?.headers.get("Idempotency-Key"),
    );
  });

  it("переполнение очереди на втором шаге убирает поставленный шаг и не откатывает его встречным move", async () => {
    const server = makeServer();
    const storage = new InMemoryOutboxStorage({ limits: { maxRecords: 1 } });
    const { queryClient } = renderDesk(server, {
      storage,
      isOnline: () => true,
      eventTarget: window,
      limits: { maxRecords: 1 },
    });
    await openBooks();
    const beforeStructure = JSON.stringify(
      queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A)),
    );
    server.override = (call) => {
      if (
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A3}/move`
      ) {
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };
    const first = chapterButton(1, "Первая глава");
    const third = chapterButton(3, "Третья глава");

    dropChapterOnChapter(third, first, "before", {
      left: 0,
      top: 200,
      width: 300,
      height: 44,
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(ACTION_SHEET_MOVE_FAILED_MESSAGE);
    // Сервер не применил ни одного шага, поэтому встречного отката нет:
    // единственный POST — неудачная сетевая попытка первого шага.
    const moves = server.moveMethodCalls(ACTION_CHAPTER_A3);
    expect(moves).toHaveLength(1);
    expect(JSON.parse(moves[0]?.body ?? "{}")).toEqual({ direction: "up" });
    expect(await storage.list(TEST_OWNER_SCOPE)).toHaveLength(0);
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A1, ACTION_CHAPTER_A2, ACTION_CHAPTER_A3]);
    expect(
      JSON.stringify(queryClient.getQueryData(queryKeys.structure(ACTION_BOOK_A))),
    ).toBe(beforeStructure);
  });
});

describe("Drop главы: перенос в другую книгу", () => {
  async function expandSecondBook(): Promise<HTMLElement> {
    const head = await bookHead("Вторая книга");
    fireEvent.click(head);
    await screen.findByRole("button", { name: "1. Чужая глава" });
    return head;
  }

  it("drop на другую книгу вызывает move-to-book с Idempotency-Key, переносит в конец, обновляет книги/структуры/сессию и показывает тост", async () => {
    const server = makeServer();
    const { queryClient } = renderDesk(server);
    await openBooks();
    const headB = await expandSecondBook();
    const first = chapterButton(1, "Первая глава");
    queryClient.setQueryData(["search", "глава"], {
      query: "глава",
      groups: { sheets: [], chapters: [], books: [] },
    });

    expect(headB).toHaveAttribute("data-id", ACTION_BOOK_B);
    dropChapterOnElement(first, headB, {
      left: 0,
      top: 40,
      width: 300,
      height: 52,
    });

    await screen.findByText(moveBookToastText("Вторая книга"));
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`,
      "POST",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      targetBookId: ACTION_BOOK_B,
    });
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A2, ACTION_CHAPTER_A3]);
    expect(
      serverChapters(server, ACTION_BOOK_B).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_B1, ACTION_CHAPTER_A1]);
    expect(
      serverChapters(server, ACTION_BOOK_B).map((chapter) => chapter.position),
    ).toEqual([0, 1]);

    const structureA = queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(ACTION_BOOK_A),
    );
    const structureB = queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(ACTION_BOOK_B),
    );
    expect(structureA?.chapters.map((chapter) => chapter.id)).toEqual([
      ACTION_CHAPTER_A2,
      ACTION_CHAPTER_A3,
    ]);
    expect(structureB?.chapters.map((chapter) => chapter.id)).toEqual([
      ACTION_CHAPTER_B1,
      ACTION_CHAPTER_A1,
    ]);
    expect(
      queryClient.getQueryData<{
        activeBookId: string | null;
        books: { id: string; isActive: boolean }[];
      }>(queryKeys.books)?.activeBookId,
    ).toBe(ACTION_BOOK_B);
    await waitFor(() => {
      const session = queryClient.getQueryData<{
        activeBook: { id: string; title: string } | null;
        activeChapter: { id: string; position: number } | null;
      }>(queryKeys.session);
      expect(session?.activeBook?.id).toBe(ACTION_BOOK_B);
      expect(session?.activeBook?.title).toBe("Вторая книга");
      expect(session?.activeChapter?.id).toBe(ACTION_CHAPTER_A1);
      expect(session?.activeChapter?.position).toBe(1);
    });
    expect(queryClient.getQueryState(["search", "глава"])?.isInvalidated).toBe(true);
  });

  it("409 при переносе оставляет главу на месте, показывает русскую ошибку и повторяет с тем же ключом", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const headB = await expandSecondBook();
    let failed = false;
    server.override = (call) => {
      if (
        !failed &&
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`
      ) {
        failed = true;
        return apiError(409, "move_conflict", CONFLICT_MESSAGE);
      }
      return undefined;
    };
    const first = chapterButton(1, "Первая глава");

    dropChapterOnElement(first, headB, {
      left: 0,
      top: 40,
      width: 300,
      height: 52,
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(CONFLICT_MESSAGE);
    expect(
      serverChapters(server, ACTION_BOOK_A).some(
        (chapter) => chapter.id === ACTION_CHAPTER_A1,
      ),
    ).toBe(true);
    expect(
      serverChapters(server, ACTION_BOOK_B).some(
        (chapter) => chapter.id === ACTION_CHAPTER_A1,
      ),
    ).toBe(false);
    const retry = screen.getByRole("button", { name: CHAPTER_DROP_RETRY_LABEL });
    fireEvent.click(retry);

    await screen.findByText(moveBookToastText("Вторая книга"));
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`,
      "POST",
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.headers.get("Idempotency-Key")).toBe(
      calls[1]?.headers.get("Idempotency-Key"),
    );
    expect(
      serverChapters(server, ACTION_BOOK_B).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_B1, ACTION_CHAPTER_A1]);
  });

  it("сетевая ошибка переноса сохраняет операцию в очереди и досылает при возврате сети", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const headB = await expandSecondBook();
    let failed = false;
    server.override = (call) => {
      if (
        !failed &&
        call.method === "POST" &&
        call.path === `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`
      ) {
        failed = true;
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };
    const first = chapterButton(1, "Первая глава");

    dropChapterOnElement(first, headB, {
      left: 0,
      top: 40,
      width: 300,
      height: 52,
    });

    // Сеть недоступна: глава не пропадает молча, показывается офлайн-тост,
    // данные на сервере пока прежние.
    expect(await screen.findByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      serverChapters(server, ACTION_BOOK_A).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_A1, ACTION_CHAPTER_A2, ACTION_CHAPTER_A3]);

    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        serverChapters(server, ACTION_BOOK_B).map((chapter) => chapter.id),
      ).toEqual([ACTION_CHAPTER_B1, ACTION_CHAPTER_A1]);
    });
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`,
      "POST",
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.headers.get("Idempotency-Key")).toBe(
      calls[1]?.headers.get("Idempotency-Key"),
    );
    expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({
      targetBookId: ACTION_BOOK_B,
    });
  });

  it("drop на строку главы другой книги переносит главу в конец этой книги", async () => {
    const server = makeServer();
    renderDesk(server);
    await openBooks();
    const headB = await bookHead("Вторая книга");
    fireEvent.click(headB);
    const targetB1 = await screen.findByRole("button", {
      name: "1. Чужая глава",
    });
    const first = chapterButton(1, "Первая глава");

    dropChapterOnChapter(first, targetB1, "before", {
      left: 0,
      top: 120,
      width: 300,
      height: 44,
    });

    await screen.findByText(moveBookToastText("Вторая книга"));
    const calls = server.callsToPath(
      `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`,
      "POST",
    );
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      targetBookId: ACTION_BOOK_B,
    });
    expect(server.moveMethodCalls(ACTION_CHAPTER_A1)).toHaveLength(0);
    expect(
      serverChapters(server, ACTION_BOOK_B).map((chapter) => chapter.id),
    ).toEqual([ACTION_CHAPTER_B1, ACTION_CHAPTER_A1]);
  });
});
