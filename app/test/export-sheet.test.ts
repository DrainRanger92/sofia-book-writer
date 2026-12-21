/**
 * Экспорт листа (спека 011, T-009): рендереры Markdown/DOCX и `ExportService`.
 *
 * Лист — один раздел верхнего уровня с заголовком `title ?? "Лист"` и текстом
 * `formatted_text`, если он непустой, иначе `raw_text`. Имя файла строится
 * общим правилом с fallback `sheet`; пустой/удалённый/чужой лист даёт прежние
 * ошибки без утечки данных. Тесты идут на `pg-mem`, фейковом `MessagingPort` и
 * временном каталоге: сеть, токены и `.env` не нужны.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DOCX_MIME_TYPE,
  docxFileName,
  renderSheetDocx,
} from "../src/adapters/export/docx.js";
import {
  MARKDOWN_MIME_TYPE,
  markdownFileName,
  renderSheetMarkdown,
} from "../src/adapters/export/markdown.js";
import { createFileExportStorage } from "../src/adapters/export/store.js";
import { ValidationError } from "../src/domain/errors.js";
import type { Author } from "../src/domain/types.js";
import { createExportService, type ExportService } from "../src/services/export.js";
import {
  createCapturingLogger,
  createFakeMessagingPort,
  type CapturingLogger,
  type FakeMessagingPort,
} from "./helpers/messaging.js";
import { createAuthor, createTestApp, type TestApp } from "./helpers/services.js";
import { docxParagraphs, readZipText } from "./helpers/zip.js";

const FIXED_NOW = new Date("2026-02-14T23:30:00.000Z");
const DATE = "2026-02-14";
const CHAT_ID = 777;

function decode(data: Uint8Array): string {
  return new TextDecoder("utf-8").decode(data);
}

describe("рендереры листа: Markdown и DOCX (011/T-009)", () => {
  it("Markdown: заголовок title ?? Лист, formatted_text приоритетнее raw_text", () => {
    expect(
      renderSheetMarkdown({
        title: "Лист путешествия",
        rawText: "Сырой текст.",
        formattedText: "Готовый текст.\n\nВторой абзац.",
      }),
    ).toBe("# Лист путешествия\n\nГотовый текст.\n\nВторой абзац.\n");

    expect(
      renderSheetMarkdown({
        title: null,
        rawText: "Только сырой текст.",
        formattedText: null,
      }),
    ).toBe("# Лист\n\nТолько сырой текст.\n");

    // Пробельный formatted_text считается пустым: раздел не остаётся пустым.
    expect(
      renderSheetMarkdown({
        title: "Черновик",
        rawText: "Сырой текст.",
        formattedText: "   \n ",
      }),
    ).toBe("# Черновик\n\nСырой текст.\n");
  });

  it("DOCX: заголовок первого уровня и абзацы выбранного текста", async () => {
    const formatted = await renderSheetDocx({
      title: "Лист путешествия",
      rawText: "Сырой текст.",
      formattedText: "Готовый текст.\n\nВторой абзац.",
    });
    expect(docxParagraphs(readZipText(formatted, "word/document.xml"))).toEqual([
      { style: "Heading1", text: "Лист путешествия" },
      { style: null, text: "Готовый текст." },
      { style: null, text: "Второй абзац." },
    ]);

    const rawOnly = await renderSheetDocx({
      title: null,
      rawText: "Только сырой текст.",
      formattedText: null,
    });
    expect(docxParagraphs(readZipText(rawOnly, "word/document.xml"))).toEqual([
      { style: "Heading1", text: "Лист" },
      { style: null, text: "Только сырой текст." },
    ]);
  });

  it("имя файла листа использует fallback sheet, дату UTC и расширение", () => {
    expect(markdownFileName("Лист путешествия", FIXED_NOW, "sheet")).toBe(
      `list-puteshestviya-${DATE}.md`,
    );
    expect(markdownFileName("", FIXED_NOW, "sheet")).toBe(`sheet-${DATE}.md`);
    expect(docxFileName("!!!", FIXED_NOW, "sheet")).toBe(`sheet-${DATE}.docx`);
  });
});

describe("ExportService: экспорт листа (011/T-009)", () => {
  let app: TestApp;
  let author: Author;
  let other: Author;
  let messaging: FakeMessagingPort;
  let logger: CapturingLogger;
  let directory: string;
  let service: ExportService;

  beforeEach(async () => {
    app = await createTestApp();
    author = await createAuthor(app, 602_001);
    other = await createAuthor(app, 602_002);
    messaging = createFakeMessagingPort();
    logger = createCapturingLogger();
    directory = await mkdtemp(join(tmpdir(), "sofia-export-sheet-"));
    service = createExportService({
      books: app.repositories.books,
      chapters: app.repositories.chapters,
      texts: app.repositories.dictationTexts,
      storage: createFileExportStorage(directory),
      messaging,
      logger,
      now: () => FIXED_NOW,
    });
  });

  afterEach(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function createSheet(
    owner: Author,
    overrides: {
      title?: string | null;
      rawText?: string;
      formattedText?: string | null;
    } = {},
  ) {
    return app.repositories.dictationTexts.create(owner.id, {
      title: overrides.title === undefined ? "Лист путешествия" : overrides.title,
      rawText: overrides.rawText ?? "Сырой текст листа.",
      formattedText:
        overrides.formattedText === undefined
          ? "Готовый текст листа."
          : overrides.formattedText,
      targetBookId: null,
      targetChapterId: null,
      state: "draft",
      formatStatus: "ready",
    });
  }

  it("Markdown: лист с formatted_text, имя файла и квитанция sent", async () => {
    const sheet = await createSheet(author);

    const result = await service.exportSheet(author.id, CHAT_ID, sheet.id);

    expect(result).toEqual({
      kind: "sent",
      format: "markdown",
      filename: `list-puteshestviya-${DATE}.md`,
      mimeType: MARKDOWN_MIME_TYPE,
      data: new TextEncoder().encode(
        "# Лист путешествия\n\nГотовый текст листа.\n",
      ),
    });
    expect(messaging.documents).toHaveLength(1);
    const sent = messaging.documents[0];
    expect(sent?.chatId).toBe(CHAT_ID);
    expect(sent?.document.filename).toBe(`list-puteshestviya-${DATE}.md`);
    expect(sent?.document.mimeType).toBe(MARKDOWN_MIME_TYPE);
    expect(decode(sent?.document.data ?? new Uint8Array())).toBe(
      "# Лист путешествия\n\nГотовый текст листа.\n",
    );
    await expect(readdir(directory)).resolves.toEqual([]);
  });

  it("DOCX: лист только с raw_text и без названия — заголовок Лист и слаг sheet", async () => {
    const sheet = await createSheet(author, {
      title: null,
      rawText: "Только сырой текст.",
      formattedText: null,
    });

    const result = await service.exportSheet(
      author.id,
      CHAT_ID,
      sheet.id,
      "docx",
    );
    if (result.kind !== "sent") {
      throw new Error(`ожидался отправленный файл, получено ${result.kind}`);
    }

    expect(result.format).toBe("docx");
    expect(result.filename).toBe(`sheet-${DATE}.docx`);
    expect(result.mimeType).toBe(DOCX_MIME_TYPE);
    expect(messaging.documents[0]?.document.filename).toBe(`sheet-${DATE}.docx`);
    expect(
      docxParagraphs(readZipText(result.data, "word/document.xml")),
    ).toEqual([
      { style: "Heading1", text: "Лист" },
      { style: null, text: "Только сырой текст." },
    ]);
    await expect(readdir(directory)).resolves.toEqual([]);
  });

  it("чужой, удалённый и пустой лист — прежние ошибки без файла и утечек", async () => {
    const own = await createSheet(author, {
      title: "Свой секретный лист",
      rawText: "Свой секретный текст.",
    });
    const foreign = await createSheet(other, {
      title: "Чужой секретный лист",
      rawText: "Чужой секретный текст.",
    });
    const deleted = await createSheet(author, {
      title: "Удалённый лист",
      rawText: "Удалённый текст.",
    });
    await app.repositories.dictationTexts.softDelete(
      author.id,
      deleted.id,
      FIXED_NOW,
    );
    const empty = await createSheet(author, {
      title: "Пустой лист",
      rawText: "   \n ",
      formattedText: null,
    });

    await expect(
      service.exportSheet(author.id, CHAT_ID, foreign.id),
    ).rejects.toMatchObject({
      name: "NotFoundError",
      resource: "sheet",
      resourceId: foreign.id,
    });
    await expect(
      service.exportSheet(author.id, CHAT_ID, deleted.id),
    ).rejects.toMatchObject({ name: "NotFoundError", resource: "sheet" });
    await expect(
      service.exportSheet(
        author.id,
        CHAT_ID,
        "00000000-0000-4000-8000-000000000000",
      ),
    ).rejects.toMatchObject({ name: "NotFoundError", resource: "sheet" });
    await expect(
      service.exportSheet(author.id, CHAT_ID, empty.id),
    ).rejects.toBeInstanceOf(ValidationError);

    expect(messaging.documents).toHaveLength(0);
    expect(messaging.sent).toHaveLength(0);
    // В логах нет ни названия, ни текста листа.
    const logs = JSON.stringify(logger.entries);
    expect(logs).not.toContain("Свой секретный лист");
    expect(logs).not.toContain("Свой секретный текст.");
    expect(logs).not.toContain("Чужой секретный лист");
    expect(logs).not.toContain("Чужой секретный текст.");
    expect(logs).not.toContain("Удалённый текст.");
    await expect(readdir(directory)).resolves.toEqual([]);

    // Чужой лист не раскрыл даже факт существования: свой автор экспортирует.
    const ownResult = await service.exportSheet(author.id, CHAT_ID, own.id);
    expect(ownResult.kind).toBe("sent");
    expect(messaging.documents).toHaveLength(1);
    await expect(readdir(directory)).resolves.toEqual([]);
  });

  it("незакрытая часть записи не экспортируется и не попадает в логи", async () => {
    const now = new Date("2026-02-14T23:30:00.000Z");
    const sheet = await app.repositories.dictationTexts.create(author.id, {
      title: "Часть записи",
      rawText: "Секретный текст части.",
      formattedText: null,
      targetBookId: null,
      targetChapterId: null,
      state: "draft",
      formatStatus: "idle",
      createdAt: now,
    });
    const session = await app.repositories.recordingSessions.create(author.id, {
      createdAt: now,
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    });
    await app.repositories.recordingChunks.create(author.id, {
      sessionId: session.id,
      partIndex: 1,
      chunkIndex: 0,
      durationSec: 20,
      audioFileId: null,
      textId: sheet.id,
      status: "recognized",
      transcript: "Секретный текст части.",
      createdAt: now,
      updatedAt: now,
    });

    await expect(
      service.exportSheet(author.id, CHAT_ID, sheet.id),
    ).rejects.toMatchObject({
      name: "NotFoundError",
      resource: "sheet",
      resourceId: sheet.id,
    });
    expect(messaging.documents).toHaveLength(0);
    await expect(readdir(directory)).resolves.toEqual([]);
    expect(JSON.stringify(logger.entries)).not.toContain("Секретный текст части.");
  });

  it("в логах нет текста и названия листа после успешного экспорта", async () => {
    const sheet = await createSheet(author, {
      title: "Тайный лист",
      rawText: "Тайный сырой текст.",
      formattedText: "Тайный готовый текст.",
    });

    const result = await service.exportSheet(author.id, CHAT_ID, sheet.id);
    expect(result.kind).toBe("sent");

    const logs = JSON.stringify(logger.entries);
    expect(logs).not.toContain("Тайный лист");
    expect(logs).not.toContain("Тайный сырой текст.");
    expect(logs).not.toContain("Тайный готовый текст.");
    expect(logs).toContain("экспорт отправлен");
    await expect(readdir(directory)).resolves.toEqual([]);
  });
});
