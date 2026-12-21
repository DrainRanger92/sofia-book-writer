import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type {
  ApiBook,
  ApiChapterSummary,
  BookResponse,
  BooksResponse,
  ChapterCreatedResponse,
  ChapterStructure,
  ChapterStructureResponse,
  ChapterTextResponse,
  RenameBookResponse,
} from "@contracts";
import { useBooksApi, useChaptersApi } from "../api/context";
import type { MoveDirection } from "../api/chapters";
import { dictationTextsQueryKey } from "../api/dictation-texts";
import { queryKeys } from "../api/query";
import type { SessionInfo } from "../api/session";
import {
  ActionSheet,
  Badge,
  BottomSheet,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Icon,
  InlineConfirm,
  Loading,
  Screen,
  Toast,
  type ActionSheetItem,
} from "../components";
import { putActivatedBook } from "../lib/books-cache";
import { describeError, isNotFound } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import { useLongPress } from "../lib/use-long-press";
import { booksLabel, chaptersLabel, wordsLabel } from "../lib/words";
import { PATHS } from "../paths";

const LOAD_BOOKS_FAILED_MESSAGE = "Не удалось загрузить книги. Попробуйте ещё раз.";
const LOAD_CHAPTERS_FAILED_MESSAGE = "Не удалось загрузить главы. Попробуйте ещё раз.";
const CREATE_BOOK_FAILED_MESSAGE = "Не удалось создать книгу. Попробуйте ещё раз.";
const RENAME_BOOK_FAILED_MESSAGE = "Не удалось переименовать книгу. Попробуйте ещё раз.";
const ACTIVATE_BOOK_FAILED_MESSAGE = "Не удалось переключить книгу. Попробуйте ещё раз.";
const DELETE_BOOK_FAILED_MESSAGE = "Не удалось удалить книгу. Попробуйте ещё раз.";
const CREATE_CHAPTER_FAILED_MESSAGE = "Не удалось добавить главу. Попробуйте ещё раз.";
const RENAME_CHAPTER_FAILED_MESSAGE = "Не удалось переименовать главу. Попробуйте ещё раз.";
const MOVE_CHAPTER_FAILED_MESSAGE = "Не удалось переставить главу. Попробуйте ещё раз.";
const DELETE_CHAPTER_FAILED_MESSAGE = "Не удалось удалить главу. Попробуйте ещё раз.";
const OPEN_CHAPTER_FAILED_MESSAGE = "Не удалось открыть главу. Попробуйте ещё раз.";
const NOT_FOUND_MESSAGE = "Не найдено.";

type SheetState =
  | { readonly kind: "new-book" }
  | { readonly kind: "rename-book"; readonly book: ApiBook }
  | { readonly kind: "add-chapter"; readonly book: ApiBook }
  | {
      readonly kind: "rename-chapter";
      readonly bookId: string;
      readonly chapter: ApiChapterSummary;
    };

interface SheetSubmit {
  readonly sheet: SheetState;
  readonly value: string;
  readonly idempotencyKey: string | null;
}

type SheetResult =
  | { readonly kind: "new-book"; readonly response: BookResponse }
  | {
      readonly kind: "rename-book";
      readonly bookId: string;
      readonly response: RenameBookResponse;
    }
  | {
      readonly kind: "add-chapter";
      readonly bookId: string;
      readonly response: ChapterCreatedResponse;
    }
  | {
      readonly kind: "rename-chapter";
      readonly bookId: string;
      readonly response: ChapterStructureResponse;
    };

type DeleteTarget =
  | {
      readonly kind: "book";
      readonly bookId: string;
      readonly title: string;
    }
  | {
      readonly kind: "chapter";
      readonly bookId: string;
      readonly chapterId: string;
      readonly title: string;
    };

type ActionMenuTarget =
  | { readonly kind: "book"; readonly bookId: string; readonly title: string }
  | {
      readonly kind: "chapter";
      readonly bookId: string;
      readonly chapterId: string;
      readonly title: string;
    };

/** Мета книги: «N глав · X слов», а для книги без глав — «Пока без глав». */
function bookMetaLabel(chaptersCount: number, totalWords: number): string {
  if (chaptersCount === 0) {
    return "Пока без глав";
  }
  return `${chaptersLabel(chaptersCount)} · ${wordsLabel(totalWords)}`;
}

const EMPTY_CHAPTERS_MESSAGE =
  "В этой книге пока нет глав — добавьте первую, чтобы начать диктовку.";

function sheetTitle(sheet: SheetState): string {
  switch (sheet.kind) {
    case "new-book":
      return "Новая книга";
    case "rename-book":
      return "Переименовать книгу";
    case "add-chapter":
      return "Добавить главу";
    case "rename-chapter":
      return "Переименовать главу";
  }
}

function sheetFieldLabel(sheet: SheetState): string {
  switch (sheet.kind) {
    case "new-book":
      return "Название книги";
    case "rename-book":
      return "Новое название книги";
    case "add-chapter":
      return "Название главы";
    case "rename-chapter":
      return "Новое название главы";
  }
}

function sheetPlaceholder(sheet: SheetState): string {
  return sheet.kind === "new-book" || sheet.kind === "rename-book"
    ? "Например, «Моя первая книга»"
    : "Например, «Глава 1. Начало»";
}

function sheetSubmitLabel(sheet: SheetState): string {
  switch (sheet.kind) {
    case "new-book":
      return "Создать";
    case "rename-book":
      return "Сохранить";
    case "add-chapter":
      return "Добавить главу";
    case "rename-chapter":
      return "Сохранить";
  }
}

function sheetInitialValue(sheet: SheetState): string {
  if (sheet.kind === "rename-book") {
    return sheet.book.title;
  }
  if (sheet.kind === "rename-chapter") {
    return sheet.chapter.title;
  }
  return "";
}

function sheetFallbackError(sheet: SheetState): string {
  switch (sheet.kind) {
    case "new-book":
      return CREATE_BOOK_FAILED_MESSAGE;
    case "rename-book":
      return RENAME_BOOK_FAILED_MESSAGE;
    case "add-chapter":
      return CREATE_CHAPTER_FAILED_MESSAGE;
    case "rename-chapter":
      return RENAME_CHAPTER_FAILED_MESSAGE;
  }
}

/**
 * Единое «Оглавление» 1:1 с макетом «Yasnaya Polyana & Lamp»
 * (specs/010-tma-prototype-parity/plan.md §5.3, T-007).
 *
 * В покое видны только заголовок со счётчиком книг, карточки книг
 * (`lamp-active`/`lamp-shadow-card`) и плоские строки глав активной книги
 * (`theme-paper-btn`) с пунктирными пилюлями «Добавить главу»/«Новая книга».
 * Скрытые действия книги («Переименовать», «Удалить») и главы
 * («Переименовать», «Удалить», «Выше», «Ниже») открываются долгим нажатием,
 * контекстным меню или клавиатурой в `ActionSheet`; формы создания и
 * переименования живут в `BottomSheet`, удаление — `InlineConfirm` в шторке.
 *
 * Владелец не передаётся из UI: сервер берёт его из проверенной подписи
 * `initData`. Валидация названий — серверная (1…200, одна строка для главы),
 * поэтому форма не дублирует её в UI и показывает русский текст ошибки сервера,
 * сохраняя введённое. Каждая мутация кладёт актуальные данные ответа в кэш
 * (`books`, `structure`, `session`, `chapter`, `dictation-texts`) и блокирует
 * параллельные операции, чтобы ответы не перетирали друг друга.
 */
export function TocScreen(): ReactNode {
  const booksApi = useBooksApi();
  const chaptersApi = useChaptersApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sheetInputRef = useRef<HTMLInputElement | null>(null);

  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [sheetValue, setSheetValue] = useState("");
  const [sheetError, setSheetError] = useState<string | undefined>(undefined);
  const [actionMenu, setActionMenu] = useState<ActionMenuTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const actionTriggerRef = useRef<HTMLElement | null>(null);

  const sheetSubmitting = useRef(false);
  const deleting = useRef(false);
  const actionInFlight = useRef(false);
  // Книга, у которой структура ещё не загружена при активации: как только
  // структура придёт, сессию нужно синхронизировать с её активной главой.
  const pendingSessionSyncBook = useRef<string | null>(null);
  // Ключ идемпотентности живёт одну логическую попытку создания: повтор после
  // сетевой ошибки получает его же, а смена названия/успех — новый.
  const idempotencyKey = useRef<string | null>(null);

  const booksQuery = useQuery({
    queryKey: queryKeys.books,
    queryFn: ({ signal }) => booksApi.list({ signal }),
  });
  const books = booksQuery.data?.books ?? [];
  // Активная книга поднимается первой карточкой (как в макете): после выбора
  // она «встаёт» наверх и подсвечивается лампой.
  const orderedBooks = [...books].sort(
    (left, right) => Number(right.isActive) - Number(left.isActive),
  );

  // После удаления книги её карточка размонтируется (книги больше нет в
  // снимке), и только затем снимаем кэш структуры: удаление запроса у
  // наблюдаемой карточки заставило бы её перечитать удалённую книгу.
  useEffect(() => {
    if (!booksQuery.isSuccess) {
      return;
    }
    const knownBookIds = new Set(
      (booksQuery.data?.books ?? []).map((book) => book.id),
    );
    for (const query of queryClient
      .getQueryCache()
      .findAll({ queryKey: ["structure"] })) {
      const bookId = query.queryKey[1];
      if (typeof bookId === "string" && !knownBookIds.has(bookId)) {
        queryClient.removeQueries({ queryKey: queryKeys.structure(bookId) });
      }
    }
  }, [booksQuery.isSuccess, booksQuery.data, queryClient]);

  const structureQueries = useQueries({
    queries: orderedBooks.map((book) => ({
      queryKey: queryKeys.structure(book.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        chaptersApi.structure(book.id, { signal }),
    })),
  });
  const structureById = new Map(
    orderedBooks.flatMap((book, index) => {
      const query = structureQueries[index];
      return query ? [[book.id, query] as const] : [];
    }),
  );
  const activeBookId = books.find((book) => book.isActive)?.id ?? null;
  const activeStructure =
    activeBookId === null
      ? undefined
      : structureById.get(activeBookId)?.data;

  /** Ставит признак активной книги во все уже загруженные структуры. */
  function setStructuresActiveBook(activeBookId: string | null): void {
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

  /** Обновляет название/активность книги в снимке `["books"]`. */
  function putBooksResponse(response: BookResponse): void {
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

  /** Поля сессии из структуры книги: активная книга и её активная глава. */
  function sessionFieldsFromStructure(structure: ChapterStructure): {
    activeBook: { id: string; title: string };
    activeChapter: {
      id: string;
      title: string;
      position: number;
    } | null;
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

  /** Активная книга в шапке: обновляем снимок сессии из ответа сервера. */
  function putSessionActiveBook(book: ApiBook): void {
    const structure = queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(book.id),
    );
    if (!structure) {
      // Структура книги ещё не загружена: прежняя активная глава принадлежит
      // другой книге, поэтому сбрасываем её и перечитываем сессию с сервера.
      pendingSessionSyncBook.current = book.id;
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
    pendingSessionSyncBook.current = null;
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

  /** Активная глава активной книги: обновляем снимок сессии из структуры. */
  function putSessionActiveChapter(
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
      // Данные уже совпадают: не перезаписываем снимок, иначе сбросили бы
      // признак инвалидации, выставленный мутацией.
      return;
    }
    queryClient.setQueryData<SessionInfo>(queryKeys.session, {
      ...current,
      ...fields,
    });
  }

  // Сессия следует за структурой активной книги: если структура пришла после
  // активации книги, активная глава в сессии должна совпадать с ней, а не
  // оставаться сброшенной или от прежней книги.
  useEffect(() => {
    if (
      pendingSessionSyncBook.current !== null &&
      activeBookId === pendingSessionSyncBook.current &&
      activeStructure
    ) {
      pendingSessionSyncBook.current = null;
      putSessionActiveChapter(activeStructure, true);
    }
  }, [activeBookId, activeStructure]);

  function applyStructure(
    bookId: string,
    structure: ChapterStructure,
  ): void {
    queryClient.setQueryData<ChapterStructure>(
      queryKeys.structure(bookId),
      structure,
    );
    putSessionActiveChapter(structure);
  }

  function applyBookSelection(response: BookResponse): void {
    putBooksResponse(response);
    putActivatedBook(queryClient, response);
    setStructuresActiveBook(response.activeBookId);
    putSessionActiveBook(response.book);
  }

  function applyCreatedBook(response: BookResponse): void {
    // У только что созданной книги глав нет: пустая структура сразу даёт
    // карточке «Глав: 0» без лишнего GET.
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
    applyBookSelection(response);
  }

  function applyRenamedBook(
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
        current ? { ...current, book: { ...current.book, ...renamed } } : current,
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

  function removeChapterCache(chapterId: string): void {
    queryClient.removeQueries({ queryKey: queryKeys.chapter(chapterId) });
  }

  function refreshAfterBookDelete(bookId: string): void {
    const structure = queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(bookId),
    );
    if (structure) {
      for (const chapter of structure.chapters) {
        removeChapterCache(chapter.id);
      }
    }
    // Структура могла не загрузиться или упасть с ошибкой: главы удаляемой
    // книги всё равно убираем из кэша по `book.id` в ответе `chapter`.
    for (const query of queryClient
      .getQueryCache()
      .findAll({ queryKey: ["chapter"] })) {
      const chapterId = query.queryKey[1];
      if (typeof chapterId !== "string") {
        continue;
      }
      const data = query.state.data as
        | Partial<ChapterTextResponse>
        | undefined;
      if (data?.book?.id === bookId) {
        removeChapterCache(chapterId);
      }
    }
    // Если структуры нет, id остальных глав неизвестны: инвалидируем их кэши,
    // чтобы глава удалённой книги не осталась валидной в кэше.
    if (!structure) {
      void queryClient.invalidateQueries({ queryKey: ["chapter"] });
    }
    // Книгу убираем из снимка до инвалидации: карточка исчезает сразу, а
    // эффект выше снимает кэш структуры уже без наблюдателя.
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

  function refreshAfterChapterDelete(bookId: string, chapterId: string): void {
    removeChapterCache(chapterId);
    void queryClient.invalidateQueries({
      queryKey: queryKeys.structure(bookId),
    });
    void queryClient.invalidateQueries({ queryKey: queryKeys.books });
    void queryClient.invalidateQueries({ queryKey: queryKeys.session });
    void queryClient.invalidateQueries({ queryKey: dictationTextsQueryKey });
  }

  const sheetMutation = useMutation({
    mutationFn: async ({
      sheet: current,
      value,
      idempotencyKey: key,
    }: SheetSubmit): Promise<SheetResult> => {
      switch (current.kind) {
        case "new-book":
          return {
            kind: "new-book",
            response: await booksApi.create(value, key ?? ""),
          };
        case "rename-book":
          return {
            kind: "rename-book",
            bookId: current.book.id,
            response: await booksApi.rename(current.book.id, value),
          };
        case "add-chapter":
          return {
            kind: "add-chapter",
            bookId: current.book.id,
            response: await chaptersApi.create(
              current.book.id,
              value,
              key ?? "",
            ),
          };
        case "rename-chapter":
          return {
            kind: "rename-chapter",
            bookId: current.bookId,
            response: await chaptersApi.rename(current.chapter.id, value),
          };
      }
    },
    onSuccess: (result) => {
      idempotencyKey.current = null;
      setSheet(null);
      setSheetValue("");
      setSheetError(undefined);
      switch (result.kind) {
        case "new-book":
          applyCreatedBook(result.response);
          break;
        case "rename-book":
          applyRenamedBook(result.response, result.bookId);
          break;
        case "add-chapter":
          applyStructure(result.bookId, result.response.structure);
          void queryClient.invalidateQueries({ queryKey: queryKeys.books });
          break;
        case "rename-chapter":
          applyStructure(result.bookId, result.response.structure);
          break;
      }
    },
    onError: (error, variables) => {
      setSheetError(
        describeError(error, sheetFallbackError(variables.sheet)),
      );
    },
    onSettled: () => {
      sheetSubmitting.current = false;
    },
  });

  const activateBookMutation = useMutation({
    mutationFn: (bookId: string) => booksApi.activate(bookId),
    onSuccess: (response) => {
      setActionError(undefined);
      applyBookSelection(response);
    },
    onError: (error) => {
      setActionError(describeError(error, ACTIVATE_BOOK_FAILED_MESSAGE));
    },
    onSettled: () => {
      actionInFlight.current = false;
    },
  });

  const moveMutation = useMutation({
    mutationFn: ({
      chapterId,
      direction,
    }: {
      bookId: string;
      chapterId: string;
      direction: MoveDirection;
    }) => chaptersApi.move(chapterId, direction),
    onSuccess: (response, variables) => {
      setActionError(undefined);
      applyStructure(variables.bookId, response.structure);
    },
    onError: (error) => {
      setActionError(describeError(error, MOVE_CHAPTER_FAILED_MESSAGE));
    },
    onSettled: () => {
      actionInFlight.current = false;
      setActionMenu(null);
    },
  });

  const openChapterMutation = useMutation({
    mutationFn: async ({
      book,
      chapterId,
    }: {
      book: ApiBook;
      chapterId: string;
    }) => {
      if (!book.isActive) {
        const activated = await booksApi.activate(book.id);
        applyBookSelection(activated);
      }
      const activatedChapter = await chaptersApi.activate(chapterId);
      return { bookId: book.id, response: activatedChapter };
    },
    onSuccess: ({ bookId, response }) => {
      setActionError(undefined);
      applyStructure(bookId, response.structure);
      navigate(PATHS.home);
    },
    onError: (error) => {
      setActionError(describeError(error, OPEN_CHAPTER_FAILED_MESSAGE));
    },
    onSettled: () => {
      actionInFlight.current = false;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (target: DeleteTarget) =>
      target.kind === "book"
        ? booksApi.remove(target.bookId)
        : chaptersApi.remove(target.chapterId),
    onSuccess: (_data, target) => {
      setDeleteTarget(null);
      setDeleteError(undefined);
      setActionError(undefined);
      if (target.kind === "book") {
        refreshAfterBookDelete(target.bookId);
      } else {
        refreshAfterChapterDelete(target.bookId, target.chapterId);
      }
    },
    onError: (error, target) => {
      if (isNotFound(error)) {
        setDeleteTarget(null);
        setDeleteError(undefined);
        setActionError(NOT_FOUND_MESSAGE);
        if (target.kind === "book") {
          refreshAfterBookDelete(target.bookId);
        } else {
          refreshAfterChapterDelete(target.bookId, target.chapterId);
        }
        return;
      }
      setDeleteError(
        describeError(
          error,
          target.kind === "book"
            ? DELETE_BOOK_FAILED_MESSAGE
            : DELETE_CHAPTER_FAILED_MESSAGE,
        ),
      );
    },
    onSettled: () => {
      deleting.current = false;
    },
  });

  const sheetPending = sheetMutation.isPending;
  const deletePending = deleteMutation.isPending;
  const busy =
    sheetPending ||
    deletePending ||
    activateBookMutation.isPending ||
    moveMutation.isPending ||
    openChapterMutation.isPending;

  function openSheet(next: SheetState): void {
    if (busy) {
      return;
    }
    sheetSubmitting.current = false;
    idempotencyKey.current = null;
    setSheet(next);
    setSheetValue(sheetInitialValue(next));
    setSheetError(undefined);
  }

  function closeSheet(): void {
    if (sheetSubmitting.current || sheetPending) {
      return;
    }
    setSheet(null);
    setSheetValue("");
    setSheetError(undefined);
    idempotencyKey.current = null;
  }

  function handleSheetValueChange(value: string): void {
    setSheetValue(value);
    setSheetError(undefined);
    // Другое название — другая операция: старый ключ не должен повторить её.
    idempotencyKey.current = null;
  }

  function handleSheetSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!sheet || sheetSubmitting.current || busy) {
      return;
    }
    const needsKey = sheet.kind === "new-book" || sheet.kind === "add-chapter";
    const key = needsKey ? (idempotencyKey.current ?? newIdempotencyKey()) : null;
    if (key !== null) {
      idempotencyKey.current = key;
    }
    sheetSubmitting.current = true;
    setSheetError(undefined);
    sheetMutation.mutate({ sheet, value: sheetValue, idempotencyKey: key });
  }

  function handleActivateBook(book: ApiBook): void {
    if (busy || actionInFlight.current || deleting.current) {
      return;
    }
    actionInFlight.current = true;
    setActionError(undefined);
    activateBookMutation.mutate(book.id);
  }

  function handleMove(
    bookId: string,
    chapterId: string,
    direction: MoveDirection,
  ): void {
    if (busy || actionInFlight.current || deleting.current) {
      return;
    }
    actionInFlight.current = true;
    setActionError(undefined);
    moveMutation.mutate({
      bookId,
      chapterId,
      direction,
    });
  }

  function openActionMenu(
    target: ActionMenuTarget,
    trigger: HTMLElement | null,
  ): void {
    if (busy || actionInFlight.current || deleting.current) {
      return;
    }
    actionTriggerRef.current = trigger;
    setActionError(undefined);
    setActionMenu(target);
  }

  function closeActionMenu(): void {
    if (moveMutation.isPending) {
      return;
    }
    setActionMenu(null);
  }

  function closeDeleteSheet(): void {
    if (deleting.current || deleteMutation.isPending) {
      return;
    }
    setDeleteTarget(null);
    setDeleteError(undefined);
  }

  function handleOpenChapter(
    book: ApiBook,
    chapter: ApiChapterSummary,
  ): void {
    if (busy || actionInFlight.current || deleting.current) {
      return;
    }
    actionInFlight.current = true;
    setActionError(undefined);
    openChapterMutation.mutate({ book, chapterId: chapter.id });
  }

  function startDelete(target: DeleteTarget): void {
    if (busy || deleting.current) {
      return;
    }
    setActionError(undefined);
    setDeleteError(undefined);
    setDeleteTarget(target);
  }

  function handleCancelDelete(): void {
    closeDeleteSheet();
  }

  function handleDelete(target: DeleteTarget): void {
    // Синхронный guard и `isPending`: второе «Да» до перерисовки не отправит
    // второй DELETE.
    if (deleting.current || busy) {
      return;
    }
    deleting.current = true;
    setDeleteError(undefined);
    setActionError(undefined);
    deleteMutation.mutate(target);
  }

  function openBookActions(
    book: ApiBook,
    trigger: HTMLElement | null,
  ): void {
    openActionMenu(
      { kind: "book", bookId: book.id, title: book.title },
      trigger,
    );
  }

  function openChapterActions(
    book: ApiBook,
    chapter: ApiChapterSummary,
    trigger: HTMLElement | null,
  ): void {
    openActionMenu(
      {
        kind: "chapter",
        bookId: book.id,
        chapterId: chapter.id,
        title: chapter.title,
      },
      trigger,
    );
  }

  // Пункты шторки действий зависят от актуальных данных книги/главы: границы
  // «Выше»/«Ниже» считаются по упорядоченной структуре, а не по снимку триггера.
  let actionSheetTitle = "";
  let actionItems: ActionSheetItem[] = [];
  if (actionMenu?.kind === "book") {
    const target = actionMenu;
    const book = books.find((entry) => entry.id === target.bookId);
    actionSheetTitle = book?.title ?? target.title;
    actionItems = [
      {
        id: "rename-book",
        label: "Переименовать",
        disabled: book === undefined,
        onSelect: () => {
          setActionMenu(null);
          if (book) {
            openSheet({ kind: "rename-book", book });
          }
        },
      },
      {
        id: "delete-book",
        label: "Удалить",
        tone: "danger",
        onSelect: () => {
          setActionMenu(null);
          startDelete({
            kind: "book",
            bookId: target.bookId,
            title: actionSheetTitle,
          });
        },
      },
    ];
  } else if (actionMenu?.kind === "chapter") {
    const target = actionMenu;
    const book = books.find((entry) => entry.id === target.bookId);
    const structure = book ? structureById.get(book.id)?.data : undefined;
    const chapters = structure
      ? [...structure.chapters].sort(
          (left, right) => left.position - right.position,
        )
      : [];
    const chapter = chapters.find((entry) => entry.id === target.chapterId);
    const index = chapter
      ? chapters.findIndex((entry) => entry.id === chapter.id)
      : -1;
    actionSheetTitle = chapter?.title ?? target.title;
    actionItems = [
      {
        id: "rename-chapter",
        label: "Переименовать",
        disabled: book === undefined || chapter === undefined,
        onSelect: () => {
          setActionMenu(null);
          if (book && chapter) {
            openSheet({ kind: "rename-chapter", bookId: book.id, chapter });
          }
        },
      },
      {
        id: "delete-chapter",
        label: "Удалить",
        tone: "danger",
        disabled: chapter === undefined,
        onSelect: () => {
          setActionMenu(null);
          startDelete({
            kind: "chapter",
            bookId: target.bookId,
            chapterId: target.chapterId,
            title: actionSheetTitle,
          });
        },
      },
      {
        id: "move-up",
        label: "Выше",
        disabled: index <= 0,
        onSelect: () => {
          handleMove(target.bookId, target.chapterId, "up");
        },
      },
      {
        id: "move-down",
        label: "Ниже",
        disabled: index < 0 || index >= chapters.length - 1,
        onSelect: () => {
          handleMove(target.bookId, target.chapterId, "down");
        },
      },
    ];
  }

  const deleteSheetTitle =
    deleteTarget === null
      ? ""
      : deleteTarget.kind === "book"
        ? "Удалить книгу"
        : "Удалить главу";

  return (
    <Screen labelledBy="toc-title">
      <div className="toc__header">
        <h1 className="toc__title theme-desk-ink" id="toc-title">
          Оглавление
        </h1>
        {booksQuery.isSuccess ? (
          <span className="toc__count theme-desk-ink-2">
            {booksLabel(books.length)}
          </span>
        ) : null}
      </div>

      {booksQuery.isPending ? <Loading label="Загрузка книг…" /> : null}

      {booksQuery.isError ? (
        <ErrorState
          message={describeError(booksQuery.error, LOAD_BOOKS_FAILED_MESSAGE)}
          onRetry={() => {
            void booksQuery.refetch();
          }}
        />
      ) : null}

      {booksQuery.isSuccess && books.length === 0 ? (
        <EmptyState
          title="У вас пока нет книг"
          description="Создайте первую книгу — она сразу станет активной."
          action={
            <Button
              variant="secondary"
              onClick={() => {
                openSheet({ kind: "new-book" });
              }}
            >
              Создать книгу
            </Button>
          }
        />
      ) : null}

      {booksQuery.isSuccess && books.length > 0 ? (
        <section className="toc" aria-labelledby="toc-list-title">
          <h2 className="visually-hidden" id="toc-list-title">
            Ваши книги
          </h2>
          {/* Жёсткого лимита нет: список растёт и прокручивается страницей. */}
          <ul className="books__list">
            {orderedBooks.map((book) => {
              const structureQuery = structureById.get(book.id);
              const structure = structureQuery?.data;
              const chapters = [...(structure?.chapters ?? [])].sort(
                (left, right) => left.position - right.position,
              );
              const totalWords =
                structure?.totalWords ??
                chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0);
              const activeChapterId = structure?.activeChapterId ?? null;
              const structureNotFound =
                structureQuery?.isError === true &&
                isNotFound(structureQuery.error);

              return (
                <li
                  key={book.id}
                  className={
                    book.isActive
                      ? "book book-rising lamp-active"
                      : "book lamp-shadow-card"
                  }
                  aria-current={book.isActive ? "true" : undefined}
                >
                  <div className="book__row">
                    <TocBookHead
                      book={book}
                      disabled={busy}
                      onOpenActions={openBookActions}
                    >
                      <div className="book__main">
                        {book.isActive ? (
                          <Badge tone="active" className="self-start">
                            Активная
                          </Badge>
                        ) : null}
                        <h2
                          className={
                            book.isActive
                              ? "book__title theme-paper-ink"
                              : "book__title theme-desk-ink"
                          }
                        >
                          {book.title}
                        </h2>
                        {structure !== undefined ? (
                          <p
                            className={
                              book.isActive
                                ? "book__meta theme-paper-ink-2"
                                : "book__meta theme-desk-ink-2"
                            }
                          >
                            {bookMetaLabel(chapters.length, totalWords)}
                          </p>
                        ) : structureQuery?.isPending ? (
                          <Loading label="Загрузка глав…" />
                        ) : null}
                      </div>
                    </TocBookHead>

                    {book.isActive ? null : (
                      <Button
                        variant="secondary"
                        className="book__select theme-desk-btn"
                        loading={
                          activateBookMutation.isPending &&
                          activateBookMutation.variables === book.id
                        }
                        disabled={busy}
                        onClick={() => {
                          handleActivateBook(book);
                        }}
                      >
                        Выбрать
                      </Button>
                    )}
                  </div>

                  {structureQuery?.isError ? (
                    structureNotFound ? (
                      <ErrorState
                        title="Не найдено."
                        message="Книга не найдена среди ваших книг."
                      />
                    ) : (
                      <ErrorState
                        message={describeError(
                          structureQuery.error,
                          LOAD_CHAPTERS_FAILED_MESSAGE,
                        )}
                        onRetry={() => {
                          void structureQuery.refetch();
                        }}
                      />
                    )
                  ) : null}

                  {book.isActive && structure !== undefined ? (
                    <div className="book__chapters">
                      {chapters.length === 0 ? (
                        <p className="book__empty theme-paper-ink-2">
                          {EMPTY_CHAPTERS_MESSAGE}
                        </p>
                      ) : (
                        <ol className="chapters__list">
                          {chapters.map((chapter) => (
                            <TocChapterRow
                              key={chapter.id}
                              book={book}
                              chapter={chapter}
                              isActive={chapter.id === activeChapterId}
                              busy={busy}
                              onOpen={handleOpenChapter}
                              onOpenActions={openChapterActions}
                            />
                          ))}
                        </ol>
                      )}
                      <Button
                        variant="secondary"
                        className="toc__pill theme-paper-btn"
                        disabled={busy}
                        onClick={() => {
                          openSheet({ kind: "add-chapter", book });
                        }}
                      >
                        <Icon name="add" />
                        <span>Добавить главу</span>
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {booksQuery.isSuccess ? (
        <Button
          variant="secondary"
          className="toc__pill theme-desk-btn"
          disabled={busy}
          onClick={() => {
            openSheet({ kind: "new-book" });
          }}
        >
          <Icon name="add" />
          <span>Новая книга</span>
        </Button>
      ) : null}

      <ActionSheet
        open={actionMenu !== null}
        title={actionSheetTitle}
        items={actionItems}
        onClose={closeActionMenu}
        pending={moveMutation.isPending}
        returnFocusRef={actionTriggerRef}
      />

      <BottomSheet
        open={sheet !== null}
        title={sheet ? sheetTitle(sheet) : ""}
        onClose={closeSheet}
        initialFocusRef={sheetInputRef}
      >
        {sheet ? (
          <form
            className="toc__form"
            onSubmit={handleSheetSubmit}
            noValidate
            aria-label={sheetTitle(sheet)}
          >
            <Field
              label={sheetFieldLabel(sheet)}
              name="title"
              value={sheetValue}
              onChange={handleSheetValueChange}
              placeholder={sheetPlaceholder(sheet)}
              error={sheetError}
              disabled={sheetPending}
              inputRef={sheetInputRef}
            />
            <div className="toc__form-actions">
              <Button
                type="submit"
                loading={sheetPending}
                disabled={busy}
              >
                {sheetSubmitLabel(sheet)}
              </Button>
              <Button
                variant="secondary"
                disabled={sheetPending}
                onClick={closeSheet}
              >
                Отмена
              </Button>
            </div>
          </form>
        ) : null}
      </BottomSheet>

      <BottomSheet
        open={deleteTarget !== null}
        title={deleteSheetTitle}
        onClose={closeDeleteSheet}
      >
        {deleteTarget !== null ? (
          <>
            {deleteError !== undefined ? (
              <p className="field__error" role="alert">
                {deleteError}
              </p>
            ) : null}
            <InlineConfirm
              ariaLabel={
                deleteTarget.kind === "book"
                  ? `Удаление книги «${deleteTarget.title}»`
                  : `Удаление главы «${deleteTarget.title}»`
              }
              pending={deletePending}
              onConfirm={() => {
                handleDelete(deleteTarget);
              }}
              onCancel={handleCancelDelete}
            />
          </>
        ) : null}
      </BottomSheet>

      <Toast
        tone="error"
        message={actionError}
        onClose={() => {
          setActionError(undefined);
        }}
      />
    </Screen>
  );

}

interface TocBookHeadProps {
  readonly book: ApiBook;
  readonly disabled: boolean;
  readonly onOpenActions: (
    book: ApiBook,
    trigger: HTMLElement | null,
  ) => void;
  readonly children: ReactNode;
}

/**
 * Область карточки книги для скрытых действий: долгий тап/правая кнопка
 * мыши/«Меню»/Shift+F10 и Enter/Space открывают шторку действий книги, а
 * короткий тап по пилюле «Выбрать» и строкам глав остаётся основным действием.
 */
function TocBookHead({
  book,
  disabled,
  onOpenActions,
  children,
}: TocBookHeadProps): ReactNode {
  const { triggerProps } = useLongPress({
    onOpen: (trigger) => {
      onOpenActions(book, trigger);
    },
    disabled,
  });
  return (
    <div
      className="book__head long-press-target"
      tabIndex={disabled ? -1 : 0}
      {...triggerProps}
    >
      {children}
    </div>
  );
}

interface TocChapterRowProps {
  readonly book: ApiBook;
  readonly chapter: ApiChapterSummary;
  readonly isActive: boolean;
  readonly busy: boolean;
  readonly onOpen: (book: ApiBook, chapter: ApiChapterSummary) => void;
  readonly onOpenActions: (
    book: ApiBook,
    chapter: ApiChapterSummary,
    trigger: HTMLElement | null,
  ) => void;
}

/**
 * Плоская строка главы активной книги: вся строка — кнопка открытия главы;
 * короткий Enter/Space открывает главу, долгое удержание и контекстное меню —
 * шторку действий.
 */
function TocChapterRow({
  book,
  chapter,
  isActive,
  busy,
  onOpen,
  onOpenActions,
}: TocChapterRowProps): ReactNode {
  const { triggerProps } = useLongPress({
    onOpen: (trigger) => {
      onOpenActions(book, chapter, trigger);
    },
    primaryAction: () => {
      onOpen(book, chapter);
    },
    disabled: busy,
  });
  const buttonClassName = [
    "chapter__button",
    "theme-paper-btn",
    "long-press-target",
    isActive ? "chapter__button--active" : "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <li className="chapter">
      <button
        type="button"
        className={buttonClassName}
        aria-label={`Глава ${chapter.position + 1}: ${chapter.title}`}
        aria-current={isActive ? "true" : undefined}
        disabled={busy}
        {...triggerProps}
        onClick={() => {
          onOpen(book, chapter);
        }}
      >
        <span className="chapter__main">
          <Icon
            name="drag_indicator"
            className={
              isActive
                ? "chapter__icon theme-paper-ink-2"
                : "chapter__icon chapter__icon--muted"
            }
          />
          <span className="chapter__text">
            <span className="chapter__title-row">
              <span
                className="chapter__position theme-paper-ink"
                aria-hidden="true"
              >
                {`${chapter.position + 1}.`}
              </span>
              <span className="chapter__title theme-paper-ink">
                {chapter.title}
              </span>
              {isActive ? <Badge tone="active">Активная</Badge> : null}
            </span>
            <span className="chapter__meta theme-paper-ink-2">
              {wordsLabel(chapter.wordCount)}
            </span>
          </span>
        </span>
        <Icon
          name="chevron_right"
          className="chapter__icon theme-paper-ink-2"
        />
      </button>
    </li>
  );
}
