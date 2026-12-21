/**
 * Гибридный поиск `GET /api/search` (specs/011-sofia-desk, T-010, T-011).
 *
 * Тесты без сети: настоящий HTTP-сервер на loopback, `pg-mem`, фейковый
 * `EmbeddingPort`. Проверяются семантические совпадения с `semantic: true`,
 * дедупликация и приоритет прямого поиска, изоляция двух владельцев, удаление
 * эмбеддингов при удалении сущностей через API, деградация при ошибке/таймауте/
 * выключенном провайдере без ошибки пользователю и гигиена логов.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  searchResponseSchema,
  type SearchResponse,
} from "../src/api/contracts.js";
import { semanticContentHash } from "../src/domain/search.js";
import { EmbeddingError } from "../src/ports/embeddings.js";
import { createSearchService, type SearchService } from "../src/services/search.js";
import {
  TEST_PUBLIC_URL,
  buildSignedInitData,
} from "./helpers/init-data.js";
import {
  startTestServer,
  type TestServer,
} from "./helpers/http.js";
import {
  createSemanticHarness,
  semanticVector,
  type SemanticHarness,
} from "./helpers/semantic.js";
import { createAuthor } from "./helpers/services.js";

const NOW_MS = 1_865_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const ALICE = 970_101;
const BOB = 970_102;

function initDataFor(telegramId: number): string {
  return buildSignedInitData({
    authDate: NOW_SEC,
    userId: telegramId,
    firstName: "София",
    username: "sofia",
  });
}

function authHeaders(telegramId = ALICE): Record<string, string> {
  return {
    origin: TEST_PUBLIC_URL,
    "x-telegram-init-data": initDataFor(telegramId),
  };
}

describe("HTTP API: гибридный поиск GET /api/search (T-011)", () => {
  let harness: SemanticHarness;
  const servers: TestServer[] = [];

  beforeEach(async () => {
    harness = await createSemanticHarness({
      timeoutMs: 50,
      pollMs: 60_000,
    });
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await server.close();
    }
    await harness.close();
  });

  async function start(options: { search?: SearchService } = {}): Promise<TestServer> {
    const server = await startTestServer({
      app: harness.app,
      now: () => NOW_MS,
      books: harness.books,
      chapters: harness.chapters,
      dictationTexts: harness.dictationTexts,
      search: options.search ?? harness.search,
    });
    servers.push(server);
    return server;
  }

  async function call(
    server: TestServer,
    path: string,
    options: { method?: string; userId?: number } = {},
  ): Promise<{ status: number; body: unknown; text: string }> {
    const response = await fetch(`${server.baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers: authHeaders(options.userId ?? ALICE),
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
    options: { userId?: number } = {},
  ): Promise<SearchResponse> {
    const result = await call(
      server,
      `/api/search?q=${encodeURIComponent(query)}`,
      options,
    );
    expect(result.status).toBe(200);
    return searchResponseSchema.parse(result.body);
  }

  it("добавляет семантические совпадения с semantic: true по близости владельца", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    const sheetSecret = "СЕКРЕТ-СЕМАНТИЧЕСКОГО-ЛИСТА";
    const book = await harness.books.createBook(alice.id, "Тихий дом");
    const chapter = await harness.addChapterWithText(
      alice.id,
      book.id,
      "Вечер",
      `Поезд прибыл на вокзал поздно. ${sheetSecret}`,
    );
    const sheet = await harness.addSheet(alice.id, {
      title: "Усталый путник",
      rawText: "Он ждал поезд на вокзале.",
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    await harness.queue.flush();
    const server = await start();

    // Прямого вхождения «дорога» нет ни в одной сущности; семантика находит
    // лист и главу по теме «поезд/вокзал/устал».
    const response = await search(server, "дорога");
    expect(response.query).toBe("дорога");
    expect(response.groups.books).toEqual([]);
    expect(response.groups.sheets).toHaveLength(1);
    const sheetItem = response.groups.sheets[0];
    expect(sheetItem).toMatchObject({
      kind: "sheet",
      id: sheet.id,
      title: "Усталый путник",
      semantic: true,
      meta: {
        bookId: book.id,
        bookTitle: "Тихий дом",
        chapterId: chapter.id,
        chapterTitle: "Вечер",
      },
    });
    expect(sheetItem?.snippet.length).toBeGreaterThan(0);
    expect(response.groups.chapters).toHaveLength(1);
    expect(response.groups.chapters[0]).toMatchObject({
      kind: "chapter",
      id: chapter.id,
      title: "Вечер",
      semantic: true,
    });
    expect(JSON.stringify(response)).not.toContain("ownerId");

    const logs = JSON.stringify([...harness.logs, ...server.logs]);
    for (const secret of [sheetSecret, "дорога", alice.id, initDataFor(ALICE)]) {
      expect(logs).not.toContain(secret);
    }
  });

  it("прямое совпадение имеет приоритет и не дублируется семантическим", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    const book = await harness.books.createBook(alice.id, "Книга");
    const chapter = await harness.addChapterWithText(
      alice.id,
      book.id,
      "Море",
      "Шум моря.",
    );
    const directSheet = await harness.addSheet(alice.id, {
      title: "Море и волны",
      rawText: "Шум моря у берега.",
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    const semanticOnly = await harness.addSheet(alice.id, {
      title: "Берег",
      rawText: "Волны бились о берег.",
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    await harness.addSheet(alice.id, {
      title: "Сад",
      rawText: "Ветер шумел в саду.",
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    await harness.queue.flush();
    const server = await start();

    const response = await search(server, "море");
    expect(response.groups.sheets.map((item) => item.id)).toEqual([
      directSheet.id,
      semanticOnly.id,
    ]);
    expect(response.groups.sheets[0]?.semantic).toBe(false);
    expect(response.groups.sheets[1]?.semantic).toBe(true);
    const ids = response.groups.sheets.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(response.groups.chapters.map((item) => item.id)).toEqual([chapter.id]);
    expect(response.groups.chapters[0]?.semantic).toBe(false);
    expect(response.groups.chapters).toHaveLength(1);
  });

  it("не отдаёт незакрытую часть записи даже при подходящем эмбеддинге", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    const rawText = "Усталый путник ждал поезд на вокзале.";
    const sheet = await harness.app.repositories.dictationTexts.create(
      alice.id,
      {
        title: "Часть записи",
        rawText,
        targetBookId: null,
        targetChapterId: null,
        state: "draft",
        formatStatus: "idle",
        createdAt: new Date(NOW_MS),
      },
    );
    const session = await harness.repositories.recordingSessions.create(
      alice.id,
      {
        createdAt: new Date(NOW_MS),
        expiresAt: new Date(NOW_MS + 24 * 60 * 60 * 1000),
      },
    );
    await harness.repositories.recordingChunks.create(alice.id, {
      sessionId: session.id,
      partIndex: 1,
      chunkIndex: 0,
      durationSec: 20,
      audioFileId: null,
      textId: sheet.id,
      status: "recognized",
      transcript: rawText,
      createdAt: new Date(NOW_MS),
      updatedAt: new Date(NOW_MS),
    });
    await harness.repositories.semanticEmbeddings.upsert(
      alice.id,
      "sheet",
      sheet.id,
      {
        contentHash: semanticContentHash(rawText),
        vector: semanticVector(`Часть записи\n\n${rawText}`),
        model: "fake-embed-v1",
        updatedAt: new Date(NOW_MS),
      },
    );
    const server = await start();

    const semanticResult = await search(server, "дорога");
    expect(semanticResult.groups).toEqual({
      sheets: [],
      chapters: [],
      books: [],
    });
    const directResult = await search(server, "поезд");
    expect(directResult.groups.sheets).toEqual([]);
  });

  it("изолирует семантические совпадения двух владельцев", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    const bob = await createAuthor(harness.app, BOB);
    const aliceBook = await harness.books.createBook(alice.id, "Сад Алисы");
    const aliceSheet = await harness.addSheet(alice.id, {
      title: "Сад",
      rawText: "Ветер шумел в саду.",
      targetBookId: aliceBook.id,
    });
    const bobBook = await harness.books.createBook(bob.id, "БОБ-КНИГА-СЕКРЕТ");
    const bobChapter = await harness.addChapterWithText(
      bob.id,
      bobBook.id,
      "БОБ-ГЛАВА-СЕКРЕТ",
      "Поезд прибыл на вокзал.",
    );
    const bobSheet = await harness.addSheet(bob.id, {
      title: "БОБ-ЛИСТ-СЕКРЕТ",
      rawText: "Усталый путник ждал поезд на вокзале.",
      targetBookId: bobBook.id,
      targetChapterId: bobChapter.id,
    });
    await harness.queue.flush();
    const server = await start();

    const aliceResult = await search(server, "дорога");
    expect(aliceResult.groups).toEqual({ sheets: [], chapters: [], books: [] });
    const aliceText = JSON.stringify(aliceResult);
    for (const forbidden of [
      bobSheet.id,
      bobChapter.id,
      bobBook.id,
      "БОБ-ЛИСТ-СЕКРЕТ",
      "БОБ-ГЛАВА-СЕКРЕТ",
      "БОБ-КНИГА-СЕКРЕТ",
      "ownerId",
    ]) {
      expect(aliceText).not.toContain(forbidden);
    }

    const bobResult = await search(server, "дорога", { userId: BOB });
    expect(bobResult.groups.sheets.map((item) => item.id)).toEqual([bobSheet.id]);
    expect(bobResult.groups.sheets[0]?.semantic).toBe(true);
    const bobText = JSON.stringify(bobResult);
    expect(bobText).not.toContain(aliceSheet.id);
    expect(bobText).not.toContain("Сад Алисы");
  });

  it("деградирует до прямого поиска при ошибке, таймауте и выключенном провайдере", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    const book = await harness.books.createBook(alice.id, "Книга деградации");
    const chapter = await harness.addChapterWithText(
      alice.id,
      book.id,
      "Глава",
      "Текст главы про поезд.",
    );
    const sheetSecret = "СЕКРЕТ-РУКОПИСИ-ДЕГРАДАЦИИ";
    const sheet = await harness.addSheet(alice.id, {
      title: "Лист",
      rawText: `Поезд на вокзале. ${sheetSecret}`,
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    await harness.queue.flush();
    const server = await start();

    // Ошибка провайдера: прямой результат остаётся, тега нет, ошибки нет.
    harness.port.failWith = new EmbeddingError("timeout");
    const directOnError = await search(server, "поезд");
    expect(directOnError.groups.sheets.map((item) => item.id)).toEqual([sheet.id]);
    expect(directOnError.groups.sheets[0]?.semantic).toBe(false);
    expect(directOnError.groups.chapters).toHaveLength(1);
    expect(directOnError.groups.chapters.every((item) => !item.semantic)).toBe(
      true,
    );

    // Семантический запрос без прямого вхождения: пустой 200 без тега.
    const secretQuery = "СЕКРЕТ-ЗАПРОСА-ДЕГРАДАЦИИ";
    const emptyOnError = await search(server, secretQuery);
    expect(emptyOnError.groups.sheets).toEqual([]);
    expect(emptyOnError.groups.chapters).toEqual([]);
    expect(emptyOnError.groups.books).toEqual([]);

    // Ошибка с текстом сообщения не должна попасть в логи.
    harness.port.failWith = new Error("СЕКРЕТ-СООБЩЕНИЯ-ОШИБКИ");
    const errorMessageSecret = await search(server, "дорога");
    expect(errorMessageSecret.groups.sheets).toEqual([]);
    const logsAfterError = JSON.stringify([...harness.logs, ...server.logs]);
    for (const secret of [
      sheetSecret,
      secretQuery,
      "СЕКРЕТ-СООБЩЕНИЯ-ОШИБКИ",
      alice.id,
    ]) {
      expect(logsAfterError).not.toContain(secret);
    }
    expect(logsAfterError).toContain('"reason":"timeout"');

    // Зависший провайдер ограничен таймаутом поиска и не ломает ответ.
    harness.port.failWith = null;
    const hold = harness.port.holdNext();
    const timedOut = await search(server, "дорога");
    hold.release();
    expect(timedOut.groups.sheets).toEqual([]);
    expect(JSON.stringify([...harness.logs, ...server.logs])).not.toContain(
      "дорога",
    );

    // Выключенный провайдер: поиск прямой, порт не вызывается.
    const directOnly = createSearchService({
      books: harness.repositories.books,
      chapters: harness.repositories.chapters,
      texts: harness.repositories.dictationTexts,
    });
    const disabledServer = await start({ search: directOnly });
    const callsBeforeDisabled = harness.port.calls.length;
    const disabledResult = await search(disabledServer, "поезд");
    expect(disabledResult.groups.sheets.map((item) => item.id)).toEqual([
      sheet.id,
    ]);
    expect(disabledResult.groups.sheets[0]?.semantic).toBe(false);
    expect(harness.port.calls.length).toBe(callsBeforeDisabled);
  });

  it("удаляет эмбеддинги при удалении главы, книги и листа через API", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    const book = await harness.books.createBook(alice.id, "Книга удаления");
    const chapter = await harness.addChapterWithText(
      alice.id,
      book.id,
      "Глава удаления",
      "Поезд прибыл на вокзал.",
    );
    const sheetSecret = "СЕКРЕТ-УДАЛЯЕМОГО-ЛИСТА";
    const sheet = await harness.addSheet(alice.id, {
      title: "Лист удаления",
      rawText: `Усталый путник ${sheetSecret}.`,
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    await harness.queue.flush();
    const server = await start();

    const deleteChapter = await call(server, `/api/chapters/${chapter.id}`, {
      method: "DELETE",
    });
    expect(deleteChapter.status).toBe(204);
    await harness.queue.flush();
    let rows = await harness.repositories.semanticEmbeddings.listByOwner(
      alice.id,
    );
    expect(rows.map((row) => row.entityType).sort()).toEqual(["book", "sheet"]);

    const deleteBook = await call(server, `/api/books/${book.id}`, {
      method: "DELETE",
    });
    expect(deleteBook.status).toBe(204);
    await harness.queue.flush();
    rows = await harness.repositories.semanticEmbeddings.listByOwner(alice.id);
    expect(rows.map((row) => row.entityType)).toEqual(["sheet"]);

    const deleteSheet = await call(server, `/api/dictation/texts/${sheet.id}`, {
      method: "DELETE",
    });
    expect(deleteSheet.status).toBe(204);
    await harness.queue.flush();
    expect(
      await harness.repositories.semanticEmbeddings.listByOwner(alice.id),
    ).toEqual([]);

    const afterDelete = await search(server, "дорога");
    expect(afterDelete.groups).toEqual({ sheets: [], chapters: [], books: [] });
    const logs = JSON.stringify([...harness.logs, ...server.logs]);
    for (const secret of [sheetSecret, "Усталый путник", "дорога", alice.id]) {
      expect(logs).not.toContain(secret);
    }
  });
});
