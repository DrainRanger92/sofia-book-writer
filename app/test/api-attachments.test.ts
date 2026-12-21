/**
 * HTTP-контракт прикрепления листа и отката операций «Стола»
 * (specs/011-sofia-desk, T-007).
 *
 * Тесты идут на настоящем сервере в loopback, `pg-mem`, фейковой `initData` и
 * фейковых часах: сеть, токены и `.env` не нужны. Проверяются все три цели
 * прикрепления (`chapter`, `newChapter`, `newBook`), абзацы `splitParagraphs`,
 * подтверждение листа и активная лента, снимок операции на 24 часа, русские
 * ошибки/чужие id без изменений, идемпотентный повтор, откат существующей
 * главы/новой главы/новой книги, `undo_conflict` после правки, `undo_expired`,
 * `already_undone`, `404` чужой операции, сохранность активных настроек и
 * данных второго автора, а также отсутствие текста листа/главы в логах.
 */
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ATTACHMENT_SHEET_CONFIRMED_MESSAGE,
  BOOK_TITLE_REQUIRED_MESSAGE,
  CHAPTER_TITLE_REQUIRED_MESSAGE,
  UNDO_OPERATION_ALREADY_UNDONE_MESSAGE,
  UNDO_OPERATION_CONFLICT_MESSAGE,
  UNDO_OPERATION_EXPIRED_MESSAGE,
  attachSheetResponseSchema,
  dictationTextsListResponseSchema,
  undoOperationResponseSchema,
} from "../src/api/contracts.js";
import type { QueryRow } from "../src/db/query.js";
import { createRepositories } from "../src/db/repositories/index.js";
import {
  createTransactionRunner,
  type TransactionalDatabase,
} from "../src/db/transaction.js";
import type { DictationText } from "../src/domain/dictation-texts.js";
import { ChapterBusyError, NotFoundError } from "../src/domain/errors.js";
import type { Book, Chapter } from "../src/domain/types.js";
import type { DictationTextRepository } from "../src/ports/repositories.js";
import type { SqlExecutor } from "../src/ports/transaction.js";
import {
  CONTENT_OPERATION_TTL_MS,
  DEFAULT_FIRST_BOOK_TITLE,
  UndoConflictError,
  createAttachmentService,
  type AttachmentService,
} from "../src/services/attachments.js";
import {
  createDictationTextService,
  type DictationTextService,
} from "../src/services/dictation-texts.js";
import { CHAPTER_BUSY_MESSAGE } from "../src/http/api/errors.js";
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

const NOW_MS = 1_820_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const ALICE = 840_001;
const BOB = 840_002;
const SHEET_SECRET = "СЕКРЕТНЫЙ ТЕКСТ ЛИСТА ДЛЯ ПРИКРЕПЛЕНИЯ";
const CHAPTER_SECRET = "СЕКРЕТНЫЙ ТЕКСТ ГЛАВЫ ДЛЯ ПРИКРЕПЛЕНИЯ";

function initDataFor(telegramId: number): string {
  return buildSignedInitData({
    authDate: NOW_SEC,
    userId: telegramId,
    firstName: "София",
    username: "sofia",
  });
}

interface RequestOptions {
  key?: string;
  telegramId?: number;
}

function authHeaders(telegramId = ALICE): Record<string, string> {
  return { "x-telegram-init-data": initDataFor(telegramId) };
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
  return fetch(`${server.baseUrl}${path}`, {
    method: "POST",
    headers: jsonHeaders(options),
    body: JSON.stringify(body),
  });
}

function attach(
  server: TestServer,
  body: unknown,
  options: RequestOptions = {},
): Promise<Response> {
  return postJson(server, "/api/attachments", body, options);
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

interface RecordedStatement {
  source: "pool" | "transaction";
  text: string;
}

/**
 * Обёртка пула, различающая пул и соединение транзакции: так тест доказывает,
 * что усечение текста при откате идёт тем же `SqlExecutor`, что и `begin`/
 * `rollback`, а не отдельным запросом пула.
 */
function createRecordingDatabase(
  pool: Pool,
  statements: RecordedStatement[],
): TransactionalDatabase {
  return {
    async query<Row extends QueryRow = QueryRow>(text: string, values?: unknown[]) {
      statements.push({ source: "pool", text });
      return pool.query<Row>(text, values);
    },
    async connect() {
      const client = await pool.connect();
      return {
        async query<Row extends QueryRow = QueryRow>(text: string, values?: unknown[]) {
          statements.push({ source: "transaction", text });
          return client.query<Row>(text, values);
        },
        release() {
          client.release();
        },
      };
    },
  };
}

interface SeedOptions {
  rawText?: string;
  formattedText?: string;
  title?: string | null;
  state?: "unconfirmed" | "draft";
  targetBookId?: string | null;
  targetChapterId?: string | null;
}

async function seedSheet(
  app: TestApp,
  ownerId: string,
  options: SeedOptions = {},
): Promise<DictationText> {
  const texts = app.repositories.dictationTexts;
  const created = await texts.create(ownerId, {
    rawText: options.rawText ?? SHEET_SECRET,
    title: options.title ?? null,
    targetBookId: options.targetBookId ?? null,
    targetChapterId: options.targetChapterId ?? null,
    createdAt: new Date(NOW_MS),
  });
  if (options.formattedText !== undefined) {
    await texts.requestFormat(ownerId, created.id, new Date(NOW_MS + 1));
    await texts.claimFormatTask(ownerId, created.id, new Date(NOW_MS + 2));
    await texts.finishFormatReady(
      ownerId,
      created.id,
      options.formattedText,
      new Date(NOW_MS + 3),
    );
  }
  if (options.state === "draft") {
    await texts.markDraft(ownerId, created.id, new Date(NOW_MS + 4));
  }
  const stored = await texts.findById(ownerId, created.id);
  if (stored === null) {
    throw new Error("лист не сохранён");
  }
  return stored;
}

async function seedBook(
  app: TestApp,
  ownerId: string,
  title: string,
): Promise<Book> {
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
  const stored = await app.repositories.chapters.findById(
    ownerId,
    result.chapter.id,
  );
  if (stored === null) {
    throw new Error("глава не найдена");
  }
  return stored;
}

async function activeTexts(server: TestServer, telegramId = ALICE): Promise<string[]> {
  const response = await getJson(server, "/api/dictation/texts", telegramId);
  expect(response.status).toBe(200);
  const body = dictationTextsListResponseSchema.parse(await response.json());
  return body.items.map((item) => item.id);
}

async function chapterText(
  app: TestApp,
  ownerId: string,
  chapterId: string,
): Promise<string> {
  const chapter = await app.repositories.chapters.findById(ownerId, chapterId);
  if (chapter === null) {
    throw new Error("глава не найдена");
  }
  return chapter.text;
}

async function chapterRows(app: TestApp): Promise<unknown[]> {
  const result = await app.database.pool.query<{
    id: string;
    book_id: string;
    title: string;
    position: number;
    text: string;
    updated_at: string;
  }>(`select id, book_id, title, position, text, updated_at
      from chapters order by id asc`);
  return result.rows.map((row) => ({
    id: row.id,
    bookId: row.book_id,
    title: row.title,
    position: row.position,
    text: row.text,
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}

async function sheetRows(app: TestApp): Promise<unknown[]> {
  const result = await app.database.pool.query<Record<string, unknown>>(
    `select id, owner_id, title, raw_text, formatted_text, state, format_status,
            target_book_id, target_chapter_id, confirmed_at,
            confirmed_chapter_id, confirmed_variant, confirmed_added_words,
            deleted_at, updated_at
     from dictation_texts order by id asc`,
  );
  return result.rows.map((row) => ({
    ...row,
    confirmed_at: row["confirmed_at"] === null ? null : new Date(String(row["confirmed_at"])).toISOString(),
    deleted_at: row["deleted_at"] === null ? null : new Date(String(row["deleted_at"])).toISOString(),
    updated_at: new Date(String(row["updated_at"])).toISOString(),
  }));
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

function parseJson(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    return JSON.parse(value) as Record<string, unknown>;
  }
  return value as Record<string, unknown>;
}

describe("TMA: прикрепление листа и откат операций (011/T-007)", () => {
  let app: TestApp;
  let server: TestServer | undefined;
  let attachments: AttachmentService;
  let dictationTexts: DictationTextService;
  let aliceId: string;
  let bobId: string;
  let serviceNow: number;
  let serviceLogs: LogEntry[];
  const servers: TestServer[] = [];

  function buildAttachments(options: {
    chapterService?: typeof app.chapters;
    now?: () => Date;
    logger?: ReturnType<typeof createRecordingLogger>;
  } = {}): AttachmentService {
    return createAttachmentService({
      texts: app.repositories.dictationTexts,
      books: app.repositories.books,
      chapters: app.repositories.chapters,
      chapterService: options.chapterService ?? app.chapters,
      operations: app.repositories.contentOperations,
      transactions: app.transactions,
      logger: options.logger ?? createRecordingLogger(serviceLogs),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  }

  async function start(options: {
    attachments?: AttachmentService | null;
    dictationTexts?: DictationTextService;
  } = {}): Promise<TestServer> {
    const started = await startTestServer({
      app,
      config: testConfig(),
      now: () => NOW_MS,
      ...(options.attachments === undefined
        ? { attachments }
        : options.attachments === null
          ? {}
          : { attachments: options.attachments }),
      dictationTexts: options.dictationTexts ?? dictationTexts,
    });
    servers.push(started);
    server = started;
    return started;
  }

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
    attachments = buildAttachments({
      now: () => new Date(serviceNow),
    });
    dictationTexts = createDictationTextService({
      texts: app.repositories.dictationTexts,
      chapters: app.chapters,
      logger: createRecordingLogger(),
      now: () => new Date(NOW_MS),
    });
    await start();
  });

  afterEach(async () => {
    for (const item of servers.splice(0)) {
      await item.close();
    }
    server = undefined;
    await app.close();
  });

  function currentServer(): TestServer {
    if (server === undefined) {
      throw new Error("тестовый сервер не запущен");
    }
    return server;
  }

  it("прикрепляет лист к существующей главе: абзацы, подтверждение, лента, операция 24 ч и логи", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(app, aliceId, book.id, "Глава 1", CHAPTER_SECRET);
    await app.chapters.setActiveChapter(aliceId, chapter.id);
    const sheet = await seedSheet(app, aliceId, {
      rawText: "Первый абзац листа.\n\n\n\nВторой абзац листа.",
      title: "Мой лист",
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    expect(await activeTexts(currentServer())).toEqual([sheet.id]);

    const response = await attach(
      currentServer(),
      {
        textId: sheet.id,
        variant: "raw",
        target: { kind: "chapter", chapterId: chapter.id },
      },
      { key: randomUUID() },
    );

    expect(response.status).toBe(200);
    const body = await readContract(attachSheetResponseSchema, response);
    expect(Object.keys(body).sort()).toEqual([
      "book",
      "chapter",
      "created",
      "operationId",
      "text",
    ].sort());
    expect(body.created).toEqual({ book: false, chapter: false });
    expect(body.chapter).toMatchObject({
      id: chapter.id,
      title: "Глава 1",
      position: 0,
      text: `${CHAPTER_SECRET}\n\nПервый абзац листа.\n\nВторой абзац листа.`,
    });
    expect(body.book).toMatchObject({
      id: book.id,
      title: "Роман",
      isActive: true,
    });
    expect(body.text).toMatchObject({
      id: sheet.id,
      title: "Мой лист",
      rawText: "",
      formattedText: null,
    });
    const serialized = JSON.stringify(body);
    for (const forbidden of ["ownerId", aliceId]) {
      expect(serialized).not.toContain(forbidden);
    }

    // Лист подтверждён и исчез из активной ленты; глава дописана один раз.
    expect(await activeTexts(currentServer())).toEqual([]);
    const storedSheet = await app.repositories.dictationTexts.findById(
      aliceId,
      sheet.id,
    );
    expect(storedSheet).toMatchObject({
      confirmedChapterId: chapter.id,
      confirmedVariant: "raw",
      confirmedAddedWords: 6,
      rawText: "",
      formattedText: null,
    });
    expect(storedSheet?.confirmedAt?.toISOString()).toBe(
      new Date(serviceNow).toISOString(),
    );
    expect(await chapterText(app, aliceId, chapter.id)).toBe(
      `${CHAPTER_SECRET}\n\nПервый абзац листа.\n\nВторой абзац листа.`,
    );

    // Активные настройки не изменились.
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(book.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, book.id),
    ).toBe(chapter.id);

    // Операция `attach` со снимками before/after и сроком 24 часа.
    expect(await countRows(app, "content_operations")).toBe(1);
    const row = await operationRow(app, body.operationId);
    expect(row["owner_id"]).toBe(aliceId);
    expect(row["kind"]).toBe("attach");
    expect(row["text_id"]).toBe(sheet.id);
    expect(row["undone_at"]).toBeNull();
    const createdIds = row["created_ids"];
    expect(
      typeof createdIds === "string" ? JSON.parse(createdIds) : createdIds,
    ).toEqual([]);
    const before = parseJson(row["before"]);
    const after = parseJson(row["after"]);
    const beforeSheet = before["sheet"] as Record<string, unknown>;
    const afterSheet = after["sheet"] as Record<string, unknown>;
    const beforeChapter = before["chapter"] as Record<string, unknown>;
    const afterChapter = after["chapter"] as Record<string, unknown>;
    expect(beforeSheet).toMatchObject({
      id: sheet.id,
      rawText: sheet.rawText,
      state: "unconfirmed",
      title: "Мой лист",
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    expect(afterSheet).toMatchObject({
      id: sheet.id,
      rawText: "",
      formattedText: null,
      confirmedChapterId: chapter.id,
      confirmedVariant: "raw",
    });
    expect(beforeChapter).toMatchObject({
      id: chapter.id,
      text: CHAPTER_SECRET,
    });
    expect(afterChapter).toMatchObject({
      id: chapter.id,
      text: `${CHAPTER_SECRET}\n\nПервый абзац листа.\n\nВторой абзац листа.`,
    });
    expect(before["active"]).toEqual({
      activeBookId: book.id,
      bookActiveChapterId: chapter.id,
    });
    expect(after["target"]).toEqual({
      kind: "chapter",
      chapterId: chapter.id,
      bookId: book.id,
    });
    const createdAt = new Date(String(row["created_at"])).getTime();
    const expiresAt = new Date(String(row["expires_at"])).getTime();
    expect(expiresAt - createdAt).toBe(CONTENT_OPERATION_TTL_MS);

    // В логах нет текста листа/главы, initData и названий.
    const logs = JSON.stringify([...serviceLogs, ...currentServer().logs]);
    for (const forbidden of [
      "Первый абзац листа",
      "Второй абзац листа",
      CHAPTER_SECRET,
      SHEET_SECRET,
      "Мой лист",
      "Роман",
      initDataFor(ALICE),
    ]) {
      expect(logs, forbidden).not.toContain(forbidden);
    }
    expect(
      currentServer().logs.some(
        (entry) =>
          entry.fields["method"] === "POST" &&
          entry.fields["route"] === "/api/attachments" &&
          entry.fields["status"] === 200,
      ),
    ).toBe(true);
  });

  it("variant formatted пишет formatted_text, а неготовый formatted даёт 409 format_not_ready без изменений", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(app, aliceId, book.id, "Глава 1", "Начало.");
    const ready = await seedSheet(app, aliceId, {
      rawText: "Сырой текст листа.",
      formattedText: "Готовый абзац.\n\nВторой готовый абзац.",
      state: "draft",
    });

    const response = await attach(
      currentServer(),
      {
        textId: ready.id,
        variant: "formatted",
        target: { kind: "chapter", chapterId: chapter.id },
      },
      { key: randomUUID() },
    );
    expect(response.status).toBe(200);
    const body = await readContract(attachSheetResponseSchema, response);
    expect(body.chapter.text).toBe(
      "Начало.\n\nГотовый абзац.\n\nВторой готовый абзац.",
    );
    const stored = await app.repositories.dictationTexts.findById(aliceId, ready.id);
    expect(stored).toMatchObject({
      confirmedVariant: "formatted",
      confirmedAddedWords: 5,
    });
    const row = await operationRow(app, body.operationId);
    const before = parseJson(row["before"]);
    expect((before["sheet"] as Record<string, unknown>)["formattedText"]).toBe(
      "Готовый абзац.\n\nВторой готовый абзац.",
    );

    // Неготовый `formatted`: лист остаётся активным, глава и операции не меняются.
    const notReady = await seedSheet(app, aliceId, { rawText: "Без формата." });
    const textBefore = await chapterText(app, aliceId, chapter.id);
    const failed = await attach(
      currentServer(),
      {
        textId: notReady.id,
        variant: "formatted",
        target: { kind: "chapter", chapterId: chapter.id },
      },
      { key: randomUUID() },
    );
    expect(failed.status).toBe(409);
    const failedBody = await jsonOf(failed);
    expect(errorOf(failedBody)).toEqual({
      code: "format_not_ready",
      message: "Отформатированный текст ещё не готов.",
    });
    expect(String(errorOf(failedBody)["message"])).toMatch(CYRILLIC);
    expect(await chapterText(app, aliceId, chapter.id)).toBe(textBefore);
    expect(await activeTexts(currentServer())).toEqual([notReady.id]);
    expect(await countRows(app, "content_operations")).toBe(1);
    expect(await countRows(app, "api_requests")).toBe(1);
  });

  it("не прикрепляет незакрытую часть записи: 404 без изменений главы и операции", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(
      app,
      aliceId,
      book.id,
      "Глава 1",
      "Исходный текст главы.",
    );
    const sheet = await seedSheet(app, aliceId, {
      rawText: "Текст незакрытой части.",
      state: "draft",
    });
    const session = await app.repositories.recordingSessions.create(aliceId, {
      createdAt: new Date(NOW_MS),
      expiresAt: new Date(NOW_MS + 24 * 60 * 60 * 1000),
    });
    await app.repositories.recordingChunks.create(aliceId, {
      sessionId: session.id,
      partIndex: 1,
      chunkIndex: 0,
      durationSec: 20,
      audioFileId: null,
      textId: sheet.id,
      status: "recognized",
      transcript: "Текст незакрытой части.",
      createdAt: new Date(NOW_MS),
      updatedAt: new Date(NOW_MS),
    });
    expect(await activeTexts(currentServer())).toEqual([]);

    const response = await attach(
      currentServer(),
      {
        textId: sheet.id,
        variant: "raw",
        target: { kind: "chapter", chapterId: chapter.id },
      },
      { key: randomUUID() },
    );
    expect(response.status).toBe(404);
    expect(errorOf(await jsonOf(response))).toEqual({
      code: "not_found",
      message: "Не найдено.",
    });
    expect(await chapterText(app, aliceId, chapter.id)).toBe(
      "Исходный текст главы.",
    );
    const stored = await app.repositories.dictationTexts.findById(
      aliceId,
      sheet.id,
    );
    expect(stored).toMatchObject({
      rawText: "Текст незакрытой части.",
      confirmedAt: null,
      confirmedVariant: null,
    });
    expect(await countRows(app, "content_operations")).toBe(0);
    expect(await activeTexts(currentServer())).toEqual([]);
  });

  it("newChapter: название листа, явный title с приоритетом и «Глава N»", async () => {
    const book = await seedBook(app, aliceId, "Книга");
    const first = await addChapter(app, aliceId, book.id, "Первая", "Первый текст.");
    await app.chapters.setActiveChapter(aliceId, first.id);

    // Без явного title новая глава получает название листа.
    const titled = await seedSheet(app, aliceId, {
      rawText: "Абзац один.\n\nАбзац два.",
      title: "Из листа",
    });
    const response = await attach(
      currentServer(),
      {
        textId: titled.id,
        variant: "raw",
        target: { kind: "newChapter", bookId: book.id },
      },
      { key: randomUUID() },
    );
    expect(response.status).toBe(200);
    const body = await readContract(attachSheetResponseSchema, response);
    expect(body.created).toEqual({ book: false, chapter: true });
    expect(body.chapter).toMatchObject({
      title: "Из листа",
      position: 1,
      text: "Абзац один.\n\nАбзац два.",
    });
    expect(body.book).toMatchObject({ id: book.id, title: "Книга" });
    expect(await app.repositories.chapters.getActiveChapterId(aliceId, book.id)).toBe(
      body.chapter.id,
    );
    const row = await operationRow(app, body.operationId);
    const createdIds = row["created_ids"];
    expect(
      typeof createdIds === "string" ? JSON.parse(createdIds) : createdIds,
    ).toEqual([body.chapter.id]);
    const before = parseJson(row["before"]);
    const after = parseJson(row["after"]);
    expect(before["chapter"]).toBeNull();
    expect((after["chapter"] as Record<string, unknown>)["id"]).toBe(body.chapter.id);
    expect(after["created"]).toEqual({ book: false, chapter: true });
    expect(after["active"]).toEqual({
      activeBookId: book.id,
      bookActiveChapterId: body.chapter.id,
    });
    expect(await activeTexts(currentServer())).toEqual([]);

    // Явный title важнее названия листа.
    const explicitSheet = await seedSheet(app, aliceId, {
      rawText: "Текст явной главы.",
      title: "Название из листа",
    });
    const explicit = await attach(
      currentServer(),
      {
        textId: explicitSheet.id,
        variant: "raw",
        target: {
          kind: "newChapter",
          bookId: book.id,
          title: "Явное название",
        },
      },
      { key: randomUUID() },
    );
    expect(explicit.status).toBe(200);
    const explicitBody = await readContract(attachSheetResponseSchema, explicit);
    expect(explicitBody.chapter).toMatchObject({
      title: "Явное название",
      position: 2,
    });

    // Без названия листа и без title — «Глава N» по порядковому номеру.
    const untitled = await seedSheet(app, aliceId, {
      rawText: "Текст главы три.",
      title: null,
    });
    const fallback = await attach(
      currentServer(),
      {
        textId: untitled.id,
        variant: "raw",
        target: { kind: "newChapter", bookId: book.id },
      },
      { key: randomUUID() },
    );
    expect(fallback.status).toBe(200);
    const fallbackBody = await readContract(attachSheetResponseSchema, fallback);
    expect(fallbackBody.chapter).toMatchObject({
      title: "Глава 4",
      position: 3,
    });

    // Позиции книги непрерывны 0…N-1.
    const chapters = await app.repositories.chapters.listByBook(aliceId, book.id);
    expect(chapters.map((item) => [item.title, item.position])).toEqual([
      ["Первая", 0],
      ["Из листа", 1],
      ["Явное название", 2],
      ["Глава 4", 3],
    ]);
  });

  it("newBook: «Моя первая книга» и первая глава — название листа, «Глава 1» или явные названия", async () => {
    expect(await app.books.listBooks(aliceId)).toMatchObject({
      books: [],
      activeBookId: null,
    });

    // Сценарий «книг ещё нет»: книга по умолчанию и глава — название листа.
    const sheet = await seedSheet(app, aliceId, {
      rawText: "Первый абзац книги.\n\nВторой абзац книги.",
      title: "Моя первая глава",
    });
    const response = await attach(
      currentServer(),
      {
        textId: sheet.id,
        variant: "raw",
        target: { kind: "newBook" },
      },
      { key: randomUUID() },
    );
    expect(response.status).toBe(200);
    const body = await readContract(attachSheetResponseSchema, response);
    expect(body.created).toEqual({ book: true, chapter: true });
    expect(body.book).toMatchObject({
      title: DEFAULT_FIRST_BOOK_TITLE,
      isActive: true,
    });
    expect(body.chapter).toMatchObject({
      title: "Моя первая глава",
      position: 0,
      text: "Первый абзац книги.\n\nВторой абзац книги.",
    });
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(body.book?.id);

    // Второй автор без книг и без названия листа: «Моя первая книга» и «Глава 1».
    const bobSheet = await seedSheet(app, bobId, {
      rawText: "Бобов текст.",
      title: null,
    });
    const bobResponse = await attach(
      currentServer(),
      {
        textId: bobSheet.id,
        variant: "raw",
        target: { kind: "newBook" },
      },
      { key: randomUUID(), telegramId: BOB },
    );
    expect(bobResponse.status).toBe(200);
    const bobBody = await readContract(attachSheetResponseSchema, bobResponse);
    expect(bobBody.book).toMatchObject({ title: DEFAULT_FIRST_BOOK_TITLE });
    expect(bobBody.chapter).toMatchObject({ title: "Глава 1", position: 0 });

    // Явные bookTitle/chapterTitle имеют приоритет над названием листа.
    const explicitSheet = await seedSheet(app, aliceId, {
      rawText: "Текст явной книги.",
      title: "Название из листа",
    });
    const explicit = await attach(
      currentServer(),
      {
        textId: explicitSheet.id,
        variant: "raw",
        target: {
          kind: "newBook",
          bookTitle: "Явная книга",
          chapterTitle: "Явная глава",
        },
      },
      { key: randomUUID() },
    );
    expect(explicit.status).toBe(200);
    const explicitBody = await readContract(attachSheetResponseSchema, explicit);
    expect(explicitBody.book).toMatchObject({
      title: "Явная книга",
      isActive: true,
    });
    expect(explicitBody.chapter).toMatchObject({
      title: "Явная глава",
      position: 0,
    });

    // Чужая книга первого автора не попала в данные второго.
    const bobBooks = await app.books.listBooks(bobId);
    expect(bobBooks.books).toHaveLength(1);
    expect(bobBooks.books[0]?.title).toBe(DEFAULT_FIRST_BOOK_TITLE);
    expect(await activeTexts(currentServer())).toEqual([]);
  });

  it("повтор с тем же Idempotency-Key возвращает тот же результат без дублей", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(app, aliceId, book.id, "Глава 1", "Начало.");
    const sheet = await seedSheet(app, aliceId, {
      rawText: "Дописанный абзац.",
    });
    const key = randomUUID();
    const request = {
      textId: sheet.id,
      variant: "raw",
      target: { kind: "chapter", chapterId: chapter.id },
    };

    const firstResponse = await attach(currentServer(), request, { key });
    expect(firstResponse.status).toBe(200);
    const firstRaw = await firstResponse.json();
    const first = attachSheetResponseSchema.parse(firstRaw);
    expect(await countRows(app, "content_operations")).toBe(1);
    expect(await countRows(app, "api_requests")).toBe(1);

    const repeatedResponse = await attach(currentServer(), request, { key });
    expect(repeatedResponse.status).toBe(200);
    expect(await jsonOf(repeatedResponse)).toEqual(firstRaw);
    expect(await countRows(app, "content_operations")).toBe(1);
    expect(await countRows(app, "api_requests")).toBe(1);
    expect(await chapterText(app, aliceId, chapter.id)).toBe(
      "Начало.\n\nДописанный абзац.",
    );
    expect(await activeTexts(currentServer())).toEqual([]);

    // Другой ключ на уже подтверждённый лист — 409, без второй операции.
    const secondKey = await attach(currentServer(), request, {
      key: randomUUID(),
    });
    expect(secondKey.status).toBe(409);
    expect(errorOf(await jsonOf(secondKey))).toEqual({
      code: "sheet_confirmed",
      message: ATTACHMENT_SHEET_CONFIRMED_MESSAGE,
    });
    expect(await countRows(app, "content_operations")).toBe(1);
    expect(await chapterText(app, aliceId, chapter.id)).toBe(
      "Начало.\n\nДописанный абзац.",
    );
    expect(first.chapter.id).toBe(chapter.id);
  });

  it("ошибки, чужие id и конфликты не меняют данные", async () => {
    const aliceBook = await seedBook(app, aliceId, "Книга Алисы");
    const aliceChapter = await addChapter(
      app,
      aliceId,
      aliceBook.id,
      "Глава Алисы",
      "Текст Алисы.",
    );
    const bobBook = await seedBook(app, bobId, "Книга Боба");
    const bobChapter = await addChapter(
      app,
      bobId,
      bobBook.id,
      "Глава Боба",
      "Текст Боба.",
    );
    const aliceSheet = await seedSheet(app, aliceId, {
      rawText: "Активный лист Алисы.",
    });
    await seedSheet(app, bobId, { rawText: "Активный лист Боба." });
    const deletedSheet = await seedSheet(app, aliceId, {
      rawText: "Удалённый лист.",
    });
    await app.repositories.dictationTexts.softDelete(
      aliceId,
      deletedSheet.id,
      new Date(NOW_MS),
    );
    const chaptersBefore = await chapterRows(app);
    const sheetsBefore = await sheetRows(app);
    // Без Idempotency-Key и с невалидным телом — 400 без side-effect.
    const noKey = await attach(currentServer(), {
      textId: aliceSheet.id,
      variant: "raw",
      target: { kind: "chapter", chapterId: aliceChapter.id },
    });
    expect(noKey.status).toBe(400);
    expect(errorOf(await jsonOf(noKey))).toEqual({
      code: "validation_error",
      message: "Не хватает ключа идемпотентности.",
    });

    const invalidBodies: { body: unknown; message?: string }[] = [
      { body: {} },
      { body: null },
      {
        body: {
          textId: "not-a-uuid",
          variant: "raw",
          target: { kind: "chapter", chapterId: aliceChapter.id },
        },
        message: "Некорректный идентификатор текста.",
      },
      {
        body: {
          textId: aliceSheet.id,
          variant: "raw",
          target: { kind: "unknown" },
        },
        message: "Выберите, куда прикрепить лист.",
      },
      {
        body: {
          textId: aliceSheet.id,
          variant: "raw",
          target: { kind: "chapter", chapterId: "bad" },
        },
        message: "Некорректный идентификатор главы.",
      },
      {
        body: {
          textId: aliceSheet.id,
          variant: "raw",
          target: { kind: "newChapter", bookId: aliceBook.id, title: "   " },
        },
        message: CHAPTER_TITLE_REQUIRED_MESSAGE,
      },
      {
        body: {
          textId: aliceSheet.id,
          variant: "raw",
          target: { kind: "newBook", bookTitle: "   " },
        },
        message: BOOK_TITLE_REQUIRED_MESSAGE,
      },
    ];
    for (const { body: requestBody, message } of invalidBodies) {
      const response = await attach(currentServer(), requestBody, {
        key: randomUUID(),
      });
      expect(response.status, JSON.stringify(requestBody)).toBe(400);
      const error = errorOf(await jsonOf(response));
      expect(error.code, JSON.stringify(requestBody)).toBe("validation_error");
      if (message !== undefined) {
        expect(error.message, JSON.stringify(requestBody)).toBe(message);
      }
      expect(String(error.message)).toMatch(CYRILLIC);
    }

    // Чужие, несуществующие и удалённые цели/листы — 404 без изменений.
    const notFoundCases: { body: unknown; telegramId?: number }[] = [
      {
        // Чужая глава.
        body: {
          textId: aliceSheet.id,
          variant: "raw",
          target: { kind: "chapter", chapterId: bobChapter.id },
        },
      },
      {
        // Чужая книга для новой главы.
        body: {
          textId: aliceSheet.id,
          variant: "raw",
          target: { kind: "newChapter", bookId: bobBook.id },
        },
      },
      {
        // Несуществующая глава.
        body: {
          textId: aliceSheet.id,
          variant: "raw",
          target: { kind: "chapter", chapterId: randomUUID() },
        },
      },
      {
        // Удалённый лист.
        body: {
          textId: deletedSheet.id,
          variant: "raw",
          target: { kind: "chapter", chapterId: aliceChapter.id },
        },
      },
      {
        // Чужой лист (Боб пытается прикрепить лист Алисы).
        body: {
          textId: aliceSheet.id,
          variant: "raw",
          target: { kind: "chapter", chapterId: bobChapter.id },
        },
        telegramId: BOB,
      },
    ];
    const notFoundBodies: Record<string, unknown>[] = [];
    for (const [index, item] of notFoundCases.entries()) {
      const response = await attach(currentServer(), item.body, {
        key: randomUUID(),
        ...(item.telegramId === undefined ? {} : { telegramId: item.telegramId }),
      });
      expect(response.status, `случай ${index}`).toBe(404);
      const body = await jsonOf(response);
      expect(body, `случай ${index}`).toEqual({
        error: { code: "not_found", message: "Не найдено." },
      });
      notFoundBodies.push(body);
    }
    for (const body of notFoundBodies) {
      expect(body).toEqual(notFoundBodies[0]);
    }
    expect(JSON.stringify(notFoundBodies)).not.toContain("Активный лист");
    expect(JSON.stringify(notFoundBodies)).not.toContain(aliceChapter.id);
    expect(await chapterRows(app)).toEqual(chaptersBefore);
    expect(await sheetRows(app)).toEqual(sheetsBefore);
    expect(await countRows(app, "content_operations")).toBe(0);
    expect(await countRows(app, "api_requests")).toBe(0);

    // Уже подтверждённый лист (через прежний confirm) — 409 sheet_confirmed.
    const legacySheet = await seedSheet(app, aliceId, {
      rawText: "Лист для старого UI.",
    });
    const legacy = await postJson(
      currentServer(),
      `/api/dictation/texts/${legacySheet.id}/confirm`,
      { variant: "raw", chapterId: aliceChapter.id },
      { key: randomUUID() },
    );
    expect(legacy.status).toBe(200);
    const chapterAfterLegacy = await chapterText(app, aliceId, aliceChapter.id);
    const chaptersBeforeConfirmed = await chapterRows(app);
    const sheetsBeforeConfirmed = await sheetRows(app);
    const alreadyConfirmed = await attach(
      currentServer(),
      {
        textId: legacySheet.id,
        variant: "raw",
        target: { kind: "chapter", chapterId: aliceChapter.id },
      },
      { key: randomUUID() },
    );
    expect(alreadyConfirmed.status).toBe(409);
    expect(errorOf(await jsonOf(alreadyConfirmed))).toEqual({
      code: "sheet_confirmed",
      message: ATTACHMENT_SHEET_CONFIRMED_MESSAGE,
    });
    expect(await chapterRows(app)).toEqual(chaptersBeforeConfirmed);
    expect(await sheetRows(app)).toEqual(sheetsBeforeConfirmed);
    expect(await chapterText(app, aliceId, aliceChapter.id)).toBe(
      chapterAfterLegacy,
    );

    // Ошибочные запросы не изменили данные; операций attach не появилось.
    expect(await countRows(app, "content_operations")).toBe(0);
    expect(await countRows(app, "api_requests")).toBe(1);
    expect(await chapterText(app, bobId, bobChapter.id)).toBe("Текст Боба.");
  });

  it("chapter_busy: 409 без изменений, лист остаётся активным", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(app, aliceId, book.id, "Глава 1", "Начало.");
    const sheet = await seedSheet(app, aliceId, {
      rawText: "Не дописанный текст.",
    });
    await currentServer().close();
    servers.pop();
    const busyService = buildAttachments({
      now: () => new Date(serviceNow),
      chapterService: {
        ...app.chapters,
        async appendToChapter(
          ownerId: string,
          chapterId: string,
          _addition: string,
          _executor?: Parameters<typeof app.chapters.appendToChapter>[3],
        ): Promise<Chapter> {
          if (ownerId !== aliceId || chapterId !== chapter.id) {
            throw new NotFoundError("chapter", chapterId);
          }
          throw new ChapterBusyError();
        },
      },
    });
    await start({ attachments: busyService });

    const response = await attach(
      currentServer(),
      {
        textId: sheet.id,
        variant: "raw",
        target: { kind: "chapter", chapterId: chapter.id },
      },
      { key: randomUUID() },
    );
    expect(response.status).toBe(409);
    expect(errorOf(await jsonOf(response))).toEqual({
      code: "chapter_busy",
      message: CHAPTER_BUSY_MESSAGE,
    });
    expect(await chapterText(app, aliceId, chapter.id)).toBe("Начало.");
    expect(await activeTexts(currentServer())).toEqual([sheet.id]);
    expect(await countRows(app, "content_operations")).toBe(0);
    expect(await countRows(app, "api_requests")).toBe(0);
  });

  it("откат attach существующей главы: усекает текст, возвращает лист, повтор и already_undone", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(app, aliceId, book.id, "Глава 1", "Начало.");
    const otherBook = await seedBook(app, aliceId, "Другая книга");
    const otherChapter = await addChapter(
      app,
      aliceId,
      otherBook.id,
      "Другая глава",
      "Другой текст.",
    );
    await app.books.switchActiveBook(aliceId, book.id);
    await app.chapters.setActiveChapter(aliceId, chapter.id);
    const bobBook = await seedBook(app, bobId, "Книга Боба");
    const bobChapter = await addChapter(
      app,
      bobId,
      bobBook.id,
      "Глава Боба",
      "Бобов текст.",
    );
    const sheet = await seedSheet(app, aliceId, {
      rawText: "Сырой текст листа.",
      formattedText: "Готовый абзац.\n\nВторой готовый абзац.",
      state: "draft",
      title: "Лист с форматом",
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    const attached = await attach(
      currentServer(),
      {
        textId: sheet.id,
        variant: "formatted",
        target: { kind: "chapter", chapterId: chapter.id },
      },
      { key: randomUUID() },
    );
    expect(attached.status).toBe(200);
    const attachBody = await readContract(attachSheetResponseSchema, attached);
    expect(attachBody.chapter.text).toBe(
      "Начало.\n\nГотовый абзац.\n\nВторой готовый абзац.",
    );

    const key = randomUUID();
    const undone = await undo(currentServer(), attachBody.operationId, { key });
    expect(undone.status).toBe(200);
    const undoBody = await readContract(undoOperationResponseSchema, undone);
    expect(undoBody.operationId).toBe(attachBody.operationId);
    expect(undoBody.kind).toBe("attach");
    expect(undoBody.chapter).toMatchObject({
      id: chapter.id,
      title: "Глава 1",
      text: "Начало.",
    });
    expect(undoBody.book).toMatchObject({ id: book.id, isActive: true });
    expect(undoBody.structure?.chapters.map((item) => [item.id, item.position])).toEqual([
      [chapter.id, 0],
    ]);
    expect(undoBody.text).toMatchObject({
      id: sheet.id,
      title: "Лист с форматом",
      rawText: "Сырой текст листа.",
      formattedText: "Готовый абзац.\n\nВторой готовый абзац.",
      state: "draft",
      formatStatus: "ready",
    });
    for (const forbidden of ["ownerId", aliceId]) {
      expect(JSON.stringify(undoBody)).not.toContain(forbidden);
    }

    // В БД: глава усечена, лист снова активен, операция помечена отменённой.
    expect(await chapterText(app, aliceId, chapter.id)).toBe("Начало.");
    const restoredSheet = await app.repositories.dictationTexts.findById(
      aliceId,
      sheet.id,
    );
    expect(restoredSheet).toMatchObject({
      rawText: "Сырой текст листа.",
      formattedText: "Готовый абзац.\n\nВторой готовый абзац.",
      state: "draft",
      formatStatus: "ready",
      title: "Лист с форматом",
      targetBookId: book.id,
      targetChapterId: chapter.id,
      confirmedAt: null,
      confirmedChapterId: null,
      confirmedVariant: null,
      confirmedAddedWords: null,
      deletedAt: null,
    });
    expect(await activeTexts(currentServer())).toEqual([sheet.id]);
    const opRow = await operationRow(app, attachBody.operationId);
    expect(opRow["undone_at"]).not.toBeNull();

    // Активные настройки и данные других книг/глав/второго автора сохранены.
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(book.id);
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, book.id),
    ).toBe(chapter.id);
    expect(await chapterText(app, aliceId, otherChapter.id)).toBe("Другой текст.");
    expect(await chapterText(app, bobId, bobChapter.id)).toBe("Бобов текст.");
    expect(await activeTexts(currentServer(), BOB)).toEqual([]);
    expect(
      (await app.books.listBooks(bobId)).books.map((item) => item.id),
    ).toEqual([bobBook.id]);
    // Повтор с тем же ключом возвращает сохранённый ответ без изменений.
    const undoneAtBefore = String(opRow["undone_at"]);
    const repeated = await undo(currentServer(), attachBody.operationId, { key });
    expect(repeated.status).toBe(200);
    expect(await jsonOf(repeated)).toEqual(
      JSON.parse(JSON.stringify(undoBody)),
    );
    expect(String((await operationRow(app, attachBody.operationId))["undone_at"])).toBe(
      undoneAtBefore,
    );
    expect(await chapterText(app, aliceId, chapter.id)).toBe("Начало.");

    // Новый ключ на уже отменённую операцию — 409 already_undone.
    const again = await undo(currentServer(), attachBody.operationId, {
      key: randomUUID(),
    });
    expect(again.status).toBe(409);
    expect(errorOf(await jsonOf(again))).toEqual({
      code: "already_undone",
      message: UNDO_OPERATION_ALREADY_UNDONE_MESSAGE,
    });
    expect(await chapterText(app, aliceId, chapter.id)).toBe("Начало.");
    expect(await activeTexts(currentServer())).toEqual([sheet.id]);
  });

  it("откат attach существующей главы: усечение идёт соединением транзакции и откатывается при сбое", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(app, aliceId, book.id, "Глава 1", "Начало.");
    const sheet = await seedSheet(app, aliceId, { rawText: "Дописанный абзац." });
    const statements: RecordedStatement[] = [];
    const database = createRecordingDatabase(app.database.pool, statements);
    const repositories = createRepositories(database);
    const transactions = createTransactionRunner(database);
    const service = createAttachmentService({
      texts: repositories.dictationTexts,
      books: repositories.books,
      chapters: repositories.chapters,
      chapterService: app.chapters,
      operations: repositories.contentOperations,
      transactions,
      logger: createRecordingLogger(serviceLogs),
      now: () => new Date(serviceNow),
    });
    const attached = await service.attach(aliceId, {
      textId: sheet.id,
      variant: "raw",
      target: { kind: "chapter", chapterId: chapter.id },
    });
    statements.length = 0;

    // Сбой после усечения текста (конфликт восстановления листа) обязан
    // откатить всю транзакцию, включая update главы.
    const failingTexts: DictationTextRepository = {
      ...repositories.dictationTexts,
      async restoreConfirmation() {
        return null;
      },
    };
    const failingService = createAttachmentService({
      texts: failingTexts,
      books: repositories.books,
      chapters: repositories.chapters,
      chapterService: app.chapters,
      operations: repositories.contentOperations,
      transactions,
      logger: createRecordingLogger(serviceLogs),
      now: () => new Date(serviceNow),
    });
    await expect(
      failingService.undo(aliceId, attached.operationId),
    ).rejects.toBeInstanceOf(UndoConflictError);

    const texts = statements.map((item) => item.text);
    expect(texts[0]).toBe("begin");
    expect(texts.at(-1)).toBe("rollback");
    expect(texts).not.toContain("commit");
    const truncation = statements.find(
      (item) => item.text.includes("update chapters") && item.text.includes("set text = $1"),
    );
    expect(truncation?.source).toBe("transaction");
    expect(truncation?.text).toContain("updated_at = $6");
    // pg-mem не откатывает изменения (`rollback` там не настоящий), поэтому
    // отсутствие усечения после сбоя на живой базе проверяет opt-in live-тест;
    // здесь доказано, что запись шла в той же транзакции и откат вызван.
  });

  it("updateTextIfCurrent: гонка по updated_at между чтением и update не перезаписывает текст", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(app, aliceId, book.id, "Глава 1", "Начало.");
    let bumped = false;
    const racing: SqlExecutor = {
      async query<Row extends QueryRow = QueryRow>(text: string, values?: unknown[]) {
        if (!bumped && text.includes("update chapters") && text.includes("set text")) {
          bumped = true;
          // Версия меняется между чтением и update: CAS по `updated_at` в
          // условии `where` обязан не дать перезаписать текст.
          await app.database.pool.query(
            "update chapters set updated_at = $1 where id = $2",
            [new Date(chapter.updatedAt.getTime() + 50), chapter.id],
          );
        }
        return app.database.pool.query<Row>(text, values);
      },
    };
    const updated = await app.repositories.chapters.updateTextIfCurrent(
      aliceId,
      chapter.id,
      chapter.text,
      chapter.updatedAt,
      "Новый текст.",
      new Date(chapter.updatedAt.getTime() + 100),
      racing,
    );
    expect(bumped).toBe(true);
    expect(updated).toBeNull();
    expect(await chapterText(app, aliceId, chapter.id)).toBe("Начало.");
  });

  it("откат attach новой главы: удаляет её, перенумеровывает книгу и возвращает активную главу", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const first = await addChapter(app, aliceId, book.id, "Первая", "Первый.");
    const second = await addChapter(app, aliceId, book.id, "Вторая", "Второй.");
    await app.chapters.setActiveChapter(aliceId, first.id);
    const sheet = await seedSheet(app, aliceId, {
      rawText: "Текст новой главы.",
      title: "Новая глава",
    });
    const attached = await attach(
      currentServer(),
      {
        textId: sheet.id,
        variant: "raw",
        target: { kind: "newChapter", bookId: book.id },
      },
      { key: randomUUID() },
    );
    expect(attached.status).toBe(200);
    const attachBody = await readContract(attachSheetResponseSchema, attached);
    const createdChapterId = attachBody.chapter.id;
    expect(attachBody.chapter.position).toBe(2);
    expect(await app.repositories.chapters.getActiveChapterId(aliceId, book.id)).toBe(
      createdChapterId,
    );

    const undone = await undo(currentServer(), attachBody.operationId, {
      key: randomUUID(),
    });
    expect(undone.status).toBe(200);
    const body = await readContract(undoOperationResponseSchema, undone);
    expect(body.kind).toBe("attach");
    expect(body.chapter).toBeNull();
    expect(body.book).toMatchObject({ id: book.id, isActive: true });
    expect(body.structure).toMatchObject({
      activeChapterId: first.id,
      chapters: [
        { id: first.id, title: "Первая", position: 0 },
        { id: second.id, title: "Вторая", position: 1 },
      ],
    });
    expect(body.text).toMatchObject({
      id: sheet.id,
      rawText: "Текст новой главы.",
      title: "Новая глава",
    });
    expect(
      (await app.repositories.chapters.listByBook(aliceId, book.id)).map(
        (item) => [item.id, item.position],
      ),
    ).toEqual([
      [first.id, 0],
      [second.id, 1],
    ]);
    expect(
      await app.repositories.chapters.findById(aliceId, createdChapterId),
    ).toBeNull();
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, book.id),
    ).toBe(first.id);
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(book.id);
    expect(await activeTexts(currentServer())).toEqual([sheet.id]);

    // Книга без глав: после отката активная глава сбрасывается в null.
    const emptyBook = await seedBook(app, aliceId, "Пустая книга");
    await app.repositories.chapters.setActiveChapterId(aliceId, emptyBook.id, null);
    const secondSheet = await seedSheet(app, aliceId, {
      rawText: "Единственная глава.",
    });
    const secondAttach = await attach(
      currentServer(),
      {
        textId: secondSheet.id,
        variant: "raw",
        target: { kind: "newChapter", bookId: emptyBook.id, title: "Одна" },
      },
      { key: randomUUID() },
    );
    expect(secondAttach.status).toBe(200);
    const secondBody = await readContract(attachSheetResponseSchema, secondAttach);
    const secondUndo = await undo(currentServer(), secondBody.operationId, {
      key: randomUUID(),
    });
    expect(secondUndo.status).toBe(200);
    const secondUndoBody = await readContract(undoOperationResponseSchema, secondUndo);
    expect(secondUndoBody.structure).toMatchObject({
      chapters: [],
      activeChapterId: null,
      totalWords: 0,
    });
    expect(
      await app.repositories.chapters.getActiveChapterId(aliceId, emptyBook.id),
    ).toBeNull();
  });

  it("откат attach новой книги: удаляет книгу и главу, возвращает активную книгу и лист", async () => {
    // Сценарий «книг ещё нет»: после отката книг снова нет, активная — null.
    const firstSheet = await seedSheet(app, aliceId, {
      rawText: "Текст первой книги.",
      title: "Первая глава",
    });
    const firstAttach = await attach(
      currentServer(),
      {
        textId: firstSheet.id,
        variant: "raw",
        target: { kind: "newBook" },
      },
      { key: randomUUID() },
    );
    expect(firstAttach.status).toBe(200);
    const firstBody = await readContract(attachSheetResponseSchema, firstAttach);
    const firstBookId = firstBody.book?.id;
    expect(firstBookId).toBeDefined();
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(firstBookId);
    expect(await countRows(app, "books")).toBe(1);
    expect(await countRows(app, "chapters")).toBe(1);

    const firstUndo = await undo(currentServer(), firstBody.operationId, {
      key: randomUUID(),
    });
    expect(firstUndo.status).toBe(200);
    const firstUndoBody = await readContract(undoOperationResponseSchema, firstUndo);
    expect(firstUndoBody).toMatchObject({
      kind: "attach",
      chapter: null,
      book: null,
      structure: null,
    });
    expect(firstUndoBody.text).toMatchObject({
      id: firstSheet.id,
      rawText: "Текст первой книги.",
    });
    expect(await countRows(app, "books")).toBe(0);
    expect(await countRows(app, "chapters")).toBe(0);
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBeNull();
    expect(await activeTexts(currentServer())).toEqual([firstSheet.id]);

    // Если до операции уже была активная книга, после отката она снова активна.
    const previousBook = await seedBook(app, aliceId, "Прежняя книга");
    const previousChapter = await addChapter(
      app,
      aliceId,
      previousBook.id,
      "Прежняя глава",
      "Прежний текст.",
    );
    await app.chapters.setActiveChapter(aliceId, previousChapter.id);
    const secondSheet = await seedSheet(app, aliceId, {
      rawText: "Текст новой книги.",
      title: "Новая первая глава",
    });
    const secondAttach = await attach(
      currentServer(),
      {
        textId: secondSheet.id,
        variant: "raw",
        target: {
          kind: "newBook",
          bookTitle: "Новая книга",
          chapterTitle: "Новая глава",
        },
      },
      { key: randomUUID() },
    );
    expect(secondAttach.status).toBe(200);
    const secondBody = await readContract(attachSheetResponseSchema, secondAttach);
    const newBookId = secondBody.book?.id;
    expect(newBookId).toBeDefined();
    expect(newBookId).not.toBe(previousBook.id);
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(newBookId);

    const secondUndo = await undo(currentServer(), secondBody.operationId, {
      key: randomUUID(),
    });
    expect(secondUndo.status).toBe(200);
    const secondUndoBody = await readContract(undoOperationResponseSchema, secondUndo);
    expect(secondUndoBody.chapter).toBeNull();
    expect(secondUndoBody.book).toMatchObject({
      id: previousBook.id,
      title: "Прежняя книга",
      isActive: true,
    });
    expect(secondUndoBody.structure).toMatchObject({
      activeChapterId: previousChapter.id,
      chapters: [{ id: previousChapter.id, position: 0 }],
    });
    expect(secondUndoBody.text).toMatchObject({
      id: secondSheet.id,
      rawText: "Текст новой книги.",
    });
    expect(await app.repositories.books.findById(aliceId, newBookId ?? "")).toBeNull();
    expect(await app.repositories.books.getActiveBookId(aliceId)).toBe(previousBook.id);
    expect(await chapterText(app, aliceId, previousChapter.id)).toBe("Прежний текст.");
    expect((await activeTexts(currentServer())).sort()).toEqual(
      [firstSheet.id, secondSheet.id].sort(),
    );
  });

  it("откат attach новой книги: добавленная после операции глава даёт undo_conflict и не удаляет книгу", async () => {
    const sheet = await seedSheet(app, aliceId, {
      rawText: "Текст новой книги.",
      title: "Первая глава",
    });
    const attached = await attach(
      currentServer(),
      {
        textId: sheet.id,
        variant: "raw",
        target: { kind: "newBook" },
      },
      { key: randomUUID() },
    );
    expect(attached.status).toBe(200);
    const attachBody = await readContract(attachSheetResponseSchema, attached);
    const createdBookId = attachBody.book?.id;
    expect(createdBookId).toBeDefined();
    if (createdBookId === undefined) {
      throw new Error("книга не создана");
    }
    const createdChapterId = attachBody.chapter.id;
    const extraChapter = await addChapter(
      app,
      aliceId,
      createdBookId,
      "Посторонняя глава",
      "Чужой текст.",
    );
    // Возвращаем активную главу к созданной операцией: откат должен увидеть
    // именно изменившийся состав книги, а не активные настройки.
    await app.chapters.setActiveChapter(aliceId, createdChapterId);

    const conflict = await undo(currentServer(), attachBody.operationId, {
      key: randomUUID(),
    });
    expect(conflict.status).toBe(409);
    expect(errorOf(await jsonOf(conflict))).toEqual({
      code: "undo_conflict",
      message: UNDO_OPERATION_CONFLICT_MESSAGE,
    });
    expect(
      await app.repositories.books.findById(aliceId, createdBookId),
    ).toMatchObject({ id: createdBookId });
    expect(
      (await app.repositories.chapters.listByBook(aliceId, createdBookId)).map(
        (item) => item.id,
      ),
    ).toEqual([createdChapterId, extraChapter.id]);
    expect(await activeTexts(currentServer())).toEqual([]);
    expect((await operationRow(app, attachBody.operationId))["undone_at"]).toBeNull();
  });

  it("undo_conflict после правки: глава, созданная глава и лист не откатываются", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(app, aliceId, book.id, "Глава 1", "Начало.");
    const sheet = await seedSheet(app, aliceId, { rawText: "Дописанный абзац." });
    const attached = await attach(
      currentServer(),
      {
        textId: sheet.id,
        variant: "raw",
        target: { kind: "chapter", chapterId: chapter.id },
      },
      { key: randomUUID() },
    );
    expect(attached.status).toBe(200);
    const attachBody = await readContract(attachSheetResponseSchema, attached);
    expect(attachBody.chapter.text).toBe("Начало.\n\nДописанный абзац.");

    // Ручная правка главы после операции: текстовый CAS через PATCH.
    const edited = await fetch(
      `${currentServer().baseUrl}/api/chapters/${chapter.id}/text`,
      {
        method: "PATCH",
        headers: jsonHeaders({ key: randomUUID() }),
        body: JSON.stringify({
          expectedText: attachBody.chapter.text,
          expectedUpdatedAt: attachBody.chapter.updatedAt,
          scope: "chapter",
          text: "Изменённый текст.",
        }),
      },
    );
    expect(edited.status).toBe(200);

    const conflict = await undo(currentServer(), attachBody.operationId, {
      key: randomUUID(),
    });
    expect(conflict.status).toBe(409);
    expect(errorOf(await jsonOf(conflict))).toEqual({
      code: "undo_conflict",
      message: UNDO_OPERATION_CONFLICT_MESSAGE,
    });
    expect(await chapterText(app, aliceId, chapter.id)).toBe("Изменённый текст.");
    expect(await activeTexts(currentServer())).toEqual([]);
    expect((await operationRow(app, attachBody.operationId))["undone_at"]).toBeNull();

    // Созданная глава переименована после операции — откат новой главы конфликтует.
    const sheet2 = await seedSheet(app, aliceId, {
      rawText: "Текст новой главы.",
      title: "Новая глава",
    });
    const newChapterAttach = await attach(
      currentServer(),
      {
        textId: sheet2.id,
        variant: "raw",
        target: { kind: "newChapter", bookId: book.id },
      },
      { key: randomUUID() },
    );
    expect(newChapterAttach.status).toBe(200);
    const newChapterBody = await readContract(
      attachSheetResponseSchema,
      newChapterAttach,
    );
    const renamed = await fetch(
      `${currentServer().baseUrl}/api/chapters/${newChapterBody.chapter.id}`,
      {
        method: "PATCH",
        headers: jsonHeaders({ key: randomUUID() }),
        body: JSON.stringify({ title: "Переименованная" }),
      },
    );
    expect(renamed.status).toBe(200);
    const newChapterConflict = await undo(
      currentServer(),
      newChapterBody.operationId,
      { key: randomUUID() },
    );
    expect(newChapterConflict.status).toBe(409);
    expect(errorOf(await jsonOf(newChapterConflict))).toEqual({
      code: "undo_conflict",
      message: UNDO_OPERATION_CONFLICT_MESSAGE,
    });
    expect(
      await app.repositories.chapters.findById(aliceId, newChapterBody.chapter.id),
    ).toMatchObject({ title: "Переименованная", position: 1 });
    expect(
      (await operationRow(app, newChapterBody.operationId))["undone_at"],
    ).toBeNull();

    // Лист изменён после операции (например, прямая правка в БД) — тоже конфликт.
    const sheet3 = await seedSheet(app, aliceId, { rawText: "Третий лист." });
    const thirdAttach = await attach(
      currentServer(),
      {
        textId: sheet3.id,
        variant: "raw",
        target: { kind: "chapter", chapterId: chapter.id },
      },
      { key: randomUUID() },
    );
    expect(thirdAttach.status).toBe(200);
    const thirdBody = await readContract(attachSheetResponseSchema, thirdAttach);
    await app.database.pool.query(
      "update dictation_texts set title = $1 where id = $2",
      ["Подменённое название", sheet3.id],
    );
    const thirdConflict = await undo(currentServer(), thirdBody.operationId, {
      key: randomUUID(),
    });
    expect(thirdConflict.status).toBe(409);
    expect(errorOf(await jsonOf(thirdConflict))).toEqual({
      code: "undo_conflict",
      message: UNDO_OPERATION_CONFLICT_MESSAGE,
    });
    expect(
      await app.repositories.dictationTexts.findById(aliceId, sheet3.id),
    ).toMatchObject({ title: "Подменённое название" });
    expect(await activeTexts(currentServer())).toEqual([]);
  });

  it("undo_expired: после 24 часов операция не откатывается и данные не меняются", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(app, aliceId, book.id, "Глава 1", "Начало.");
    const sheet = await seedSheet(app, aliceId, { rawText: "Дописанный абзац." });
    const attached = await attach(
      currentServer(),
      {
        textId: sheet.id,
        variant: "raw",
        target: { kind: "chapter", chapterId: chapter.id },
      },
      { key: randomUUID() },
    );
    expect(attached.status).toBe(200);
    const attachBody = await readContract(attachSheetResponseSchema, attached);
    const chaptersBefore = await chapterRows(app);
    const sheetsBefore = await sheetRows(app);

    serviceNow = NOW_MS + CONTENT_OPERATION_TTL_MS;
    const expired = await undo(currentServer(), attachBody.operationId, {
      key: randomUUID(),
    });
    expect(expired.status).toBe(409);
    expect(errorOf(await jsonOf(expired))).toEqual({
      code: "undo_expired",
      message: UNDO_OPERATION_EXPIRED_MESSAGE,
    });
    expect(await chapterRows(app)).toEqual(chaptersBefore);
    expect(await sheetRows(app)).toEqual(sheetsBefore);
    expect(await chapterText(app, aliceId, chapter.id)).toBe(
      "Начало.\n\nДописанный абзац.",
    );
    expect(await activeTexts(currentServer())).toEqual([]);
    expect((await operationRow(app, attachBody.operationId))["undone_at"]).toBeNull();
    expect(await countRows(app, "api_requests")).toBe(1);
  });

  it("чужая и неизвестная операция — 404 без изменений данных владельца", async () => {
    const book = await seedBook(app, aliceId, "Роман");
    const chapter = await addChapter(app, aliceId, book.id, "Глава 1", "Начало.");
    const sheet = await seedSheet(app, aliceId, { rawText: "Дописанный абзац." });
    const attached = await attach(
      currentServer(),
      {
        textId: sheet.id,
        variant: "raw",
        target: { kind: "chapter", chapterId: chapter.id },
      },
      { key: randomUUID() },
    );
    expect(attached.status).toBe(200);
    const attachBody = await readContract(attachSheetResponseSchema, attached);
    const chaptersBefore = await chapterRows(app);
    const sheetsBefore = await sheetRows(app);

    const foreign = await undo(currentServer(), attachBody.operationId, {
      key: randomUUID(),
      telegramId: BOB,
    });
    const missing = await undo(currentServer(), randomUUID(), {
      key: randomUUID(),
    });
    const malformed = await undo(currentServer(), "not-a-uuid", {
      key: randomUUID(),
    });
    for (const response of [foreign, missing, malformed]) {
      expect(response.status).toBe(404);
      expect(errorOf(await jsonOf(response))).toEqual({
        code: "not_found",
        message: "Не найдено.",
      });
    }
    expect(await chapterRows(app)).toEqual(chaptersBefore);
    expect(await sheetRows(app)).toEqual(sheetsBefore);
    expect(await chapterText(app, aliceId, chapter.id)).toBe(
      "Начало.\n\nДописанный абзац.",
    );
    expect(await activeTexts(currentServer())).toEqual([]);
    expect((await operationRow(app, attachBody.operationId))["undone_at"]).toBeNull();
    // Неуспешные откаты освободили свои ключи; остался только ключ attach.
    expect(await countRows(app, "api_requests")).toBe(1);
  });

  it("маршруты отвечают 405 с Allow и 503 без сервиса", async () => {
    const getAttachments = await getJson(currentServer(), "/api/attachments");
    expect(getAttachments.status).toBe(405);
    expect(getAttachments.headers.get("allow")).toBe("POST");

    const getUndo = await getJson(
      currentServer(),
      `/api/operations/${randomUUID()}/undo`,
    );
    expect(getUndo.status).toBe(405);
    expect(getUndo.headers.get("allow")).toBe("POST");

    await currentServer().close();
    servers.pop();
    await start({ attachments: null });
    const unavailableAttach = await attach(
      currentServer(),
      {
        textId: randomUUID(),
        variant: "raw",
        target: { kind: "newBook" },
      },
      { key: randomUUID() },
    );
    expect(unavailableAttach.status).toBe(503);
    expect(errorOf(await jsonOf(unavailableAttach))).toEqual({
      code: "tma_unavailable",
      message: "Мини-приложение недоступно.",
    });
    const unavailableUndo = await undo(currentServer(), randomUUID(), {
      key: randomUUID(),
    });
    expect(unavailableUndo.status).toBe(503);
    expect(errorOf(await jsonOf(unavailableUndo))).toEqual({
      code: "tma_unavailable",
      message: "Мини-приложение недоступно.",
    });
  });
});
