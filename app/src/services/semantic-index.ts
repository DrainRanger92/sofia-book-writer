/**
 * Фоновая семантическая индексация (specs/011-sofia-desk, T-011).
 *
 * `SemanticIndexQueue` — in-process очередь по образцу `FormattingQueue`:
 * изменения книг, глав, листов, прикреплений и правок ставят ссылку
 * `(owner, entity_type, entity_id)` в память и не блокируют сохранение. Воркер
 * читает актуальную сущность владельца, нормализует текст, сверяет
 * `content_hash` и модель, считает эмбеддинг через `EmbeddingPort` и делает
 * upsert; удалённая/подтверждённая/отсутствующая сущность и незакрытая часть
 * записи (видимая только в её сессии) удаляют эмбеддинг. В таблицу попадают
 * только вектор, хэш и модель — без текста рукописи.
 *
 * Надёжность:
 * - постановка задачи синхронная и не бросает: сбой очереди не ломает
 *   сохранение книги/главы/листа;
 * - ошибка провайдера/БД не роняет воркер: задача повторяется ограниченное
 *   число раз, затем остаётся устаревшая/отсутствующая запись, а очередь
 *   продолжает следующие задачи;
 * - `start()` сканирует существующие сущности и эмбеддинги: после рестарта
 *   процесса изменения, не дошедшие до индекса, и осиротевшие эмбеддинги
 *   удалённых сущностей подхватываются сверкой `content_hash`;
 * - в логи идут только тип/id, статус, попытки, длительность, модель и код
 *   причины — без текста, названия, `ownerId`, `initData`, URL и ключа.
 *
 * `withSemanticIndexing` оборачивает изменяющие методы репозиториев и
 * `TransactionRunner`: ссылки копятся в транзакции и ставятся в очередь только
 * после успешного коммита; для одиночных записей — сразу после успеха.
 */
import type { Repositories } from "../db/repositories/index.js";
import { isActiveDictationText } from "../domain/dictation-texts.js";
import {
  buildBookSemanticText,
  buildChapterSemanticText,
  buildSheetSemanticText,
  semanticContentHash,
} from "../domain/search.js";
import type { Logger } from "../logging.js";
import { EmbeddingError, type EmbeddingPort } from "../ports/embeddings.js";
import type {
  BookRepository,
  ChapterRepository,
  DictationTextRepository,
  SemanticEmbeddingRepository,
  SemanticEntityRef,
  SemanticIndexQueueRepository,
} from "../ports/repositories.js";
import type { SqlExecutor, TransactionRunner } from "../ports/transaction.js";

/** Период опроса очереди; константа кода, без новой переменной окружения. */
export const SEMANTIC_INDEX_POLL_MS = 2_000;

/** Сколько раз задача повторяется при ошибке провайдера/БД. */
export const SEMANTIC_INDEX_MAX_ATTEMPTS = 3;

export type SemanticIndexOutcome =
  | { kind: "indexed"; ref: SemanticEntityRef; durationMs: number }
  | { kind: "deleted"; ref: SemanticEntityRef; durationMs: number }
  | { kind: "unchanged"; ref: SemanticEntityRef; durationMs: number }
  | { kind: "failed"; ref: SemanticEntityRef; durationMs: number; reason: string };

export interface SemanticIndexQueueDeps {
  books: Pick<BookRepository, "findById">;
  chapters: Pick<ChapterRepository, "findById">;
  texts: Pick<DictationTextRepository, "findById" | "isOpenRecordingPart">;
  embeddings: SemanticEmbeddingRepository;
  recovery: SemanticIndexQueueRepository;
  provider: EmbeddingPort;
  logger: Logger;
  /** Часы для отметок времени и длительности; в тестах — управляемые. */
  now?: () => Date;
  /** Период опроса; по умолчанию `SEMANTIC_INDEX_POLL_MS`. */
  pollMs?: number;
}

export interface SemanticIndexQueue {
  /** Восстанавливает очередь по БД, запускает опрос и фоновую обработку. */
  start(): Promise<void>;
  /** Снимает таймер и дожидается текущей задачи; очередь задач остаётся в памяти. */
  stop(): Promise<void>;
  /** Будит воркер после постановки задачи; до `start()` ничего не запускает. */
  wake(): void;
  /** Ставит ссылку в очередь; синхронно, безопасно и без исключений. */
  enqueue(ref: SemanticEntityRef): void;
  /** Обрабатывает одну задачу; `null` — задач нет или воркер занят. */
  processNext(): Promise<SemanticIndexOutcome | null>;
  /** Дожидается обработки всех текущих задач (включая повторы) — для тестов. */
  flush(): Promise<void>;
}

interface SemanticIndexTask {
  ref: SemanticEntityRef;
  attempts: number;
}

type IndexableContent =
  | { kind: "delete" }
  | { kind: "index"; text: string };

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

function failureReason(error: unknown): string {
  if (error instanceof EmbeddingError) {
    return error.reason;
  }
  return errorName(error);
}

function refKey(ref: SemanticEntityRef): string {
  return `${ref.ownerId}|${ref.entityType}|${ref.entityId}`;
}

function isFiniteVector(vector: readonly number[]): boolean {
  return (
    vector.length > 0 &&
    vector.every((value) => typeof value === "number" && Number.isFinite(value))
  );
}

function elapsedMs(startedAt: Date, finishedAt: Date): number {
  return Math.max(0, finishedAt.getTime() - startedAt.getTime());
}

export function createSemanticIndexQueue(
  deps: SemanticIndexQueueDeps,
): SemanticIndexQueue {
  const { books, chapters, texts, embeddings, recovery, provider, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const pollMs = deps.pollMs ?? SEMANTIC_INDEX_POLL_MS;

  const pending = new Map<string, SemanticIndexTask>();
  let started = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let activeDrain: Promise<void> | null = null;
  let wakePending = false;
  let processing = false;

  function addPending(ref: SemanticEntityRef, attempts = 0): void {
    const key = refKey(ref);
    if (!pending.has(key)) {
      pending.set(key, { ref, attempts });
    }
  }

  async function loadContent(ref: SemanticEntityRef): Promise<IndexableContent> {
    switch (ref.entityType) {
      case "sheet": {
        const sheet = await texts.findById(ref.ownerId, ref.entityId);
        if (
          sheet === null ||
          !isActiveDictationText(sheet) ||
          (await texts.isOpenRecordingPart(ref.ownerId, ref.entityId))
        ) {
          return { kind: "delete" };
        }
        const text = buildSheetSemanticText(sheet);
        return text === "" ? { kind: "delete" } : { kind: "index", text };
      }
      case "chapter": {
        const chapter = await chapters.findById(ref.ownerId, ref.entityId);
        if (chapter === null) {
          return { kind: "delete" };
        }
        const text = buildChapterSemanticText(chapter);
        return text === "" ? { kind: "delete" } : { kind: "index", text };
      }
      case "book": {
        const book = await books.findById(ref.ownerId, ref.entityId);
        if (book === null) {
          return { kind: "delete" };
        }
        const text = buildBookSemanticText(book);
        return text === "" ? { kind: "delete" } : { kind: "index", text };
      }
    }
  }

  async function processTask(
    task: SemanticIndexTask,
  ): Promise<SemanticIndexOutcome> {
    const { ref } = task;
    const startedAt = now();
    try {
      const content = await loadContent(ref);
      if (content.kind === "delete") {
        const removed = await embeddings.delete(
          ref.ownerId,
          ref.entityType,
          ref.entityId,
        );
        const durationMs = elapsedMs(startedAt, now());
        if (removed) {
          logger.info("семантическая индексация: эмбеддинг удалён", {
            status: "deleted",
            entityType: ref.entityType,
            entityId: ref.entityId,
            durationMs,
          });
          return { kind: "deleted", ref, durationMs };
        }
        logger.debug("семантическая индексация: эмбеддинга нет", {
          status: "absent",
          entityType: ref.entityType,
          entityId: ref.entityId,
          durationMs,
        });
        return { kind: "unchanged", ref, durationMs };
      }

      const contentHash = semanticContentHash(content.text);
      const existing = await embeddings.findById(
        ref.ownerId,
        ref.entityType,
        ref.entityId,
      );
      if (
        existing !== null &&
        existing.contentHash === contentHash &&
        existing.model === provider.model
      ) {
        const durationMs = elapsedMs(startedAt, now());
        logger.debug("семантическая индексация: без изменений", {
          status: "unchanged",
          entityType: ref.entityType,
          entityId: ref.entityId,
          durationMs,
        });
        return { kind: "unchanged", ref, durationMs };
      }

      const embedded = await provider.embed([content.text]);
      const vector = embedded.vectors[0];
      if (
        embedded.vectors.length !== 1 ||
        vector === undefined ||
        !isFiniteVector(vector)
      ) {
        throw new EmbeddingError("invalid-response");
      }
      await embeddings.upsert(ref.ownerId, ref.entityType, ref.entityId, {
        contentHash,
        vector,
        model: embedded.model,
        updatedAt: now(),
      });
      const durationMs = elapsedMs(startedAt, now());
      logger.info("семантическая индексация: эмбеддинг сохранён", {
        status: "indexed",
        entityType: ref.entityType,
        entityId: ref.entityId,
        durationMs,
        model: embedded.model,
      });
      return { kind: "indexed", ref, durationMs };
    } catch (error) {
      const durationMs = elapsedMs(startedAt, now());
      const reason = failureReason(error);
      const attempts = task.attempts + 1;
      if (attempts < SEMANTIC_INDEX_MAX_ATTEMPTS) {
        pending.set(refKey(ref), { ref, attempts });
      }
      logger.warn("семантическая индексация: задача не выполнена", {
        status: "failed",
        entityType: ref.entityType,
        entityId: ref.entityId,
        attempts,
        durationMs,
        reason,
      });
      return { kind: "failed", ref, durationMs, reason };
    }
  }

  async function processNext(): Promise<SemanticIndexOutcome | null> {
    if (processing) {
      return null;
    }
    const first = pending.entries().next();
    if (first.done === true) {
      return null;
    }
    const [key, task] = first.value;
    pending.delete(key);
    processing = true;
    try {
      return await processTask(task);
    } finally {
      processing = false;
    }
  }

  async function recover(): Promise<void> {
    try {
      const [indexable, indexed] = await Promise.all([
        recovery.listIndexableRefs(),
        recovery.listEmbeddingRefs(),
      ]);
      for (const ref of indexable) {
        addPending(ref);
      }
      for (const ref of indexed) {
        addPending(ref);
      }
    } catch (error) {
      logger.error("семантическая индексация: не удалось восстановить очередь", {
        status: "recover_failed",
        reason: errorName(error),
      });
    }
  }

  async function drain(): Promise<void> {
    do {
      wakePending = false;
      while (started) {
        const outcome = await processNext();
        if (outcome === null) {
          break;
        }
      }
    } while (wakePending && started);
  }

  function kick(): Promise<void> {
    if (!started) {
      return Promise.resolve();
    }
    if (activeDrain !== null) {
      wakePending = true;
      return activeDrain;
    }
    const run = drain()
      .catch((error: unknown) => {
        logger.error("семантическая индексация: сбой обработчика", {
          status: "worker_failed",
          reason: errorName(error),
        });
      })
      .finally(() => {
        activeDrain = null;
        if (wakePending && started) {
          wakePending = false;
          void kick();
        }
      });
    activeDrain = run;
    return run;
  }

  async function start(): Promise<void> {
    if (started) {
      return;
    }
    started = true;
    await recover();
    if (!started) {
      return;
    }
    timer = setInterval(() => {
      wakePending = true;
      void kick();
    }, pollMs);
    timer.unref?.();
    void kick();
  }

  async function stop(): Promise<void> {
    started = false;
    wakePending = false;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    const active = activeDrain;
    if (active !== null) {
      await active;
    }
  }

  async function flush(): Promise<void> {
    for (;;) {
      if (processing) {
        if (activeDrain !== null) {
          await activeDrain;
          continue;
        }
        await Promise.resolve();
        continue;
      }
      if (pending.size === 0) {
        return;
      }
      await processNext();
    }
  }

  function enqueue(ref: SemanticEntityRef): void {
    addPending(ref);
    wake();
  }

  function wake(): void {
    wakePending = true;
    if (!started) {
      return;
    }
    void kick();
  }

  return { start, stop, wake, enqueue, processNext, flush };
}

function dedupeRefs(refs: readonly SemanticEntityRef[]): SemanticEntityRef[] {
  const seen = new Set<string>();
  const unique: SemanticEntityRef[] = [];
  for (const ref of refs) {
    const key = refKey(ref);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(ref);
    }
  }
  return unique;
}

/**
 * Оборачивает репозитории и транзакции так, чтобы успешные изменения
 * книг/глав/листов ставили задачу семантической индексации. Без очереди
 * (провайдер `disabled`) возвращает исходные объекты без накладных расходов.
 */
export function withSemanticIndexing(
  repositories: Repositories,
  transactions: TransactionRunner,
  queue: SemanticIndexQueue | undefined,
): { repositories: Repositories; transactions: TransactionRunner } {
  if (queue === undefined) {
    return { repositories, transactions };
  }

  const pendingByExecutor = new Map<SqlExecutor, SemanticEntityRef[]>();

  function safeEnqueue(ref: SemanticEntityRef): void {
    try {
      queue?.enqueue(ref);
    } catch {
      // Очередь не должна ломать сохранение: задача индексации — побочная.
    }
  }

  function record(ref: SemanticEntityRef, executor?: SqlExecutor): void {
    if (executor !== undefined) {
      const bucket = pendingByExecutor.get(executor);
      if (bucket !== undefined) {
        bucket.push(ref);
        return;
      }
    }
    safeEnqueue(ref);
  }

  const books: BookRepository = {
    ...repositories.books,
    async create(ownerId, input, executor) {
      const book = await repositories.books.create(ownerId, input, executor);
      record({ ownerId, entityType: "book", entityId: book.id }, executor);
      return book;
    },
    async updateTitle(ownerId, bookId, title) {
      const updated = await repositories.books.updateTitle(ownerId, bookId, title);
      if (updated !== null) {
        record({ ownerId, entityType: "book", entityId: updated.id });
      }
      return updated;
    },
    async delete(ownerId, bookId, executor) {
      let chapterIds: string[] = [];
      try {
        const affected = await repositories.chapters.listByBook(
          ownerId,
          bookId,
          executor,
        );
        chapterIds = affected.map((chapter) => chapter.id);
      } catch {
        // Список глав — только для очистки эмбеддингов; удаление книги важнее.
        chapterIds = [];
      }
      const deleted = await repositories.books.delete(ownerId, bookId, executor);
      if (deleted) {
        record({ ownerId, entityType: "book", entityId: bookId }, executor);
        for (const chapterId of chapterIds) {
          record({ ownerId, entityType: "chapter", entityId: chapterId }, executor);
        }
      }
      return deleted;
    },
  };

  const chapters: ChapterRepository = {
    ...repositories.chapters,
    async create(ownerId, bookId, input, executor) {
      const chapter = await repositories.chapters.create(
        ownerId,
        bookId,
        input,
        executor,
      );
      if (chapter !== null) {
        record({ ownerId, entityType: "chapter", entityId: chapter.id }, executor);
      }
      return chapter;
    },
    async rename(ownerId, chapterId, title) {
      const chapter = await repositories.chapters.rename(
        ownerId,
        chapterId,
        title,
      );
      if (chapter !== null) {
        record({ ownerId, entityType: "chapter", entityId: chapter.id });
      }
      return chapter;
    },
    async appendText(ownerId, chapterId, addition, executor) {
      const chapter = await repositories.chapters.appendText(
        ownerId,
        chapterId,
        addition,
        executor,
      );
      if (chapter !== null) {
        record({ ownerId, entityType: "chapter", entityId: chapter.id }, executor);
      }
      return chapter;
    },
    async replaceTextIfCurrent(
      ownerId,
      chapterId,
      expectedText,
      nextText,
      executor,
    ) {
      const chapter = await repositories.chapters.replaceTextIfCurrent(
        ownerId,
        chapterId,
        expectedText,
        nextText,
        executor,
      );
      if (chapter !== null) {
        record({ ownerId, entityType: "chapter", entityId: chapter.id }, executor);
      }
      return chapter;
    },
    async updateTextIfCurrent(
      ownerId,
      chapterId,
      expectedText,
      expectedUpdatedAt,
      nextText,
      updatedAt,
      executor,
    ) {
      const chapter = await repositories.chapters.updateTextIfCurrent(
        ownerId,
        chapterId,
        expectedText,
        expectedUpdatedAt,
        nextText,
        updatedAt,
        executor,
      );
      if (chapter !== null) {
        record({ ownerId, entityType: "chapter", entityId: chapter.id }, executor);
      }
      return chapter;
    },
    async moveToBook(ownerId, chapterId, targetBookId, updatedAt, executor) {
      const chapter = await repositories.chapters.moveToBook(
        ownerId,
        chapterId,
        targetBookId,
        updatedAt,
        executor,
      );
      if (chapter !== null) {
        record({ ownerId, entityType: "chapter", entityId: chapter.id }, executor);
      }
      return chapter;
    },
    async delete(ownerId, chapterId, executor) {
      const deleted = await repositories.chapters.delete(
        ownerId,
        chapterId,
        executor,
      );
      if (deleted) {
        record({ ownerId, entityType: "chapter", entityId: chapterId }, executor);
      }
      return deleted;
    },
    async restore(ownerId, chapter, executor) {
      const restored = await repositories.chapters.restore(
        ownerId,
        chapter,
        executor,
      );
      if (restored !== null) {
        record({ ownerId, entityType: "chapter", entityId: restored.id }, executor);
      }
      return restored;
    },
  };

  const dictationTexts: DictationTextRepository = {
    ...repositories.dictationTexts,
    async create(ownerId, input, executor) {
      const sheet = await repositories.dictationTexts.create(
        ownerId,
        input,
        executor,
      );
      record({ ownerId, entityType: "sheet", entityId: sheet.id }, executor);
      return sheet;
    },
    async renameTitle(ownerId, textId, title, updatedAt) {
      const sheet = await repositories.dictationTexts.renameTitle(
        ownerId,
        textId,
        title,
        updatedAt,
      );
      if (sheet !== null) {
        record({ ownerId, entityType: "sheet", entityId: sheet.id });
      }
      return sheet;
    },
    async updateRawText(ownerId, textId, rawText, updatedAt) {
      const sheet = await repositories.dictationTexts.updateRawText(
        ownerId,
        textId,
        rawText,
        updatedAt,
      );
      if (sheet !== null) {
        record({ ownerId, entityType: "sheet", entityId: sheet.id });
      }
      return sheet;
    },
    async updateTextIfCurrent(
      ownerId,
      textId,
      variant,
      expectedText,
      expectedUpdatedAt,
      nextText,
      updatedAt,
    ) {
      const sheet = await repositories.dictationTexts.updateTextIfCurrent(
        ownerId,
        textId,
        variant,
        expectedText,
        expectedUpdatedAt,
        nextText,
        updatedAt,
      );
      if (sheet !== null) {
        record({ ownerId, entityType: "sheet", entityId: sheet.id });
      }
      return sheet;
    },
    async finishFormatReady(ownerId, textId, formattedText, finishedAt) {
      const sheet = await repositories.dictationTexts.finishFormatReady(
        ownerId,
        textId,
        formattedText,
        finishedAt,
      );
      if (sheet !== null) {
        record({ ownerId, entityType: "sheet", entityId: sheet.id });
      }
      return sheet;
    },
    async releaseConfirmation(ownerId, textId, claimedAt, releasedAt) {
      const released = await repositories.dictationTexts.releaseConfirmation(
        ownerId,
        textId,
        claimedAt,
        releasedAt,
      );
      if (released) {
        record({ ownerId, entityType: "sheet", entityId: textId });
      }
      return released;
    },
    async completeConfirmation(ownerId, textId, claimedAt, result, executor) {
      const sheet = await repositories.dictationTexts.completeConfirmation(
        ownerId,
        textId,
        claimedAt,
        result,
        executor,
      );
      if (sheet !== null) {
        record({ ownerId, entityType: "sheet", entityId: sheet.id }, executor);
      }
      return sheet;
    },
    async restoreConfirmation(
      ownerId,
      textId,
      expected,
      restore,
      updatedAt,
      executor,
    ) {
      const sheet = await repositories.dictationTexts.restoreConfirmation(
        ownerId,
        textId,
        expected,
        restore,
        updatedAt,
        executor,
      );
      if (sheet !== null) {
        record({ ownerId, entityType: "sheet", entityId: sheet.id }, executor);
      }
      return sheet;
    },
    async softDelete(ownerId, textId, deletedAt) {
      const deleted = await repositories.dictationTexts.softDelete(
        ownerId,
        textId,
        deletedAt,
      );
      if (deleted) {
        record({ ownerId, entityType: "sheet", entityId: textId });
      }
      return deleted;
    },
    async deleteCreated(ownerId, textId, executor) {
      const deleted = await repositories.dictationTexts.deleteCreated(
        ownerId,
        textId,
        executor,
      );
      if (deleted) {
        record({ ownerId, entityType: "sheet", entityId: textId }, executor);
      }
      return deleted;
    },
  };

  const wrappedTransactions: TransactionRunner = {
    async transaction<T>(
      work: (executor: SqlExecutor) => Promise<T>,
    ): Promise<T> {
      const refs: SemanticEntityRef[] = [];
      const result = await transactions.transaction(async (executor) => {
        pendingByExecutor.set(executor, refs);
        try {
          return await work(executor);
        } finally {
          pendingByExecutor.delete(executor);
        }
      });
      for (const ref of dedupeRefs(refs)) {
        safeEnqueue(ref);
      }
      return result;
    },
  };

  return {
    repositories: { ...repositories, books, chapters, dictationTexts },
    transactions: wrappedTransactions,
  };
}
