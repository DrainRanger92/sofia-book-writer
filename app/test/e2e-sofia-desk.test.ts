/**
 * Сквозной in-process e2e «Стола» на настоящем HTTP-сервере `pg-mem`
 * (specs/011-sofia-desk, T-034).
 *
 * Проверяются серверные потоки целиком через HTTP API: чанковая запись с
 * живой склейкой и частью 3600 с, ручная правка главы/абзаца/листа с `409`,
 * прикрепление и откат, возврат главы листом, перенос в книгу, экспорт книги/
 * главы/листа, гибридный поиск и деградация. Внешние ASR/LLM/Embeddings/
 * Telegram — фейковые порты, сеть наружу, токены и `.env` не нужны; в логах нет
 * текста рукописи, секретов и `initData`.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PlanEditInput } from "../src/ports/llm.js";
import {
  createTestApp,
  type TestApp,
} from "./helpers/services.js";
import { createMemoryAudioStorage } from "./helpers/audio.js";
import {
  createFakeAsr,
  createFakeLlm,
  createTestDictation,
  type FakeAsr,
  type FakeLlm,
} from "./helpers/dictation.js";
import { createTestEditService } from "./helpers/edits.js";
import { createTestRecordings } from "./helpers/recordings.js";
import {
  createCapturingLogger,
  createFakeMessagingPort,
  type CapturingLogger,
  type FakeMessagingPort,
} from "./helpers/messaging.js";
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
import { createFileExportStorage } from "../src/adapters/export/store.js";
import { createAttachmentService } from "../src/services/attachments.js";
import { createBookService } from "../src/services/books.js";
import { createChapterService } from "../src/services/chapters.js";
import { createExportService } from "../src/services/export.js";
import { createFormattingQueue } from "../src/services/formatting-queue.js";
import { createSearchService } from "../src/services/search.js";
import {
  createSemanticIndexQueue,
  withSemanticIndexing,
  type SemanticIndexQueue,
} from "../src/services/semantic-index.js";
import {
  FakeEmbeddingPort,
  semanticVector,
} from "./helpers/semantic.js";

const NOW_MS = 1_820_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const EXPORTED_AT = new Date("2026-02-14T23:30:00.000Z");
const ALICE = 960_101;
const BOB = 960_102;
const ALICE_USERNAME = "alice_desk";
const ALICE_FIRST_NAME = "Алиса";
const SECRET_TEXT = "СЕКРЕТНЫЙ ТЕКСТ РУКОПИСИ ДЛЯ E2E";
const SECRET_AUDIO = "СЕКРЕТНОЕ АУДИО-1";

function initDataFor(telegramId: number): string {
  return buildSignedInitData({
    authDate: NOW_SEC,
    userId: telegramId,
    firstName: telegramId === ALICE ? ALICE_FIRST_NAME : "Боб",
    username: telegramId === ALICE ? ALICE_USERNAME : "bob_desk",
  });
}

function authHeaders(telegramId = ALICE): Record<string, string> {
  return {
    origin: TEST_PUBLIC_URL,
    "x-telegram-init-data": initDataFor(telegramId),
  };
}

interface Fixture {
  app: TestApp;
  server: TestServer;
  messaging: FakeMessagingPort;
  logger: CapturingLogger;
  logs: LogEntry[];
  asr: FakeAsr;
  llm: FakeLlm;
  recordings: ReturnType<typeof createTestRecordings>;
  dictationTexts: ReturnType<typeof createTestDictation>["dictationTexts"];
  attachments: ReturnType<typeof createAttachmentService>;
  exporter: ReturnType<typeof createExportService>;
  semanticQueue: SemanticIndexQueue;
  embeddingPort: FakeEmbeddingPort;
  exportDir: string;
  transcripts: string[];
  formats: Map<string, string>;
  plan: (input: PlanEditInput) => Promise<never>;
  close(): Promise<void>;
}

let fixture: Fixture | undefined;

async function createFixture(): Promise<Fixture> {
  const app = await createTestApp();
  const exportDir = await mkdtemp(join(tmpdir(), "sofia-e2e-desk-export-"));
  const logs: LogEntry[] = [];
  const logger = createRecordingLogger(logs);
  const captured: CapturingLogger = createCapturingLogger();
  const messaging = createFakeMessagingPort();
  const transcripts: string[] = [];
  const formats = new Map<string, string>();
  const asr = createFakeAsr(async () => {
    const text = transcripts.shift();
    if (text === undefined) {
      throw new Error("e2e: не задана расшифровка ASR");
    }
    return { text, model: "fake-asr" };
  });
  const plan = async (_input: PlanEditInput): Promise<never> => {
    throw new Error("e2e: план правки не задан");
  };
  const llm = createFakeLlm(
    async (rawText) => formats.get(rawText) ?? rawText.trim(),
    (input) => plan(input),
  );
  const storage = createMemoryAudioStorage();
  const embeddingPort = new FakeEmbeddingPort();
  const semanticQueue = createSemanticIndexQueue({
    books: app.repositories.books,
    chapters: app.repositories.chapters,
    texts: app.repositories.dictationTexts,
    embeddings: app.repositories.semanticEmbeddings,
    recovery: app.repositories.semanticIndexQueue,
    provider: embeddingPort,
    logger,
  });
  const wired = withSemanticIndexing(
    app.repositories,
    app.transactions,
    semanticQueue,
  );
  const wiredApp: TestApp = {
    ...app,
    repositories: wired.repositories,
    transactions: wired.transactions,
    books: createBookService({
      books: wired.repositories.books,
      transactions: wired.transactions,
    }),
    chapters: createChapterService({
      books: wired.repositories.books,
      chapters: wired.repositories.chapters,
      transactions: wired.transactions,
    }),
  };
  const formattingQueue = createFormattingQueue({
    texts: wired.repositories.dictationTexts,
    queue: wired.repositories.dictationTextQueue,
    llm,
    logger,
  });
  const dictation = createTestDictation({
    app: wiredApp,
    logger,
    storage,
    asr,
    llm,
    pendingTtlMinutes: 60,
    onFormatRequested: () => formattingQueue.wake(),
  });
  const edits = createTestEditService({
    app: wiredApp,
    logger,
    storage,
    asr,
    llm,
  });
  const recordings = createTestRecordings({
    app: wiredApp,
    logger,
    asr,
    storage,
    onFormatRequested: () => formattingQueue.wake(),
  });
  const attachments = createAttachmentService({
    texts: wired.repositories.dictationTexts,
    books: wired.repositories.books,
    chapters: wired.repositories.chapters,
    chapterService: wiredApp.chapters,
    operations: wired.repositories.contentOperations,
    transactions: wired.transactions,
    logger,
  });
  const search = createSearchService({
    books: wired.repositories.books,
    chapters: wired.repositories.chapters,
    texts: wired.repositories.dictationTexts,
    logger,
    semantic: {
      embeddings: wired.repositories.semanticEmbeddings,
      provider: embeddingPort,
    },
  });
  const exporter = createExportService({
    books: wired.repositories.books,
    chapters: wired.repositories.chapters,
    texts: wired.repositories.dictationTexts,
    storage: createFileExportStorage(exportDir),
    messaging,
    logger,
    now: () => EXPORTED_AT,
  });
  const server = await startTestServer({
    app: wiredApp,
    now: () => NOW_MS,
    dictation: dictation.service,
    dictationTexts: dictation.dictationTexts,
    formattingQueue,
    edits: edits.service,
    recordings: recordings.service,
    attachments,
    search,
    exporter,
    config: testConfig({ EXPORT_DIR: exportDir }),
  });
  await formattingQueue.start();
  await semanticQueue.start();

  return {
    app: wiredApp,
    server,
    messaging,
    logger: captured,
    logs,
    asr,
    llm,
    recordings,
    dictationTexts: dictation.dictationTexts,
    attachments,
    exporter,
    semanticQueue,
    embeddingPort,
    exportDir,
    transcripts,
    formats,
    plan,
    close: async () => {
      await formattingQueue.stop();
      await semanticQueue.stop();
      await server.close();
      await app.close();
      await rm(exportDir, { recursive: true, force: true });
    },
  };
}

interface ApiResult {
  status: number;
  body: unknown;
  text: string;
  headers: Headers;
}

async function request(
  method: string,
  path: string,
  options: {
    body?: unknown;
    key?: string | undefined;
    telegramId?: number | undefined;
  } = {},
): Promise<ApiResult> {
  if (fixture === undefined) {
    throw new Error("e2e: фикстура не создана");
  }
  const headers: Record<string, string> = {
    ...authHeaders(options.telegramId ?? ALICE),
  };
  if (options.key !== undefined) {
    headers["idempotency-key"] = options.key;
  }
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await fetch(`${fixture.server.baseUrl}${path}`, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text === "" ? null : (JSON.parse(text) as unknown),
    text,
    headers: response.headers,
  };
}

async function uploadAudioChunk(
  recordingId: string,
  options: {
    partIndex: number;
    chunkIndex: number;
    durationSec: number;
    body: string;
    key?: string;
  },
): Promise<ApiResult> {
  if (fixture === undefined) {
    throw new Error("e2e: фикстура не создана");
  }
  const response = await fetch(
    `${fixture.server.baseUrl}/api/dictation/recordings/${recordingId}/chunks`,
    {
      method: "POST",
      headers: {
        ...authHeaders(),
        origin: TEST_PUBLIC_URL,
        "idempotency-key": options.key ?? randomUUID(),
        "content-type": "audio/webm;codecs=opus",
        "x-recording-part": String(options.partIndex),
        "x-chunk-index": String(options.chunkIndex),
        "x-chunk-duration-sec": String(options.durationSec),
      },
      body: new TextEncoder().encode(options.body),
    },
  );
  const text = await response.text();
  return {
    status: response.status,
    body: text === "" ? null : (JSON.parse(text) as unknown),
    text,
    headers: response.headers,
  };
}

function errorCode(body: unknown): string | undefined {
  const error = (body as { error?: { code?: unknown } } | null)?.error;
  return typeof error?.code === "string" ? error.code : undefined;
}

function expectCleanFixtureLogs(f: Fixture, markers: readonly string[]): void {
  const text = JSON.stringify([...f.logs, ...f.server.logs, ...f.logger.entries]);
  for (const marker of [
    ...markers,
    SECRET_TEXT,
    SECRET_AUDIO,
    ALICE_USERNAME,
    ALICE_FIRST_NAME,
    String(ALICE),
    initDataFor(ALICE),
    initDataFor(BOB),
    "ownerId",
    "initData",
    "telegram_id",
  ]) {
    if (marker !== "") {
      expect(text, marker).not.toContain(marker);
    }
  }
}

beforeEach(async () => {
  fixture = await createFixture();
});

afterEach(async () => {
  if (fixture !== undefined) {
    await fixture.close();
    fixture = undefined;
  }
});

async function seedBookChapter(
  title: string,
  chapterTitle: string,
  text = "",
): Promise<{ bookId: string; chapterId: string }> {
  const book = await request("POST", "/api/books", {
    body: { title },
    key: randomUUID(),
  });
  expect(book.status).toBe(201);
  const bookId = (book.body as { book: { id: string } }).book.id;
  const created = await request("POST", `/api/books/${bookId}/chapters`, {
    body: { title: chapterTitle },
    key: randomUUID(),
  });
  expect(created.status).toBe(201);
  const chapterId = (
    created.body as { structure: { chapters: Array<{ id: string }> } }
  ).structure.chapters[0]!.id;
  if (text !== "") {
    const detail = await request("GET", `/api/chapters/${chapterId}`);
    expect(detail.status).toBe(200);
    const chapter = (
      detail.body as {
        chapter: { text: string; updatedAt: string };
      }
    ).chapter;
    const edited = await request("PATCH", `/api/chapters/${chapterId}/text`, {
      body: {
        scope: "chapter",
        text,
        expectedText: chapter.text,
        expectedUpdatedAt: chapter.updatedAt,
      },
      key: randomUUID(),
    });
    expect(edited.status).toBe(200);
  }
  return { bookId, chapterId };
}

async function createNote(text: string): Promise<{ id: string; rawText: string }> {
  const response = await request("POST", "/api/dictation/notes", {
    body: { text },
    key: randomUUID(),
  });
  expect(response.status).toBe(200);
  return (response.body as { text: { id: string; rawText: string } }).text;
}

describe("e2e «Стол»: запись чанками, правка, операции, экспорт, поиск", () => {
  it("чанковая запись: живая склейка, часть 3600, следующая часть и видимые листы", async () => {
    const f = fixture!;
    await seedBookChapter("Книга записи", "Глава записи");
    const session = await request("POST", "/api/dictation/recordings", {
      key: randomUUID(),
    });
    expect(session.status).toBe(201);
    const sessionId = (
      session.body as { recording: { id: string } }
    ).recording.id;

    // Живая склейка: чанки приходят по порядку и сразу попадают в текст части.
    f.transcripts.push("Первый фрагмент");
    const first = await uploadAudioChunk(sessionId, {
      partIndex: 1,
      chunkIndex: 0,
      durationSec: 25,
      body: "chunk-0",
    });
    expect(first.status).toBe(200);
    expect(first.text).toContain("Первый фрагмент");

    // Второй чанк с заголовками части/индекса/длительности (как у загрузчика).
    f.transcripts.push("Второй фрагмент");
    const second = await uploadAudioChunk(sessionId, {
      partIndex: 1,
      chunkIndex: 1,
      durationSec: 25,
      body: "chunk-1",
    });
    expect(second.status).toBe(200);
    const secondBody = second.body as {
      chunk: { status: string; transcript: string };
      part: { rawText: string; durationSec: number };
      text: { rawText: string; id: string };
    };
    expect(secondBody.chunk.status).toBe("recognized");
    expect(secondBody.part.rawText).toBe("Первый фрагмент Второй фрагмент");
    expect(secondBody.text.rawText).toBe("Первый фрагмент Второй фрагмент");
    expect(secondBody.part.durationSec).toBe(50);

    // Незакрытая часть не видна в активной ленте «Листы».
    const beforeFinish = await request("GET", "/api/dictation/texts");
    expect(beforeFinish.status).toBe(200);
    expect((beforeFinish.body as { items: unknown[] }).items).toEqual([]);

    // Свыше 3600 с часть не закрывается: 400 part_too_long без потери чанков.
    const tooLong = await request(
      "POST",
      `/api/dictation/recordings/${sessionId}/parts/1/finish`,
      { body: { durationSec: 3601 }, key: randomUUID() },
    );
    expect(tooLong.status).toBe(400);
    expect(errorCode(tooLong.body)).toBe("part_too_long");

    // Часть 3600 закрывается с заголовком «Запись · часть 1», начинается часть 2.
    const finishPart = await request(
      "POST",
      `/api/dictation/recordings/${sessionId}/parts/1/finish`,
      { body: { durationSec: 3600 }, key: randomUUID() },
    );
    expect(finishPart.status).toBe(200);
    const finishedPart = finishPart.body as {
      part: { title: string; durationSec: number; closed: boolean };
      text: { id: string; title: string; formatStatus: string };
      recording: { partIndex: number };
    };
    expect(finishedPart.part).toMatchObject({
      title: "Запись · часть 1",
      closed: true,
    });
    expect(finishedPart.text).toMatchObject({
      title: "Запись · часть 1",
      formatStatus: "queued",
    });
    expect(finishedPart.recording.partIndex).toBe(2);

    f.transcripts.push("Третья часть");
    const nextPart = await uploadAudioChunk(sessionId, {
      partIndex: 2,
      chunkIndex: 0,
      durationSec: 25,
      body: "chunk-2",
    });
    expect(nextPart.status).toBe(200);
    const nextBody = nextPart.body as {
      part: { title: null; partIndex: number; rawText: string };
      text: { id: string; title: null };
    };
    expect(nextBody.part).toMatchObject({
      partIndex: 2,
      title: null,
      rawText: "Третья часть",
    });
    expect(nextBody.text.id).not.toBe(finishedPart.text.id);
    expect(nextBody.text.title).toBeNull();

    const finish = await request(
      "POST",
      `/api/dictation/recordings/${sessionId}/finish`,
      { key: randomUUID() },
    );
    expect(finish.status).toBe(200);
    const finishBody = finish.body as {
      recording: { status: string; parts: Array<{ partIndex: number }> };
    };
    expect(finishBody.recording.status).toBe("finished");
    expect(finishBody.recording.parts.map((part) => part.partIndex)).toEqual([1, 2]);

    const list = await request("GET", "/api/dictation/texts");
    expect(list.status).toBe(200);
    const items = (list.body as { items: Array<{ id: string }> }).items;
    expect(items.map((item) => item.id).sort()).toEqual(
      [finishedPart.text.id, nextBody.text.id].sort(),
    );
    expect(f.asr.calls.length).toBe(3);
    expectCleanFixtureLogs(f, ["Книга записи", "Глава записи", "Первый фрагмент", "Третья часть"]);
  });

  it("ручная правка главы, абзаца и листа сохраняет CAS и отвечает 409 при конфликте", async () => {
    const f = fixture!;
    const { chapterId } = await seedBookChapter(
      "Книга правки",
      "Глава правки",
      "Первый абзац.\n\nВторой абзац.",
    );

    const detail = await request("GET", `/api/chapters/${chapterId}`);
    const chapter = (
      detail.body as {
        chapter: { text: string; updatedAt: string };
      }
    ).chapter;

    // Ручная правка всего текста без ИИ.
    const edited = await request("PATCH", `/api/chapters/${chapterId}/text`, {
      body: {
        scope: "chapter",
        text: "Новый первый.\n\nНовый второй.",
        expectedText: chapter.text,
        expectedUpdatedAt: chapter.updatedAt,
      },
      key: randomUUID(),
    });
    expect(edited.status).toBe(200);
    const editedChapter = (
      edited.body as { chapter: { text: string; updatedAt: string; wordCount: number } }
    ).chapter;
    expect(editedChapter.text).toBe("Новый первый.\n\nНовый второй.");
    expect(editedChapter.wordCount).toBe(4);

    // Устаревший expectedText/updatedAt — 409 chapter_changed без изменений.
    const conflict = await request("PATCH", `/api/chapters/${chapterId}/text`, {
      body: {
        scope: "chapter",
        text: "Не должно сохраниться.",
        expectedText: chapter.text,
        expectedUpdatedAt: chapter.updatedAt,
      },
      key: randomUUID(),
    });
    expect(conflict.status).toBe(409);
    expect(errorCode(conflict.body)).toBe("chapter_changed");

    // Правка одного абзаца: пустой текст удаляет абзац.
    const paragraph = await request("PATCH", `/api/chapters/${chapterId}/text`, {
      body: {
        scope: "paragraph",
        paragraphIndex: 1,
        paragraphText: "Третий абзац.",
        expectedText: editedChapter.text,
        expectedUpdatedAt: editedChapter.updatedAt,
      },
      key: randomUUID(),
    });
    expect(paragraph.status).toBe(200);
    const afterParagraph = (
      paragraph.body as { chapter: { text: string; updatedAt: string } }
    ).chapter;
    expect(afterParagraph.text).toBe("Новый первый.\n\nТретий абзац.");

    const deleted = await request("PATCH", `/api/chapters/${chapterId}/text`, {
      body: {
        scope: "paragraph",
        paragraphIndex: 0,
        paragraphText: "",
        expectedText: afterParagraph.text,
        expectedUpdatedAt: afterParagraph.updatedAt,
      },
      key: randomUUID(),
    });
    expect(deleted.status).toBe(200);
    expect((deleted.body as { chapter: { text: string } }).chapter.text).toBe(
      "Третий абзац.",
    );

    // Ручная правка листа: raw и formatted, пустой запрещён, 409 sheet_changed.
    const note = await createNote("Сырой текст листа.");
    const detailSheet = await request("GET", `/api/dictation/texts/${note.id}`);
    expect(detailSheet.status).toBe(200);
    const sheet = (
      detailSheet.body as { text: { updatedAt: string; rawText: string } }
    ).text;
    const sheetEdit = await request(
      "PATCH",
      `/api/dictation/texts/${note.id}/text`,
      {
        body: {
          variant: "raw",
          text: "Исправленный текст листа.",
          expectedText: sheet.rawText,
          expectedUpdatedAt: sheet.updatedAt,
        },
        key: randomUUID(),
      },
    );
    expect(sheetEdit.status).toBe(200);
    const editedSheet = (
      sheetEdit.body as { text: { rawText: string; updatedAt: string } }
    ).text;
    expect(editedSheet.rawText).toBe("Исправленный текст листа.");

    const emptySheet = await request(
      "PATCH",
      `/api/dictation/texts/${note.id}/text`,
      {
        body: {
          variant: "raw",
          text: "   ",
          expectedText: editedSheet.rawText,
          expectedUpdatedAt: editedSheet.updatedAt,
        },
        key: randomUUID(),
      },
    );
    expect(emptySheet.status).toBe(400);
    expect(errorCode(emptySheet.body)).toBe("sheet_empty");

    const staleSheet = await request(
      "PATCH",
      `/api/dictation/texts/${note.id}/text`,
      {
        body: {
          variant: "raw",
          text: "Не должно сохраниться.",
          expectedText: sheet.rawText,
          expectedUpdatedAt: sheet.updatedAt,
        },
        key: randomUUID(),
      },
    );
    expect(staleSheet.status).toBe(409);
    expect(errorCode(staleSheet.body)).toBe("sheet_changed");
    const unchanged = await request("GET", `/api/dictation/texts/${note.id}`);
    expect(
      (unchanged.body as { text: { rawText: string } }).text.rawText,
    ).toBe("Исправленный текст листа.");

    expectCleanFixtureLogs(f, [
      "Книга правки",
      "Глава правки",
      "Первый абзац.",
      "Исправленный текст листа.",
    ]);
  });

  it("прикрепление/отмена, возврат главы листом, перенос в книгу и экспорт книги/главы/листа", async () => {
    const f = fixture!;
    const source = await seedBookChapter("Исходная книга", "Первая глава", "Начало.");
    const secondChapterRes = await request(
      "POST",
      `/api/books/${source.bookId}/chapters`,
      { body: { title: "Вторая глава" }, key: randomUUID() },
    );
    expect(secondChapterRes.status).toBe(201);
    const target = await seedBookChapter("Целевая книга", "Целевая глава", "Цель.");

    // Экспорт книги, главы и листа в Markdown/DOCX: файлы уходят в чат.
    const bookExport = await request("POST", "/api/export", {
      body: { scope: "book", targetId: source.bookId, format: "markdown" },
      key: randomUUID(),
    });
    expect(bookExport.status).toBe(200);
    expect(bookExport.body).toMatchObject({ kind: "sent", format: "markdown" });
    const chapterExport = await request("POST", "/api/export", {
      body: { scope: "chapter", targetId: source.chapterId, format: "docx" },
      key: randomUUID(),
    });
    expect(chapterExport.status).toBe(200);
    expect(chapterExport.body).toMatchObject({ kind: "sent", format: "docx" });

    const note = await createNote("Текст листа для экспорта.");
    const sheetExport = await request("POST", "/api/export", {
      body: { scope: "sheet", targetId: note.id, format: "markdown" },
      key: randomUUID(),
    });
    expect(sheetExport.status).toBe(200);
    const sheetExportBody = sheetExport.body as { filename: string };
    expect(sheetExportBody.filename).toMatch(/-2026-02-14\.md$/u);
    expect(f.messaging.documents).toHaveLength(3);
    expect(await readdir(f.exportDir)).toEqual([]);

    // Прикрепление листа к главе и откат через операцию.
    const attachSheet = await createNote(
      "Первый абзац листа.\n\nВторой абзац листа.",
    );
    const attach = await request("POST", "/api/attachments", {
      body: {
        textId: attachSheet.id,
        variant: "raw",
        target: { kind: "chapter", chapterId: source.chapterId },
      },
      key: randomUUID(),
    });
    expect(attach.status).toBe(200);
    const attached = attach.body as { operationId: string; chapter: { text: string } };
    expect(attached.chapter.text).toBe(
      "Начало.\n\nПервый абзац листа.\n\nВторой абзац листа.",
    );
    const undoAttach = await request(
      "POST",
      `/api/operations/${attached.operationId}/undo`,
      { key: randomUUID() },
    );
    expect(undoAttach.status).toBe(200);
    const attachedUndo = undoAttach.body as { chapter: { text: string } };
    expect(attachedUndo.chapter.text).toBe("Начало.");

    // Возврат главы листом и откат через операцию.
    const toSheet = await request(
      "POST",
      `/api/chapters/${source.chapterId}/to-sheet`,
      { body: { removeChapter: true }, key: randomUUID() },
    );
    expect(toSheet.status).toBe(200);
    const toSheetBody = toSheet.body as {
      operationId: string;
      chapterDeleted: boolean;
      text: { id: string; rawText: string };
    };
    expect(toSheetBody.chapterDeleted).toBe(true);
    expect(toSheetBody.text.rawText).toBe("Начало.");
    const undoneToSheet = await request(
      "POST",
      `/api/operations/${toSheetBody.operationId}/undo`,
      { key: randomUUID() },
    );
    expect(undoneToSheet.status).toBe(200);
    const sourceAfterUndo = await request(
      "GET",
      `/api/chapters/${source.chapterId}`,
    );
    expect(sourceAfterUndo.status).toBe(200);
    expect(
      (sourceAfterUndo.body as { chapter: { text: string } }).chapter.text,
    ).toBe("Начало.");

    // Перенос главы в другую книгу.
    const moved = await request(
      "POST",
      `/api/chapters/${source.chapterId}/move-to-book`,
      { body: { targetBookId: target.bookId }, key: randomUUID() },
    );
    expect(moved.status).toBe(200);
    const movedBody = moved.body as {
      sourceBook: { chapters: unknown[] };
      targetBook: { chapters: Array<{ id: string; position: number }> };
    };
    expect(movedBody.sourceBook.chapters).toHaveLength(1);
    expect(
      movedBody.targetBook.chapters.map((chapter) => chapter.id),
    ).toContain(source.chapterId);
    expect(
      movedBody.targetBook.chapters.map((chapter) => chapter.position),
    ).toEqual([0, 1]);
    const targetStructure = await request(
      "GET",
      `/api/books/${target.bookId}/chapters`,
    );
    expect(
      (targetStructure.body as { chapters: Array<{ id: string }> }).chapters.map(
        (chapter) => chapter.id,
      ),
    ).toContain(source.chapterId);

    expectCleanFixtureLogs(f, [
      "Исходная книга",
      "Целевая книга",
      "Первая глава",
      "Текст листа для экспорта.",
      "Первый абзац листа.",
    ]);
  });

  it("гибридный поиск находит лист по смыслу, деградирует до прямого и изолирует владельцев", async () => {
    const f = fixture!;
    await seedBookChapter("Поезд и дорога", "Станция", "Сцена на вокзале, усталый путник.");
    const semanticNote = await createNote("Сцена на вокзале, путник ждёт отправления.");
    const directNote = await createNote("Прямое слово веранда в тексте.");
    await f.semanticQueue.flush();

    const response = await request(
      "GET",
      `/api/search?q=${encodeURIComponent("поезд")}`,
    );
    expect(response.status).toBe(200);
    const body = response.body as {
      groups: {
        sheets: Array<{ id: string; semantic: boolean }>;
        chapters: Array<{ semantic: boolean }>;
        books: Array<{ title: string; semantic: boolean }>;
      };
    };
    const semanticSheets = body.groups.sheets.filter((item) => item.semantic);
    expect(semanticSheets.some((item) => item.id === semanticNote.id)).toBe(true);
    expect(body.groups.chapters.some((item) => item.semantic)).toBe(true);
    expect(body.groups.books.some((item) => item.title === "Поезд и дорога")).toBe(true);

    // Прямой поиск по «веранда» находит лист без тега «по смыслу».
    const direct = await request(
      "GET",
      `/api/search?q=${encodeURIComponent("веранда")}`,
    );
    expect(direct.status).toBe(200);
    const directBody = direct.body as {
      groups: { sheets: Array<{ id: string; semantic: boolean }> };
    };
    const directMatch = directBody.groups.sheets.find(
      (item) => item.id === directNote.id,
    );
    expect(directMatch?.semantic).toBe(false);

    // Ошибка провайдера эмбеддингов деградирует до прямого поиска без тега и
    // без текста запроса/рукописи в логах.
    f.embeddingPort.failWith = new Error("embedding timeout");
    const degraded = await request(
      "GET",
      `/api/search?q=${encodeURIComponent("поезд")}`,
    );
    expect(degraded.status).toBe(200);
    const degradedBody = degraded.body as {
      groups: { sheets: Array<{ id: string; semantic: boolean }> };
    };
    expect(degradedBody.groups.sheets.some((item) => item.semantic)).toBe(false);
    expect(degradedBody.groups.sheets.some((item) => item.id === semanticNote.id)).toBe(
      false,
    );
    // Прямой поиск остаётся доступным и не отдаёт ошибку пользователю.
    expect(degraded.status).toBe(200);
    expect((degraded.body as { query: string }).query).toBe("поезд");

    // Второй владелец не видит данные первого.
    const foreign = await request(
      "GET",
      `/api/search?q=${encodeURIComponent("веранда")}`,
      { telegramId: BOB },
    );
    expect(foreign.status).toBe(200);
    expect(
      (foreign.body as { groups: { sheets: unknown[] } }).groups.sheets,
    ).toEqual([]);
    const foreignSheet = await request(
      "GET",
      `/api/dictation/texts/${semanticNote.id}`,
      { telegramId: BOB },
    );
    expect(foreignSheet.status).toBe(404);

    expect(semanticVector("поезд").length).toBeGreaterThan(0);
    expectCleanFixtureLogs(f, [
      "Поезд и дорога",
      "Станция",
      "Сцена на вокзале",
      "веранда",
    ]);
  });
});
