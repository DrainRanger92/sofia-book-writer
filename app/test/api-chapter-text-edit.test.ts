/**
 * Ручная правка главы и абзаца (specs/011-sofia-desk, T-004):
 * `PATCH /api/chapters/:chapterId/text` с CAS/`409`, без ИИ.
 *
 * Тесты идут на реальном сервере в loopback, `pg-mem` и фейковой `initData`:
 * сеть, Telegram, токены и `.env` не нужны. Проверяются правка всей главы и
 * одного абзаца (`splitParagraphs`), удаление абзаца и пустая глава, пересчёт
 * слов, сохранение позиции/активной главы/структуры, `409 chapter_changed` по
 * тексту и времени без изменения данных и фрагментов, `404` для чужой главы,
 * `400 validation_error` для схемы и индекса, обязательный `Idempotency-Key` с
 * повтором без второй записи и логи без текста/названия главы.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHAPTER_TEXT_CHANGED_MESSAGE,
  CHAPTER_TEXT_PARAGRAPH_MISSING_MESSAGE,
  chapterTextEditResponseSchema,
  chapterTextResponseSchema,
  type ChapterTextEditResponse,
  type ChapterTextResponse,
} from "../src/api/contracts.js";
import type { Author, Chapter } from "../src/domain/types.js";
import { TEST_PUBLIC_URL, buildSignedInitData } from "./helpers/init-data.js";
import { startTestServer, type TestServer } from "./helpers/http.js";
import { createTestApp, type TestApp } from "./helpers/services.js";

const NOW_MS = 1_840_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const ALICE = 860_001;
const BOB = 860_002;
const TEXT = "Первый абзац.\n\nВторой абзац.\n\nТретий абзац.";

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

function getChapter(
  server: TestServer,
  chapterId: string,
  telegramId = ALICE,
): Promise<Response> {
  return fetch(`${server.baseUrl}/api/chapters/${chapterId}`, {
    headers: authHeaders(telegramId),
  });
}

async function readChapter(
  server: TestServer,
  chapterId: string,
  telegramId = ALICE,
): Promise<ChapterTextResponse> {
  const response = await getChapter(server, chapterId, telegramId);
  expect(response.status).toBe(200);
  return chapterTextResponseSchema.parse(await response.json());
}

interface PatchOptions {
  key?: string | null;
  telegramId?: number;
}

function patchText(
  server: TestServer,
  chapterId: string,
  body: unknown,
  options: PatchOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    ...authHeaders(options.telegramId ?? ALICE),
    origin: TEST_PUBLIC_URL,
    "content-type": "application/json",
  };
  if (options.key !== null) {
    headers["idempotency-key"] = options.key ?? randomUUID();
  }
  return fetch(`${server.baseUrl}/api/chapters/${chapterId}/text`, {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });
}

async function readEdited(response: Response): Promise<ChapterTextEditResponse> {
  expect(response.headers.get("content-type")).toContain("application/json");
  return chapterTextEditResponseSchema.parse(await response.json());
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
    await app.database.pool.query("update chapters set text = $1 where id = $2", [
      text,
      result.chapter.id,
    ]);
  }
  return result.chapter;
}

interface ChapterSnapshot {
  text: string;
  updatedAt: string;
  fragments: unknown[];
  structure: unknown;
}

async function snapshot(
  app: TestApp,
  ownerId: string,
  bookId: string,
  chapterId: string,
): Promise<ChapterSnapshot> {
  const chapter = await app.repositories.chapters.findById(ownerId, chapterId);
  if (chapter === null) {
    throw new Error("глава не найдена");
  }
  const fragments = await app.database.pool.query(
    "select id, chapter_id, source, text from fragments where chapter_id = $1 order by id",
    [chapterId],
  );
  return {
    text: chapter.text,
    updatedAt: chapter.updatedAt.toISOString(),
    fragments: fragments.rows,
    structure: await app.chapters.getStructure(ownerId, bookId),
  };
}

describe("HTTP: ручная правка текста главы и абзаца (T-004)", () => {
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

  async function seedBookWithTwoChapters(): Promise<{
    bookId: string;
    first: Chapter;
    second: Chapter;
  }> {
    const book = await app.books.createBook(alice.id, "Книга правок");
    const first = await addChapter(app, alice.id, book.id, "Первая глава", TEXT);
    const second = await addChapter(app, alice.id, book.id, "Вторая глава", "Вторая.");
    // Активная глава книги — вторая: правка первой не должна её менять.
    await app.chapters.setActiveChapter(alice.id, second.id);
    return { bookId: book.id, first, second };
  }

  it("scope: chapter заменяет весь текст, пересчитывает слова и сохраняет структуру", async () => {
    const { bookId, first, second } = await seedBookWithTwoChapters();
    await app.repositories.fragments.create(alice.id, {
      chapterId: first.id,
      source: "voice",
      text: "Фрагмент диктовки.",
      asrModel: null,
      audioFileId: null,
    });
    const before = await readChapter(server, first.id);
    const beforeSnapshot = await snapshot(app, alice.id, bookId, first.id);
    const nextText = "Новый текст.\n\n— Второй абзац!";

    const response = await patchText(server, first.id, {
      expectedText: before.chapter.text,
      expectedUpdatedAt: before.chapter.updatedAt,
      scope: "chapter",
      text: nextText,
    });
    expect(response.status).toBe(200);
    const body = await readEdited(response);

    expect(body.book).toMatchObject({
      id: bookId,
      title: "Книга правок",
      isActive: true,
    });
    expect(body.activeChapterId).toBe(second.id);
    expect(body.chapter).toEqual({
      id: first.id,
      title: "Первая глава",
      position: 0,
      text: nextText,
      wordCount: 4,
      updatedAt: expect.stringMatching(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u,
      ),
    });
    expect(body.chapter.updatedAt).not.toBe(before.chapter.updatedAt);
    expect(new Date(body.chapter.updatedAt).getTime()).toBeGreaterThan(
      new Date(before.chapter.updatedAt).getTime(),
    );
    expect(Object.keys(body).sort()).toEqual([
      "activeChapterId",
      "book",
      "chapter",
    ]);
    expect(Object.keys(body.chapter).sort()).toEqual([
      "id",
      "position",
      "text",
      "title",
      "updatedAt",
      "wordCount",
    ]);

    const stored = await app.repositories.chapters.findById(alice.id, first.id);
    expect(stored?.text).toBe(nextText);
    expect(stored?.updatedAt.toISOString()).toBe(body.chapter.updatedAt);
    // Позиция, активная глава и структура не изменились, объём пересчитан.
    const structure = await app.chapters.getStructure(alice.id, bookId);
    expect(structure?.activeChapterId).toBe(second.id);
    expect(structure?.chapters).toEqual([
      { id: first.id, title: "Первая глава", position: 0, wordCount: 4 },
      { id: second.id, title: "Вторая глава", position: 1, wordCount: 1 },
    ]);
    expect(structure?.totalWords).toBe(5);
    // Фрагменты диктовки ручная правка не трогает.
    expect(beforeSnapshot.fragments).toHaveLength(1);
    expect(
      (
        await app.database.pool.query(
          "select id, text from fragments where chapter_id = $1",
          [first.id],
        )
      ).rows,
    ).toEqual([{ id: expect.any(String), text: "Фрагмент диктовки." }]);
  });

  it("scope: chapter принимает пустую строку: глава пустая, объём 0", async () => {
    const book = await app.books.createBook(alice.id, "Книга");
    const chapter = await addChapter(app, alice.id, book.id, "Глава", TEXT);
    await app.chapters.setActiveChapter(alice.id, chapter.id);
    const before = await readChapter(server, chapter.id);

    const response = await patchText(server, chapter.id, {
      expectedText: before.chapter.text,
      expectedUpdatedAt: before.chapter.updatedAt,
      scope: "chapter",
      text: "",
    });
    expect(response.status).toBe(200);
    const body = await readEdited(response);

    expect(body.chapter.text).toBe("");
    expect(body.chapter.wordCount).toBe(0);
    expect(body.chapter.position).toBe(0);
    expect(body.activeChapterId).toBe(chapter.id);
    expect((await app.chapters.getStructure(alice.id, book.id))?.totalWords).toBe(0);
  });

  it("scope: paragraph нумерует абзацы по splitParagraphs и заменяет только выбранный", async () => {
    const book = await app.books.createBook(alice.id, "Книга");
    const chapter = await addChapter(
      app,
      alice.id,
      book.id,
      "Глава",
      "Первый.\n\n\n  Второй.  \n\nТретий.",
    );
    await app.chapters.setActiveChapter(alice.id, chapter.id);
    const before = await readChapter(server, chapter.id);

    const response = await patchText(server, chapter.id, {
      expectedText: before.chapter.text,
      expectedUpdatedAt: before.chapter.updatedAt,
      scope: "paragraph",
      paragraphIndex: 1,
      paragraphText: "  Заменённый абзац.  ",
    });
    expect(response.status).toBe(200);
    const body = await readEdited(response);

    expect(body.chapter.text).toBe("Первый.\n\nЗаменённый абзац.\n\nТретий.");
    expect(body.chapter.wordCount).toBe(4);
    expect(body.chapter.position).toBe(0);
    expect(body.activeChapterId).toBe(chapter.id);
    const stored = await app.repositories.chapters.findById(alice.id, chapter.id);
    expect(stored?.text).toBe("Первый.\n\nЗаменённый абзац.\n\nТретий.");
  });

  it("scope: paragraph с пустым paragraphText удаляет абзац, последний абзац — пустая глава", async () => {
    const book = await app.books.createBook(alice.id, "Книга");
    const chapter = await addChapter(app, alice.id, book.id, "Глава", TEXT);
    await app.chapters.setActiveChapter(alice.id, chapter.id);
    const first = await readChapter(server, chapter.id);

    const deleted = await patchText(server, chapter.id, {
      expectedText: first.chapter.text,
      expectedUpdatedAt: first.chapter.updatedAt,
      scope: "paragraph",
      paragraphIndex: 1,
      paragraphText: "",
    });
    expect(deleted.status).toBe(200);
    const afterDelete = await readEdited(deleted);
    expect(afterDelete.chapter.text).toBe("Первый абзац.\n\nТретий абзац.");
    expect(afterDelete.chapter.wordCount).toBe(4);

    // Удаление пробельного значения тоже удаляет абзац.
    const removedSecond = await patchText(server, chapter.id, {
      expectedText: afterDelete.chapter.text,
      expectedUpdatedAt: afterDelete.chapter.updatedAt,
      scope: "paragraph",
      paragraphIndex: 1,
      paragraphText: "   ",
    });
    expect(removedSecond.status).toBe(200);
    const afterSecond = await readEdited(removedSecond);
    expect(afterSecond.chapter.text).toBe("Первый абзац.");
    expect(afterSecond.chapter.wordCount).toBe(2);

    const empty = await patchText(server, chapter.id, {
      expectedText: afterSecond.chapter.text,
      expectedUpdatedAt: afterSecond.chapter.updatedAt,
      scope: "paragraph",
      paragraphIndex: 0,
      paragraphText: "",
    });
    expect(empty.status).toBe(200);
    const afterEmpty = await readEdited(empty);
    expect(afterEmpty.chapter.text).toBe("");
    expect(afterEmpty.chapter.wordCount).toBe(0);
    expect((await app.chapters.getStructure(alice.id, book.id))?.totalWords).toBe(0);
  });

  it("несовпадение expectedText или expectedUpdatedAt — 409 chapter_changed без изменений", async () => {
    const { bookId, first } = await seedBookWithTwoChapters();
    await app.repositories.fragments.create(alice.id, {
      chapterId: first.id,
      source: "voice",
      text: "ФРАГМЕНТ-БЕЗ-ИЗМЕНЕНИЙ",
      asrModel: null,
      audioFileId: null,
    });
    const before = await readChapter(server, first.id);
    const beforeSnapshot = await snapshot(app, alice.id, bookId, first.id);

    const staleText = await patchText(server, first.id, {
      expectedText: "Другой текст главы.",
      expectedUpdatedAt: before.chapter.updatedAt,
      scope: "chapter",
      text: "Новый текст.",
    });
    expect(staleText.status).toBe(409);
    expect(await jsonOf(staleText)).toEqual({
      error: { code: "chapter_changed", message: CHAPTER_TEXT_CHANGED_MESSAGE },
    });
    expect(CHAPTER_TEXT_CHANGED_MESSAGE).toMatch(/[А-Яа-я]/u);
    expect(await snapshot(app, alice.id, bookId, first.id)).toEqual(beforeSnapshot);

    const staleTime = await patchText(server, first.id, {
      expectedText: before.chapter.text,
      expectedUpdatedAt: new Date(NOW_MS - 60_000).toISOString(),
      scope: "paragraph",
      paragraphIndex: 0,
      paragraphText: "Новый абзац.",
    });
    expect(staleTime.status).toBe(409);
    expect(await jsonOf(staleTime)).toEqual({
      error: { code: "chapter_changed", message: CHAPTER_TEXT_CHANGED_MESSAGE },
    });
    expect(await snapshot(app, alice.id, bookId, first.id)).toEqual(beforeSnapshot);

    // Успешная правка меняет версию: старые expected-значения снова дают 409.
    const edited = await patchText(server, first.id, {
      expectedText: before.chapter.text,
      expectedUpdatedAt: before.chapter.updatedAt,
      scope: "chapter",
      text: "Актуальный текст.",
    });
    expect(edited.status).toBe(200);
    const staleAfterEdit = await patchText(server, first.id, {
      expectedText: before.chapter.text,
      expectedUpdatedAt: before.chapter.updatedAt,
      scope: "chapter",
      text: "Устаревшая перезапись.",
    });
    expect(staleAfterEdit.status).toBe(409);
    expect((await readChapter(server, first.id)).chapter.text).toBe("Актуальный текст.");
  });

  it("невалидный запрос и индекс — 400 validation_error с русским текстом", async () => {
    const { bookId, first } = await seedBookWithTwoChapters();
    const before = await readChapter(server, first.id);
    const beforeSnapshot = await snapshot(app, alice.id, bookId, first.id);
    const valid = {
      expectedText: before.chapter.text,
      expectedUpdatedAt: before.chapter.updatedAt,
      scope: "chapter",
      text: "Новый текст.",
    };

    const cases: { body: unknown; key?: string | null; message?: RegExp }[] = [
      { body: valid, key: null },
      { body: valid, key: "not-a-uuid" },
      { body: null },
      { body: {}, message: /[А-Яа-я]/u },
      { body: { ...valid, scope: "other" }, message: /[А-Яа-я]/u },
      {
        body: {
          expectedText: valid.expectedText,
          expectedUpdatedAt: valid.expectedUpdatedAt,
          scope: "chapter",
        },
        message: /[А-Яа-я]/u,
      },
      { body: { ...valid, expectedText: 1 }, message: /[А-Яа-я]/u },
      {
        body: { ...valid, expectedUpdatedAt: "2026-01-01" },
        message: /[А-Яа-я]/u,
      },
      {
        body: {
          ...valid,
          scope: "paragraph",
          paragraphIndex: -1,
          paragraphText: "Текст.",
        },
        message: /[А-Яа-я]/u,
      },
      {
        body: {
          ...valid,
          scope: "paragraph",
          paragraphIndex: 1.5,
          paragraphText: "Текст.",
        },
        message: /[А-Яа-я]/u,
      },
      {
        body: {
          ...valid,
          scope: "paragraph",
          paragraphIndex: 99,
          paragraphText: "Текст.",
        },
        message: new RegExp(CHAPTER_TEXT_PARAGRAPH_MISSING_MESSAGE, "u"),
      },
    ];
    for (const { body, key, message } of cases) {
      const response = await patchText(server, first.id, body, {
        ...(key === undefined ? {} : { key }),
      });
      expect(response.status, JSON.stringify(body)).toBe(400);
      const error = errorOf(await jsonOf(response));
      expect(error.code, JSON.stringify(body)).toBe("validation_error");
      expect(typeof error.message, JSON.stringify(body)).toBe("string");
      expect(error.message as string, JSON.stringify(body)).toMatch(/[А-Яа-я]/u);
      if (message !== undefined) {
        expect(error.message, JSON.stringify(body)).toMatch(message);
      }
    }

    // Абзаца нет в пустой главе — тоже 400, а не 409/500.
    const emptyBook = await app.books.createBook(alice.id, "Пустая книга");
    const emptyChapter = await addChapter(app, alice.id, emptyBook.id, "Пустая");
    const emptyBefore = await readChapter(server, emptyChapter.id);
    const emptyIndex = await patchText(server, emptyChapter.id, {
      expectedText: emptyBefore.chapter.text,
      expectedUpdatedAt: emptyBefore.chapter.updatedAt,
      scope: "paragraph",
      paragraphIndex: 0,
      paragraphText: "Текст.",
    });
    expect(emptyIndex.status).toBe(400);
    expect(errorOf(await jsonOf(emptyIndex)).code).toBe("validation_error");

    expect(await snapshot(app, alice.id, bookId, first.id)).toEqual(beforeSnapshot);
  });

  it("повтор с тем же Idempotency-Key возвращает тот же ответ и не меняет текст повторно", async () => {
    const { first } = await seedBookWithTwoChapters();
    const before = await readChapter(server, first.id);
    const key = randomUUID();
    const requestBody = {
      expectedText: before.chapter.text,
      expectedUpdatedAt: before.chapter.updatedAt,
      scope: "paragraph",
      paragraphIndex: 1,
      paragraphText: "Новый второй абзац.",
    };

    const firstResponse = await patchText(server, first.id, requestBody, { key });
    expect(firstResponse.status).toBe(200);
    const firstBody = await readEdited(firstResponse);
    const storedAfterFirst = await app.repositories.chapters.findById(alice.id, first.id);

    // Тело с прежними expected-значениями без ключа уже устарело; с тем же
    // ключом роутер отдаёт сохранённый ответ и не пишет главу второй раз.
    const staleWithoutKey = await patchText(server, first.id, requestBody, {
      key: randomUUID(),
    });
    expect(staleWithoutKey.status).toBe(409);

    const repeated = await patchText(server, first.id, requestBody, { key });
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toEqual(firstBody);

    const storedAfterRepeat = await app.repositories.chapters.findById(alice.id, first.id);
    expect(storedAfterRepeat?.text).toBe("Первый абзац.\n\nНовый второй абзац.\n\nТретий абзац.");
    expect(storedAfterRepeat?.updatedAt.toISOString()).toBe(
      storedAfterFirst?.updatedAt.toISOString(),
    );
    expect(storedAfterRepeat?.updatedAt.toISOString()).toBe(firstBody.chapter.updatedAt);
  });

  it("чужая, несуществующая и невалидная глава дают одинаковый 404 без данных", async () => {
    const bobBook = await app.books.createBook(bob.id, "ЧУЖАЯ-КНИГА-БОБА");
    const bobChapter = await addChapter(
      app,
      bob.id,
      bobBook.id,
      "ЧУЖАЯ-ГЛАВА-БОБА",
      "ЧУЖОЙ-ТЕКСТ-БОБА",
    );
    const bobBefore = await readChapter(server, bobChapter.id, BOB);
    const bobSnapshot = await snapshot(app, bob.id, bobBook.id, bobChapter.id);
    const body = {
      expectedText: bobBefore.chapter.text,
      expectedUpdatedAt: bobBefore.chapter.updatedAt,
      scope: "chapter",
      text: "Перезапись.",
    };

    const foreign = await patchText(server, bobChapter.id, body);
    const missing = await patchText(server, randomUUID(), body);
    const malformed = await patchText(server, "not-a-uuid", body);

    for (const [index, response] of [foreign, missing, malformed].entries()) {
      expect(response.status, `случай ${index}`).toBe(404);
      expect(await jsonOf(response), `случай ${index}`).toEqual({
        error: { code: "not_found", message: "Не найдено." },
      });
    }
    expect(await snapshot(app, bob.id, bobBook.id, bobChapter.id)).toEqual(bobSnapshot);
    expect(bobSnapshot.text).toBe("ЧУЖОЙ-ТЕКСТ-БОБА");
  });

  it("в логах нет текста и названия главы, а ответ идёт без служебных полей", async () => {
    const book = await app.books.createBook(alice.id, "Книга");
    const chapter = await addChapter(
      app,
      alice.id,
      book.id,
      "СЕКРЕТНОЕ-НАЗВАНИЕ-ГЛАВЫ",
      "СЕКРЕТНЫЙ-СТАРЫЙ-ТЕКСТ",
    );
    await app.chapters.setActiveChapter(alice.id, chapter.id);
    const before = await readChapter(server, chapter.id);

    const response = await patchText(server, chapter.id, {
      expectedText: before.chapter.text,
      expectedUpdatedAt: before.chapter.updatedAt,
      scope: "chapter",
      text: "СЕКРЕТНЫЙ-НОВЫЙ-ТЕКСТ",
    });
    expect(response.status).toBe(200);
    const body = await readEdited(response);

    const json = JSON.stringify(body);
    for (const forbidden of [
      "ownerId",
      "authorId",
      "bookId",
      alice.id,
      String(ALICE),
    ]) {
      expect(json, forbidden).not.toContain(forbidden);
    }
    // Владелец получает свой обновлённый текст и название главы.
    expect(body.chapter.text).toBe("СЕКРЕТНЫЙ-НОВЫЙ-ТЕКСТ");
    expect(body.chapter.title).toBe("СЕКРЕТНОЕ-НАЗВАНИЕ-ГЛАВЫ");

    const logs = JSON.stringify(server.logs);
    const forbiddenLogs = [
      "СЕКРЕТНОЕ-НАЗВАНИЕ-ГЛАВЫ",
      "СЕКРЕТНЫЙ-СТАРЫЙ-ТЕКСТ",
      "СЕКРЕТНЫЙ-НОВЫЙ-ТЕКСТ",
    ];
    const initData = authHeaders()["x-telegram-init-data"];
    if (initData !== undefined) {
      forbiddenLogs.push(initData);
    }
    for (const marker of forbiddenLogs) {
      expect(logs, marker).not.toContain(marker);
    }
    expect(logs).toContain("/api/chapters/:chapterId/text");
    expect(logs).not.toContain(chapter.id);
  });
});
