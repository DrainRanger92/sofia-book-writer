/**
 * Общая обвязка тестов семантического слоя (specs/011-sofia-desk, T-011):
 * `pg-mem` + миграции, фейковый `EmbeddingPort` без сети, очередь индексации,
 * обёрнутые репозитории/транзакции и сервисы книг, глав, листов и поиска.
 */
import { createHash } from "node:crypto";
import type { Repositories } from "../../src/db/repositories/index.js";
import type { DictationText } from "../../src/domain/dictation-texts.js";
import type { Chapter } from "../../src/domain/types.js";
import type { Logger } from "../../src/logging.js";
import { EmbeddingError, type EmbeddingPort } from "../../src/ports/embeddings.js";
import type { TransactionRunner } from "../../src/ports/transaction.js";
import { createBookService, type BookService } from "../../src/services/books.js";
import { createChapterService, type ChapterService } from "../../src/services/chapters.js";
import {
  createDictationTextService,
  type DictationTextService,
} from "../../src/services/dictation-texts.js";
import {
  createSemanticIndexQueue,
  withSemanticIndexing,
  type SemanticIndexQueue,
} from "../../src/services/semantic-index.js";
import { createSearchService, type SearchService } from "../../src/services/search.js";
import { createRecordingLogger, type LogEntry } from "./http.js";
import { createTestApp, type TestApp } from "./services.js";

/** Детерминированный «семантический» вектор по теме текста (8 измерений). */
export function semanticVector(text: string): number[] {
  const lower = text.toLowerCase();
  const themes: ReadonlyArray<{ dim: number; words: readonly string[] }> = [
    { dim: 0, words: ["поезд", "вокзал", "устал", "дорог", "путник", "станц"] },
    { dim: 1, words: ["море", "волн", "берег", "кораб"] },
    { dim: 2, words: ["веранд", "сад", "ветер", "дерев"] },
  ];
  const vector = [0, 0, 0, 0, 0, 0, 0, 0];
  let matched = false;
  for (const theme of themes) {
    if (theme.words.some((word) => lower.includes(word))) {
      vector[theme.dim] = 1;
      matched = true;
    }
  }
  if (!matched) {
    const digest = createHash("sha256").update(text, "utf8").digest();
    for (let index = 0; index < 5; index += 1) {
      vector[3 + index] = (digest[index] ?? 0) / 127.5 - 1;
    }
    if (vector.slice(3).every((value) => value === 0)) {
      vector[3] = 1;
    }
  }
  return vector;
}

/**
 * Фейковый порт эмбеддингов: считает тему по ключевым словам, умеет падать,
 * падать заданное число раз и «зависать» до ручного освобождения.
 */
export class FakeEmbeddingPort implements EmbeddingPort {
  readonly model = "fake-embed-v1";
  readonly calls: string[][] = [];
  failWith: unknown = null;
  failuresRemaining: number | null = null;
  hold: Promise<void> | null = null;
  private callWaiters: Array<{ count: number; resolve: () => void }> = [];

  holdNext(): { wait: Promise<void>; release: () => void } {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.hold = wait;
    return { wait, release };
  }

  waitForCalls(count: number): Promise<void> {
    if (this.calls.length >= count) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.callWaiters.push({ count, resolve });
    });
  }

  async embed(texts: readonly string[]): Promise<{
    model: string;
    vectors: number[][];
  }> {
    this.calls.push([...texts]);
    for (const waiter of [...this.callWaiters]) {
      if (this.calls.length >= waiter.count) {
        this.callWaiters = this.callWaiters.filter((item) => item !== waiter);
        waiter.resolve();
      }
    }
    if (this.hold !== null) {
      await this.hold;
    }
    if (this.failuresRemaining !== null) {
      if (this.failuresRemaining > 0) {
        this.failuresRemaining -= 1;
        throw this.failWith ?? new EmbeddingError("timeout");
      }
    } else if (this.failWith !== null) {
      throw this.failWith;
    }
    return { model: this.model, vectors: texts.map(semanticVector) };
  }
}

export interface SemanticHarnessOptions {
  provider?: FakeEmbeddingPort;
  timeoutMs?: number;
  now?: () => Date;
  pollMs?: number;
}

export interface SemanticHarness {
  app: TestApp;
  port: FakeEmbeddingPort;
  logs: LogEntry[];
  logger: Logger;
  queue: SemanticIndexQueue;
  repositories: Repositories;
  transactions: TransactionRunner;
  books: BookService;
  chapters: ChapterService;
  dictationTexts: DictationTextService;
  search: SearchService;
  addChapterWithText(
    ownerId: string,
    bookId: string,
    title: string,
    text: string,
  ): Promise<Chapter>;
  addSheet(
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
  ): Promise<DictationText>;
  close(): Promise<void>;
}

export async function createSemanticHarness(
  options: SemanticHarnessOptions = {},
): Promise<SemanticHarness> {
  const app = await createTestApp();
  const logs: LogEntry[] = [];
  const logger = createRecordingLogger(logs);
  const port = options.provider ?? new FakeEmbeddingPort();
  const now = options.now;
  const queue = createSemanticIndexQueue({
    books: app.repositories.books,
    chapters: app.repositories.chapters,
    texts: app.repositories.dictationTexts,
    embeddings: app.repositories.semanticEmbeddings,
    recovery: app.repositories.semanticIndexQueue,
    provider: port,
    logger,
    ...(now === undefined ? {} : { now }),
    ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
  });
  const wired = withSemanticIndexing(app.repositories, app.transactions, queue);
  const books = createBookService({
    books: wired.repositories.books,
    transactions: wired.transactions,
  });
  const chapters = createChapterService({
    books: wired.repositories.books,
    chapters: wired.repositories.chapters,
    transactions: wired.transactions,
    ...(now === undefined ? {} : { now }),
  });
  const dictationTexts = createDictationTextService({
    texts: wired.repositories.dictationTexts,
    chapters,
    logger,
    ...(now === undefined ? {} : { now }),
  });
  const search = createSearchService({
    books: wired.repositories.books,
    chapters: wired.repositories.chapters,
    texts: wired.repositories.dictationTexts,
    logger,
    semantic: {
      embeddings: wired.repositories.semanticEmbeddings,
      provider: port,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    },
  });

  async function addChapterWithText(
    ownerId: string,
    bookId: string,
    title: string,
    text: string,
  ): Promise<Chapter> {
    const added = await chapters.addChapter(ownerId, { title, bookId });
    if (added.kind !== "created") {
      throw new Error("глава не создана");
    }
    if (text === "") {
      return added.chapter;
    }
    const updated = await chapters.editChapterText(ownerId, added.chapter.id, {
      scope: "chapter",
      text,
      expectedText: added.chapter.text,
      expectedUpdatedAt: added.chapter.updatedAt,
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
  ): Promise<DictationText> {
    return wired.repositories.dictationTexts.create(ownerId, {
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
      createdAt: input.createdAt ?? (now === undefined ? new Date() : now()),
    });
  }

  return {
    app,
    port,
    logs,
    logger,
    queue,
    repositories: wired.repositories,
    transactions: wired.transactions,
    books,
    chapters,
    dictationTexts,
    search,
    addChapterWithText,
    addSheet,
    close: async () => {
      await queue.stop();
      await app.close();
    },
  };
}
