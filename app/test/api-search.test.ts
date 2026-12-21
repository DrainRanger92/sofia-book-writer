/**
 * Прямой поиск «Стола» (specs/011-sofia-desk, T-010): `GET /api/search?q=…`.
 *
 * Тесты идут через настоящий HTTP-сервер на `pg-mem`, с подписанным `initData`
 * и без сети/токенов/LLM/ASR: проверяются группы листов/глав/книг, регистр,
 * пустой и слишком длинный запрос, сниппет/мета, изоляция двух авторов,
 * удалённые/подтверждённые листы, лимит/порядок, неизменность данных,
 * `503 tma_unavailable` при сбое БД и отсутствие утечек в логах.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SEARCH_QUERY_MAX_LENGTH,
  SEARCH_QUERY_TOO_LONG_MESSAGE,
  searchResponseSchema,
  type SearchResponse,
  type SearchSheetItem,
} from "../src/api/contracts.js";
import {
  SEARCH_GROUP_LIMIT,
  SEARCH_SNIPPET_MAX_LENGTH,
  SEARCH_SNIPPET_MAX_LINES,
} from "../src/domain/search.js";
import {
  TMA_UNAVAILABLE_MESSAGE,
} from "../src/http/api/errors.js";
import {
  createSearchService,
  type SearchService,
  type SearchServiceDeps,
} from "../src/services/search.js";
import { TEST_BOT_TOKEN, TEST_PUBLIC_URL, buildSignedInitData } from "./helpers/init-data.js";
import {
  startTestServer,
  testConfig,
  type TestServer,
} from "./helpers/http.js";
import {
  createAuthor,
  createTestApp,
  type TestApp,
} from "./helpers/services.js";

const NOW_MS = 1_820_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const ALICE = 960_001;
const BOB = 960_002;

function initDataFor(telegramId: number): string {
  return buildSignedInitData({
    authDate: NOW_SEC,
    userId: telegramId,
    firstName: "София",
    username: "sofia",
  });
}

interface RequestOptions {
  userId?: number;
}

interface JsonResult {
  status: number;
  body: unknown;
  text: string;
}

function errorCodeOf(body: unknown): string | undefined {
  return (body as { error?: { code?: string } } | null)?.error?.code;
}

function errorMessageOf(body: unknown): string | undefined {
  return (body as { error?: { message?: string } } | null)?.error?.message;
}

describe("HTTP API прямого поиска GET /api/search (T-010)", () => {
  let app: TestApp;
  const servers: TestServer[] = [];

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await server.close();
    }
    await app.close();
  });

  function searchService(
    overrides: Partial<SearchServiceDeps> = {},
  ): SearchService {
    return createSearchService({
      books: overrides.books ?? app.repositories.books,
      chapters: overrides.chapters ?? app.repositories.chapters,
      texts: overrides.texts ?? app.repositories.dictationTexts,
    });
  }

  async function start(
    options: { search?: SearchService | null } = {},
  ): Promise<TestServer> {
    const provided = options.search;
    const started = await startTestServer({
      app,
      config: testConfig(),
      now: () => NOW_MS,
      ...(provided === null
        ? {}
        : { search: provided ?? searchService() }),
    });
    servers.push(started);
    return started;
  }

  async function call(
    server: TestServer,
    path: string,
    options: RequestOptions = {},
  ): Promise<JsonResult> {
    const response = await fetch(`${server.baseUrl}${path}`, {
      headers: {
        origin: TEST_PUBLIC_URL,
        "x-telegram-init-data": initDataFor(options.userId ?? ALICE),
      },
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text === "" ? null : (JSON.parse(text) as unknown),
      text,
    };
  }

  async function search(
    server: TestServer,
    query: string,
    options: RequestOptions = {},
  ): Promise<SearchResponse> {
    const result = await call(
      server,
      `/api/search?q=${encodeURIComponent(query)}`,
      options,
    );
    expect(result.status).toBe(200);
    return searchResponseSchema.parse(result.body);
  }

  async function addChapterWithText(
    ownerId: string,
    bookId: string,
    title: string,
    text: string,
  ) {
    const added = await app.chapters.addChapter(ownerId, {
      title,
      bookId,
    });
    if (added.kind !== "created") {
      throw new Error("глава не создана");
    }
    const chapter = added.chapter;
    if (text === "") {
      return chapter;
    }
    const updated = await app.chapters.editChapterText(ownerId, chapter.id, {
      scope: "chapter",
      text,
      expectedText: chapter.text,
      expectedUpdatedAt: chapter.updatedAt,
    });
    if (updated.kind !== "updated") {
      throw new Error("текст главы не записан");
    }
    return updated.chapter;
  }

  async function addSheet(
    ownerId: string,
    input: {
      title?: string | null;
      rawText: string;
      formattedText?: string | null;
      targetBookId?: string | null;
      targetChapterId?: string | null;
      state?: "unconfirmed" | "draft";
      createdAt?: Date;
    },
  ) {
    return app.repositories.dictationTexts.create(ownerId, {
      rawText: input.rawText,
      formattedText: input.formattedText ?? null,
      targetBookId: input.targetBookId ?? null,
      targetChapterId: input.targetChapterId ?? null,
      title: input.title ?? null,
      state: input.state ?? "unconfirmed",
      formatStatus:
        typeof input.formattedText === "string" && input.formattedText !== ""
          ? "ready"
          : "idle",
      createdAt: input.createdAt ?? new Date(NOW_MS),
    });
  }

  async function setCreatedAt(
    table: "books" | "chapters" | "dictation_texts",
    id: string,
    date: Date,
  ): Promise<void> {
    await app.database.pool.query(
      `update ${table} set created_at = $1 where id = $2`,
      [date, id],
    );
  }

  it("ищет по активным листам, главам и книгам владельца без учёта регистра", async () => {
    const alice = await createAuthor(app, ALICE);
    const aliceBook = await app.books.createBook(alice.id, "Роман о Море");
    const aliceChapter = await addChapterWithText(
      alice.id,
      aliceBook.id,
      "Пролог",
      "Первый абзац главы.\n\nНа море шумели волны.",
    );
    const aliceChapterTitle = await addChapterWithText(
      alice.id,
      aliceBook.id,
      "Море в тумане",
      "Тихий берег.",
    );
    const sheetByTitle = await addSheet(alice.id, {
      title: "Письмо о Море",
      rawText: "Про поезд.",
      targetBookId: aliceBook.id,
      targetChapterId: aliceChapter.id,
      createdAt: new Date(NOW_MS + 1_000),
    });
    const sheetByRaw = await addSheet(alice.id, {
      title: null,
      rawText: "УСТАЛЫЙ путник смотрел на МОРЕ.",
      targetBookId: aliceBook.id,
      targetChapterId: aliceChapter.id,
      createdAt: new Date(NOW_MS + 2_000),
    });
    const sheetByFormatted = await addSheet(alice.id, {
      title: "Заметка",
      rawText: "сырой текст без совпадения.",
      formattedText: "На ВЕРАНДЕ шумел ветер.",
      targetBookId: aliceBook.id,
      targetChapterId: aliceChapter.id,
      state: "draft",
      createdAt: new Date(NOW_MS + 3_000),
    });

    const bob = await createAuthor(app, BOB);
    const bobBook = await app.books.createBook(bob.id, "МОРЕ БОБА");
    const bobChapter = await addChapterWithText(
      bob.id,
      bobBook.id,
      "Морская тайна Боба",
      "Чужое море и чужие волны.",
    );
    const bobSheet = await addSheet(bob.id, {
      title: "Море Боба",
      rawText: "СЕКРЕТ БОБА про море.",
      targetBookId: bobBook.id,
      targetChapterId: bobChapter.id,
      createdAt: new Date(NOW_MS + 4_000),
    });

    const server = await start();

    const bySea = await search(server, "море");
    expect(bySea.query).toBe("море");
    expect(new Set(bySea.groups.sheets.map((item) => item.id))).toEqual(
      new Set([sheetByTitle.id, sheetByRaw.id]),
    );
    expect(bySea.groups.sheets.map((item) => item.id)).toEqual([
      sheetByRaw.id,
      sheetByTitle.id,
    ]);
    expect(new Set(bySea.groups.chapters.map((item) => item.id))).toEqual(
      new Set([aliceChapter.id, aliceChapterTitle.id]),
    );
    expect(bySea.groups.books.map((item) => item.id)).toEqual([aliceBook.id]);

    const bySeaUpper = await search(server, "МОРЕ");
    expect(bySeaUpper.query).toBe("МОРЕ");
    expect(bySeaUpper.groups.sheets.map((item) => item.id)).toEqual([
      sheetByRaw.id,
      sheetByTitle.id,
    ]);
    expect(bySeaUpper.groups.chapters.map((item) => item.id)).toEqual(
      bySea.groups.chapters.map((item) => item.id),
    );
    expect(bySeaUpper.groups.books.map((item) => item.id)).toEqual([
      aliceBook.id,
    ]);

    expect((await search(server, "  море  ")).query).toBe("море");
    expect((await search(server, "ветер")).groups.sheets.map((item) => item.id)).toEqual([
      sheetByFormatted.id,
    ]);
    expect((await search(server, "ВОЛНЫ")).groups.chapters.map((item) => item.id)).toEqual([
      aliceChapter.id,
    ]);
    expect((await search(server, "пролог")).groups.chapters.map((item) => item.id)).toEqual([
      aliceChapter.id,
    ]);
    expect((await search(server, "роман")).groups.books.map((item) => item.id)).toEqual([
      aliceBook.id,
    ]);

    const empty = await search(server, "несуществующее-слово");
    expect(empty.groups).toEqual({ sheets: [], chapters: [], books: [] });

    const allItems = [
      ...bySea.groups.sheets,
      ...bySea.groups.chapters,
      ...bySea.groups.books,
    ];
    for (const item of allItems) {
      expect(item.semantic).toBe(false);
      expect(item.snippet.length).toBeGreaterThan(0);
      expect([...item.snippet].length).toBeLessThanOrEqual(
        SEARCH_SNIPPET_MAX_LENGTH,
      );
      expect(item.snippet.split("\n").length).toBeLessThanOrEqual(
        SEARCH_SNIPPET_MAX_LINES,
      );
    }
    const sheetByRawItem = bySea.groups.sheets.find(
      (item) => item.id === sheetByRaw.id,
    );
    expect(sheetByRawItem?.title).toBeNull();
    expect(sheetByRawItem?.snippet.toLowerCase()).toContain("море");

    const serialized = JSON.stringify(bySea);
    expect(serialized).not.toContain("ownerId");
    expect(serialized).not.toContain(alice.id);
    expect(serialized).not.toContain(bob.id);
    expect(serialized).not.toContain(bobBook.id);
    expect(serialized).not.toContain(bobChapter.id);
    expect(serialized).not.toContain(bobSheet.id);
    expect(serialized).not.toContain("БОБА");
    expect(serialized).not.toContain("Чужое море");
    expect(serialized).not.toContain("СЕКРЕТ БОБА");
  });

  it("отдаёт сниппет до 2 строк/~200 символов и мету по типу", async () => {
    const alice = await createAuthor(app, ALICE);
    const book = await app.books.createBook(alice.id, "Книга с мета");
    const firstChapter = await addChapterWithText(
      alice.id,
      book.id,
      "Море первая",
      "Первое слово и море тут.",
    );
    const secondChapter = await addChapterWithText(
      alice.id,
      book.id,
      "Вторая",
      "Ещё два слова.",
    );
    const longTail = "дальше ".repeat(50);
    const longRaw = `${"начало ".repeat(40)}\nВторая строка со словом ЕДИНОРОГ и ${longTail}\nТретья строка.`;
    const sheet = await addSheet(alice.id, {
      title: "Длинный лист",
      rawText: longRaw,
      targetBookId: book.id,
      targetChapterId: firstChapter.id,
      createdAt: new Date(NOW_MS),
    });
    const storedSheet = await app.repositories.dictationTexts.findById(
      alice.id,
      sheet.id,
    );
    if (storedSheet === null) {
      throw new Error("лист не сохранён");
    }
    const storedChapter = await app.repositories.chapters.findById(
      alice.id,
      firstChapter.id,
    );
    if (storedChapter === null) {
      throw new Error("глава не сохранена");
    }

    const server = await start();

    const sheetResponse = await search(server, "единорог");
    expect(sheetResponse.groups.sheets).toHaveLength(1);
    const sheetItem = sheetResponse.groups.sheets[0] as SearchSheetItem;
    expect(sheetItem.kind).toBe("sheet");
    expect(sheetItem.id).toBe(sheet.id);
    expect(sheetItem.title).toBe("Длинный лист");
    expect(sheetItem.semantic).toBe(false);
    expect([...sheetItem.snippet].length).toBeLessThanOrEqual(
      SEARCH_SNIPPET_MAX_LENGTH,
    );
    expect(sheetItem.snippet.split("\n").length).toBeLessThanOrEqual(
      SEARCH_SNIPPET_MAX_LINES,
    );
    expect(sheetItem.snippet.toLowerCase()).toContain("единорог");
    expect(sheetItem.meta).toEqual({
      createdAt: storedSheet.createdAt.toISOString(),
      updatedAt: storedSheet.updatedAt.toISOString(),
      bookId: book.id,
      bookTitle: "Книга с мета",
      chapterId: firstChapter.id,
      chapterTitle: "Море первая",
    });
    expect(JSON.stringify(sheetItem)).not.toContain(longRaw);
    expect(JSON.stringify(sheetItem)).not.toContain("ownerId");

    const chapterResponse = await search(server, "слово");
    const chapterItems = chapterResponse.groups.chapters;
    expect(chapterItems.map((item) => item.id)).toContain(firstChapter.id);
    const chapterItem = chapterItems.find(
      (item) => item.id === firstChapter.id,
    );
    expect(chapterItem).toMatchObject({
      kind: "chapter",
      id: firstChapter.id,
      title: "Море первая",
      semantic: false,
      meta: {
        bookId: book.id,
        bookTitle: "Книга с мета",
        updatedAt: storedChapter.updatedAt.toISOString(),
      },
    });
    expect(chapterItem?.snippet.toLowerCase()).toContain("слово");

    const bookResponse = await search(server, "книга");
    expect(bookResponse.groups.books).toHaveLength(1);
    const bookItem = bookResponse.groups.books[0];
    expect(bookItem).toMatchObject({
      kind: "book",
      id: book.id,
      title: "Книга с мета",
      semantic: false,
      meta: {
        chaptersCount: 2,
        wordsCount: 8,
      },
    });
    expect(bookItem?.snippet.toLowerCase()).toContain("книга");
    expect(JSON.stringify(bookItem)).not.toContain(secondChapter.id);
  });

  it("пустой/пробельный запрос возвращает пустые группы, длинный — русскую 400", async () => {
    const alice = await createAuthor(app, ALICE);
    const book = await app.books.createBook(alice.id, "Книга");
    await addSheet(alice.id, {
      title: "Море",
      rawText: "Текст про море.",
      targetBookId: book.id,
    });
    const server = await start();

    for (const path of [
      "/api/search",
      "/api/search?q=",
      "/api/search?q=%20%20%20",
      "/api/search?q=%0A%09%20",
    ]) {
      const result = await call(server, path);
      expect(result.status, path).toBe(200);
      const parsed = searchResponseSchema.parse(result.body);
      expect(parsed, path).toEqual({
        query: "",
        groups: { sheets: [], chapters: [], books: [] },
      });
    }

    const tooLongQuery = "я".repeat(SEARCH_QUERY_MAX_LENGTH + 1);
    const tooLong = await call(
      server,
      `/api/search?q=${encodeURIComponent(tooLongQuery)}`,
    );
    expect(tooLong.status).toBe(400);
    expect(errorCodeOf(tooLong.body)).toBe("validation_error");
    expect(errorMessageOf(tooLong.body)).toBe(SEARCH_QUERY_TOO_LONG_MESSAGE);
    expect(errorMessageOf(tooLong.body)).toMatch(/[А-Яа-яЁё]/u);

    const maxQuery = await call(
      server,
      `/api/search?q=${encodeURIComponent("я".repeat(SEARCH_QUERY_MAX_LENGTH))}`,
    );
    expect(maxQuery.status).toBe(200);

    // Лимит считается в code points: 101 emoji — это 101 code point, а не 202
    // UTF-16 единицы, поэтому запрос допустим; 201 emoji — уже 400.
    const emojiAllowed = await call(
      server,
      `/api/search?q=${encodeURIComponent("😀".repeat(101))}`,
    );
    expect(emojiAllowed.status).toBe(200);
    const emojiTooLong = await call(
      server,
      `/api/search?q=${encodeURIComponent("😀".repeat(201))}`,
    );
    expect(emojiTooLong.status).toBe(400);
    expect(errorMessageOf(emojiTooLong.body)).toBe(
      SEARCH_QUERY_TOO_LONG_MESSAGE,
    );
  });

  it("не выдаёт чужие, удалённые и подтверждённые листы (два автора)", async () => {
    const alice = await createAuthor(app, ALICE);
    const aliceBook = await app.books.createBook(alice.id, "Море Алисы");
    const aliceChapter = await addChapterWithText(
      alice.id,
      aliceBook.id,
      "Море Алисы глава",
      "Текст Алисы про море.",
    );
    const activeSheet = await addSheet(alice.id, {
      title: "Море активное",
      rawText: "Активное море Алисы.",
      targetBookId: aliceBook.id,
      targetChapterId: aliceChapter.id,
    });
    const deletedSheet = await addSheet(alice.id, {
      title: "Море удалённое",
      rawText: "Удалённое море Алисы.",
      targetBookId: aliceBook.id,
      targetChapterId: aliceChapter.id,
    });
    await app.repositories.dictationTexts.softDelete(
      alice.id,
      deletedSheet.id,
      new Date(NOW_MS + 10_000),
    );
    const confirmedSheet = await addSheet(alice.id, {
      title: "Море подтверждённое",
      rawText: "Подтверждённое море Алисы.",
      targetBookId: aliceBook.id,
      targetChapterId: aliceChapter.id,
    });
    const claimedAt = new Date(NOW_MS + 20_000);
    const claimed = await app.repositories.dictationTexts.claimConfirmation(
      alice.id,
      confirmedSheet.id,
      claimedAt,
    );
    expect(claimed).not.toBeNull();
    const completed = await app.repositories.dictationTexts.completeConfirmation(
      alice.id,
      confirmedSheet.id,
      claimedAt,
      {
        chapterId: aliceChapter.id,
        variant: "raw",
        addedWords: 1,
        confirmedAt: new Date(NOW_MS + 21_000),
      },
    );
    expect(completed).not.toBeNull();

    const bob = await createAuthor(app, BOB);
    const bobBook = await app.books.createBook(bob.id, "Море Боба-СЕКРЕТ");
    const bobChapter = await addChapterWithText(
      bob.id,
      bobBook.id,
      "Море Боба глава-СЕКРЕТ",
      "Текст Боба-СЕКРЕТ про море.",
    );
    const bobSheet = await addSheet(bob.id, {
      title: "Море Боба лист-СЕКРЕТ",
      rawText: "Текст листа Боба-СЕКРЕТ про море.",
      targetBookId: bobBook.id,
      targetChapterId: bobChapter.id,
    });

    const server = await start();

    const aliceResult = await search(server, "море");
    expect(aliceResult.groups.sheets.map((item) => item.id)).toEqual([
      activeSheet.id,
    ]);
    expect(aliceResult.groups.chapters.map((item) => item.id)).toEqual([
      aliceChapter.id,
    ]);
    expect(aliceResult.groups.books.map((item) => item.id)).toEqual([
      aliceBook.id,
    ]);
    const aliceText = JSON.stringify(aliceResult);
    for (const forbidden of [
      deletedSheet.id,
      confirmedSheet.id,
      bobBook.id,
      bobChapter.id,
      bobSheet.id,
      bob.id,
      "СЕКРЕТ",
      "Море удалённое",
      "Море подтверждённое",
      "Море Боба",
      "ownerId",
    ]) {
      expect(aliceText).not.toContain(forbidden);
    }

    const bobResult = await search(server, "море", { userId: BOB });
    expect(bobResult.groups.sheets.map((item) => item.id)).toEqual([
      bobSheet.id,
    ]);
    expect(bobResult.groups.chapters.map((item) => item.id)).toEqual([
      bobChapter.id,
    ]);
    expect(bobResult.groups.books.map((item) => item.id)).toEqual([bobBook.id]);
    const bobText = JSON.stringify(bobResult);
    for (const forbidden of [
      activeSheet.id,
      deletedSheet.id,
      confirmedSheet.id,
      aliceBook.id,
      aliceChapter.id,
      alice.id,
      "Море Алисы",
      "ownerId",
    ]) {
      expect(bobText).not.toContain(forbidden);
    }

    const empty = await search(server, "ничего-нет-такого");
    expect(empty.groups).toEqual({ sheets: [], chapters: [], books: [] });
    expect(JSON.stringify(empty)).not.toContain("ownerId");

    // Поиск ничего не изменил: удалённый лист остался удалённым, подтверждённый —
    // подтверждённым, активные статусы/тексты не изменились.
    const deletedRow = await app.repositories.dictationTexts.findById(
      alice.id,
      deletedSheet.id,
    );
    expect(deletedRow?.deletedAt).toBeInstanceOf(Date);
    const confirmedRow = await app.repositories.dictationTexts.findById(
      alice.id,
      confirmedSheet.id,
    );
    expect(confirmedRow?.confirmedAt).toBeInstanceOf(Date);
    const activeRows = await app.repositories.dictationTexts.listActive(
      alice.id,
    );
    expect(activeRows.map((row) => row.id)).toEqual([activeSheet.id]);
    expect(activeRows[0]).toMatchObject({
      state: "unconfirmed",
      formatStatus: "idle",
      title: "Море активное",
      rawText: "Активное море Алисы.",
      deletedAt: null,
      confirmedAt: null,
    });
  });

  it("не меняет данные книг, глав и листов и не требует LLM/ASR", async () => {
    const alice = await createAuthor(app, ALICE);
    const book = await app.books.createBook(alice.id, "Роман о море");
    const chapter = await addChapterWithText(
      alice.id,
      book.id,
      "Море глава",
      "Текст про море.",
    );
    const sheet = await addSheet(alice.id, {
      title: "Море лист",
      rawText: "Море сырое.",
      formattedText: "Море готовое.",
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });

    const bookBefore = await app.repositories.books.findById(alice.id, book.id);
    const chapterBefore = await app.repositories.chapters.findById(
      alice.id,
      chapter.id,
    );
    const sheetBefore = await app.repositories.dictationTexts.findById(
      alice.id,
      sheet.id,
    );
    const server = await start();

    const result = await search(server, "море");
    expect(result.groups.sheets).toHaveLength(1);
    expect(result.groups.chapters).toHaveLength(1);
    expect(result.groups.books).toHaveLength(1);

    expect(await app.repositories.books.findById(alice.id, book.id)).toEqual(
      bookBefore,
    );
    expect(
      await app.repositories.chapters.findById(alice.id, chapter.id),
    ).toEqual(chapterBefore);
    expect(
      await app.repositories.dictationTexts.findById(alice.id, sheet.id),
    ).toEqual(sheetBefore);
  });

  it("ограничивает группу SEARCH_GROUP_LIMIT и держит детерминированный порядок", async () => {
    const alice = await createAuthor(app, ALICE);
    const baseBook = await app.books.createBook(alice.id, "База");
    const total = SEARCH_GROUP_LIMIT + 3;

    const bookIds: string[] = [];
    for (let index = 0; index < total; index += 1) {
      const created = await app.books.createBook(
        alice.id,
        `Предел книга ${index}`,
      );
      await setCreatedAt("books", created.id, new Date(NOW_MS + index * 1_000));
      bookIds.push(created.id);
    }

    const chapterIds: string[] = [];
    for (let index = 0; index < total; index += 1) {
      const chapter = await addChapterWithText(
        alice.id,
        baseBook.id,
        `Предел глава ${index}`,
        "",
      );
      await setCreatedAt(
        "chapters",
        chapter.id,
        new Date(NOW_MS + index * 1_000),
      );
      chapterIds.push(chapter.id);
    }

    const sheetIds: string[] = [];
    for (let index = 0; index < total; index += 1) {
      const sheet = await addSheet(alice.id, {
        title: `Предел лист ${index}`,
        rawText: "Текст без совпадения.",
        createdAt: new Date(NOW_MS + index * 1_000),
      });
      sheetIds.push(sheet.id);
    }

    const server = await start();
    const first = await search(server, "предел");
    const second = await search(server, "предел");

    const expectedBookIds = [...bookIds].reverse().slice(0, SEARCH_GROUP_LIMIT);
    const expectedChapterIds = [...chapterIds]
      .reverse()
      .slice(0, SEARCH_GROUP_LIMIT);
    const expectedSheetIds = [...sheetIds]
      .reverse()
      .slice(0, SEARCH_GROUP_LIMIT);

    expect(first.groups.books.map((item) => item.id)).toEqual(expectedBookIds);
    expect(first.groups.books).toHaveLength(SEARCH_GROUP_LIMIT);
    expect(first.groups.chapters.map((item) => item.id)).toEqual(
      expectedChapterIds,
    );
    expect(first.groups.chapters).toHaveLength(SEARCH_GROUP_LIMIT);
    expect(first.groups.sheets.map((item) => item.id)).toEqual(
      expectedSheetIds,
    );
    expect(first.groups.sheets).toHaveLength(SEARCH_GROUP_LIMIT);
    expect(second).toEqual(first);
  });

  it("сбой БД отдаёт 503 tma_unavailable без деталей", async () => {
    const alice = await createAuthor(app, ALICE);
    const book = await app.books.createBook(alice.id, "Книга");
    await addSheet(alice.id, {
      title: "Море",
      rawText: "Текст.",
      targetBookId: book.id,
    });
    const querySecret = "СЕКРЕТНЫЙ-ЗАПРОС-СБОЯ";
    const failing = searchService({
      books: {
        ...app.repositories.books,
        async searchByTitle() {
          throw new Error("сбой БД: DETAIL секрет");
        },
      },
    });
    const server = await start({ search: failing });

    const result = await call(
      server,
      `/api/search?q=${encodeURIComponent(querySecret)}`,
    );
    expect(result.status).toBe(503);
    expect(errorCodeOf(result.body)).toBe("tma_unavailable");
    expect(errorMessageOf(result.body)).toBe(TMA_UNAVAILABLE_MESSAGE);
    expect(result.text).not.toContain("сбой БД");
    expect(result.text).not.toContain(querySecret);
    expect(JSON.stringify(server.logs)).not.toContain(querySecret);
    expect(JSON.stringify(server.logs)).not.toContain("секрет");
  });

  it("без сервиса поиска отвечает 503 tma_unavailable", async () => {
    const server = await start({ search: null });
    const result = await call(server, "/api/search?q=море");
    expect(result.status).toBe(503);
    expect(errorCodeOf(result.body)).toBe("tma_unavailable");
    expect(errorMessageOf(result.body)).toBe(TMA_UNAVAILABLE_MESSAGE);
  });

  it("логи не содержат запрос, найденные сущности, initData и id владельца", async () => {
    const alice = await createAuthor(app, ALICE);
    const secretQuery = "ЛОГ-СЕКРЕТ-ЗАПРОС";
    const secretTitle = "ЛОГ-СЕКРЕТ-НАЗВАНИЕ";
    const secretRaw = "ЛОГ-СЕКРЕТ-СЫРОЙ-ТЕКСТ";
    const secretFormatted = "ЛОГ-СЕКРЕТ-ФОРМАТ";
    const book = await app.books.createBook(alice.id, "ЛОГ-СЕКРЕТ-КНИГА");
    const chapter = await addChapterWithText(
      alice.id,
      book.id,
      "ЛОГ-СЕКРЕТ-ГЛАВА",
      "ЛОГ-СЕКРЕТ-ТЕКСТ-ГЛАВЫ",
    );
    const sheet = await addSheet(alice.id, {
      title: `${secretQuery} ${secretTitle}`,
      rawText: secretRaw,
      formattedText: secretFormatted,
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    const server = await start();

    const found = await call(
      server,
      `/api/search?q=${encodeURIComponent(secretQuery)}`,
    );
    expect(found.status).toBe(200);
    expect(found.text).toContain(secretTitle);

    const dump = JSON.stringify(server.logs);
    for (const secret of [
      secretQuery,
      secretTitle,
      secretRaw,
      secretFormatted,
      "ЛОГ-СЕКРЕТ",
      alice.id,
      initDataFor(ALICE),
      TEST_BOT_TOKEN,
      "ownerId",
    ]) {
      expect(dump).not.toContain(secret);
    }
    const routes = server.logs
      .filter((entry) => entry.message === "http-запрос")
      .map((entry) => entry.fields["route"]);
    expect(routes).toContain("/api/search");
    expect(routes.every((route) => !String(route).includes("ЛОГ-СЕКРЕТ"))).toBe(
      true,
    );
  });
});
