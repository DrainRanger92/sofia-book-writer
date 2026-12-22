/**
 * Обновление кэшей «Стола» после действий над сущностями
 * (specs/011-sofia-desk/plan.md §2.7, T-027): перенос главы в другую книгу,
 * возврат главы листом и откат этого возврата через тост «Отменить».
 *
 * Ответы сервера кладутся в загруженные снимки `books`/`structure`/`session`/
 * `chapter`/`dictation-texts` до инвалидации, чтобы список книг и глав, лента
 * «Листы» и шапка обновились сразу, без мигания старыми данными. Серверные
 * правила (позиции `0…N−1`, активные книга/глава, перенос в конец) не
 * дублируются: используются DTO ответа. Тексты и служебные поля сверх DTO в
 * кэш не попадают.
 */
import type { QueryClient } from "@tanstack/react-query";
import type {
  BooksResponse,
  ChapterStructure,
  ChapterTextResponse,
  ChapterToSheetResponse,
  MoveChapterToBookResponse,
  UndoOperationResponse,
} from "@contracts";
import { queryKeys } from "../api/query";
import type { SessionInfo } from "../api/session";
import {
  putSessionActiveChapter,
  refreshAfterChapterDelete,
  removeChapterCache,
  sessionFieldsFromStructure,
} from "./bookCache";
import {
  invalidateSheetQueries,
  putFinishedSheets,
  removeSheetFromCaches,
} from "./sheetCache";

function updateBooksActiveBook(
  queryClient: QueryClient,
  activeBookId: string | null,
): void {
  queryClient.setQueryData<BooksResponse>(queryKeys.books, (current) => {
    if (!current) {
      return current;
    }
    return {
      ...current,
      activeBookId,
      books: current.books.map((book) => ({
        ...book,
        isActive: book.id === activeBookId,
      })),
    };
  });
}

function replaceBookInBooksCache(
  queryClient: QueryClient,
  structure: ChapterStructure,
): void {
  queryClient.setQueryData<BooksResponse>(queryKeys.books, (current) => {
    if (!current) {
      return current;
    }
    const exists = current.books.some(
      (book) => book.id === structure.book.id,
    );
    const books = exists
      ? current.books.map((book) =>
          book.id === structure.book.id
            ? { ...book, ...structure.book }
            : book,
        )
      : [...current.books, structure.book];
    return {
      ...current,
      activeBookId: structure.book.isActive
        ? structure.book.id
        : current.activeBookId,
      books,
    };
  });
}

function putSessionActive(
  queryClient: QueryClient,
  activeBook: { readonly id: string; readonly title: string } | null,
  activeChapter: {
    readonly id: string;
    readonly title: string;
    readonly position: number;
  } | null,
): void {
  queryClient.setQueryData<SessionInfo>(queryKeys.session, (current) => {
    if (!current) {
      return current;
    }
    return {
      ...current,
      activeBook:
        activeBook === null
          ? null
          : { id: activeBook.id, title: activeBook.title },
      activeChapter: activeChapter === null ? null : { ...activeChapter },
    };
  });
}

function putSessionFromStructure(
  queryClient: QueryClient,
  structure: ChapterStructure,
): void {
  if (!structure.book.isActive) {
    return;
  }
  queryClient.setQueryData<SessionInfo>(queryKeys.session, (current) => {
    if (!current) {
      return current;
    }
    return { ...current, ...sessionFieldsFromStructure(structure) };
  });
}

/**
 * Успешный перенос главы в другую книгу: обе структуры, активная книга и
 * сессия берутся из ответа, кэш перенесённой главы сбрасывается (её книга
 * изменилась), списки листов/поиск инвалидируются, потому что цель листов могла
 * переехать вместе с главой.
 */
export function applyChapterMovedToBook(
  queryClient: QueryClient,
  response: MoveChapterToBookResponse,
): void {
  const { sourceBook, targetBook, chapter, activeBookId } = response;
  queryClient.setQueryData<ChapterStructure>(
    queryKeys.structure(sourceBook.book.id),
    sourceBook,
  );
  queryClient.setQueryData<ChapterStructure>(
    queryKeys.structure(targetBook.book.id),
    targetBook,
  );
  updateBooksActiveBook(queryClient, activeBookId);
  if (activeBookId === sourceBook.book.id) {
    putSessionFromStructure(queryClient, sourceBook);
  } else if (activeBookId === targetBook.book.id) {
    putSessionFromStructure(queryClient, targetBook);
  }
  queryClient.removeQueries({ queryKey: queryKeys.chapter(chapter.id) });
  invalidateSheetQueries(queryClient);
  void queryClient.invalidateQueries({ queryKey: queryKeys.session });
  void queryClient.invalidateQueries({ queryKey: queryKeys.books });
}

function updateCachedChapterSummaries(
  queryClient: QueryClient,
  structure: ChapterStructure,
): void {
  const summaries = new Map(
    structure.chapters.map((summary) => [summary.id, summary] as const),
  );
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: ["chapter"] })) {
    const chapterId = query.queryKey[1];
    if (typeof chapterId !== "string") {
      continue;
    }
    const summary = summaries.get(chapterId);
    if (summary === undefined) {
      continue;
    }
    queryClient.setQueryData<ChapterTextResponse>(
      queryKeys.chapter(chapterId),
      (current) => {
        if (!current) {
          return current;
        }
        return {
          ...current,
          book: { ...current.book, ...structure.book },
          chapter: {
            ...current.chapter,
            title: summary.title,
            position: summary.position,
            wordCount: summary.wordCount,
          },
          activeChapterId: structure.activeChapterId,
        };
      },
    );
  }
}

/**
 * Успешная перестановка главы внутри книги (drop `ins-before`/`ins-after`):
 * структура и позиции берутся из последнего ответа `move`, кэш главы
 * обновляется точечно (позиция/объём/активная глава), а `chapter`/`session`
 * инвалидируются, чтобы активная глава и открытый оверлей согласовались с
 * сервером без второго полного чтения структуры.
 */
export function applyChapterReordered(
  queryClient: QueryClient,
  structure: ChapterStructure,
): void {
  queryClient.setQueryData<ChapterStructure>(
    queryKeys.structure(structure.book.id),
    structure,
  );
  putSessionActiveChapter(queryClient, structure);
  updateCachedChapterSummaries(queryClient, structure);
  for (const summary of structure.chapters) {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.chapter(summary.id),
    });
  }
  void queryClient.invalidateQueries({ queryKey: queryKeys.session });
}

/**
 * Успешное (или `404`) удаление главы: из загруженной структуры убирается
 * глава, оставшиеся перенумеровываются `0…N−1`, активная глава сбрасывается,
 * кэш удалённой главы очищается, остальные кэши главы и сессия обновляются,
 * затем структура/книги/сессия/листы инвалидируются.
 */
export function applyChapterDeleted(
  queryClient: QueryClient,
  bookId: string | null,
  chapterId: string,
): void {
  removeChapterCache(queryClient, chapterId);
  const cached =
    bookId === null
      ? undefined
      : queryClient.getQueryData<ChapterStructure>(
          queryKeys.structure(bookId),
        );
  if (cached !== undefined) {
    const chapters = cached.chapters
      .filter((entry) => entry.id !== chapterId)
      .sort((left, right) => left.position - right.position)
      .map((entry, position) => ({ ...entry, position }));
    const next: ChapterStructure = {
      ...cached,
      activeChapterId:
        cached.activeChapterId === chapterId ? null : cached.activeChapterId,
      chapters,
      totalWords: chapters.reduce((sum, entry) => sum + entry.wordCount, 0),
    };
    queryClient.setQueryData<ChapterStructure>(
      queryKeys.structure(cached.book.id),
      next,
    );
    putSessionActiveChapter(queryClient, next);
    updateCachedChapterSummaries(queryClient, next);
    for (const summary of next.chapters) {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.chapter(summary.id),
      });
    }
  }
  queryClient.setQueryData<SessionInfo>(queryKeys.session, (current) => {
    if (!current || current.activeChapter?.id !== chapterId) {
      return current;
    }
    return { ...current, activeChapter: null };
  });
  if (bookId !== null) {
    refreshAfterChapterDelete(queryClient, bookId, chapterId);
  } else {
    void queryClient.invalidateQueries({ queryKey: ["structure"] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.books });
    void queryClient.invalidateQueries({ queryKey: queryKeys.session });
    invalidateSheetQueries(queryClient);
  }
}

/**
 * Успешный возврат главы листом: структура книги приходит в ответе, удалённая
 * глава убирается из кэша, новый лист сразу встаёт первой карточкой ленты, а
 * активные книга/глава берутся из необязательной сессии ответа.
 */
export function applyChapterToSheetSuccess(
  queryClient: QueryClient,
  response: ChapterToSheetResponse,
  chapterId: string,
): void {
  const structure = response.chapterStructure;
  queryClient.setQueryData<ChapterStructure>(
    queryKeys.structure(structure.book.id),
    structure,
  );
  replaceBookInBooksCache(queryClient, structure);
  queryClient.removeQueries({ queryKey: queryKeys.chapter(chapterId) });
  putFinishedSheets(queryClient, [response.text]);
  invalidateSheetQueries(queryClient);

  if (response.session !== undefined) {
    putSessionActive(
      queryClient,
      response.session.activeBook,
      response.session.activeChapter,
    );
  } else {
    putSessionFromStructure(queryClient, structure);
  }
  void queryClient.invalidateQueries({
    queryKey: queryKeys.structure(structure.book.id),
  });
  void queryClient.invalidateQueries({ queryKey: queryKeys.books });
  void queryClient.invalidateQueries({ queryKey: queryKeys.session });
}

/**
 * Успешный откат возврата главы листом: глава возвращается в структуру и кэш
 * главы, созданный операцией лист исчезает из ленты, активные настройки
 * восстанавливаются из ответа.
 */
export function applyChapterToSheetUndo(
  queryClient: QueryClient,
  response: UndoOperationResponse,
  createdSheetId: string | null,
): void {
  if (response.text !== null) {
    putFinishedSheets(queryClient, [response.text]);
  }
  if (createdSheetId !== null) {
    removeSheetFromCaches(queryClient, createdSheetId);
  }
  invalidateSheetQueries(queryClient);

  const structure = response.structure;
  if (structure !== null) {
    queryClient.setQueryData<ChapterStructure>(
      queryKeys.structure(structure.book.id),
      structure,
    );
    replaceBookInBooksCache(queryClient, structure);
    putSessionFromStructure(queryClient, structure);
  }
  if (response.chapter !== null) {
    const chapter = response.chapter;
    const book = response.book;
    if (book !== null) {
      queryClient.setQueryData<ChapterTextResponse>(
        queryKeys.chapter(chapter.id),
        {
          book,
          chapter,
          activeChapterId: structure?.activeChapterId ?? null,
        },
      );
    } else {
      queryClient.removeQueries({ queryKey: queryKeys.chapter(chapter.id) });
    }
  }
  if (response.book !== null && structure === null) {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.structure(response.book.id),
    });
  }
  if (structure === null && response.book !== null) {
    putSessionActive(queryClient, null, null);
  }
  void queryClient.invalidateQueries({ queryKey: queryKeys.books });
  void queryClient.invalidateQueries({ queryKey: queryKeys.session });
}
