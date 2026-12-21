/**
 * HTTP-контракт возврата главы листом и отката (specs/011-sofia-desk, T-008):
 * `POST /api/chapters/:chapterId/to-sheet` и
 * `POST /api/operations/:operationId/undo` для `kind: "chapter_to_sheet"`.
 *
 * Тесты идут на настоящем сервере в loopback, `pg-mem`, фейковой `initData` и
 * фейковых часах: сеть, токены и `.env` не нужны. Проверяются:
 * `removeChapter=true/false`, создание листа без ИИ (`title`, оба текста,
 * `draft`/`ready`), пустая глава `409 chapter_empty`, перенумерация и активные
 * настройки, снимок операции и её идемпотентный повтор, откат с восстановлением
 * id/позиции/названия/текста и активной главы, удаление созданного листа,
 * конфликт после правки/прикрепления листа и изменения книги, `undo_expired`,
 * `already_undone`, чужие id/операция, отсутствие текста и названий в логах.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHAPTER_TO_SHEET_EMPTY_MESSAGE,
  CHAPTER_TO_SHEET_REMOVE_MESSAGE,
  UNDO_OPERATION_ALREADY_UNDONE_MESSAGE,
  UNDO_OPERATION_CONFLICT_MESSAGE,
  UNDO_OPERATION_EXPIRED_MESSAGE,
  chapterToSheetResponseSchema,
  dictationTextsListResponseSchema,
  undoOperationResponseSchema,
} from "../src/api/contracts.js";
import type { DictationText } from "../src/domain/dictation-texts.js";
import type { Book, Chapter } from "../src/domain/types.js";
import {
  CONTENT_OPERATION_TTL_MS,
  createAttachmentService,
  type AttachmentService,
} from "../src/services/attachments.js";
import {
  createDictationTextService,
  type DictationTextService,
} from "../src/services/dictation-texts.js";
import {
  TEST_PUBLIC_URL,
  buildSignedInitData,
} from "./helpers/init-data.js";
import {
  createRecordingLogger,
  startTestServer,
  testConfig,
  type LogEntry,
  type TestServer,
} from "./helpers/http.js";
import { createTestApp, type TestApp } from "./helpers/services.js";

const NOW_MS = 1_830_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const ALICE = 850_001;
const BOB = 850_002;

const CHAPTER_SECRET = "СЕКРЕТНЫЙ ТЕКСТ ГЛАВЫ ДЛЯ ЛИСТА";
const CHAPTER_TITLE = "Тайная глава";
const SHEET_EDIT_SECRET = "ИСПРАВЛЕННЫЙ ТЕКСТ ЛИСТА";

function initDataFor(telegramId: number): string {
  return buildSignedInitData({
    authDate: NOW_SEC,
    userId: telegramId,
    firstName: "София",
    username: "sofia",
  });
}

function authHeaders(telegramId = ALICE): Record<string, string> {
  return { "x-telegram-init-data": initDataFor(telegramId) };
}

interface RequestOptions {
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

function postJson(
  server: TestServer,
  path: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<Response> {
  const init: RequestInit = {
    method: "POST",
    headers: jsonHeaders(options),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
  return fetch(`${server.baseUrl}${path}`, init);
}

function toSheet(
  server: TestServer,
  chapterId: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<Response> {
  return postJson(
    server,
    `/api/chapters/${chapterId}/to-sheet`,
    body,
    options,
  );
}

function undo(
  server: TestServer,
  operationId: string,
  options: RequestOptions = {},
): Promise<Response> {
  return postJson(
    server,
    `/api/operations/${operationId}/undo`,
    undefined,
    options,
  );
}

function getJson(
  server: TestServer,
  path: string,
  telegramId = ALICE,
): Promise<Response> {
  return fetch(`${server.baseUrl}${path}`, {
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

async function seedBook(app: TestApp, ownerId: string, title: string): Promise<Book> {
  return app.books.createBook(ownerId, title);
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
    await app.chapters.appendToChapter(ownerId, result.chapter.id, text);
  }
  const stored = await app.repositories.chapters.findById(ownerId, result.chapter.id);
  if (stored === null) {
    throw new Error("глава не найдена");
  }
  return stored;
}

async function setChapterText(
  app: TestApp,
  ownerId: string,
  chapterId: string,
  text: string,
): Promise<void> {
  const stored = await app.repositories.chapters.findById(ownerId, chapterId);
  if (stored === null) {
    throw new Error("глава не найдена");
  }
  const updated = await app.repositories.chapters.updateTextIfCurrent(
    ownerId,
    chapterId,
    stored.text,
    stored.updatedAt,
    text,
    new Date(stored.updatedAt.getTime() + 1),
  );
  if (updated === null) {
    throw new Error("текст главы не обновлён");
  }
}

interface ChapterRow {
  id: string;
  bookId: string;
  title: string;
  position: number;
  text: string;
  updatedAt: string;
}

async function chapterRows(app: TestApp): Promise<ChapterRow[]> {
  const result = await app.database.pool.query<{
    id: string;
    book_id: string;
    title: string;
    position: number;
    text: string;
    updated_at: Date | string;
  }>(`select id, book_id, title, position, text, updated_at
      from chapters order by book_id asc, position asc, id asc`);
  return result.rows.map((row) => ({
    id: row.id,
    bookId: row.book_id,
    title: row.title,
    position: Number(row.position),
    text: row.text,
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}

async function sheetRows(app: TestApp): Promise<Record<string, unknown>[]> {
  const result = await app.database.pool.query<Record<string, unknown>>(
    `select id, owner_id, title, raw_text, formatted_text, state, format_status,
            target_book_id, target_chapter_id, confirmed_at, deleted_at, updated_at
     from dictation_texts order by id asc`,
  );
  return result.rows.map((row) => ({
    id: row["id"],
    ownerId: row["owner_id"],
    title: row["title"],
    rawText: row["raw_text"],
    formattedText: row["formatted_text"],
    state: row["state"],
    formatStatus: row["format_status"],
    targetBookId: row["target_book_id"],
    targetChapterId: row["target_chapter_id"],
    confirmedAt: row["confirmed_at"],
    deletedAt: row["deleted_at"],
    updatedAt: new Date(String(row["updated_at"])).toISOString(),
  }));
}

function parseJson(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    return JSON.parse(value) as Record<string, unknown>;
  }
  return value as Record<string, unknown>;
}

async function operationRow(
  app: TestApp,
  operationId: string,
): Promise<Record<string, unknown>> {
  const result = await app.database.pool.query<Record<string, unknown>>(
    `select id, owner_id, kind, text_id, source_chapter_id, created_ids,
            before, after, created_at, undone_at, expires_at
     from content_operations where id = $1`,
    [operationId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error("операция не найдена");
  }
  return row;
}

async function activeTextIds(
  server: TestServer,
  telegramId = ALICE,
): Promise<string[]> {
  const response = await getJson(server, "/api/dictation/texts", telegramId);
  expect(response.status).toBe(200);
  const body = dictationTextsListResponseSchema.parse(await response.json());
  return body.items.map((item) => item.id);
}

describe("TMA: возврат главы листом и откат (011/T-008)", () => {
  let app: TestApp;
  let server: TestServer;
  let attachments: AttachmentService;
  let dictationTexts: DictationTextService;
  let aliceId: string;
  let bobId: string;
  let serviceNow: number;
  let serviceLogs: LogEntry[];

  beforeEach(async () => {
    serviceNow = NOW_MS;
    serviceLogs = [];
    app = await createTestApp();
    const alice = await app.authors.ensureAuthor({
      telegramId: ALICE,
      username: "sofia",
      firstName: "София",
    });
    const bob = await app.authors.ensureAuthor({
      telegramId: BOB,
      username: "other",
      firstName: "Другой",
    });
    aliceId = alice.id;
    bobId = bob.id;
    attachments = createAttachmentService({
      texts: app.repositories.dictationTexts,
      books: app.repositories.books,
      chapters: app.repositories.chapters,
      chapterService: app.chapters,
      operations: app.repositories.contentOperations,
      transactions: app.transactions,
      logger: createRecordingLogger(serviceLogs),
      now: () => new Date(serviceNow),
    });
    dictationTexts = createDictationTextService({
      texts: app.repositories.dictationTexts,
      chapters: app.chapters,
      logger: createRecordingLogger(),
      now: () => new Date(NOW_MS),
    });
    server = await startTestServer({
      app,
      config: testConfig(),
      now: () => NOW_MS,
      attachments,
      dictationTexts,
    });
  });

  afterEach(async () => {
    await server.close();
    await app.close();
  });

  it("removeChapter=true: лист без ИИ, удаление активной главы, перенумерация, снимок операции и логи", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    await app.books.switchActiveBook(aliceId, book.id);
    const first = await addChapter(app, aliceId, book.id, "Первая", "Текст первой.");
    const middle = await addChapter(
      app,
      aliceId,
      book.id,
      CHAPTER_TITLE,
      `${CHAPTER_SECRET}\n\nВторой абзац главы.`,
    );
    const last = await addChapter(app, aliceId, book.id, "Третья", "Текст третьей.");
    await app.chapters.setActiveChapter(aliceId, middle.id);

    const response = await toSheet(
      server,
      middle.id,
      { removeChapter: true },
      { key: randomUUID() },
    );
    expect(response.status).toBe(200);
    const body = await readContract(chapterToSheetResponseSchema, response);
    expect(body.operationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(body.chapterDeleted).toBe(true);
    expect(body.text).toMatchObject({
      title: CHAPTER_TITLE,
      state: "draft",
      formatStatus: "ready",
      rawText: `${CHAPTER_SECRET}\n\nВторой абзац главы.`,
      formattedText: `${CHAPTER_SECRET}\n\nВторой абзац главы.`,
      target: null,
    });
    expect(body.chapterStructure).toMatchObject({
      book: { id: book.id, title: "Роман", isActive: true },
      activeChapterId: null,
      chapters: [
        { id: first.id, title: "Первая", position: 0, wordCount: 2 },
        { id: last.id, title: "Третья", position: 1, wordCount: 2 },
      ],
      totalWords: 4,
    });
    expect(body.session).toMatchObject({
      author: { firstName: "София", username: "sofia" },
      activeBook: { id: book.id, title: "Роман" },
      activeChapter: null,
    });

    const rawBody = JSON.stringify(body);
    for (const forbidden of ["ownerId", aliceId, middle.id]) {
      expect(rawBody).not.toContain(forbidden);
    }

    // В БД: глава удалена, оставшиеся перенумерованы, лист создан активным.
    expect(await chapterRows(app)).toEqual([
      {
        id: first.id,
        bookId: book.id,
        title: "Первая",
        position: 0,
        text: "Текст первой.",
        updatedAt: expect.any(String),
      },
      {
        id: last.id,
        bookId: book.id,
        title: "Третья",
        position: 1,
        text: "Текст третьей.",
        updatedAt: expect.any(String),
      },
    ]);
    const sheet = await app.repositories.dictationTexts.findById(aliceId, body.text.id);
    expect(sheet).toMatchObject({
      title: CHAPTER_TITLE,
      rawText: `${CHAPTER_SECRET}\n\nВторой абзац главы.`,
      formattedText: `${CHAPTER_SECRET}\n\nВторой абзац главы.`,
      state: "draft",
      formatStatus: "ready",
      targetBookId: null,
      targetChapterId: null,
      confirmedAt: null,
      deletedAt: null,
    });
    expect(await activeTextIds(server)).toEqual([body.text.id]);
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(book.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, book.id),
    ).toBeNull();

    // Операция сохранена со снимком исходной главы, активных настроек и листа.
    const op = await operationRow(app, body.operationId);
    expect(op["kind"]).toBe("chapter_to_sheet");
    expect(op["owner_id"]).toBe(aliceId);
    expect(op["text_id"]).toBe(body.text.id);
    expect(op["source_chapter_id"]).toBeNull();
    const createdIds = op["created_ids"];
    expect(
      Array.isArray(createdIds) ? createdIds : JSON.parse(String(createdIds)),
    ).toEqual([body.text.id]);
    const before = parseJson(op["before"]);
    expect(before["chapter"]).toMatchObject({
      id: middle.id,
      bookId: book.id,
      title: CHAPTER_TITLE,
      position: 1,
      text: `${CHAPTER_SECRET}\n\nВторой абзац главы.`,
    });
    expect(before["active"]).toEqual({
      activeBookId: book.id,
      bookActiveChapterId: middle.id,
    });
    expect(before["book"]).toMatchObject({ id: book.id, title: "Роман" });
    const after = parseJson(op["after"]);
    expect(after["sheet"]).toMatchObject({
      id: body.text.id,
      title: CHAPTER_TITLE,
      rawText: `${CHAPTER_SECRET}\n\nВторой абзац главы.`,
      formattedText: `${CHAPTER_SECRET}\n\nВторой абзац главы.`,
      state: "draft",
      formatStatus: "ready",
    });
    expect(after["chapter"]).toBeNull();
    expect(after["chapterDeleted"]).toBe(true);
    expect(after["active"]).toEqual({
      activeBookId: book.id,
      bookActiveChapterId: null,
    });
    expect(after["chapters"]).toMatchObject([
      { id: first.id, position: 0 },
      { id: last.id, position: 1 },
    ]);
    const createdAt = new Date(String(op["created_at"]));
    const expiresAt = new Date(String(op["expires_at"]));
    expect(expiresAt.getTime() - createdAt.getTime()).toBe(CONTENT_OPERATION_TTL_MS);

    // Логи не содержат текста и названия главы/листа и владельца.
    const logText = JSON.stringify([...server.logs, ...serviceLogs]);
    for (const secret of [
      CHAPTER_SECRET,
      "Второй абзац главы.",
      CHAPTER_TITLE,
      aliceId,
    ]) {
      expect(logText).not.toContain(secret);
    }
  });

  it("removeChapter=false: глава и активные настройки не меняются, откат убирает лист", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    await app.books.switchActiveBook(aliceId, book.id);
    const chapter = await addChapter(
      app,
      aliceId,
      book.id,
      CHAPTER_TITLE,
      CHAPTER_SECRET,
    );
    await app.chapters.setActiveChapter(aliceId, chapter.id);

    const created = await toSheet(
      server,
      chapter.id,
      { removeChapter: false },
      { key: randomUUID() },
    );
    expect(created.status).toBe(200);
    const body = await readContract(chapterToSheetResponseSchema, created);
    expect(body.chapterDeleted).toBe(false);
    expect(body.chapterStructure).toMatchObject({
      book: { id: book.id, isActive: true },
      activeChapterId: chapter.id,
      chapters: [
        { id: chapter.id, title: CHAPTER_TITLE, position: 0, wordCount: 5 },
      ],
      totalWords: 5,
    });
    expect(body.text).toMatchObject({
      title: CHAPTER_TITLE,
      rawText: CHAPTER_SECRET,
      formattedText: CHAPTER_SECRET,
      state: "draft",
      formatStatus: "ready",
    });
    expect(JSON.stringify(body)).not.toContain("ownerId");

    // Глава, позиции и активные настройки на месте; лист активен.
    const storedChapter = await app.repositories.chapters.findById(
      aliceId,
      chapter.id,
    );
    expect(storedChapter).toMatchObject({
      id: chapter.id,
      title: CHAPTER_TITLE,
      position: 0,
      text: CHAPTER_SECRET,
    });
    expect(await activeTextIds(server)).toEqual([body.text.id]);
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, book.id),
    ).toBe(chapter.id);
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(book.id);
    const op = await operationRow(app, body.operationId);
    expect(op["kind"]).toBe("chapter_to_sheet");
    expect(op["source_chapter_id"]).toBe(chapter.id);
    const before = parseJson(op["before"]);
    const after = parseJson(op["after"]);
    expect(before["chapter"]).toMatchObject({
      id: chapter.id,
      position: 0,
      title: CHAPTER_TITLE,
      text: CHAPTER_SECRET,
    });
    expect(after["chapter"]).toMatchObject({
      id: chapter.id,
      position: 0,
      title: CHAPTER_TITLE,
      text: CHAPTER_SECRET,
    });
    expect(after["chapterDeleted"]).toBe(false);
    expect(after["active"]).toEqual({
      activeBookId: book.id,
      bookActiveChapterId: chapter.id,
    });

    const undone = await undo(server, body.operationId, { key: randomUUID() });
    expect(undone.status).toBe(200);
    const undoBody = await readContract(undoOperationResponseSchema, undone);
    expect(undoBody).toMatchObject({
      operationId: body.operationId,
      kind: "chapter_to_sheet",
      chapter: {
        id: chapter.id,
        title: CHAPTER_TITLE,
        position: 0,
        text: CHAPTER_SECRET,
      },
      book: { id: book.id, isActive: true },
      structure: {
        activeChapterId: chapter.id,
        chapters: [{ id: chapter.id, position: 0 }],
      },
      text: null,
    });
    expect(JSON.stringify(undoBody)).not.toContain("ownerId");
    expect(await activeTextIds(server)).toEqual([]);
    expect(await countRows(app, "dictation_texts")).toBe(0);
    expect(
      (await operationRow(app, body.operationId))["undone_at"],
    ).not.toBeNull();
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(book.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, book.id),
    ).toBe(chapter.id);
  });

  it("удаляет неактивную главу с перенумерацией, сохраняя активную главу книги", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    await app.books.switchActiveBook(aliceId, book.id);
    const first = await addChapter(app, aliceId, book.id, "Первая", "Текст 1.");
    const second = await addChapter(app, aliceId, book.id, "Вторая", "Текст 2.");
    const third = await addChapter(app, aliceId, book.id, "Третья", "Текст 3.");
    await app.chapters.setActiveChapter(aliceId, third.id);

    const removed = await toSheet(
      server,
      first.id,
      { removeChapter: true },
      { key: randomUUID() },
    );
    expect(removed.status).toBe(200);
    const body = await readContract(chapterToSheetResponseSchema, removed);
    expect(body.chapterStructure).toMatchObject({
      activeChapterId: third.id,
      chapters: [
        { id: second.id, position: 0 },
        { id: third.id, position: 1 },
      ],
    });
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, book.id),
    ).toBe(third.id);
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(book.id);

    const undone = await undo(server, body.operationId, { key: randomUUID() });
    expect(undone.status).toBe(200);
    const undoBody = await readContract(undoOperationResponseSchema, undone);
    expect(undoBody.chapter).toMatchObject({
      id: first.id,
      title: "Первая",
      position: 0,
      text: "Текст 1.",
    });
    expect(undoBody.structure).toMatchObject({
      activeChapterId: third.id,
      chapters: [
        { id: first.id, position: 0 },
        { id: second.id, position: 1 },
        { id: third.id, position: 2 },
      ],
    });
    expect(await activeTextIds(server)).toEqual([]);

    // Исходная книга неактивна: активная книга/глава автора не меняются, а
    // активная глава самой книги сбрасывается и восстанавливается откатом.
    const otherBook = await seedBook(app, aliceId, "Другая книга");
    const otherChapter = await addChapter(
      app,
      aliceId,
      otherBook.id,
      "Глава другой книги",
      "Текст другой книги.",
    );
    await app.books.switchActiveBook(aliceId, otherBook.id);
    await app.chapters.setActiveChapter(aliceId, otherChapter.id);
    const inactiveRemoved = await toSheet(
      server,
      third.id,
      { removeChapter: true },
      { key: randomUUID() },
    );
    expect(inactiveRemoved.status).toBe(200);
    const inactiveBody = await readContract(
      chapterToSheetResponseSchema,
      inactiveRemoved,
    );
    expect(inactiveBody.chapterStructure).toMatchObject({
      book: { id: book.id, isActive: false },
      activeChapterId: null,
      chapters: [
        { id: first.id, position: 0 },
        { id: second.id, position: 1 },
      ],
    });
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(
      otherBook.id,
    );
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, otherBook.id),
    ).toBe(otherChapter.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, book.id),
    ).toBeNull();

    const inactiveUndone = await undo(server, inactiveBody.operationId, {
      key: randomUUID(),
    });
    expect(inactiveUndone.status).toBe(200);
    const inactiveUndoBody = await readContract(
      undoOperationResponseSchema,
      inactiveUndone,
    );
    expect(inactiveUndoBody.chapter).toMatchObject({
      id: third.id,
      position: 2,
      text: "Текст 3.",
    });
    expect(inactiveUndoBody.structure).toMatchObject({
      book: { id: book.id, isActive: false },
      activeChapterId: third.id,
    });
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(
      otherBook.id,
    );
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, otherBook.id),
    ).toBe(otherChapter.id);
  });

  it("пустая глава: 409 chapter_empty без листа и операции; невалидный вход — 400", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const empty = await addChapter(app, aliceId, book.id, "Пустая", "");
    const whitespace = await addChapter(app, aliceId, book.id, "Пробелы", "");
    await setChapterText(app, aliceId, whitespace.id, " \n\t ");
    const foreignBook = await seedBook(app, bobId, "Книга Боба");
    const foreignChapter = await addChapter(
      app,
      bobId,
      foreignBook.id,
      "Глава Боба",
      "Текст Боба.",
    );
    const chaptersBefore = await chapterRows(app);
    const sheetsBefore = await sheetRows(app);

    for (const chapterId of [empty.id, whitespace.id]) {
      const response = await toSheet(
        server,
        chapterId,
        { removeChapter: true },
        { key: randomUUID() },
      );
      expect(response.status).toBe(409);
      const error = errorOf(await jsonOf(response));
      expect(error).toEqual({
        code: "chapter_empty",
        message: CHAPTER_TO_SHEET_EMPTY_MESSAGE,
      });
      expect(String(error.message)).toMatch(CYRILLIC);
    }

    // Невалидное тело и отсутствие ключа — 400; данные и счётчики не меняются.
    const invalidBodies: { body: unknown; message?: string }[] = [
      { body: {} },
      { body: { removeChapter: "yes" } },
      { body: null },
    ];
    for (const { body: requestBody } of invalidBodies) {
      const response = await toSheet(
        server,
        empty.id,
        requestBody,
        { key: randomUUID() },
      );
      expect(response.status).toBe(400);
      expect(errorOf(await jsonOf(response)).code).toBe("validation_error");
    }
    const badType = await toSheet(
      server,
      empty.id,
      { removeChapter: "yes" },
      { key: randomUUID() },
    );
    expect(errorOf(await jsonOf(badType))).toEqual({
      code: "validation_error",
      message: CHAPTER_TO_SHEET_REMOVE_MESSAGE,
    });
    const noKey = await toSheet(server, empty.id, { removeChapter: true });
    expect(noKey.status).toBe(400);
    expect(errorOf(await jsonOf(noKey)).code).toBe("validation_error");

    // Чужая/несуществующая/невалидная глава — одинаковый 404 без изменений.
    const notFoundBodies: Record<string, unknown>[] = [];
    for (const [chapterId, telegramId] of [
      [foreignChapter.id, ALICE],
      [randomUUID(), ALICE],
      ["not-a-uuid", ALICE],
      [empty.id, BOB],
    ] as const) {
      const response = await toSheet(
        server,
        chapterId,
        { removeChapter: true },
        { key: randomUUID(), telegramId },
      );
      expect(response.status).toBe(404);
      const body = await jsonOf(response);
      expect(body).toEqual({
        error: { code: "not_found", message: "Не найдено." },
      });
      notFoundBodies.push(body);
    }
    expect(new Set(notFoundBodies.map((item) => JSON.stringify(item))).size).toBe(1);

    expect(await chapterRows(app)).toEqual(chaptersBefore);
    expect(await sheetRows(app)).toEqual(sheetsBefore);
    expect(await countRows(app, "content_operations")).toBe(0);
  });

  it("повтор с тем же Idempotency-Key идемпотентен и не создаёт второй лист/операцию", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(
      app,
      aliceId,
      book.id,
      CHAPTER_TITLE,
      CHAPTER_SECRET,
    );
    const key = randomUUID();
    const body = { removeChapter: true };

    const first = await toSheet(server, chapter.id, body, { key });
    expect(first.status).toBe(200);
    const firstRaw = await first.json();
    chapterToSheetResponseSchema.parse(firstRaw);
    expect(await countRows(app, "dictation_texts")).toBe(1);
    expect(await countRows(app, "content_operations")).toBe(1);
    const afterFirst = await chapterRows(app);

    const repeated = await toSheet(server, chapter.id, body, { key });
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toEqual(firstRaw);
    expect(await countRows(app, "dictation_texts")).toBe(1);
    expect(await countRows(app, "content_operations")).toBe(1);
    expect(await chapterRows(app)).toEqual(afterFirst);

    // Другой ключ после удаления главы — 404 и никаких новых записей.
    const otherKey = await toSheet(server, chapter.id, body, {
      key: randomUUID(),
    });
    expect(otherKey.status).toBe(404);
    expect(await countRows(app, "dictation_texts")).toBe(1);
    expect(await countRows(app, "content_operations")).toBe(1);
  });

  it("откат removeChapter=true: восстанавливает id/позицию/название/текст и активную главу, удаляет лист", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    await app.books.switchActiveBook(aliceId, book.id);
    const first = await addChapter(app, aliceId, book.id, "Первая", "Текст 1.");
    const middle = await addChapter(
      app,
      aliceId,
      book.id,
      CHAPTER_TITLE,
      CHAPTER_SECRET,
    );
    const last = await addChapter(app, aliceId, book.id, "Третья", "Текст 3.");
    await app.chapters.setActiveChapter(aliceId, middle.id);

    const created = await toSheet(
      server,
      middle.id,
      { removeChapter: true },
      { key: randomUUID() },
    );
    expect(created.status).toBe(200);
    const body = await readContract(chapterToSheetResponseSchema, created);
    expect(await chapterRows(app)).toHaveLength(2);

    const undoKey = randomUUID();
    const undone = await undo(server, body.operationId, { key: undoKey });
    expect(undone.status).toBe(200);
    const undoBody = await readContract(undoOperationResponseSchema, undone);
    expect(undoBody).toMatchObject({
      operationId: body.operationId,
      kind: "chapter_to_sheet",
      chapter: {
        id: middle.id,
        title: CHAPTER_TITLE,
        position: 1,
        text: CHAPTER_SECRET,
      },
      book: { id: book.id, title: "Роман", isActive: true },
      structure: {
        activeChapterId: middle.id,
        chapters: [
          { id: first.id, position: 0 },
          { id: middle.id, position: 1 },
          { id: last.id, position: 2 },
        ],
        totalWords: 9,
      },
      text: null,
    });
    expect(JSON.stringify(undoBody)).not.toContain("ownerId");
    expect(await activeTextIds(server)).toEqual([]);
    expect(await countRows(app, "dictation_texts")).toBe(0);
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(book.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, book.id),
    ).toBe(middle.id);

    const restored = await app.repositories.chapters.findById(aliceId, middle.id);
    expect(restored).toMatchObject({
      id: middle.id,
      bookId: book.id,
      title: CHAPTER_TITLE,
      position: 1,
      text: CHAPTER_SECRET,
    });
    expect(restored?.updatedAt.toISOString()).toBe(middle.updatedAt.toISOString());

    const sessionResponse = await getJson(server, "/api/session");
    const session = (await sessionResponse.json()) as {
      activeBook: { id: string } | null;
      activeChapter: { id: string; position: number } | null;
    };
    expect(session.activeBook?.id).toBe(book.id);
    expect(session.activeChapter).toMatchObject({ id: middle.id, position: 1 });

    // Повторный откат с новым ключом — 409 already_undone, данные не меняются.
    const stateBeforeRepeat = {
      chapters: await chapterRows(app),
      sheets: await sheetRows(app),
      op: await operationRow(app, body.operationId),
    };
    const repeated = await undo(server, body.operationId, {
      key: randomUUID(),
    });
    expect(repeated.status).toBe(409);
    expect(errorOf(await jsonOf(repeated))).toEqual({
      code: "already_undone",
      message: UNDO_OPERATION_ALREADY_UNDONE_MESSAGE,
    });
    expect(await chapterRows(app)).toEqual(stateBeforeRepeat.chapters);
    expect(await sheetRows(app)).toEqual(stateBeforeRepeat.sheets);
    expect(await operationRow(app, body.operationId)).toEqual(stateBeforeRepeat.op);
  });

  it("конфликт отката: правка/прикрепление листа и изменение книги дают 409 undo_conflict без изменений", async () => {
    // 1. Созданный лист отредактировали.
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(
      app,
      aliceId,
      book.id,
      CHAPTER_TITLE,
      CHAPTER_SECRET,
    );
    const created = await toSheet(
      server,
      chapter.id,
      { removeChapter: true },
      { key: randomUUID() },
    );
    const body = await readContract(chapterToSheetResponseSchema, created);
    const sheet = await app.repositories.dictationTexts.findById(
      aliceId,
      body.text.id,
    );
    if (sheet === null) {
      throw new Error("лист не найден");
    }
    const edited = await app.repositories.dictationTexts.renameTitle(
      aliceId,
      sheet.id,
      SHEET_EDIT_SECRET,
      new Date(serviceNow + 10),
    );
    expect(edited?.title).toBe(SHEET_EDIT_SECRET);
    const stateBefore = {
      chapters: await chapterRows(app),
      sheets: await sheetRows(app),
      op: await operationRow(app, body.operationId),
    };
    const conflict = await undo(server, body.operationId, {
      key: randomUUID(),
    });
    expect(conflict.status).toBe(409);
    expect(errorOf(await jsonOf(conflict))).toEqual({
      code: "undo_conflict",
      message: UNDO_OPERATION_CONFLICT_MESSAGE,
    });
    expect(await chapterRows(app)).toEqual(stateBefore.chapters);
    expect(await sheetRows(app)).toEqual(stateBefore.sheets);
    expect(await operationRow(app, body.operationId)).toEqual(stateBefore.op);

    // 2. Созданный лист прикрепили к другой главе.
    const book2 = await seedBook(app, aliceId, "Вторая книга");
    const source = await addChapter(app, aliceId, book2.id, "Исходная", "Текст исходной.");
    const target = await addChapter(app, aliceId, book2.id, "Цель", "Текст цели.");
    const created2 = await toSheet(
      server,
      source.id,
      { removeChapter: true },
      { key: randomUUID() },
    );
    const body2 = await readContract(chapterToSheetResponseSchema, created2);
    const attached = await postJson(
      server,
      "/api/attachments",
      {
        textId: body2.text.id,
        variant: "raw",
        target: { kind: "chapter", chapterId: target.id },
      },
      { key: randomUUID() },
    );
    expect(attached.status).toBe(200);
    const attachedBody = (await attached.json()) as {
      chapter: { text: string };
    };
    expect(attachedBody.chapter.text).toBe("Текст цели.\n\nТекст исходной.");
    const beforeAttachConflict = {
      chapters: await chapterRows(app),
      sheets: await sheetRows(app),
      op: await operationRow(app, body2.operationId),
    };
    const attachConflict = await undo(server, body2.operationId, {
      key: randomUUID(),
    });
    expect(attachConflict.status).toBe(409);
    expect(errorOf(await jsonOf(attachConflict))).toEqual({
      code: "undo_conflict",
      message: UNDO_OPERATION_CONFLICT_MESSAGE,
    });
    expect(await chapterRows(app)).toEqual(beforeAttachConflict.chapters);
    expect(await sheetRows(app)).toEqual(beforeAttachConflict.sheets);
    expect(await operationRow(app, body2.operationId)).toEqual(
      beforeAttachConflict.op,
    );

    // 3. Книгу изменили после операции (переименовали).
    const book3 = await seedBook(app, aliceId, "Третья книга");
    const chapter3 = await addChapter(
      app,
      aliceId,
      book3.id,
      "Глава книги 3",
      "Текст главы 3.",
    );
    const created3 = await toSheet(
      server,
      chapter3.id,
      { removeChapter: true },
      { key: randomUUID() },
    );
    const body3 = await readContract(chapterToSheetResponseSchema, created3);
    const renamed = await app.books.renameBook(aliceId, book3.id, "Новое имя");
    expect(renamed.title).toBe("Новое имя");
    const beforeBookConflict = {
      chapters: await chapterRows(app),
      sheets: await sheetRows(app),
      op: await operationRow(app, body3.operationId),
    };
    const bookConflict = await undo(server, body3.operationId, {
      key: randomUUID(),
    });
    expect(bookConflict.status).toBe(409);
    expect(errorOf(await jsonOf(bookConflict))).toEqual({
      code: "undo_conflict",
      message: UNDO_OPERATION_CONFLICT_MESSAGE,
    });
    expect(await chapterRows(app)).toEqual(beforeBookConflict.chapters);
    expect(await sheetRows(app)).toEqual(beforeBookConflict.sheets);
    expect(await operationRow(app, body3.operationId)).toEqual(
      beforeBookConflict.op,
    );
  });

  it("откат: undo_expired, чужая/неизвестная операция 404 и чужой владелец без изменений", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(
      app,
      aliceId,
      book.id,
      CHAPTER_TITLE,
      CHAPTER_SECRET,
    );
    const created = await toSheet(
      server,
      chapter.id,
      { removeChapter: true },
      { key: randomUUID() },
    );
    const body = await readContract(chapterToSheetResponseSchema, created);
    const beforeExpired = {
      chapters: await chapterRows(app),
      sheets: await sheetRows(app),
      op: await operationRow(app, body.operationId),
    };

    // Чужая операция и невалидный id — одинаковый 404, данные не меняются.
    const foreignBodies: string[] = [];
    for (const [operationId, telegramId] of [
      [body.operationId, BOB],
      [randomUUID(), ALICE],
      ["not-a-uuid", ALICE],
    ] as const) {
      const response = await undo(server, operationId, {
        key: randomUUID(),
        telegramId,
      });
      expect(response.status).toBe(404);
      const text = JSON.stringify(await jsonOf(response));
      expect(JSON.parse(text)).toEqual({
        error: { code: "not_found", message: "Не найдено." },
      });
      foreignBodies.push(text);
    }
    expect(new Set(foreignBodies).size).toBe(1);
    expect(await chapterRows(app)).toEqual(beforeExpired.chapters);
    expect(await sheetRows(app)).toEqual(beforeExpired.sheets);
    expect(await operationRow(app, body.operationId)).toEqual(beforeExpired.op);

    // Истёк TTL 24 часа — 409 undo_expired, данные не меняются.
    serviceNow = NOW_MS + CONTENT_OPERATION_TTL_MS + 1;
    const expired = await undo(server, body.operationId, { key: randomUUID() });
    expect(expired.status).toBe(409);
    const expiredError = errorOf(await jsonOf(expired));
    expect(expiredError).toEqual({
      code: "undo_expired",
      message: UNDO_OPERATION_EXPIRED_MESSAGE,
    });
    expect(String(expiredError.message)).toMatch(CYRILLIC);
    expect(await chapterRows(app)).toEqual(beforeExpired.chapters);
    expect(await sheetRows(app)).toEqual(beforeExpired.sheets);
    expect(await operationRow(app, body.operationId)).toEqual(beforeExpired.op);
  });
});
