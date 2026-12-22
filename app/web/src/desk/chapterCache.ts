/**
 * Обновление кэшей «Стола» после ручной правки главы/абзаца
 * (specs/011-sofia-desk/plan.md §2.3, §2.6, T-024).
 *
 * Ответ `PATCH /api/chapters/:chapterId/text` кладётся в кэш главы и
 * загруженную структуру книги до инвалидации, чтобы оверлей главы сразу
 * показал новый текст, объём слов и подзаголовок, а не мигал старым
 * снимком. Затем инвалидируются `chapter`, `structure`, `session` и `search`:
 * активная книга/глава и поиск сверяются с сервером. Тексты и служебные поля
 * сверх DTO в кэш не попадают.
 */
import type { QueryClient } from "@tanstack/react-query";
import type {
  ApiChapterText,
  ChapterStructure,
  ChapterTextEditResponse,
  ChapterTextResponse,
} from "@contracts";
import { queryKeys } from "../api/query";
import type { SessionInfo } from "../api/session";
import { SHEET_SEARCH_QUERY_KEY } from "./sheetCache";

/** Обновляет кэш главы и загруженную структуру книги по ответу правки. */
export function applyChapterUpdate(
  queryClient: QueryClient,
  response: ChapterTextEditResponse,
): void {
  const { book, chapter, activeChapterId } = response;
  queryClient.setQueryData<ChapterTextResponse>(
    queryKeys.chapter(chapter.id),
    response,
  );
  queryClient.setQueryData<ChapterStructure>(
    queryKeys.structure(book.id),
    (current) => {
      if (!current) {
        return current;
      }
      const exists = current.chapters.some((entry) => entry.id === chapter.id);
      const summary = {
        id: chapter.id,
        title: chapter.title,
        position: chapter.position,
        wordCount: chapter.wordCount,
      };
      const chapters = (
        exists
          ? current.chapters.map((entry) =>
              entry.id === chapter.id ? summary : entry,
            )
          : [...current.chapters, summary]
      ).sort((left, right) => left.position - right.position);
      return {
        ...current,
        book: { ...current.book, ...book },
        activeChapterId,
        chapters,
        totalWords: chapters.reduce((sum, entry) => sum + entry.wordCount, 0),
      };
    },
  );
  queryClient.setQueryData<SessionInfo>(queryKeys.session, (current) => {
    if (!current || current.activeBook?.id !== book.id) {
      return current;
    }
    if (activeChapterId === chapter.id) {
      return {
        ...current,
        activeBook: { id: book.id, title: book.title },
        activeChapter: {
          id: chapter.id,
          title: chapter.title,
          position: chapter.position,
        },
      };
    }
    if (activeChapterId === null) {
      return {
        ...current,
        activeBook: { id: book.id, title: book.title },
        activeChapter: null,
      };
    }
    return {
      ...current,
      activeBook: { id: book.id, title: book.title },
    };
  });
}

/**
 * Успешная ручная правка: точечно обновляет кэши и инвалидирует главу,
 * структуру книги, сессию и поиск, чтобы активная глава/книга и лента
 * поиска согласовались с сервером.
 */
export function applyChapterEditSuccess(
  queryClient: QueryClient,
  response: ChapterTextEditResponse,
): void {
  applyChapterUpdate(queryClient, response);
  const { book, chapter } = response;
  void queryClient.invalidateQueries({
    queryKey: queryKeys.chapter(chapter.id),
  });
  void queryClient.invalidateQueries({
    queryKey: queryKeys.structure(book.id),
  });
  void queryClient.invalidateQueries({ queryKey: queryKeys.session });
  void queryClient.invalidateQueries({ queryKey: SHEET_SEARCH_QUERY_KEY });
}


/**
 * Глава из ответа `POST /api/edits/:id/apply` или `POST /api/edits/undo`:
 * обновляет кэш главы и все загруженные структуры книг по совпадению id, чтобы
 * оверлей главы и «Оглавление» сразу показали новый текст и объём слов без
 * второго `GET`. Тексты и служебные поля сверх DTO в кэш не попадают.
 */
export function applyAiEditedChapter(
  queryClient: QueryClient,
  chapter: ApiChapterText,
): void {
  queryClient.setQueryData<ChapterTextResponse>(
    queryKeys.chapter(chapter.id),
    (previous) => (previous === undefined ? previous : { ...previous, chapter }),
  );
  queryClient.setQueriesData<ChapterStructure>(
    { queryKey: ["structure"] },
    (previous) => {
      if (previous === undefined) {
        return previous;
      }
      const existing = previous.chapters.find(
        (entry) => entry.id === chapter.id,
      );
      if (existing === undefined) {
        return previous;
      }
      return {
        ...previous,
        chapters: previous.chapters.map((entry) =>
          entry.id === chapter.id
            ? {
                ...entry,
                title: chapter.title,
                position: chapter.position,
                wordCount: chapter.wordCount,
              }
            : entry,
        ),
        totalWords: Math.max(
          0,
          previous.totalWords + chapter.wordCount - existing.wordCount,
        ),
      };
    },
  );
}
