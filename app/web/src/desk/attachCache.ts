/**
 * Обновление кэшей «Стола» после прикрепления листа и отката операции
 * (specs/011-sofia-desk/plan.md §2.3, §2.7, T-023).
 *
 * Повторяет правила существующих экранов: ответ мутации кладётся в
 * загруженные снимки (`structure`, `chapter`, `dictation-texts`), а зависимые
 * ключи инвалидируются по префиксу. Серверные данные и тексты в кэш сверх DTO
 * не попадают, владелец и HTTP-детали не хранятся.
 */
import type { QueryClient } from "@tanstack/react-query";
import type {
  ApiBook,
  ApiChapterSummary,
  ApiChapterText,
  AttachSheetResponse,
  ChapterStructure,
  ChapterTextResponse,
  UndoOperationResponse,
} from "@contracts";
import { queryKeys } from "../api/query";
import {
  invalidateSheetQueries,
  putFinishedSheets,
  removeSheetFromCaches,
} from "./sheetCache";

function chapterSummary(chapter: ApiChapterText): ApiChapterSummary {
  return {
    id: chapter.id,
    title: chapter.title,
    position: chapter.position,
    wordCount: chapter.wordCount,
  };
}

function mergeChapterIntoStructure(
  structure: ChapterStructure,
  chapter: ApiChapterText,
  book: ApiBook,
  createdChapter: boolean,
): ChapterStructure {
  const summary = chapterSummary(chapter);
  const exists = structure.chapters.some((entry) => entry.id === summary.id);
  const chapters = (
    exists
      ? structure.chapters.map((entry) =>
          entry.id === summary.id ? summary : entry,
        )
      : [...structure.chapters, summary]
  ).sort((left, right) => left.position - right.position);
  return {
    book: { ...structure.book, ...book },
    activeChapterId: createdChapter ? summary.id : structure.activeChapterId,
    chapters,
    totalWords: chapters.reduce((sum, entry) => sum + entry.wordCount, 0),
  };
}

/**
 * Успешное прикрепление: лист сразу исчезает из ленты и деталей, структура
 * книги и кэш главы обновляются по ответу сервера, а листы/поиск/книги/сессия
 * инвалидируются для последующей сверки.
 */
export function applyAttachSuccess(
  queryClient: QueryClient,
  response: AttachSheetResponse,
  textId: string,
): void {
  removeSheetFromCaches(queryClient, textId);
  invalidateSheetQueries(queryClient);

  const book = response.book;
  if (book !== undefined) {
    queryClient.setQueryData<ChapterStructure>(
      queryKeys.structure(book.id),
      (current) =>
        current
          ? mergeChapterIntoStructure(
              current,
              response.chapter,
              book,
              response.created.chapter,
            )
          : current,
    );
    queryClient.setQueryData<ChapterTextResponse>(
      queryKeys.chapter(response.chapter.id),
      (current) =>
        current
          ? {
              ...current,
              book: { ...current.book, ...book },
              chapter: response.chapter,
            }
          : current,
    );
    void queryClient.invalidateQueries({
      queryKey: queryKeys.structure(book.id),
    });
  }
  void queryClient.invalidateQueries({
    queryKey: queryKeys.chapter(response.chapter.id),
  });
  void queryClient.invalidateQueries({ queryKey: queryKeys.books });
  void queryClient.invalidateQueries({ queryKey: queryKeys.session });
}

/** Контекст прикрепления для точечной очистки удалённых откатом сущностей. */
export interface AttachUndoContext {
  readonly bookId?: string | null | undefined;
  readonly chapterId?: string | null | undefined;
  readonly createdBook?: boolean | undefined;
  readonly createdChapter?: boolean | undefined;
}

/**
 * Успешный откат операции: возвращённый лист сразу появляется в ленте и
 * деталях, структура/глава обновляются по ответу, а книги/сессия/листы/поиск
 * инвалидируются. Созданные операцией книга/глава, удалённые откатом, не
 * остаются в кэше структуры/главы.
 */
export function applyAttachUndo(
  queryClient: QueryClient,
  response: UndoOperationResponse,
  context: AttachUndoContext = {},
): void {
  if (response.text !== null) {
    putFinishedSheets(queryClient, [response.text]);
  }
  invalidateSheetQueries(queryClient);

  if (response.structure !== null) {
    queryClient.setQueryData<ChapterStructure>(
      queryKeys.structure(response.structure.book.id),
      response.structure,
    );
  }
  if (response.chapter !== null) {
    const restoredChapter = response.chapter;
    queryClient.setQueryData<ChapterTextResponse>(
      queryKeys.chapter(restoredChapter.id),
      (current) =>
        current ? { ...current, chapter: restoredChapter } : current,
    );
    void queryClient.invalidateQueries({
      queryKey: queryKeys.chapter(restoredChapter.id),
    });
  }
  void queryClient.invalidateQueries({ queryKey: queryKeys.books });
  if (response.book !== null && response.structure === null) {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.structure(response.book.id),
    });
  }

  if (context.createdBook === true && context.bookId) {
    const restoredBookId = response.structure?.book.id ?? response.book?.id;
    if (restoredBookId !== context.bookId) {
      queryClient.removeQueries({
        queryKey: queryKeys.structure(context.bookId),
      });
    }
  }
  if (
    context.bookId &&
    response.structure !== null &&
    response.structure.book.id !== context.bookId
  ) {
    queryClient.removeQueries({
      queryKey: queryKeys.structure(context.bookId),
    });
  }
  if (
    context.createdChapter === true &&
    context.chapterId &&
    response.chapter === null
  ) {
    queryClient.removeQueries({
      queryKey: queryKeys.chapter(context.chapterId),
    });
  }
  void queryClient.invalidateQueries({ queryKey: queryKeys.session });
}
