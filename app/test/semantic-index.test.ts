/**
 * Семантическая индексация и очередь (specs/011-sofia-desk, T-011).
 *
 * Тесты без сети: `pg-mem` + миграции, фейковый `EmbeddingPort`. Проверяются
 * индексация книг/глав/листов после изменений, сверка `content_hash`/модели,
 * хранение только вектора/хэша/модели без текста, удаление при удалении/
 * подтверждении сущностей, неблокирующая постановка задач, ошибки провайдера с
 * ограниченным повтором, восстановление после рестарта, прикрепление/откат и
 * правка через транзакцию, а также гигиена логов.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildBookSemanticText,
  buildChapterSemanticText,
  buildSheetSemanticText,
  semanticContentHash,
} from "../src/domain/search.js";
import { EmbeddingError } from "../src/ports/embeddings.js";
import { createAttachmentService } from "../src/services/attachments.js";
import {
  SEMANTIC_INDEX_MAX_ATTEMPTS,
  createSemanticIndexQueue,
} from "../src/services/semantic-index.js";
import {
  FakeEmbeddingPort,
  createSemanticHarness,
  semanticVector,
  type SemanticHarness,
} from "./helpers/semantic.js";
import { createAuthor } from "./helpers/services.js";

const ALICE = 970_001;
const NOW_MS = 1_860_000_000_000;

describe("семантическая индексация (T-011)", () => {
  let harness: SemanticHarness;

  beforeEach(async () => {
    harness = await createSemanticHarness({
      now: () => new Date(NOW_MS),
      pollMs: 60_000,
    });
  });

  afterEach(async () => {
    await harness.close();
  });

  it("индексирует книги, главы и листы, сверяет content_hash и не хранит текст", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    const titleSecret = "СЕКРЕТ-НАЗВАНИЕ-КНИГИ";
    const chapterSecret = "СЕКРЕТ-ТЕКСТ-ГЛАВЫ ПРО ПОЕЗД НА ВОКЗАЛЕ";
    const sheetSecret = "СЕКРЕТ-ТЕКСТ-ЛИСТА ПРО МОРЕ И ВОЛНЫ";
    const book = await harness.books.createBook(
      alice.id,
      `${titleSecret} и поезд`,
    );
    const chapter = await harness.addChapterWithText(
      alice.id,
      book.id,
      "Дорога",
      chapterSecret,
    );
    const sheet = await harness.addSheet(alice.id, {
      title: "Заметка",
      rawText: sheetSecret,
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });

    await harness.queue.flush();

    const rows = await harness.repositories.semanticEmbeddings.listByOwner(alice.id);
    expect(rows).toHaveLength(3);
    const byType = new Map(rows.map((row) => [row.entityType, row]));
    const bookRow = byType.get("book");
    const chapterRow = byType.get("chapter");
    const sheetRow = byType.get("sheet");
    expect(bookRow?.entityId).toBe(book.id);
    expect(chapterRow?.entityId).toBe(chapter.id);
    expect(sheetRow?.entityId).toBe(sheet.id);
    expect(bookRow?.model).toBe("fake-embed-v1");
    expect(bookRow?.contentHash).toBe(
      semanticContentHash(buildBookSemanticText({ title: `${titleSecret} и поезд` })),
    );
    expect(bookRow?.vector).toEqual(semanticVector(`${titleSecret} и поезд`));
    expect(chapterRow?.contentHash).toBe(
      semanticContentHash(
        buildChapterSemanticText({ title: "Дорога", text: chapterSecret }),
      ),
    );
    expect(chapterRow?.vector).toEqual(
      semanticVector(`Дорога\n\n${chapterSecret}`),
    );
    expect(sheetRow?.contentHash).toBe(
      semanticContentHash(
        buildSheetSemanticText({
          title: "Заметка",
          rawText: sheetSecret,
          formattedText: null,
        }),
      ),
    );

    // В самой таблице и в логах нет текста рукописи/названий.
    const raw = await harness.app.database.pool.query(
      "select * from semantic_embeddings",
    );
    const stored = JSON.stringify(raw.rows);
    const logs = JSON.stringify(harness.logs);
    for (const secret of [titleSecret, chapterSecret, sheetSecret]) {
      expect(stored).not.toContain(secret);
      expect(logs).not.toContain(secret);
    }

    const callsAfterFirst = harness.port.calls.length;
    await harness.queue.flush();
    expect(harness.port.calls.length).toBe(callsAfterFirst);

    // Изменились книга и лист: пересчитываются только они, глава остаётся.
    await harness.books.renameBook(alice.id, book.id, "Сад и веранда");
    const updatedSheet = await harness.dictationTexts.editText(alice.id, sheet.id, {
      variant: "raw",
      text: "Новый текст про ветер на веранде.",
      expectedText: sheet.rawText,
      expectedUpdatedAt: sheet.updatedAt,
    });
    if (updatedSheet.kind !== "updated") {
      throw new Error("лист не изменён");
    }
    await harness.queue.flush();

    expect(harness.port.calls.length).toBe(callsAfterFirst + 2);
    const changedRows = await harness.repositories.semanticEmbeddings.listByOwner(
      alice.id,
    );
    const changedBook = changedRows.find((row) => row.entityType === "book");
    const changedChapter = changedRows.find((row) => row.entityType === "chapter");
    const changedSheet = changedRows.find((row) => row.entityType === "sheet");
    expect(changedBook?.contentHash).toBe(
      semanticContentHash(buildBookSemanticText({ title: "Сад и веранда" })),
    );
    expect(changedSheet?.vector).toEqual(
      semanticVector("Заметка\n\nНовый текст про ветер на веранде."),
    );
    expect(changedChapter?.contentHash).toBe(chapterRow?.contentHash);
  });

  it("удаляет эмбеддинги при удалении книги (каскад глав), главы, листа и подтверждении", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    const book = await harness.books.createBook(alice.id, "Книга на удаление");
    const chapter = await harness.addChapterWithText(
      alice.id,
      book.id,
      "Глава про море",
      "Волны бились о берег.",
    );
    const sheet = await harness.addSheet(alice.id, {
      title: "Лист про поезд",
      rawText: "Усталый путник ждал поезд на вокзале.",
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    await harness.queue.flush();
    expect(
      (await harness.repositories.semanticEmbeddings.listByOwner(alice.id)).length,
    ).toBe(3);

    await harness.books.deleteBook(alice.id, book.id);
    await harness.queue.flush();
    const afterBookDelete =
      await harness.repositories.semanticEmbeddings.listByOwner(alice.id);
    expect(afterBookDelete.map((row) => row.entityType)).toEqual(["sheet"]);
    expect(afterBookDelete[0]?.entityId).toBe(sheet.id);

    await harness.dictationTexts.remove(alice.id, sheet.id);
    await harness.queue.flush();
    expect(
      await harness.repositories.semanticEmbeddings.listByOwner(alice.id),
    ).toEqual([]);

    // Подтверждение листа пишет текст в главу и убирает лист из активного поиска:
    // эмбеддинг листа удаляется, эмбеддинг главы обновляется.
    const book2 = await harness.books.createBook(alice.id, "Книга для подтверждения");
    const chapter2 = await harness.addChapterWithText(
      alice.id,
      book2.id,
      "Глава вторая",
      "Старый текст.",
    );
    const sheet2 = await harness.addSheet(alice.id, {
      title: "Лист к подтверждению",
      rawText: "Новый текст про сад.",
      targetBookId: book2.id,
      targetChapterId: chapter2.id,
    });
    await harness.queue.flush();
    const confirmed = await harness.dictationTexts.confirm(alice.id, sheet2.id, {
      variant: "raw",
      chapterId: chapter2.id,
    });
    if (confirmed.kind !== "appended") {
      throw new Error("лист не подтверждён");
    }
    await harness.queue.flush();
    const afterConfirm =
      await harness.repositories.semanticEmbeddings.listByOwner(alice.id);
    expect(afterConfirm.map((row) => row.entityType).sort()).toEqual([
      "book",
      "chapter",
    ]);
    const chapterRow = afterConfirm.find((row) => row.entityType === "chapter");
    const updatedChapter = await harness.chapters.getChapter(
      alice.id,
      chapter2.id,
    );
    expect(chapterRow?.contentHash).toBe(
      semanticContentHash(
        buildChapterSemanticText({
          title: updatedChapter.title,
          text: updatedChapter.text,
        }),
      ),
    );
  });

  it("ставит задачи не блокируя сохранение, переживает ошибку провайдера и повторяет с ограничением", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    await harness.queue.start();

    const hold = harness.port.holdNext();
    const secret = "СЕКРЕТ-НЕБЛОКИРУЮЩЕГО-СОХРАНЕНИЯ";
    const savePromise = harness.addSheet(alice.id, {
      title: "Лист",
      rawText: `Текст про поезд ${secret}`,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const saved = await Promise.race([
      savePromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("сохранение заблокировано провайдером")),
          2_000,
        );
      }),
    ]);
    clearTimeout(timer);
    expect(saved.id).toBeTruthy();
    await harness.port.waitForCalls(1);
    hold.release();
    await harness.queue.flush();
    const firstRow = await harness.repositories.semanticEmbeddings.findById(
      alice.id,
      "sheet",
      saved.id,
    );
    expect(firstRow).not.toBeNull();

    // Провайдер недоступен: сохранение проходит, задача повторяется
    // ограниченное число раз, запись отсутствует, логи без текста.
    const callsBeforeFailure = harness.port.calls.length;
    harness.port.failWith = new EmbeddingError("timeout");
    const failedSecret = "СЕКРЕТ-ПРИ-ОШИБКЕ-ПРОВАЙДЕРА";
    const stillSaved = await harness.addSheet(alice.id, {
      title: "Лист при сбое",
      rawText: `Текст про море ${failedSecret}`,
    });
    await harness.queue.flush();
    expect(harness.port.calls.length - callsBeforeFailure).toBe(
      SEMANTIC_INDEX_MAX_ATTEMPTS,
    );
    expect(
      await harness.repositories.semanticEmbeddings.findById(
        alice.id,
        "sheet",
        stillSaved.id,
      ),
    ).toBeNull();
    expect(
      await harness.repositories.dictationTexts.findById(alice.id, stillSaved.id),
    ).not.toBeNull();
    const failureLogs = JSON.stringify(harness.logs);
    expect(failureLogs).toContain('"reason":"timeout"');
    expect(failureLogs).not.toContain(failedSecret);
    expect(failureLogs).not.toContain(secret);

    // После восстановления провайдера задача с повторной попыткой проходит.
    harness.port.failWith = new EmbeddingError("timeout");
    harness.port.failuresRemaining = 1;
    const callsBeforeRetry = harness.port.calls.length;
    const retried = await harness.addSheet(alice.id, {
      title: "Лист после восстановления",
      rawText: "Ветер шумел на веранде.",
    });
    await harness.queue.flush();
    expect(harness.port.calls.length - callsBeforeRetry).toBe(2);
    expect(
      await harness.repositories.semanticEmbeddings.findById(
        alice.id,
        "sheet",
        retried.id,
      ),
    ).not.toBeNull();
  });

  it("ставит задачу переиндексации после updateRawText части записи", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    const sheet = await harness.addSheet(alice.id, {
      title: "Лист части",
      rawText: "Старый текст про поезд.",
      state: "draft",
    });
    await harness.queue.flush();
    const callsBefore = harness.port.calls.length;

    const updated = await harness.repositories.dictationTexts.updateRawText(
      alice.id,
      sheet.id,
      "Новый текст про ветер на веранде.",
      new Date(NOW_MS + 1_000),
    );
    expect(updated?.rawText).toBe("Новый текст про ветер на веранде.");
    await harness.queue.flush();

    expect(harness.port.calls.length - callsBefore).toBe(1);
    const row = await harness.repositories.semanticEmbeddings.findById(
      alice.id,
      "sheet",
      sheet.id,
    );
    expect(row?.contentHash).toBe(
      semanticContentHash(
        buildSheetSemanticText({
          title: "Лист части",
          rawText: "Новый текст про ветер на веранде.",
          formattedText: null,
        }),
      ),
    );
    expect(row?.vector).toEqual(
      semanticVector("Лист части\n\nНовый текст про ветер на веранде."),
    );
  });

  it("исключает незакрытую часть записи из индексации и удаляет её эмбеддинг при восстановлении", async () => {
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

    // Незакрытая часть не попадает в восстановление очереди, а успешное
    // изменение её текста не запускает эмбеддинг.
    const refs = await harness.repositories.semanticIndexQueue.listIndexableRefs();
    expect(
      refs.some(
        (ref) => ref.entityType === "sheet" && ref.entityId === sheet.id,
      ),
    ).toBe(false);
    const updated = await harness.repositories.dictationTexts.updateRawText(
      alice.id,
      sheet.id,
      "Другой текст про поезд.",
      new Date(NOW_MS + 1_000),
    );
    expect(updated).not.toBeNull();
    await harness.queue.flush();
    expect(harness.port.calls).toHaveLength(0);
    expect(
      await harness.repositories.semanticEmbeddings.findById(
        alice.id,
        "sheet",
        sheet.id,
      ),
    ).toBeNull();

    // Даже если запись эмбеддинга осталась с прошлого запуска, восстановление
    // очереди удаляет её для незакрытой части.
    await harness.repositories.semanticEmbeddings.upsert(
      alice.id,
      "sheet",
      sheet.id,
      {
        contentHash: semanticContentHash(rawText),
        vector: semanticVector(rawText),
        model: "fake-embed-v1",
        updatedAt: new Date(NOW_MS),
      },
    );
    const restarted = createSemanticIndexQueue({
      books: harness.repositories.books,
      chapters: harness.repositories.chapters,
      texts: harness.repositories.dictationTexts,
      embeddings: harness.repositories.semanticEmbeddings,
      recovery: harness.repositories.semanticIndexQueue,
      provider: harness.port,
      logger: harness.logger,
      pollMs: 60_000,
    });
    await restarted.start();
    await restarted.flush();
    await restarted.stop();
    expect(
      await harness.repositories.semanticEmbeddings.findById(
        alice.id,
        "sheet",
        sheet.id,
      ),
    ).toBeNull();
    expect(harness.port.calls).toHaveLength(0);
  });

  it("переживает рестарт: восстановление доиндексирует изменённое и удаляет осиротевшее", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    const sheetA = await harness.addSheet(alice.id, {
      title: "Лист A",
      rawText: "Усталый путник ждал поезд на вокзале.",
    });
    const sheetB = await harness.addSheet(alice.id, {
      title: "Лист B",
      rawText: "Волны бились о берег.",
    });
    await harness.queue.flush();
    expect(
      (await harness.repositories.semanticEmbeddings.listByOwner(alice.id)).length,
    ).toBe(2);

    // Изменение и удаление попали в старую очередь, которая «потерялась» при
    // рестарте (не запускалась и не обрабатывалась).
    const edited = await harness.dictationTexts.editText(alice.id, sheetA.id, {
      variant: "raw",
      text: "Новый текст про сад и веранду.",
      expectedText: sheetA.rawText,
      expectedUpdatedAt: sheetA.updatedAt,
    });
    if (edited.kind !== "updated") {
      throw new Error("лист A не изменён");
    }
    await harness.dictationTexts.remove(alice.id, sheetB.id);

    const callsBeforeRestart = harness.port.calls.length;
    const restarted = createSemanticIndexQueue({
      books: harness.repositories.books,
      chapters: harness.repositories.chapters,
      texts: harness.repositories.dictationTexts,
      embeddings: harness.repositories.semanticEmbeddings,
      recovery: harness.repositories.semanticIndexQueue,
      provider: harness.port,
      logger: harness.logger,
      pollMs: 60_000,
    });
    await restarted.start();
    await restarted.flush();
    await restarted.stop();

    const rows = await harness.repositories.semanticEmbeddings.listByOwner(alice.id);
    expect(rows.map((row) => row.entityId)).toEqual([sheetA.id]);
    expect(rows[0]?.contentHash).toBe(
      semanticContentHash(
        buildSheetSemanticText({
          title: "Лист A",
          rawText: "Новый текст про сад и веранду.",
          formattedText: null,
        }),
      ),
    );
    expect(harness.port.calls.length - callsBeforeRestart).toBe(1);
  });

  it("индексирует прикрепление/откат и правку главы через транзакцию", async () => {
    const alice = await createAuthor(harness.app, ALICE);
    const book = await harness.books.createBook(alice.id, "Книга для правок");
    const chapter = await harness.addChapterWithText(
      alice.id,
      book.id,
      "Глава",
      "Исходный текст.",
    );
    const sheet = await harness.addSheet(alice.id, {
      title: "Лист для прикрепления",
      rawText: "Дописанный текст про море.",
      targetBookId: book.id,
      targetChapterId: chapter.id,
    });
    await harness.queue.flush();

    const attachments = createAttachmentService({
      texts: harness.repositories.dictationTexts,
      books: harness.repositories.books,
      chapters: harness.repositories.chapters,
      chapterService: harness.chapters,
      operations: harness.repositories.contentOperations,
      transactions: harness.transactions,
      logger: harness.logger,
    });
    const attached = await attachments.attach(alice.id, {
      textId: sheet.id,
      variant: "raw",
      target: { kind: "chapter", chapterId: chapter.id },
    });
    await harness.queue.flush();

    expect(
      await harness.repositories.semanticEmbeddings.findById(
        alice.id,
        "sheet",
        sheet.id,
      ),
    ).toBeNull();
    const chapterAfterAttach = await harness.repositories.semanticEmbeddings.findById(
      alice.id,
      "chapter",
      chapter.id,
    );
    expect(chapterAfterAttach?.contentHash).toBe(
      semanticContentHash(
        buildChapterSemanticText({
          title: attached.chapter.title,
          text: attached.chapter.text,
        }),
      ),
    );

    await attachments.undo(alice.id, attached.operationId);
    await harness.queue.flush();
    expect(
      await harness.repositories.semanticEmbeddings.findById(
        alice.id,
        "sheet",
        sheet.id,
      ),
    ).not.toBeNull();
    const chapterAfterUndo = await harness.repositories.semanticEmbeddings.findById(
      alice.id,
      "chapter",
      chapter.id,
    );
    const restoredChapter = await harness.chapters.getChapter(alice.id, chapter.id);
    expect(chapterAfterUndo?.contentHash).toBe(
      semanticContentHash(
        buildChapterSemanticText({
          title: restoredChapter.title,
          text: restoredChapter.text,
        }),
      ),
    );

    // Применение правки (EditService) идёт через CAS-замену в транзакции:
    // задача ставится после успешного коммита, эмбеддинг обновляется.
    const beforeEdit = await harness.repositories.semanticEmbeddings.findById(
      alice.id,
      "chapter",
      chapter.id,
    );
    const nextText = "Новый текст про сад и веранду.";
    await harness.transactions.transaction(async (executor) => {
      const replaced = await harness.repositories.chapters.replaceTextIfCurrent(
        alice.id,
        chapter.id,
        restoredChapter.text,
        nextText,
        executor,
      );
      expect(replaced).not.toBeNull();
    });
    await harness.queue.flush();
    const afterEdit = await harness.repositories.semanticEmbeddings.findById(
      alice.id,
      "chapter",
      chapter.id,
    );
    expect(afterEdit?.contentHash).not.toBe(beforeEdit?.contentHash);
    expect(afterEdit?.vector).toEqual(
      semanticVector(`Глава\n\n${nextText}`),
    );
  });
});
