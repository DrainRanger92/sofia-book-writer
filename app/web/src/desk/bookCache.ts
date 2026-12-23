import type { QueryClient } from "@tanstack/react-query";
import type {
  ApiBook,
  BookResponse,
  BooksResponse,
  ChapterStructure,
  ChapterTextResponse,
  RenameBookResponse,
} from "@contracts";
import { dictationTextsQueryKey } from "../api/dictation-texts";
import { queryKeys } from "../api/query";
import type { SessionInfo } from "../api/session";
import { putActivatedBook } from "../lib/books-cache";

/**
 * Обновление кэшей «Стола» после мутаций книг и глав (T-018).
 *
 * Повторяет проверенные правила «Оглавления» (`TocScreen`): ответ мутации
 * кладётся в `["books"]`, `["structure"]`, `["session"]` и `["chapter"]` без
 * лишнего `GET`; удаление книги/главы убирает устаревшие снимки и инвалидирует
 * зависимые ключи. Владелец и HTTP-детали сюда не попадают — только DTO.
 */
export function sessionFieldsFromStructure(structure: ChapterStructure): {
  activeBook: { id: string; title: string };
  activeChapter: { id: string; title: string; position: number } | null;
} {
  const active = structure.chapters.find(
    (chapter) => chapter.id === structure.activeChapterId,
  );
  return {
    activeBook: { id: structure.book.id, title: structure.book.title },
    activeChapter: active
      ? { id: active.id, title: active.title, position: active.position }
      : null,
  };
}

/** Активная глава активной книги: обновляет снимок сессии из структуры. */
export function putSessionActiveChapter(
  queryClient: QueryClient,
  structure: ChapterStructure,
  forceBookActive = false,
): void {
  if (!structure.book.isActive && !forceBookActive) {
    return;
  }
  const fields = sessionFieldsFromStructure(structure);
  const current = queryClient.getQueryData<SessionInfo>(queryKeys.session);
  if (!current) {
    return;
  }
  if (
    current.activeBook?.id === fields.activeBook.id &&
    current.activeBook.title === fields.activeBook.title &&
    current.activeChapter?.id === fields.activeChapter?.id &&
    current.activeChapter?.title === fields.activeChapter?.title &&
    current.activeChapter?.position === fields.activeChapter?.position
  ) {
    return;
  }
  queryClient.setQueryData<SessionInfo>(queryKeys.session, {
    ...current,
    ...fields,
  });
}

/** Ставит признак активной книги во все уже загруженные структуры. */
export function setStructuresActiveBook(
  queryClient: QueryClient,
  activeBookId: string | null,
): void {
  queryClient.setQueriesData<ChapterStructure>(
    { queryKey: ["structure"] },
    (current) =>
      current
        ? {
            ...current,
            book: {
              ...current.book,
              isActive: current.book.id === activeBookId,
            },
          }
        : current,
  );
}

/** Добавляет/обновляет книгу в снимке `["books"]` по ответу сервера. */
export function putBooksResponse(
  queryClient: QueryClient,
  response: BookResponse,
): void {
  queryClient.setQueryData<BooksResponse>(queryKeys.books, (current) => {
    const currentBooks = current?.books ?? [];
    const exists = currentBooks.some((entry) => entry.id === response.book.id);
    const nextBooks = exists
      ? currentBooks.map((entry) =>
          entry.id === response.book.id
            ? { ...entry, ...response.book }
            : entry,
        )
      : [...currentBooks, response.book];
    return {
      books: nextBooks.map((entry) => ({
        ...entry,
        isActive: entry.id === response.activeBookId,
      })),
      activeBookId: response.activeBookId,
    };
  });
}

/** Активная книга в сессии: из загруженной структуры или сбросом главы. */
export function putSessionActiveBook(queryClient: QueryClient, book: ApiBook): void {
  const structure = queryClient.getQueryData<ChapterStructure>(
    queryKeys.structure(book.id),
  );
  if (!structure) {
    queryClient.setQueryData<SessionInfo>(queryKeys.session, (current) =>
      current
        ? {
            ...current,
            activeBook: { id: book.id, title: book.title },
            activeChapter: null,
          }
        : current,
    );
    void queryClient.invalidateQueries({ queryKey: queryKeys.session });
    return;
  }
  const fields = sessionFieldsFromStructure(structure);
  queryClient.setQueryData<SessionInfo>(queryKeys.session, (current) =>
    current
      ? {
          ...current,
          activeBook: { id: book.id, title: book.title },
          activeChapter: fields.activeChapter,
        }
      : current,
  );
}

export function applyStructure(
  queryClient: QueryClient,
  bookId: string,
  structure: ChapterStructure,
): void {
  queryClient.setQueryData<ChapterStructure>(
    queryKeys.structure(bookId),
    structure,
  );
  putSessionActiveChapter(queryClient, structure);
}

export function applyBookSelection(
  queryClient: QueryClient,
  response: BookResponse,
): void {
  putBooksResponse(queryClient, response);
  putActivatedBook(queryClient, response);
  setStructuresActiveBook(queryClient, response.activeBookId);
  putSessionActiveBook(queryClient, response.book);
}

export function applyCreatedBook(
  queryClient: QueryClient,
  response: BookResponse,
): void {
  // У новой книги глав нет: пустая структура сразу даёт мету без лишнего GET.
  queryClient.setQueryData<ChapterStructure>(
    queryKeys.structure(response.book.id),
    (current) =>
      current ?? {
        book: { ...response.book, isActive: true },
        activeChapterId: null,
        chapters: [],
        totalWords: 0,
      },
  );
  applyBookSelection(queryClient, response);
}

export function applyRenamedBook(
  queryClient: QueryClient,
  response: RenameBookResponse,
  bookId: string,
): void {
  const renamed = response.book;
  queryClient.setQueryData<BooksResponse>(queryKeys.books, (current) =>
    current
      ? {
          ...current,
          books: current.books.map((entry) =>
            entry.id === bookId ? { ...entry, ...renamed } : entry,
          ),
        }
      : current,
  );
  queryClient.setQueryData<ChapterStructure>(
    queryKeys.structure(bookId),
    (current) =>
      current
        ? { ...current, book: { ...current.book, ...renamed } }
        : current,
  );
  queryClient.setQueriesData<ChapterTextResponse>(
    { queryKey: ["chapter"] },
    (current) =>
      current && current.book.id === bookId
        ? { ...current, book: { ...current.book, ...renamed } }
        : current,
  );
  queryClient.setQueryData<SessionInfo>(queryKeys.session, (current) =>
    current && current.activeBook?.id === bookId
      ? {
          ...current,
          activeBook: { ...current.activeBook, title: renamed.title },
        }
      : current,
  );
}

/**
 * Переименование главы: ответ `PATCH /api/chapters/:chapterId` содержит
 * структуру книги. Кладём её в `structure`/`session` через `applyStructure`
 * (активная глава/книга согласуются) и обновляем заголовок в уже загруженном
 * кэше `chapter`, чтобы оверлей главы сразу показал новое название.
 */
export function applyRenamedChapter(
  queryClient: QueryClient,
  bookId: string,
  chapterId: string,
  structure: ChapterStructure,
): void {
  applyStructure(queryClient, bookId, structure);
  const summary = structure.chapters.find((entry) => entry.id === chapterId);
  queryClient.setQueryData<ChapterTextResponse>(
    queryKeys.chapter(chapterId),
    (current) => {
      if (!current) {
        return current;
      }
      return {
        ...current,
        book:
          current.book.id === structure.book.id
            ? structure.book
            : current.book,
        chapter: {
          ...current.chapter,
          title: summary?.title ?? current.chapter.title,
          position: summary?.position ?? current.chapter.position,
          wordCount: summary?.wordCount ?? current.chapter.wordCount,
        },
        activeChapterId: structure.activeChapterId,
      };
    },
  );
}

export function removeChapterCache(
  queryClient: QueryClient,
  chapterId: string,
): void {
  queryClient.removeQueries({ queryKey: queryKeys.chapter(chapterId) });
}

export function refreshAfterBookDelete(
  queryClient: QueryClient,
  bookId: string,
): void {
  const structure = queryClient.getQueryData<ChapterStructure>(
    queryKeys.structure(bookId),
  );
  if (structure) {
    for (const chapter of structure.chapters) {
      removeChapterCache(queryClient, chapter.id);
    }
  }
  // Структура могла не загрузиться или упасть: убираем главы удалённой книги
  // по `book.id` в ответе `chapter`.
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: ["chapter"] })) {
    const chapterId = query.queryKey[1];
    if (typeof chapterId !== "string") {
      continue;
    }
    const data = query.state.data as Partial<ChapterTextResponse> | undefined;
    if (data?.book?.id === bookId) {
      removeChapterCache(queryClient, chapterId);
    }
  }
  if (!structure) {
    void queryClient.invalidateQueries({ queryKey: ["chapter"] });
  }
  // Книгу убираем из снимка до инвалидации: карточка исчезает сразу.
  queryClient.setQueryData<BooksResponse>(queryKeys.books, (current) => {
    if (!current) {
      return current;
    }
    const removed = current.books.find((book) => book.id === bookId);
    if (!removed) {
      return current;
    }
    return {
      books: current.books
        .filter((book) => book.id !== bookId)
        .map((book) =>
          removed.isActive ? { ...book, isActive: false } : book,
        ),
      activeBookId:
        current.activeBookId === bookId ? null : current.activeBookId,
    };
  });
  void queryClient.invalidateQueries({ queryKey: queryKeys.books });
  void queryClient.invalidateQueries({ queryKey: queryKeys.session });
  void queryClient.invalidateQueries({ queryKey: dictationTextsQueryKey });
}

export function refreshAfterChapterDelete(
  queryClient: QueryClient,
  bookId: string,
  chapterId: string,
): void {
  removeChapterCache(queryClient, chapterId);
  void queryClient.invalidateQueries({ queryKey: queryKeys.structure(bookId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.books });
  void queryClient.invalidateQueries({ queryKey: queryKeys.session });
  void queryClient.invalidateQueries({ queryKey: dictationTextsQueryKey });
}
