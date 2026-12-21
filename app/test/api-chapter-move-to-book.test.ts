/**
 * HTTP-контракт переноса главы в другую книгу (specs/011-sofia-desk, T-006):
 * `POST /api/chapters/:chapterId/move-to-book`.
 *
 * Тесты идут на реальном сервере в loopback, `pg-mem` и фейковой `initData`:
 * сеть, Telegram, токены и `.env` не нужны. Проверяются: перенос в конец
 * целевой книги и непрерывная перенумерация обеих книг `0…N-1`, обновление
 * `updated_at`, структуры ответа с объёмами и активными id без `ownerId`,
 * согласованность активной книги/глав (активная и неактивная глава, пустая
 * исходная книга, неактивная исходная книга), идемпотентный повтор, отказ
 * переноса в ту же книгу, владелец/чужие id как `404`, сохранность прежнего
 * `move up|down`, лог без названий и id.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MOVE_TO_BOOK_SAME_BOOK_MESSAGE,
  MOVE_TO_BOOK_TARGET_INVALID_MESSAGE,
  MOVE_TO_BOOK_TARGET_MESSAGE,
  chapterStructureResponseSchema,
  chapterStructureSchema,
  moveChapterToBookResponseSchema,
} from "../src/api/contracts.js";
import type { Author, Chapter } from "../src/domain/types.js";
import {
  TEST_BOT_TOKEN,
  TEST_PUBLIC_URL,
  buildSignedInitData,
} from "./helpers/init-data.js";
import { startTestServer, type TestServer } from "./helpers/http.js";
import { createTestApp, type TestApp } from "./helpers/services.js";

const NOW_MS = 1_820_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const ALICE = 830_001;
const BOB = 830_002;

function authHeaders(telegramId = ALICE): Record<string, string> {
  return {
    "x-telegram-init-data": buildSignedInitData({
      authDate: NOW_SEC,
      userId: telegramId,
      firstName: "София",
      username: "sofia",
    }),
  };
}

interface RequestOptions {
  /** `undefined` — заголовок `Idempotency-Key` не отправляется вовсе. */
  key?: string;
  telegramId?: number;
}

function jsonHeaders(options: RequestOptions = {}): Record<string, string> {
  const headers: Record<string, string> = {
    ...authHeaders(options.telegramId ?? ALICE),
    origin: TEST_PUBLIC_URL,
    "content-type": "application/json",
  };
  if (options.key !== undefined) {
    headers["idempotency-key"] = options.key;
  }
  return headers;
}

function moveToBook(
  server: TestServer,
  chapterId: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<Response> {
  return fetch(`${server.baseUrl}/api/chapters/${chapterId}/move-to-book`, {
    method: "POST",
    headers: jsonHeaders(options),
    body: JSON.stringify(body),
  });
}

function moveChapter(
  server: TestServer,
  chapterId: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<Response> {
  return fetch(`${server.baseUrl}/api/chapters/${chapterId}/move`, {
    method: "POST",
    headers: jsonHeaders(options),
    body: JSON.stringify(body),
  });
}

function getChapters(
  server: TestServer,
  bookId: string,
  telegramId = ALICE,
): Promise<Response> {
  return fetch(`${server.baseUrl}/api/books/${bookId}/chapters`, {
    headers: authHeaders(telegramId),
  });
}

async function jsonOf(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

function errorOf(body: Record<string, unknown>): {
  code?: unknown;
  message?: unknown;
} {
  const error = body["error"];
  return typeof error === "object" && error !== null
    ? (error as { code?: unknown; message?: unknown })
    : {};
}

const CYRILLIC = /[А-Яа-яЁё]/;

async function readContract<T>(
  schema: { parse(value: unknown): T },
  response: Response,
): Promise<T> {
  expect(response.headers.get("content-type")).toContain("application/json");
  return schema.parse(await response.json());
}

async function countRows(app: TestApp, table: string): Promise<number> {
  const result = await app.database.pool.query<{ n: number }>(
    `select count(*)::int as n from ${table}`,
  );
  return result.rows[0]?.n ?? 0;
}

async function addChapter(
  app: TestApp,
  ownerId: string,
  bookId: string,
  title: string,
  text = "",
): Promise<Chapter> {
  const result = await app.chapters.addChapter(ownerId, { title, bookId });
  if (result.kind !== "created") {
    throw new Error("глава не создана");
  }
  if (text !== "") {
    await app.repositories.chapters.appendText(ownerId, result.chapter.id, text);
  }
  return result.chapter;
}

interface ChapterRowSnapshot {
  id: string;
  book_id: string;
  title: string;
  position: number;
  text: string;
  updated_at: string;
}

async function chapterRows(app: TestApp): Promise<ChapterRowSnapshot[]> {
  const result = await app.database.pool.query<ChapterRowSnapshot>(
    `select id, book_id, title, position, text, updated_at
     from chapters order by id asc`,
  );
  return result.rows.map((row) => ({
    ...row,
    updated_at: new Date(row.updated_at).toISOString(),
  }));
}

async function settingsSnapshot(
  app: TestApp,
  ownerId: string,
  bookIds: readonly string[],
): Promise<unknown> {
  const activeBookId = await app.repositories.books.getActiveBookId(ownerId);
  const bookSettings = await app.database.pool.query<{
    book_id: string;
    active_chapter_id: string | null;
  }>(
    "select book_id, active_chapter_id from book_settings order by book_id asc",
  );
  return {
    activeBookId,
    bookSettings: bookSettings.rows,
    structures: await Promise.all(
      bookIds.map((bookId) =>
        app.chapters.getStructure(ownerId, bookId).then((structure) =>
          structure === null
            ? null
            : {
                bookId: structure.book.id,
                activeChapterId: structure.activeChapterId,
                chapters: structure.chapters,
                totalWords: structure.totalWords,
              },
        ),
      ),
    ),
  };
}

describe("TMA: перенос главы в другую книгу", () => {
  let app: TestApp;
  let server: TestServer;
  let alice: Author;
  let bob: Author;

  beforeEach(async () => {
    app = await createTestApp();
    alice = await app.authors.ensureAuthor({
      telegramId: ALICE,
      username: "sofia",
      firstName: "София",
    });
    bob = await app.authors.ensureAuthor({
      telegramId: BOB,
      username: "other",
      firstName: "Другой",
    });
    server = await startTestServer({ app, now: () => NOW_MS });
  });

  afterEach(async () => {
    await server.close();
    await app.close();
  });

  it("переносит главу в конец целевой книги, перенумеровывает обе книги и обновляет updated_at", async () => {
    const source = await app.books.createBook(alice.id, "Исходная книга");
    const target = await app.books.createBook(alice.id, "Целевая книга");
    // Создание книги делает активной последнюю; выбираем исходную явно.
    await app.books.switchActiveBook(alice.id, source.id);

    const first = await addChapter(app, alice.id, source.id, "Первая", "одно");
    const movedBefore = await addChapter(
      app,
      alice.id,
      source.id,
      "Вторая",
      "два слова",
    );
    const third = await addChapter(
      app,
      alice.id,
      source.id,
      "Третья",
      "три четыре пять",
    );
    await app.chapters.setActiveChapter(alice.id, first.id);

    const targetFirst = await addChapter(
      app,
      alice.id,
      target.id,
      "Целевая первая",
      "первая целевая",
    );
    const targetSecond = await addChapter(
      app,
      alice.id,
      target.id,
      "Целевая вторая",
      "вторая",
    );
    await app.chapters.setActiveChapter(alice.id, targetFirst.id);

    const beforeRows = await chapterRows(app);
    const beforeMoved = await app.repositories.chapters.findById(
      alice.id,
      movedBefore.id,
    );
    expect(beforeMoved).not.toBeNull();

    const response = await moveToBook(
      server,
      movedBefore.id,
      { targetBookId: target.id },
      { key: randomUUID() },
    );

    expect(response.status).toBe(200);
    const body = await readContract(moveChapterToBookResponseSchema, response);

    // Ответ: ровно четыре поля контракта, без ownerId и данных владельца.
    expect(Object.keys(body).sort()).toEqual([
      "activeBookId",
      "chapter",
      "sourceBook",
      "targetBook",
    ]);
    const serialized = JSON.stringify(body);
    for (const forbidden of ["ownerId", alice.id, String(ALICE)]) {
      expect(serialized).not.toContain(forbidden);
    }

    expect(body.sourceBook.book).toMatchObject({
      id: source.id,
      title: "Исходная книга",
      isActive: true,
    });
    expect(body.sourceBook.chapters).toEqual([
      { id: first.id, title: "Первая", position: 0, wordCount: 1 },
      { id: third.id, title: "Третья", position: 1, wordCount: 3 },
    ]);
    expect(body.sourceBook.activeChapterId).toBe(first.id);
    expect(body.sourceBook.totalWords).toBe(4);

    expect(body.targetBook.book).toMatchObject({
      id: target.id,
      title: "Целевая книга",
      isActive: false,
    });
    expect(body.targetBook.chapters).toEqual([
      { id: targetFirst.id, title: "Целевая первая", position: 0, wordCount: 2 },
      { id: targetSecond.id, title: "Целевая вторая", position: 1, wordCount: 1 },
      { id: movedBefore.id, title: "Вторая", position: 2, wordCount: 2 },
    ]);
    expect(body.targetBook.activeChapterId).toBe(targetFirst.id);
    expect(body.targetBook.totalWords).toBe(5);

    expect(body.chapter).toEqual({
      id: movedBefore.id,
      title: "Вторая",
      position: 2,
      wordCount: 2,
    });
    expect(body.activeBookId).toBe(source.id);

    // Структуры ответа совпадают с фактическим чтением структуры книг.
    expect(
      await readContract(chapterStructureSchema, await getChapters(server, source.id)),
    ).toEqual(body.sourceBook);
    expect(
      await readContract(chapterStructureSchema, await getChapters(server, target.id)),
    ).toEqual(body.targetBook);

    // Позиции в базе непрерывны `0…N-1`, текст и название главы сохранены.
    const storedSource = await app.repositories.chapters.listByBook(
      alice.id,
      source.id,
    );
    const storedTarget = await app.repositories.chapters.listByBook(
      alice.id,
      target.id,
    );
    expect(storedSource.map((item) => [item.id, item.position])).toEqual([
      [first.id, 0],
      [third.id, 1],
    ]);
    expect(storedTarget.map((item) => [item.id, item.position])).toEqual([
      [targetFirst.id, 0],
      [targetSecond.id, 1],
      [movedBefore.id, 2],
    ]);
    const movedAfter = storedTarget.find((item) => item.id === movedBefore.id);
    expect(movedAfter).toMatchObject({
      bookId: target.id,
      title: "Вторая",
      position: 2,
      text: "два слова",
    });
    expect(movedAfter?.updatedAt.getTime()).toBeGreaterThan(
      beforeMoved?.updatedAt.getTime() ?? 0,
    );

    // updated_at сдвинулся только у перенесённой главы, остальные не тронуты.
    const afterRows = await chapterRows(app);
    const beforeById = new Map(beforeRows.map((row) => [row.id, row]));
    for (const row of afterRows) {
      if (row.id === movedBefore.id) {
        expect(row.book_id).toBe(target.id);
        expect(row.position).toBe(2);
        expect(row.updated_at).not.toBe(beforeById.get(row.id)?.updated_at);
      } else {
        expect(row.updated_at, row.title).toBe(beforeById.get(row.id)?.updated_at);
      }
    }

    // Access-лог: шаблон маршрута без названий, id, ключа и initData.
    const logs = JSON.stringify(server.logs);
    for (const forbidden of [
      "Исходная книга",
      "Целевая книга",
      "Вторая",
      movedBefore.id,
      source.id,
      target.id,
      alice.id,
      "ownerId",
      TEST_BOT_TOKEN,
      authHeaders()["x-telegram-init-data"] ?? "",
    ]) {
      expect(logs, forbidden).not.toContain(forbidden);
    }
    expect(
      server.logs.some(
        (entry) =>
          entry.fields["method"] === "POST" &&
          entry.fields["route"] === "/api/chapters/:chapterId/move-to-book" &&
          entry.fields["status"] === 200,
      ),
    ).toBe(true);
  });

  it("активная глава активной книги: активной становится целевая книга, её главой — перенесённая", async () => {
    const source = await app.books.createBook(alice.id, "Исходная");
    const target = await app.books.createBook(alice.id, "Целевая");
    await app.books.switchActiveBook(alice.id, source.id);

    const active = await addChapter(app, alice.id, source.id, "Активная", "раз");
    const remaining = await addChapter(app, alice.id, source.id, "Вторая", "два");
    const third = await addChapter(app, alice.id, source.id, "Третья", "три");
    await app.chapters.setActiveChapter(alice.id, active.id);

    const targetChapter = await addChapter(
      app,
      alice.id,
      target.id,
      "В целевой",
      "четыре",
    );
    await app.chapters.setActiveChapter(alice.id, targetChapter.id);

    const body = await readContract(
      moveChapterToBookResponseSchema,
      await moveToBook(
        server,
        active.id,
        { targetBookId: target.id },
        { key: randomUUID() },
      ),
    );

    expect(body.activeBookId).toBe(target.id);
    expect(body.sourceBook.book.isActive).toBe(false);
    expect(body.targetBook.book.isActive).toBe(true);
    expect(body.sourceBook.activeChapterId).toBe(remaining.id);
    expect(body.targetBook.activeChapterId).toBe(active.id);
    expect(body.sourceBook.chapters.map((item) => [item.id, item.position])).toEqual([
      [remaining.id, 0],
      [third.id, 1],
    ]);
    expect(body.targetBook.chapters.map((item) => [item.id, item.position])).toEqual([
      [targetChapter.id, 0],
      [active.id, 1],
    ]);
    expect(body.chapter).toMatchObject({ id: active.id, position: 1 });

    // Настройки в базе согласованы: активная книга — целевая, у исходной
    // активная глава сброшена на первую оставшуюся.
    expect(await app.repositories.books.getActiveBookId(alice.id)).toBe(target.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(alice.id, source.id),
    ).toBe(remaining.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(alice.id, target.id),
    ).toBe(active.id);
    expect((await app.chapters.getActiveChapter(alice.id))?.id).toBe(active.id);
    expect((await app.chapters.getActiveChapter(alice.id))?.bookId).toBe(target.id);
  });

  it("перенос единственной главы опустошает исходную книгу и сбрасывает её активную главу в null", async () => {
    const source = await app.books.createBook(alice.id, "Исходная");
    const target = await app.books.createBook(alice.id, "Целевая");
    await app.books.switchActiveBook(alice.id, source.id);

    const only = await addChapter(app, alice.id, source.id, "Единственная", "слово");
    await app.chapters.setActiveChapter(alice.id, only.id);

    const body = await readContract(
      moveChapterToBookResponseSchema,
      await moveToBook(
        server,
        only.id,
        { targetBookId: target.id },
        { key: randomUUID() },
      ),
    );

    expect(body.activeBookId).toBe(target.id);
    expect(body.sourceBook.book.isActive).toBe(false);
    expect(body.sourceBook.chapters).toEqual([]);
    expect(body.sourceBook.totalWords).toBe(0);
    expect(body.sourceBook.activeChapterId).toBeNull();
    expect(body.targetBook.book.isActive).toBe(true);
    expect(body.targetBook.chapters).toEqual([
      { id: only.id, title: "Единственная", position: 0, wordCount: 1 },
    ]);
    expect(body.targetBook.activeChapterId).toBe(only.id);
    expect(body.targetBook.totalWords).toBe(1);
    expect(body.chapter).toMatchObject({ id: only.id, position: 0 });

    expect(await app.repositories.books.getActiveBookId(alice.id)).toBe(target.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(alice.id, source.id),
    ).toBeNull();
    expect(
      await app.repositories.chapters.getActiveChapterId(alice.id, target.id),
    ).toBe(only.id);
    expect(await app.chapters.getStructure(alice.id, source.id)).toMatchObject({
      activeChapterId: null,
      chapters: [],
      totalWords: 0,
    });
  });

  it("неактивная глава активной книги не меняет активные книгу и главы", async () => {
    const source = await app.books.createBook(alice.id, "Исходная");
    const target = await app.books.createBook(alice.id, "Целевая");
    await app.books.switchActiveBook(alice.id, source.id);

    const inactive = await addChapter(app, alice.id, source.id, "Неактивная", "один");
    const active = await addChapter(app, alice.id, source.id, "Активная", "два");
    await app.chapters.setActiveChapter(alice.id, active.id);

    const targetActive = await addChapter(app, alice.id, target.id, "Целевая", "три");
    await app.chapters.setActiveChapter(alice.id, targetActive.id);

    const body = await readContract(
      moveChapterToBookResponseSchema,
      await moveToBook(
        server,
        inactive.id,
        { targetBookId: target.id },
        { key: randomUUID() },
      ),
    );

    expect(body.activeBookId).toBe(source.id);
    expect(body.sourceBook.book.isActive).toBe(true);
    expect(body.targetBook.book.isActive).toBe(false);
    expect(body.sourceBook.activeChapterId).toBe(active.id);
    expect(body.targetBook.activeChapterId).toBe(targetActive.id);
    expect(body.sourceBook.chapters).toEqual([
      { id: active.id, title: "Активная", position: 0, wordCount: 1 },
    ]);
    expect(body.targetBook.chapters.map((item) => [item.id, item.position])).toEqual([
      [targetActive.id, 0],
      [inactive.id, 1],
    ]);

    expect(await app.repositories.books.getActiveBookId(alice.id)).toBe(source.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(alice.id, source.id),
    ).toBe(active.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(alice.id, target.id),
    ).toBe(targetActive.id);
  });

  it("неактивная исходная книга: активные книга и целевая глава не меняются, активная глава исходной сбрасывается", async () => {
    const source = await app.books.createBook(alice.id, "Исходная");
    const target = await app.books.createBook(alice.id, "Целевая");
    // Активной остаётся целевая книга (её создали последней).
    const moved = await addChapter(app, alice.id, source.id, "Перенесённая", "раз");
    const remaining = await addChapter(app, alice.id, source.id, "Осталась", "два");
    await app.chapters.setActiveChapter(alice.id, moved.id);

    const targetActive = await addChapter(app, alice.id, target.id, "Целевая", "три");
    await app.chapters.setActiveChapter(alice.id, targetActive.id);

    const body = await readContract(
      moveChapterToBookResponseSchema,
      await moveToBook(
        server,
        moved.id,
        { targetBookId: target.id },
        { key: randomUUID() },
      ),
    );

    expect(body.activeBookId).toBe(target.id);
    expect(body.sourceBook.book.isActive).toBe(false);
    expect(body.targetBook.book.isActive).toBe(true);
    expect(body.sourceBook.activeChapterId).toBe(remaining.id);
    expect(body.targetBook.activeChapterId).toBe(targetActive.id);
    expect(body.sourceBook.chapters).toEqual([
      { id: remaining.id, title: "Осталась", position: 0, wordCount: 1 },
    ]);
    expect(body.targetBook.chapters.map((item) => [item.id, item.position])).toEqual([
      [targetActive.id, 0],
      [moved.id, 1],
    ]);

    expect(await app.repositories.books.getActiveBookId(alice.id)).toBe(target.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(alice.id, source.id),
    ).toBe(remaining.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(alice.id, target.id),
    ).toBe(targetActive.id);
  });

  it("повтор с тем же Idempotency-Key идемпотентен и не дублирует перенос", async () => {
    const source = await app.books.createBook(alice.id, "Исходная");
    const target = await app.books.createBook(alice.id, "Целевая");
    await app.books.switchActiveBook(alice.id, source.id);
    const moved = await addChapter(app, alice.id, source.id, "Переносимая", "раз");
    await addChapter(app, alice.id, source.id, "Остальная", "два");
    await addChapter(app, alice.id, target.id, "Целевая", "три");

    const key = randomUUID();
    const firstResponse = await moveToBook(
      server,
      moved.id,
      { targetBookId: target.id },
      { key },
    );
    expect(firstResponse.status).toBe(200);
    const firstRaw = await firstResponse.json();
    const firstBody = moveChapterToBookResponseSchema.parse(firstRaw);
    expect(await countRows(app, "chapters")).toBe(3);
    expect(await countRows(app, "api_requests")).toBe(1);

    const repeatedResponse = await moveToBook(
      server,
      moved.id,
      { targetBookId: target.id },
      { key },
    );
    expect(repeatedResponse.status).toBe(200);
    expect(await jsonOf(repeatedResponse)).toEqual(firstRaw);
    expect(await countRows(app, "chapters")).toBe(3);
    expect(await countRows(app, "api_requests")).toBe(1);

    // Перенос выполнен ровно один раз: глава в целевой книге на позиции 1.
    const storedTarget = await app.repositories.chapters.listByBook(
      alice.id,
      target.id,
    );
    expect(storedTarget.map((item) => item.id)).toEqual([
      firstBody.targetBook.chapters[0]?.id,
      moved.id,
    ]);
    expect(storedTarget.map((item) => item.position)).toEqual([0, 1]);
    expect(
      await app.repositories.chapters.listByBook(alice.id, source.id),
    ).toHaveLength(1);
  });

  it("перенос в ту же книгу — 400 validation_error с русским текстом, данные не меняются, ключ освобождён", async () => {
    const source = await app.books.createBook(alice.id, "Исходная");
    const target = await app.books.createBook(alice.id, "Целевая");
    await app.books.switchActiveBook(alice.id, source.id);
    const chapter = await addChapter(app, alice.id, source.id, "Глава", "текст");
    await addChapter(app, alice.id, source.id, "Вторая", "ещё");
    const before = await settingsSnapshot(app, alice.id, [source.id, target.id]);
    const rowsBefore = await chapterRows(app);
    const key = randomUUID();

    const response = await moveToBook(
      server,
      chapter.id,
      { targetBookId: source.id },
      { key },
    );

    expect(response.status).toBe(400);
    const body = await jsonOf(response);
    expect(errorOf(body)).toEqual({
      code: "validation_error",
      message: MOVE_TO_BOOK_SAME_BOOK_MESSAGE,
    });
    expect(String(errorOf(body)["message"])).toMatch(CYRILLIC);
    expect(await settingsSnapshot(app, alice.id, [source.id, target.id])).toEqual(
      before,
    );
    expect(await chapterRows(app)).toEqual(rowsBefore);
    // Неуспешный запрос освободил ключ: повтор с ним же выполняет перенос.
    expect(await countRows(app, "api_requests")).toBe(0);

    const retried = await moveToBook(
      server,
      chapter.id,
      { targetBookId: target.id },
      { key },
    );
    expect(retried.status).toBe(200);
    const retriedBody = await readContract(
      moveChapterToBookResponseSchema,
      retried,
    );
    expect(retriedBody.chapter.id).toBe(chapter.id);
    expect(retriedBody.targetBook.book.id).toBe(target.id);
  });

  it("без Idempotency-Key и с невалидным телом отвечает 400 и ничего не меняет", async () => {
    const source = await app.books.createBook(alice.id, "Исходная");
    const target = await app.books.createBook(alice.id, "Целевая");
    await app.books.switchActiveBook(alice.id, source.id);
    const chapter = await addChapter(app, alice.id, source.id, "Глава", "текст");
    const before = await settingsSnapshot(app, alice.id, [source.id, target.id]);
    const rowsBefore = await chapterRows(app);

    const withoutKey = await moveToBook(server, chapter.id, {
      targetBookId: target.id,
    });
    expect(withoutKey.status).toBe(400);
    expect(errorOf(await jsonOf(withoutKey))).toEqual({
      code: "validation_error",
      message: "Не хватает ключа идемпотентности.",
    });

    const cases: { body: unknown; message: string }[] = [
      { body: {}, message: MOVE_TO_BOOK_TARGET_MESSAGE },
      { body: { targetBookId: 42 }, message: MOVE_TO_BOOK_TARGET_MESSAGE },
      { body: { targetBookId: "not-a-uuid" }, message: MOVE_TO_BOOK_TARGET_INVALID_MESSAGE },
      { body: null, message: "Некорректный запрос." },
    ];
    for (const { body: requestBody, message } of cases) {
      const response = await moveToBook(server, chapter.id, requestBody, {
        key: randomUUID(),
      });
      expect(response.status, JSON.stringify(requestBody)).toBe(400);
      const parsed = await jsonOf(response);
      expect(errorOf(parsed), JSON.stringify(requestBody)).toEqual({
        code: "validation_error",
        message,
      });
      expect(message).toMatch(CYRILLIC);
    }

    expect(await settingsSnapshot(app, alice.id, [source.id, target.id])).toEqual(
      before,
    );
    expect(await chapterRows(app)).toEqual(rowsBefore);
    expect(await countRows(app, "api_requests")).toBe(0);
  });

  it("чужие, несуществующие и невалидные id дают прежний 404 без изменений и раскрытия данных", async () => {
    const aliceSource = await app.books.createBook(alice.id, "КНИГА-АЛИСЫ-ИСХОД");
    const aliceTarget = await app.books.createBook(alice.id, "КНИГА-АЛИСЫ-ЦЕЛЬ");
    await app.books.switchActiveBook(alice.id, aliceSource.id);
    const aliceChapter = await addChapter(
      app,
      alice.id,
      aliceSource.id,
      "ГЛАВА-АЛИСЫ",
      "текст",
    );
    await app.chapters.setActiveChapter(alice.id, aliceChapter.id);

    const bobBook = await app.books.createBook(bob.id, "ЧУЖАЯ-КНИГА-БОБА");
    const bobChapter = await addChapter(
      app,
      bob.id,
      bobBook.id,
      "ЧУЖАЯ-ГЛАВА-БОБА",
      "чужой",
    );

    const aliceBefore = await settingsSnapshot(app, alice.id, [
      aliceSource.id,
      aliceTarget.id,
    ]);
    const bobBefore = await settingsSnapshot(app, bob.id, [bobBook.id]);
    const rowsBefore = await chapterRows(app);

    const foreignChapter = await moveToBook(
      server,
      bobChapter.id,
      { targetBookId: aliceTarget.id },
      { key: randomUUID() },
    );
    const foreignTarget = await moveToBook(
      server,
      aliceChapter.id,
      { targetBookId: bobBook.id },
      { key: randomUUID() },
    );
    const missingChapter = await moveToBook(
      server,
      randomUUID(),
      { targetBookId: aliceTarget.id },
      { key: randomUUID() },
    );
    const missingTarget = await moveToBook(
      server,
      aliceChapter.id,
      { targetBookId: randomUUID() },
      { key: randomUUID() },
    );
    const malformedChapter = await moveToBook(
      server,
      "not-a-uuid",
      { targetBookId: aliceTarget.id },
      { key: randomUUID() },
    );
    // Обратное направление: Боб не трогает данные Алисы.
    const bobToAlice = await moveToBook(
      server,
      aliceChapter.id,
      { targetBookId: bobBook.id },
      { key: randomUUID(), telegramId: BOB },
    );
    const bobOwnToAlice = await moveToBook(
      server,
      bobChapter.id,
      { targetBookId: aliceTarget.id },
      { key: randomUUID(), telegramId: BOB },
    );

    const responses = [
      foreignChapter,
      foreignTarget,
      missingChapter,
      missingTarget,
      malformedChapter,
      bobToAlice,
      bobOwnToAlice,
    ];
    const bodies = await Promise.all(responses.map((item) => jsonOf(item)));
    for (const [index, response] of responses.entries()) {
      expect(response.status, `случай ${index}`).toBe(404);
      expect(bodies[index], `случай ${index}`).toEqual({
        error: { code: "not_found", message: "Не найдено." },
      });
    }
    for (const body of bodies) {
      expect(body).toEqual(bodies[0]);
    }
    const serialized = JSON.stringify(bodies);
    for (const marker of [
      "КНИГА-АЛИСЫ-ИСХОД",
      "КНИГА-АЛИСЫ-ЦЕЛЬ",
      "ЧУЖАЯ-КНИГА-БОБА",
      "ГЛАВА-АЛИСЫ",
      "ЧУЖАЯ-ГЛАВА-БОБА",
      aliceChapter.id,
      bobChapter.id,
      bobBook.id,
      alice.id,
      bob.id,
    ]) {
      expect(serialized, marker).not.toContain(marker);
    }

    // Невалидный targetBookId в теле — 400 схемы, а не 404.
    const malformedTarget = await moveToBook(
      server,
      aliceChapter.id,
      { targetBookId: "not-a-uuid" },
      { key: randomUUID() },
    );
    expect(malformedTarget.status).toBe(400);
    expect(errorOf(await jsonOf(malformedTarget))).toEqual({
      code: "validation_error",
      message: MOVE_TO_BOOK_TARGET_INVALID_MESSAGE,
    });

    expect(
      await settingsSnapshot(app, alice.id, [aliceSource.id, aliceTarget.id]),
    ).toEqual(aliceBefore);
    expect(await settingsSnapshot(app, bob.id, [bobBook.id])).toEqual(bobBefore);
    expect(await chapterRows(app)).toEqual(rowsBefore);
    // Все неуспешные запросы освободили ключи идемпотентности.
    expect(await countRows(app, "api_requests")).toBe(0);
  });

  it("прежний POST /api/chapters/:chapterId/move (up|down) работает как раньше", async () => {
    const book = await app.books.createBook(alice.id, "Книга");
    const first = await addChapter(app, alice.id, book.id, "Первая");
    const second = await addChapter(app, alice.id, book.id, "Вторая");
    const third = await addChapter(app, alice.id, book.id, "Третья");
    await app.chapters.setActiveChapter(alice.id, first.id);

    const movedUp = await readContract(
      chapterStructureResponseSchema,
      await moveChapter(server, third.id, { direction: "up" }),
    );
    expect(movedUp.structure.chapters.map((item) => item.id)).toEqual([
      first.id,
      third.id,
      second.id,
    ]);
    expect(movedUp.structure.chapters.map((item) => item.position)).toEqual([0, 1, 2]);
    expect(movedUp.structure.activeChapterId).toBe(first.id);

    const movedDown = await readContract(
      chapterStructureResponseSchema,
      await moveChapter(server, third.id, { direction: "down" }),
    );
    expect(movedDown.structure.chapters.map((item) => item.id)).toEqual([
      first.id,
      second.id,
      third.id,
    ]);
    expect(
      (await app.repositories.chapters.listByBook(alice.id, book.id)).map(
        (item) => item.position,
      ),
    ).toEqual([0, 1, 2]);
  });

  it("новый маршрут отвечает 405 с Allow и 503 без базы данных", async () => {
    const book = await app.books.createBook(alice.id, "Книга");
    const chapter = await addChapter(app, alice.id, book.id, "Глава");

    const getRoute = await fetch(
      `${server.baseUrl}/api/chapters/${chapter.id}/move-to-book`,
      { headers: authHeaders() },
    );
    expect(getRoute.status).toBe(405);
    expect(getRoute.headers.get("allow")).toBe("POST");

    await server.close();
    server = await startTestServer({ now: () => NOW_MS });
    const unavailable = await moveToBook(
      server,
      randomUUID(),
      { targetBookId: randomUUID() },
      { key: randomUUID() },
    );
    expect(unavailable.status).toBe(503);
    expect(errorOf(await jsonOf(unavailable))).toEqual({
      code: "tma_unavailable",
      message: "Мини-приложение недоступно.",
    });
  });
});
