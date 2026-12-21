/**
 * Прикрепление листа и откат операции «Стола» (specs/011-sofia-desk, T-007).
 *
 * `attach` одной транзакцией дописывает абзацы выбранного варианта листа в
 * конец существующей главы, создаёт новую главу в конце книги или новую книгу
 * с первой главой, подтверждает лист (он исчезает из активной ленты) и пишет
 * снимок `before/after` в `content_operations` со сроком отката 24 часа.
 * Незакрытая часть записи (видимая только через сессию записи) неотличима от
 * отсутствующего листа и даёт `DictationTextNotFoundError` без изменений.
 *
 * `undo` откатывает только свою операцию владельца по CAS: глава, созданные
 * сущности и лист должны остаться ровно такими, какими их оставила операция
 * (`after`). Тогда дописанный текст усекается до снимка `before`, созданная
 * глава/книга удаляется с перенумерацией, активные настройки возвращаются, а
 * лист снова появляется в активной ленте. Конфликт (`undo_conflict`), истёкший
 * TTL (`undo_expired`), повторный откат (`already_undone`) и чужая/неизвестная
 * операция (`not_found`) не меняют данные.
 *
 * В логи попадают только идентификаторы, статусы, виды цели и размеры — без
 * текста и названий листа, главы или книги.
 */
import { z } from "zod";
import {
  DictationTextNotFoundError,
  type DictationText,
  type DictationTextVariant,
} from "../domain/dictation-texts.js";
import { ChapterBusyError, NotFoundError } from "../domain/errors.js";
import { normalizeTitle } from "../domain/title.js";
import type { Book, Chapter } from "../domain/types.js";
import { countWords } from "../domain/word-count.js";
import type { Logger } from "../logging.js";
import {
  ChapterPositionTakenError,
  type BookRepository,
  type ChapterRepository,
  type ContentOperation,
  type ContentOperationRepository,
  type DictationTextRepository,
} from "../ports/repositories.js";
import type { SqlExecutor, TransactionRunner } from "../ports/transaction.js";
import type { ChapterService } from "./chapters.js";
import {
  appendSheetToChapter,
  normalizeSheetParagraphs,
  resolveSheetAppendText,
} from "./sheet-append.js";

/** Срок, в течение которого операцию можно откатить. */
export const CONTENT_OPERATION_TTL_MS = 24 * 60 * 60 * 1000;

/** Название первой книги по умолчанию в сценарии «книг ещё нет». */
export const DEFAULT_FIRST_BOOK_TITLE = "Моя первая книга";

/** Название новой главы по умолчанию: «Глава N», N — порядковый номер. */
export function defaultChapterTitle(ordinal: number): string {
  return `Глава ${ordinal}`;
}

/** Цель прикрепления листа (разбор контракта выполняет HTTP-слой). */
export type AttachmentTargetInput =
  | { kind: "chapter"; chapterId: string }
  | { kind: "newChapter"; bookId: string; title?: string }
  | { kind: "newBook"; bookTitle?: string; chapterTitle?: string };

export interface AttachSheetInput {
  textId: string;
  variant: DictationTextVariant;
  target: AttachmentTargetInput;
}

export interface AttachSheetResult {
  operationId: string;
  chapter: Chapter;
  book: Book;
  text: DictationText;
  created: { book: boolean; chapter: boolean };
}

export interface UndoOperationResult {
  operationId: string;
  kind: "attach" | "chapter_to_sheet";
  chapter: Chapter | null;
  book: Book | null;
  text: DictationText | null;
}

/** Вход возврата главы листом: удалять ли главу после создания листа. */
export interface ChapterToSheetInput {
  removeChapter: boolean;
}

export interface ChapterToSheetResult {
  operationId: string;
  sheet: DictationText;
  chapterDeleted: boolean;
  book: Book;
  chapter: Chapter | null;
}

/** Лист уже подтверждён (другим запросом или без того же ключа). */
export class SheetAlreadyConfirmedError extends Error {
  override readonly name = "SheetAlreadyConfirmedError";
  readonly code = "sheet_confirmed" as const;

  constructor() {
    super("лист уже подтверждён");
  }
}

/** Глава пуста: пустой лист из неё не создаётся (`409 chapter_empty`). */
export class ChapterEmptyError extends Error {
  override readonly name = "ChapterEmptyError";
  readonly code = "chapter_empty" as const;

  constructor() {
    super("глава пуста");
  }
}

/** Операция не найдена или принадлежит другому владельцу. */
export class ContentOperationNotFoundError extends Error {
  override readonly name = "ContentOperationNotFoundError";
  readonly code = "not_found" as const;

  constructor() {
    super("операция не найдена");
  }
}

/** Глава, созданные сущности или лист изменены после операции. */
export class UndoConflictError extends Error {
  override readonly name = "UndoConflictError";
  readonly code = "undo_conflict" as const;

  constructor() {
    super("после операции были изменения");
  }
}

/** Срок отката операции истёк. */
export class UndoExpiredError extends Error {
  override readonly name = "UndoExpiredError";
  readonly code = "undo_expired" as const;

  constructor() {
    super("срок отмены операции истёк");
  }
}

/** Операция уже отменена. */
export class AlreadyUndoneError extends Error {
  override readonly name = "AlreadyUndoneError";
  readonly code = "already_undone" as const;

  constructor() {
    super("операция уже отменена");
  }
}

const sheetSnapshotSchema = z.object({
  id: z.string(),
  ownerId: z.string(),
  targetBookId: z.string().nullable(),
  targetChapterId: z.string().nullable(),
  title: z.string().nullable(),
  rawText: z.string(),
  formattedText: z.string().nullable(),
  state: z.enum(["unconfirmed", "draft"]),
  formatStatus: z.enum(["idle", "queued", "running", "ready", "failed"]),
  formatAttempts: z.number().int().nonnegative(),
  formatRequestedAt: z.string().nullable(),
  formatStartedAt: z.string().nullable(),
  formatFinishedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  confirmedAt: z.string().nullable(),
  confirmedChapterId: z.string().nullable(),
  confirmedVariant: z.enum(["raw", "formatted"]).nullable(),
  confirmedAddedWords: z.number().int().nonnegative().nullable(),
  deletedAt: z.string().nullable(),
});

const chapterSnapshotSchema = z.object({
  id: z.string(),
  bookId: z.string(),
  title: z.string(),
  position: z.number().int().nonnegative(),
  text: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const bookSnapshotSchema = z.object({
  id: z.string(),
  ownerId: z.string(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const activeSettingsSnapshotSchema = z.object({
  activeBookId: z.string().nullable(),
  bookActiveChapterId: z.string().nullable(),
});

const attachTargetSnapshotSchema = z.object({
  kind: z.enum(["chapter", "newChapter", "newBook"]),
  chapterId: z.string().nullable(),
  bookId: z.string().nullable(),
});

const createdSnapshotSchema = z.object({
  book: z.boolean(),
  chapter: z.boolean(),
});

const attachSnapshotSchema = z.object({
  sheet: sheetSnapshotSchema,
  chapter: chapterSnapshotSchema.nullable(),
  book: bookSnapshotSchema.nullable(),
  active: activeSettingsSnapshotSchema,
  target: attachTargetSnapshotSchema,
  created: createdSnapshotSchema,
});

const chapterToSheetSnapshotSchema = z.object({
  sheet: sheetSnapshotSchema.nullable(),
  chapter: chapterSnapshotSchema.nullable(),
  chapterDeleted: z.boolean(),
  book: bookSnapshotSchema,
  active: activeSettingsSnapshotSchema,
  chapters: z.array(chapterSnapshotSchema),
});

type SheetRowSnapshot = z.output<typeof sheetSnapshotSchema>;
type ChapterRowSnapshot = z.output<typeof chapterSnapshotSchema>;
type BookRowSnapshot = z.output<typeof bookSnapshotSchema>;
type ActiveSettingsSnapshot = z.output<typeof activeSettingsSnapshotSchema>;
type AttachTargetSnapshot = z.output<typeof attachTargetSnapshotSchema>;
type CreatedSnapshot = z.output<typeof createdSnapshotSchema>;
type AttachOperationSnapshot = z.output<typeof attachSnapshotSchema>;
type ChapterToSheetSnapshot = z.output<typeof chapterToSheetSnapshotSchema>;

const SNAPSHOT_SHEET_FIELDS = [
  "id",
  "ownerId",
  "targetBookId",
  "targetChapterId",
  "title",
  "rawText",
  "formattedText",
  "state",
  "formatStatus",
  "formatAttempts",
  "formatRequestedAt",
  "formatStartedAt",
  "formatFinishedAt",
  "createdAt",
  "updatedAt",
  "confirmedAt",
  "confirmedChapterId",
  "confirmedVariant",
  "confirmedAddedWords",
  "deletedAt",
] as const;

function iso(date: Date): string {
  return date.toISOString();
}

function isoOrNull(date: Date | null): string | null {
  return date === null ? null : date.toISOString();
}

function snapshotSheet(text: DictationText): SheetRowSnapshot {
  return {
    id: text.id,
    ownerId: text.ownerId,
    targetBookId: text.targetBookId,
    targetChapterId: text.targetChapterId,
    title: text.title,
    rawText: text.rawText,
    formattedText: text.formattedText,
    state: text.state,
    formatStatus: text.formatStatus,
    formatAttempts: text.formatAttempts,
    formatRequestedAt: isoOrNull(text.formatRequestedAt),
    formatStartedAt: isoOrNull(text.formatStartedAt),
    formatFinishedAt: isoOrNull(text.formatFinishedAt),
    createdAt: iso(text.createdAt),
    updatedAt: iso(text.updatedAt),
    confirmedAt: isoOrNull(text.confirmedAt),
    confirmedChapterId: text.confirmedChapterId,
    confirmedVariant: text.confirmedVariant,
    confirmedAddedWords: text.confirmedAddedWords,
    deletedAt: isoOrNull(text.deletedAt),
  };
}

function sheetFromSnapshot(snapshot: SheetRowSnapshot): DictationText {
  return {
    id: snapshot.id,
    ownerId: snapshot.ownerId,
    targetBookId: snapshot.targetBookId,
    targetChapterId: snapshot.targetChapterId,
    title: snapshot.title,
    rawText: snapshot.rawText,
    formattedText: snapshot.formattedText,
    state: snapshot.state,
    formatStatus: snapshot.formatStatus,
    formatAttempts: snapshot.formatAttempts,
    formatRequestedAt:
      snapshot.formatRequestedAt === null ? null : new Date(snapshot.formatRequestedAt),
    formatStartedAt:
      snapshot.formatStartedAt === null ? null : new Date(snapshot.formatStartedAt),
    formatFinishedAt:
      snapshot.formatFinishedAt === null ? null : new Date(snapshot.formatFinishedAt),
    createdAt: new Date(snapshot.createdAt),
    updatedAt: new Date(snapshot.updatedAt),
    confirmedAt: snapshot.confirmedAt === null ? null : new Date(snapshot.confirmedAt),
    confirmedChapterId: snapshot.confirmedChapterId,
    confirmedVariant: snapshot.confirmedVariant,
    confirmedAddedWords: snapshot.confirmedAddedWords,
    deletedAt: snapshot.deletedAt === null ? null : new Date(snapshot.deletedAt),
  };
}

function snapshotChapter(chapter: Chapter): ChapterRowSnapshot {
  return {
    id: chapter.id,
    bookId: chapter.bookId,
    title: chapter.title,
    position: chapter.position,
    text: chapter.text,
    createdAt: iso(chapter.createdAt),
    updatedAt: iso(chapter.updatedAt),
  };
}

function snapshotBook(book: Book): BookRowSnapshot {
  return {
    id: book.id,
    ownerId: book.ownerId,
    title: book.title,
    createdAt: iso(book.createdAt),
    updatedAt: iso(book.updatedAt),
  };
}

function sameDateIso(actual: Date | null, expected: string | null): boolean {
  if (actual === null) {
    return expected === null;
  }
  return expected !== null && actual.toISOString() === expected;
}

function sheetMatches(current: DictationText, expected: SheetRowSnapshot): boolean {
  const actual = snapshotSheet(current);
  for (const field of SNAPSHOT_SHEET_FIELDS) {
    if (actual[field] !== expected[field]) {
      return false;
    }
  }
  return true;
}

function chapterMatches(current: Chapter, expected: ChapterRowSnapshot): boolean {
  return (
    current.id === expected.id &&
    current.bookId === expected.bookId &&
    current.title === expected.title &&
    current.position === expected.position &&
    current.text === expected.text &&
    sameDateIso(current.createdAt, expected.createdAt) &&
    sameDateIso(current.updatedAt, expected.updatedAt)
  );
}

function bookMatches(current: Book, expected: BookRowSnapshot): boolean {
  return (
    current.id === expected.id &&
    current.ownerId === expected.ownerId &&
    current.title === expected.title &&
    sameDateIso(current.createdAt, expected.createdAt) &&
    sameDateIso(current.updatedAt, expected.updatedAt)
  );
}

function parseAttachSnapshot(value: unknown): AttachOperationSnapshot | null {
  const parsed = attachSnapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseChapterToSheetSnapshot(
  value: unknown,
): ChapterToSheetSnapshot | null {
  const parsed = chapterToSheetSnapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function chapterFromSnapshot(snapshot: ChapterRowSnapshot): Chapter {
  return {
    id: snapshot.id,
    bookId: snapshot.bookId,
    title: snapshot.title,
    position: snapshot.position,
    text: snapshot.text,
    createdAt: new Date(snapshot.createdAt),
    updatedAt: new Date(snapshot.updatedAt),
  };
}

function chapterListMatches(
  current: readonly Chapter[],
  expected: readonly ChapterRowSnapshot[],
): boolean {
  return (
    current.length === expected.length &&
    current.every((chapter, index) => {
      const item = expected[index];
      return item !== undefined && chapterMatches(chapter, item);
    })
  );
}

function resolveChapterTitle(
  explicit: string | undefined,
  sheetTitle: string | null,
  ordinal: number,
): string {
  if (explicit !== undefined) {
    return normalizeTitle(explicit, "chapter");
  }
  if (sheetTitle !== null && sheetTitle.trim() !== "") {
    return normalizeTitle(sheetTitle, "chapter");
  }
  return defaultChapterTitle(ordinal);
}

function resolveBookTitle(explicit: string | undefined): string {
  if (explicit !== undefined) {
    return normalizeTitle(explicit, "book");
  }
  return DEFAULT_FIRST_BOOK_TITLE;
}

export interface AttachmentServiceDeps {
  texts: DictationTextRepository;
  books: BookRepository;
  chapters: ChapterRepository;
  /** Общий сервис дописывания в главу (CAS и проверка владельца). */
  chapterService: ChapterService;
  operations: ContentOperationRepository;
  transactions: TransactionRunner;
  logger: Logger;
  /** Настенные часы для TTL и снимков; в тестах — фейковые. */
  now?: () => Date;
}

export interface AttachmentService {
  /** Атомарно прикрепляет лист к главе, новой главе или новой книге. */
  attach(ownerId: string, input: AttachSheetInput): Promise<AttachSheetResult>;
  /**
   * Возвращает главу владельца листом (`state='draft'`, `format_status='ready'`,
   * `raw_text`/`formatted_text` — текст главы, `title` — название главы, без
   * ИИ) и опционально удаляет главу с перенумерацией книги. Пустая глава —
   * `ChapterEmptyError` без изменений; операция `chapter_to_sheet` пишется в
   * `content_operations` для отката.
   */
  toSheet(
    ownerId: string,
    chapterId: string,
    input: ChapterToSheetInput,
  ): Promise<ChapterToSheetResult>;
  /** Идемпотентно откатывает операцию владельца по CAS. */
  undo(ownerId: string, operationId: string): Promise<UndoOperationResult>;
}

export function createAttachmentService(deps: AttachmentServiceDeps): AttachmentService {
  const { texts, books, chapters, chapterService, operations, transactions, logger } = deps;
  const now = deps.now ?? (() => new Date());

  async function createOperation(
    ownerId: string,
    input: {
      textId: string;
      createdIds: string[];
      before: AttachOperationSnapshot;
      after: AttachOperationSnapshot;
      createdAt: Date;
      executor: SqlExecutor;
    },
  ): Promise<string> {
    const operation = await operations.create(
      ownerId,
      {
        kind: "attach",
        textId: input.textId,
        sourceChapterId: null,
        createdIds: input.createdIds,
        before: input.before,
        after: input.after,
        createdAt: input.createdAt,
        expiresAt: new Date(input.createdAt.getTime() + CONTENT_OPERATION_TTL_MS),
      },
      input.executor,
    );
    return operation.id;
  }

  async function confirmSheet(
    ownerId: string,
    textId: string,
    chapterId: string,
    variant: DictationTextVariant,
    addedWords: number,
    confirmedAt: Date,
    executor: SqlExecutor,
  ): Promise<DictationText> {
    const claimed = await texts.claimConfirmation(ownerId, textId, confirmedAt, executor);
    if (claimed === null) {
      const current = await texts.findById(ownerId, textId, executor);
      if (current !== null && current.confirmedAt !== null) {
        throw new SheetAlreadyConfirmedError();
      }
      throw new ChapterBusyError();
    }
    const completed = await texts.completeConfirmation(
      ownerId,
      textId,
      confirmedAt,
      { chapterId, variant, addedWords, confirmedAt },
      executor,
    );
    if (completed === null) {
      throw new Error("не удалось зафиксировать подтверждение листа");
    }
    return completed;
  }

  async function attach(
    ownerId: string,
    input: AttachSheetInput,
  ): Promise<AttachSheetResult> {
    return transactions.transaction(async (tx) => {
      const sheetBefore = await texts.findById(ownerId, input.textId, tx);
      if (
        sheetBefore === null ||
        sheetBefore.deletedAt !== null ||
        (await texts.isOpenRecordingPart(ownerId, input.textId, tx))
      ) {
        logger.warn("прикрепление листа: запись не найдена", { status: "not_found" });
        throw new DictationTextNotFoundError();
      }
      if (sheetBefore.confirmedAt !== null || sheetBefore.confirmedVariant !== null) {
        logger.warn("прикрепление листа: лист уже подтверждён", {
          status: "sheet_confirmed",
          textId: input.textId,
        });
        throw new SheetAlreadyConfirmedError();
      }
      // Вариант проверяется до любых изменений: неготовый `formatted` или
      // пустой лист не создают главу/книгу и не трогают данные.
      const addition = resolveSheetAppendText(sheetBefore, input.variant);
      const addedWords = countWords(addition);
      const confirmedAt = now();

      if (input.target.kind === "chapter") {
        const chapterBefore = await chapters.findById(
          ownerId,
          input.target.chapterId,
          tx,
        );
        if (chapterBefore === null) {
          throw new NotFoundError("chapter", input.target.chapterId);
        }
        const bookBefore = await books.findById(ownerId, chapterBefore.bookId, tx);
        if (bookBefore === null) {
          throw new NotFoundError("book", chapterBefore.bookId);
        }
        const activeBefore: ActiveSettingsSnapshot = {
          activeBookId: await books.getActiveBookId(ownerId, tx),
          bookActiveChapterId: await chapters.getActiveChapterId(
            ownerId,
            bookBefore.id,
            tx,
          ),
        };
        let appended;
        try {
          appended = await appendSheetToChapter(chapterService, {
            ownerId,
            chapterId: chapterBefore.id,
            addition,
            executor: tx,
          });
        } catch (error) {
          if (error instanceof ChapterBusyError) {
            logger.warn("прикрепление листа: глава занята", {
              status: "chapter_busy",
              textId: input.textId,
              mode: "chapter",
            });
          }
          throw error;
        }
        const chapterAfter = appended.chapter;
        const completed = await confirmSheet(
          ownerId,
          input.textId,
          chapterAfter.id,
          input.variant,
          appended.addedWords,
          confirmedAt,
          tx,
        );
        const before: AttachOperationSnapshot = {
          sheet: snapshotSheet(sheetBefore),
          chapter: snapshotChapter(chapterBefore),
          book: snapshotBook(bookBefore),
          active: activeBefore,
          target: {
            kind: "chapter",
            chapterId: chapterBefore.id,
            bookId: bookBefore.id,
          },
          created: { book: false, chapter: false },
        };
        const after: AttachOperationSnapshot = {
          sheet: snapshotSheet(completed),
          chapter: snapshotChapter(chapterAfter),
          book: snapshotBook(bookBefore),
          active: activeBefore,
          target: {
            kind: "chapter",
            chapterId: chapterAfter.id,
            bookId: bookBefore.id,
          },
          created: { book: false, chapter: false },
        };
        const operationId = await createOperation(ownerId, {
          textId: input.textId,
          createdIds: [],
          before,
          after,
          createdAt: confirmedAt,
          executor: tx,
        });
        logger.info("лист прикреплён к главе", {
          status: "attached",
          operationId,
          textId: input.textId,
          variant: input.variant,
          target: "chapter",
          createdBook: false,
          createdChapter: false,
          addedWords: appended.addedWords,
          chapterChars: chapterAfter.text.length,
        });
        return {
          operationId,
          chapter: chapterAfter,
          book: bookBefore,
          text: completed,
          created: { book: false, chapter: false },
        };
      }

      if (input.target.kind === "newChapter") {
        const bookBefore = await books.findById(ownerId, input.target.bookId, tx);
        if (bookBefore === null) {
          throw new NotFoundError("book", input.target.bookId);
        }
        const activeBefore: ActiveSettingsSnapshot = {
          activeBookId: await books.getActiveBookId(ownerId, tx),
          bookActiveChapterId: await chapters.getActiveChapterId(
            ownerId,
            bookBefore.id,
            tx,
          ),
        };
        const existing = await chapters.listByBook(ownerId, bookBefore.id, tx);
        const title = resolveChapterTitle(
          input.target.title,
          sheetBefore.title,
          existing.length + 1,
        );
        const chapterText = normalizeSheetParagraphs(addition);
        let createdChapter: Chapter | null;
        try {
          createdChapter = await chapters.create(
            ownerId,
            bookBefore.id,
            { title, text: chapterText },
            tx,
          );
        } catch (error) {
          if (error instanceof ChapterPositionTakenError) {
            throw new ChapterBusyError();
          }
          throw error;
        }
        if (createdChapter === null) {
          throw new NotFoundError("book", bookBefore.id);
        }
        if (
          !(await chapters.setActiveChapterId(
            ownerId,
            bookBefore.id,
            createdChapter.id,
            tx,
          ))
        ) {
          throw new Error("не удалось сохранить активную главу");
        }
        const completed = await confirmSheet(
          ownerId,
          input.textId,
          createdChapter.id,
          input.variant,
          countWords(chapterText),
          confirmedAt,
          tx,
        );
        const activeAfter: ActiveSettingsSnapshot = {
          activeBookId: await books.getActiveBookId(ownerId, tx),
          bookActiveChapterId: createdChapter.id,
        };
        const before: AttachOperationSnapshot = {
          sheet: snapshotSheet(sheetBefore),
          chapter: null,
          book: snapshotBook(bookBefore),
          active: activeBefore,
          target: { kind: "newChapter", bookId: bookBefore.id, chapterId: null },
          created: { book: false, chapter: false },
        };
        const after: AttachOperationSnapshot = {
          sheet: snapshotSheet(completed),
          chapter: snapshotChapter(createdChapter),
          book: snapshotBook(bookBefore),
          active: activeAfter,
          target: {
            kind: "newChapter",
            bookId: bookBefore.id,
            chapterId: createdChapter.id,
          },
          created: { book: false, chapter: true },
        };
        const operationId = await createOperation(ownerId, {
          textId: input.textId,
          createdIds: [createdChapter.id],
          before,
          after,
          createdAt: confirmedAt,
          executor: tx,
        });
        logger.info("лист прикреплён к новой главе", {
          status: "attached",
          operationId,
          textId: input.textId,
          variant: input.variant,
          target: "newChapter",
          createdBook: false,
          createdChapter: true,
          addedWords: countWords(chapterText),
          chapterChars: chapterText.length,
        });
        return {
          operationId,
          chapter: createdChapter,
          book: bookBefore,
          text: completed,
          created: { book: false, chapter: true },
        };
      }

      // newBook: сценарий «книг ещё нет» (и явное создание новой книги).
      const activeBookIdBefore = await books.getActiveBookId(ownerId, tx);
      const bookTitle = resolveBookTitle(input.target.bookTitle);
      const chapterTitle = resolveChapterTitle(
        input.target.chapterTitle,
        sheetBefore.title,
        1,
      );
      const chapterText = normalizeSheetParagraphs(addition);
      const createdBook = await books.create(ownerId, { title: bookTitle }, tx);
      if (!(await books.setActiveBookId(ownerId, createdBook.id, tx))) {
        throw new Error("не удалось сохранить активную книгу");
      }
      const createdChapter = await chapters.create(
        ownerId,
        createdBook.id,
        { title: chapterTitle, text: chapterText },
        tx,
      );
      if (createdChapter === null) {
        throw new Error("не удалось создать первую главу книги");
      }
      if (
        !(await chapters.setActiveChapterId(
          ownerId,
          createdBook.id,
          createdChapter.id,
          tx,
        ))
      ) {
        throw new Error("не удалось сохранить активную главу");
      }
      const completed = await confirmSheet(
        ownerId,
        input.textId,
        createdChapter.id,
        input.variant,
        countWords(chapterText),
        confirmedAt,
        tx,
      );
      const before: AttachOperationSnapshot = {
        sheet: snapshotSheet(sheetBefore),
        chapter: null,
        book: null,
        active: { activeBookId: activeBookIdBefore, bookActiveChapterId: null },
        target: { kind: "newBook", bookId: null, chapterId: null },
        created: { book: false, chapter: false },
      };
      const after: AttachOperationSnapshot = {
        sheet: snapshotSheet(completed),
        chapter: snapshotChapter(createdChapter),
        book: snapshotBook(createdBook),
        active: {
          activeBookId: createdBook.id,
          bookActiveChapterId: createdChapter.id,
        },
        target: {
          kind: "newBook",
          bookId: createdBook.id,
          chapterId: createdChapter.id,
        },
        created: { book: true, chapter: true },
      };
      const operationId = await createOperation(ownerId, {
        textId: input.textId,
        createdIds: [createdBook.id, createdChapter.id],
        before,
        after,
        createdAt: confirmedAt,
        executor: tx,
      });
      logger.info("лист прикреплён к новой книге", {
        status: "attached",
        operationId,
        textId: input.textId,
        variant: input.variant,
        target: "newBook",
        createdBook: true,
        createdChapter: true,
        addedWords: countWords(chapterText),
        chapterChars: chapterText.length,
      });
      return {
        operationId,
        chapter: createdChapter,
        book: createdBook,
        text: completed,
        created: { book: true, chapter: true },
      };
    });
  }

  async function toSheet(
    ownerId: string,
    chapterId: string,
    input: ChapterToSheetInput,
  ): Promise<ChapterToSheetResult> {
    return transactions.transaction(async (tx) => {
      const chapter = await chapters.findById(ownerId, chapterId, tx);
      if (chapter === null) {
        logger.warn("возврат главы листом: глава не найдена", {
          status: "not_found",
        });
        throw new NotFoundError("chapter", chapterId);
      }
      if (chapter.text.trim() === "") {
        logger.warn("возврат главы листом: глава пуста", {
          status: "chapter_empty",
          chapterId: chapter.id,
        });
        throw new ChapterEmptyError();
      }
      const book = await books.findById(ownerId, chapter.bookId, tx);
      if (book === null) {
        throw new NotFoundError("book", chapter.bookId);
      }
      const activeBefore: ActiveSettingsSnapshot = {
        activeBookId: await books.getActiveBookId(ownerId, tx),
        bookActiveChapterId: await chapters.getActiveChapterId(
          ownerId,
          book.id,
          tx,
        ),
      };
      const chaptersBefore = await chapters.listByBook(ownerId, book.id, tx);
      const createdAt = now();
      // Лист создаётся без ИИ: оба варианта — канонический текст главы,
      // состояние черновика и готовый `format_status` (форматировать нечего).
      const createdSheet = await texts.create(
        ownerId,
        {
          rawText: chapter.text,
          formattedText: chapter.text,
          targetBookId: null,
          targetChapterId: null,
          title: chapter.title,
          state: "draft",
          formatStatus: "ready",
          createdAt,
        },
        tx,
      );
      let afterActive = activeBefore;
      let afterChapter: ChapterRowSnapshot | null = snapshotChapter(chapter);
      let chaptersAfter = chaptersBefore;
      if (input.removeChapter) {
        const deleted = await chapters.delete(ownerId, chapter.id, tx);
        if (!deleted) {
          throw new NotFoundError("chapter", chapterId);
        }
        if (activeBefore.bookActiveChapterId === chapter.id) {
          // Активная глава книги удалена: выбор сбрасывается в `null` (как при
          // обычном удалении главы), книга и активная книга автора не меняются.
          const cleared = await chapters.setActiveChapterId(
            ownerId,
            book.id,
            null,
            tx,
          );
          if (!cleared) {
            throw new Error("не удалось сбросить активную главу книги");
          }
          afterActive = {
            activeBookId: activeBefore.activeBookId,
            bookActiveChapterId: null,
          };
        }
        afterChapter = null;
        chaptersAfter = await chapters.listByBook(ownerId, book.id, tx);
      }
      const before: ChapterToSheetSnapshot = {
        sheet: null,
        chapter: snapshotChapter(chapter),
        chapterDeleted: false,
        book: snapshotBook(book),
        active: activeBefore,
        chapters: chaptersBefore.map(snapshotChapter),
      };
      const after: ChapterToSheetSnapshot = {
        sheet: snapshotSheet(createdSheet),
        chapter: afterChapter,
        chapterDeleted: input.removeChapter,
        book: snapshotBook(book),
        active: afterActive,
        chapters: chaptersAfter.map(snapshotChapter),
      };
      const operation = await operations.create(
        ownerId,
        {
          kind: "chapter_to_sheet",
          textId: createdSheet.id,
          // При удалении главы ссылка `source_chapter_id` обнулится каскадом;
          // исходная глава целиком сохранена в снимке `before`.
          sourceChapterId: input.removeChapter ? null : chapter.id,
          createdIds: [createdSheet.id],
          before,
          after,
          createdAt,
          expiresAt: new Date(createdAt.getTime() + CONTENT_OPERATION_TTL_MS),
        },
        tx,
      );
      logger.info("глава возвращена листом", {
        status: "to_sheet",
        operationId: operation.id,
        chapterId: chapter.id,
        textId: createdSheet.id,
        chapterDeleted: input.removeChapter,
        chars: chapter.text.length,
        remainingChapters: chaptersAfter.length,
      });
      return {
        operationId: operation.id,
        sheet: createdSheet,
        chapterDeleted: input.removeChapter,
        book,
        chapter: input.removeChapter ? null : chapter,
      };
    });
  }

  async function undoChapterToSheet(
    ownerId: string,
    operation: ContentOperation,
    undoAt: Date,
    tx: SqlExecutor,
  ): Promise<UndoOperationResult> {
    const before = parseChapterToSheetSnapshot(operation.before);
    const after = parseChapterToSheetSnapshot(operation.after);
    if (
      before === null ||
      after === null ||
      before.chapter === null ||
      after.sheet === null ||
      after.chapterDeleted !== (after.chapter === null) ||
      operation.textId === null ||
      operation.textId !== after.sheet.id ||
      before.book.id !== before.chapter.bookId ||
      after.book.id !== before.book.id ||
      (!after.chapterDeleted &&
        (after.chapter === null || after.chapter.id !== before.chapter.id))
    ) {
      logger.error("откат возврата листом: снимок повреждён", {
        status: "undo_conflict",
        operationId: operation.id,
      });
      throw new UndoConflictError();
    }

    // Созданный лист не должен быть изменён, удалён или прикреплён: сравнение
    // идёт по всем полям снимка `after`, поэтому правка/подтверждение/удаление
    // дают `409 undo_conflict` до любых изменений.
    const currentSheet = await texts.findById(ownerId, after.sheet.id, tx);
    if (currentSheet === null || !sheetMatches(currentSheet, after.sheet)) {
      logger.warn("откат возврата листом: лист изменился", {
        status: "undo_conflict",
        operationId: operation.id,
      });
      throw new UndoConflictError();
    }

    // Книга и её структура/активные настройки должны совпадать со снимком
    // `after`: добавленная/удалённая/изменённая глава или смена активной книги/
    // главы после операции отменяют откат без изменения данных.
    const currentBook = await books.findById(ownerId, before.book.id, tx);
    if (currentBook === null || !bookMatches(currentBook, after.book)) {
      logger.warn("откат возврата листом: книга изменилась", {
        status: "undo_conflict",
        operationId: operation.id,
      });
      throw new UndoConflictError();
    }
    const currentChapters = await chapters.listByBook(ownerId, currentBook.id, tx);
    if (!chapterListMatches(currentChapters, after.chapters)) {
      logger.warn("откат возврата листом: структура книги изменилась", {
        status: "undo_conflict",
        operationId: operation.id,
      });
      throw new UndoConflictError();
    }
    const activeBookNow = await books.getActiveBookId(ownerId, tx);
    const bookActiveNow = await chapters.getActiveChapterId(
      ownerId,
      currentBook.id,
      tx,
    );
    if (
      activeBookNow !== after.active.activeBookId ||
      bookActiveNow !== after.active.bookActiveChapterId
    ) {
      logger.warn("откат возврата листом: активные настройки изменились", {
        status: "undo_conflict",
        operationId: operation.id,
      });
      throw new UndoConflictError();
    }
    if (before.active.activeBookId !== null) {
      const previousActiveBook = await books.findById(
        ownerId,
        before.active.activeBookId,
        tx,
      );
      if (previousActiveBook === null) {
        throw new UndoConflictError();
      }
    }
    if (
      before.active.bookActiveChapterId !== null &&
      before.active.bookActiveChapterId !== before.chapter.id
    ) {
      const previousActiveChapter = await chapters.findById(
        ownerId,
        before.active.bookActiveChapterId,
        tx,
      );
      if (
        previousActiveChapter === null ||
        previousActiveChapter.bookId !== currentBook.id
      ) {
        throw new UndoConflictError();
      }
    }

    let restoredChapter: Chapter;
    if (after.chapterDeleted) {
      const restored = await chapters.restore(
        ownerId,
        chapterFromSnapshot(before.chapter),
        tx,
      );
      if (restored === null) {
        logger.warn("откат возврата листом: не удалось восстановить главу", {
          status: "undo_conflict",
          operationId: operation.id,
        });
        throw new UndoConflictError();
      }
      restoredChapter = restored;
    } else {
      const currentChapter = await chapters.findById(
        ownerId,
        before.chapter.id,
        tx,
      );
      if (
        currentChapter === null ||
        after.chapter === null ||
        !chapterMatches(currentChapter, after.chapter)
      ) {
        logger.warn("откат возврата листом: глава изменилась", {
          status: "undo_conflict",
          operationId: operation.id,
        });
        throw new UndoConflictError();
      }
      restoredChapter = currentChapter;
    }

    // Перенумерация книги `0…N-1` после восстановления/снятия операции.
    const ordered = await chapters.listByBook(ownerId, currentBook.id, tx);
    const reordered = await chapters.reorder(
      ownerId,
      currentBook.id,
      ordered.map((item) => item.id),
      tx,
    );
    if (reordered === null) {
      throw new UndoConflictError();
    }
    const finalChapter =
      reordered.find((item) => item.id === restoredChapter.id) ?? restoredChapter;

    if (!(await books.setActiveBookId(ownerId, before.active.activeBookId, tx))) {
      throw new UndoConflictError();
    }
    if (
      !(await chapters.setActiveChapterId(
        ownerId,
        currentBook.id,
        before.active.bookActiveChapterId,
        tx,
      ))
    ) {
      throw new UndoConflictError();
    }
    if (!(await texts.deleteCreated(ownerId, currentSheet.id, tx))) {
      throw new UndoConflictError();
    }
    const marked = await operations.markUndone(ownerId, operation.id, undoAt, tx);
    if (marked === null) {
      throw new AlreadyUndoneError();
    }
    logger.info("операция возврата главы листом отменена", {
      status: "undone",
      operationId: operation.id,
      kind: operation.kind,
      chapterRestored: after.chapterDeleted,
      chars: restoredChapter.text.length,
    });
    return {
      operationId: operation.id,
      kind: operation.kind,
      chapter: finalChapter,
      book: currentBook,
      text: null,
    };
  }

  async function restoreSheet(
    ownerId: string,
    textId: string,
    before: AttachOperationSnapshot,
    after: AttachOperationSnapshot,
    current: DictationText,
    undoAt: Date,
    executor: SqlExecutor,
  ): Promise<DictationText> {
    const updatedAt = new Date(
      Math.max(undoAt.getTime(), current.updatedAt.getTime() + 1),
    );
    const restored = await texts.restoreConfirmation(
      ownerId,
      textId,
      sheetFromSnapshot(after.sheet),
      sheetFromSnapshot(before.sheet),
      updatedAt,
      executor,
    );
    if (restored === null) {
      throw new UndoConflictError();
    }
    return restored;
  }

  async function undo(
    ownerId: string,
    operationId: string,
  ): Promise<UndoOperationResult> {
    return transactions.transaction(async (tx) => {
      const operation = await operations.findById(ownerId, operationId, tx);
      if (operation === null) {
        logger.warn("откат операции: операция не найдена", { status: "not_found" });
        throw new ContentOperationNotFoundError();
      }
      if (operation.undoneAt !== null) {
        throw new AlreadyUndoneError();
      }
      const undoAt = now();
      if (undoAt.getTime() >= operation.expiresAt.getTime()) {
        logger.warn("откат операции: срок истёк", {
          status: "undo_expired",
          operationId: operation.id,
        });
        throw new UndoExpiredError();
      }
      if (operation.kind === "chapter_to_sheet") {
        return undoChapterToSheet(ownerId, operation, undoAt, tx);
      }
      const before = parseAttachSnapshot(operation.before);
      const after = parseAttachSnapshot(operation.after);
      if (
        before === null ||
        after === null ||
        before.target.kind !== after.target.kind ||
        operation.textId === null ||
        after.sheet.id !== operation.textId
      ) {
        logger.error("откат операции: снимок повреждён", {
          status: "undo_conflict",
          operationId: operation.id,
        });
        throw new UndoConflictError();
      }

      const currentSheet = await texts.findById(ownerId, operation.textId, tx);
      if (currentSheet === null || !sheetMatches(currentSheet, after.sheet)) {
        logger.warn("откат операции: лист изменился", {
          status: "undo_conflict",
          operationId: operation.id,
        });
        throw new UndoConflictError();
      }

      if (after.target.kind === "chapter") {
        if (before.chapter === null || after.chapter === null) {
          throw new UndoConflictError();
        }
        const currentChapter = await chapters.findById(
          ownerId,
          after.chapter.id,
          tx,
        );
        if (
          currentChapter === null ||
          !chapterMatches(currentChapter, after.chapter)
        ) {
          logger.warn("откат операции: глава изменилась", {
            status: "undo_conflict",
            operationId: operation.id,
          });
          throw new UndoConflictError();
        }
        const book = await books.findById(ownerId, currentChapter.bookId, tx);
        if (book === null) {
          throw new UndoConflictError();
        }
        const updatedAt = new Date(
          Math.max(undoAt.getTime(), currentChapter.updatedAt.getTime() + 1),
        );
        const restoredChapter = await chapters.updateTextIfCurrent(
          ownerId,
          currentChapter.id,
          currentChapter.text,
          currentChapter.updatedAt,
          before.chapter.text,
          updatedAt,
          tx,
        );
        if (restoredChapter === null) {
          throw new UndoConflictError();
        }
        const restoredSheet = await restoreSheet(
          ownerId,
          operation.textId,
          before,
          after,
          currentSheet,
          undoAt,
          tx,
        );
        const marked = await operations.markUndone(ownerId, operation.id, undoAt, tx);
        if (marked === null) {
          throw new AlreadyUndoneError();
        }
        logger.info("операция прикрепления отменена", {
          status: "undone",
          operationId: operation.id,
          target: "chapter",
          restoredChars: restoredChapter.text.length,
        });
        return {
          operationId: operation.id,
          kind: operation.kind,
          chapter: restoredChapter,
          book,
          text: restoredSheet,
        };
      }

      if (after.target.kind === "newChapter") {
        if (before.chapter !== null || after.chapter === null) {
          throw new UndoConflictError();
        }
        const createdChapterId = after.target.chapterId ?? after.chapter.id;
        const currentChapter = await chapters.findById(
          ownerId,
          createdChapterId,
          tx,
        );
        if (
          currentChapter === null ||
          !chapterMatches(currentChapter, after.chapter)
        ) {
          logger.warn("откат операции: созданная глава изменилась", {
            status: "undo_conflict",
            operationId: operation.id,
          });
          throw new UndoConflictError();
        }
        const bookId = after.target.bookId ?? after.book?.id;
        const currentBook =
          bookId === undefined || bookId === null
            ? null
            : await books.findById(ownerId, bookId, tx);
        if (currentBook === null || currentBook.id !== currentChapter.bookId) {
          throw new UndoConflictError();
        }
        const activeBookNow = await books.getActiveBookId(ownerId, tx);
        const bookActiveNow = await chapters.getActiveChapterId(
          ownerId,
          currentBook.id,
          tx,
        );
        if (
          activeBookNow !== after.active.activeBookId ||
          bookActiveNow !== after.active.bookActiveChapterId
        ) {
          logger.warn("откат операции: активные настройки изменились", {
            status: "undo_conflict",
            operationId: operation.id,
          });
          throw new UndoConflictError();
        }
        if (before.active.bookActiveChapterId !== null) {
          const previousActive = await chapters.findById(
            ownerId,
            before.active.bookActiveChapterId,
            tx,
          );
          if (
            previousActive === null ||
            previousActive.bookId !== currentBook.id
          ) {
            throw new UndoConflictError();
          }
        }
        const deleted = await chapters.delete(ownerId, createdChapterId, tx);
        if (!deleted) {
          throw new UndoConflictError();
        }
        if (
          !(await chapters.setActiveChapterId(
            ownerId,
            currentBook.id,
            before.active.bookActiveChapterId,
            tx,
          ))
        ) {
          throw new Error("не удалось восстановить активную главу книги");
        }
        const restoredSheet = await restoreSheet(
          ownerId,
          operation.textId,
          before,
          after,
          currentSheet,
          undoAt,
          tx,
        );
        const marked = await operations.markUndone(ownerId, operation.id, undoAt, tx);
        if (marked === null) {
          throw new AlreadyUndoneError();
        }
        logger.info("операция прикрепления отменена", {
          status: "undone",
          operationId: operation.id,
          target: "newChapter",
        });
        return {
          operationId: operation.id,
          kind: operation.kind,
          chapter: null,
          book: currentBook,
          text: restoredSheet,
        };
      }

      // newBook: удаляется созданная книга (вместе с первой главой), активная
      // книга автора возвращается к состоянию до операции.
      if (
        before.chapter !== null ||
        before.book !== null ||
        after.chapter === null ||
        after.book === null
      ) {
        throw new UndoConflictError();
      }
      const currentBook = await books.findById(ownerId, after.book.id, tx);
      if (currentBook === null || !bookMatches(currentBook, after.book)) {
        logger.warn("откат операции: созданная книга изменилась", {
          status: "undo_conflict",
          operationId: operation.id,
        });
        throw new UndoConflictError();
      }
      const currentChapter = await chapters.findById(
        ownerId,
        after.chapter.id,
        tx,
      );
      if (
        currentChapter === null ||
        currentChapter.bookId !== currentBook.id ||
        !chapterMatches(currentChapter, after.chapter)
      ) {
        logger.warn("откат операции: созданная глава изменилась", {
          status: "undo_conflict",
          operationId: operation.id,
        });
        throw new UndoConflictError();
      }
      // Состав созданной книги должен совпадать со снимком `after`: если после
      // прикрепления в неё добавили ещё главу, каскадное удаление книги забрало
      // бы её, поэтому откат останавливается до любых изменений.
      const currentBookChapters = await chapters.listByBook(
        ownerId,
        currentBook.id,
        tx,
      );
      if (!chapterListMatches(currentBookChapters, [after.chapter])) {
        logger.warn("откат операции: состав созданной книги изменился", {
          status: "undo_conflict",
          operationId: operation.id,
        });
        throw new UndoConflictError();
      }
      const activeBookNow = await books.getActiveBookId(ownerId, tx);
      const bookActiveNow = await chapters.getActiveChapterId(
        ownerId,
        currentBook.id,
        tx,
      );
      if (
        activeBookNow !== after.active.activeBookId ||
        bookActiveNow !== after.active.bookActiveChapterId
      ) {
        logger.warn("откат операции: активные настройки изменились", {
          status: "undo_conflict",
          operationId: operation.id,
        });
        throw new UndoConflictError();
      }
      if (before.active.activeBookId !== null) {
        const previousBook = await books.findById(
          ownerId,
          before.active.activeBookId,
          tx,
        );
        if (previousBook === null) {
          throw new UndoConflictError();
        }
      }
      const deletedChapter = await chapters.delete(
        ownerId,
        currentChapter.id,
        tx,
      );
      if (!deletedChapter) {
        throw new UndoConflictError();
      }
      const deletedBook = await books.delete(ownerId, currentBook.id, tx);
      if (!deletedBook) {
        throw new UndoConflictError();
      }
      if (
        !(await books.setActiveBookId(ownerId, before.active.activeBookId, tx))
      ) {
        throw new Error("не удалось восстановить активную книгу");
      }
      const restoredSheet = await restoreSheet(
        ownerId,
        operation.textId,
        before,
        after,
        currentSheet,
        undoAt,
        tx,
      );
      const marked = await operations.markUndone(ownerId, operation.id, undoAt, tx);
      if (marked === null) {
        throw new AlreadyUndoneError();
      }
      const restoredBook =
        before.active.activeBookId === null
          ? null
          : await books.findById(ownerId, before.active.activeBookId, tx);
      logger.info("операция прикрепления отменена", {
        status: "undone",
        operationId: operation.id,
        target: "newBook",
      });
      return {
        operationId: operation.id,
        kind: operation.kind,
        chapter: null,
        book: restoredBook,
        text: restoredSheet,
      };
    });
  }

  return { attach, toSheet, undo };
}
