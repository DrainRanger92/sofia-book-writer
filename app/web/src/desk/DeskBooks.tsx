import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  ApiBook,
  ApiChapterSummary,
  BookResponse,
  ChapterCreatedResponse,
  ChapterStructureResponse,
  RenameBookResponse,
} from "@contracts";
import type { MoveDirection } from "../api/chapters";
import { useBooksApi, useChaptersApi } from "../api/context";
import { queryKeys } from "../api/query";
import {
  ActionSheet,
  BottomSheet,
  Button,
  Field,
  InlineConfirm,
  Toast,
  type ActionSheetItem,
} from "../components";
import { describeError, isNotFound } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import { chaptersLabel, wordsLabel } from "../lib/words";
import { chapterOverlayId } from "./ChapterOverlay";
import { BookCloud } from "./BookCloud";
import { useDeskOverlays } from "./DeskOverlayStack";
import {
  BookList,
  DESK_BOOKLIST_TITLE,
  type BookListBook,
} from "./BookList";
import {
  applyBookSelection,
  applyCreatedBook,
  applyRenamedBook,
  applyStructure,
  putSessionActiveChapter,
  refreshAfterBookDelete,
  refreshAfterChapterDelete,
} from "./bookCache";

const LOAD_BOOKS_FAILED_MESSAGE = "Не удалось загрузить книги. Попробуйте ещё раз.";
const LOAD_CHAPTERS_FAILED_MESSAGE = "Не удалось загрузить главы. Попробуйте ещё раз.";
const CREATE_BOOK_FAILED_MESSAGE = "Не удалось создать книгу. Попробуйте ещё раз.";
const RENAME_BOOK_FAILED_MESSAGE = "Не удалось переименовать книгу. Попробуйте ещё раз.";
const DELETE_BOOK_FAILED_MESSAGE = "Не удалось удалить книгу. Попробуйте ещё раз.";
const CREATE_CHAPTER_FAILED_MESSAGE = "Не удалось добавить главу. Попробуйте ещё раз.";
const RENAME_CHAPTER_FAILED_MESSAGE = "Не удалось переименовать главу. Попробуйте ещё раз.";
const MOVE_CHAPTER_FAILED_MESSAGE = "Не удалось переставить главу. Попробуйте ещё раз.";
const DELETE_CHAPTER_FAILED_MESSAGE = "Не удалось удалить главу. Попробуйте ещё раз.";
const OPEN_CHAPTER_FAILED_MESSAGE = "Не удалось открыть главу. Попробуйте ещё раз.";
const NOT_FOUND_MESSAGE = "Не найдено.";

const EMPTY_BOOKS: readonly ApiBook[] = [];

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

export interface DeskBooksProps {
  /** Раскрыт ли список `#booklist` (управляет `DeskScreen`). */
  readonly booksOpen: boolean;
  /** Активная книга из `GET /api/session` — фолбэк названия до `GET /api/books`. */
  readonly sessionActiveBook: { readonly id: string; readonly title: string } | null;
  readonly onToggleBooks: () => void;
  readonly onOpenBooks: () => void;
  readonly onCloseBooks: () => void;
}

/**
 * Контейнер книг и глав «Стола» (specs/011-sofia-desk/spec.md FR-3, T-018).
 *
 * Запрашивает `GET /api/books` и структуры книг (`GET /api/books/:bookId/chapters`),
 * показывает облачко `BookCloud` и список `BookList`, а все действия — создание,
 * переименование, удаление, перемещение и открытие главы — выполняет через
 * существующие `BooksApi`/`ChaptersApi` с прежними русскими ошибками,
 * `Idempotency-Key` на создающих запросах, подтверждением удаления и
 * обновлением кэшей `books`/`structure`/`session`/`chapter`.
 */
export function DeskBooks({
  booksOpen,
  sessionActiveBook,
  onToggleBooks,
  onOpenBooks,
  onCloseBooks,
}: DeskBooksProps): ReactNode {
  const booksApi = useBooksApi();
  const chaptersApi = useChaptersApi();
  const queryClient = useQueryClient();
  const overlays = useDeskOverlays();
  const sheetInputRef = useRef<HTMLInputElement | null>(null);
  const actionTriggerRef = useRef<HTMLElement | null>(null);

  const [expandedBookIds, setExpandedBookIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [sheetValue, setSheetValue] = useState("");
  const [sheetError, setSheetError] = useState<string | undefined>(undefined);
  const [actionMenu, setActionMenu] = useState<ActionMenuTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const initializedExpanded = useRef(false);
  const sheetSubmitting = useRef(false);
  const deleting = useRef(false);
  const actionInFlight = useRef(false);
  const idempotencyKey = useRef<string | null>(null);

  const booksQuery = useQuery({
    queryKey: queryKeys.books,
    queryFn: ({ signal }) => booksApi.list({ signal }),
  });
  const books = booksQuery.data?.books ?? EMPTY_BOOKS;
  const orderedBooks = useMemo(
    () =>
      [...books].sort(
        (left, right) => Number(right.isActive) - Number(left.isActive),
      ),
    [books],
  );

  const structureQueries = useQueries({
    queries: orderedBooks.map((book) => ({
      queryKey: queryKeys.structure(book.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        chaptersApi.structure(book.id, { signal }),
      enabled: booksOpen || book.isActive || expandedBookIds.has(book.id),
    })),
  });
  const structureById = new Map(
    orderedBooks.flatMap((book, index) => {
      const query = structureQueries[index];
      return query ? [[book.id, query] as const] : [];
    }),
  );

  const activeBookFromState = books.find((book) => book.isActive) ?? null;
  const activeStructure = activeBookFromState
    ? structureById.get(activeBookFromState.id)?.data
    : undefined;

  // Раскрываем активную книгу после первой загрузки списка (как в макете) и
  // убираем из раскрытых удалённые книги.
  useEffect(() => {
    if (!booksQuery.isSuccess) {
      return;
    }
    const currentBooks = booksQuery.data.books;
    const ids = new Set(currentBooks.map((book) => book.id));
    if (!initializedExpanded.current && ids.size > 0) {
      initializedExpanded.current = true;
      const first = currentBooks.find((book) => book.isActive) ?? currentBooks[0];
      setExpandedBookIds(new Set(first ? [first.id] : []));
      return;
    }
    setExpandedBookIds((previous) => {
      const next = new Set([...previous].filter((id) => ids.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [booksQuery.isSuccess, booksQuery.data]);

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

  // Без книг список не раскрывается: облачко превращается в пустое.
  useEffect(() => {
    if (
      booksQuery.isSuccess &&
      booksQuery.data.books.length === 0 &&
      booksOpen
    ) {
      onCloseBooks();
    }
  }, [booksQuery.isSuccess, booksQuery.data, booksOpen, onCloseBooks]);

  // Структура активной книги могла прийти после активации: синхронизируем
  // активную главу в сессии, не перезаписывая инвалидацию мутаций.
  useEffect(() => {
    if (activeStructure) {
      putSessionActiveChapter(queryClient, activeStructure);
    }
  }, [queryClient, activeStructure]);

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
          applyCreatedBook(queryClient, result.response);
          setExpandedBookIds((previous) => {
            const next = new Set(previous);
            next.add(result.response.book.id);
            return next;
          });
          onOpenBooks();
          break;
        case "rename-book":
          applyRenamedBook(queryClient, result.response, result.bookId);
          break;
        case "add-chapter":
          applyStructure(queryClient, result.bookId, result.response.structure);
          setExpandedBookIds((previous) => {
            if (previous.has(result.bookId)) {
              return previous;
            }
            const next = new Set(previous);
            next.add(result.bookId);
            return next;
          });
          break;
        case "rename-chapter":
          applyStructure(queryClient, result.bookId, result.response.structure);
          break;
      }
    },
    onError: (error, variables) => {
      setSheetError(describeError(error, sheetFallbackError(variables.sheet)));
    },
    onSettled: () => {
      sheetSubmitting.current = false;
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
      applyStructure(queryClient, variables.bookId, response.structure);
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
      chapterTitle: string;
    }) => {
      if (!book.isActive) {
        const activated = await booksApi.activate(book.id);
        applyBookSelection(queryClient, activated);
      }
      const activatedChapter = await chaptersApi.activate(chapterId);
      return { bookId: book.id, chapterId, response: activatedChapter };
    },
    onSuccess: ({ bookId, chapterId, response }, variables) => {
      setActionError(undefined);
      applyStructure(queryClient, bookId, response.structure);
      // Глава могла быть закэширована старым текстом/активным состоянием:
      // при открытии оверлея глава перечитается с сервера.
      queryClient.removeQueries({ queryKey: queryKeys.chapter(chapterId) });
      setExpandedBookIds((previous) => {
        if (previous.has(bookId)) {
          return previous;
        }
        const next = new Set(previous);
        next.add(bookId);
        return next;
      });
      const chapterTitle =
        variables.chapterTitle ||
        response.structure.chapters.find((entry) => entry.id === chapterId)
          ?.title ||
        "";
      overlays.open(chapterOverlayId(chapterId), {
        title: chapterTitle,
        closeKind: "back",
      });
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
        refreshAfterBookDelete(queryClient, target.bookId);
      } else {
        refreshAfterChapterDelete(queryClient, target.bookId, target.chapterId);
      }
    },
    onError: (error, target) => {
      if (isNotFound(error)) {
        setDeleteTarget(null);
        setDeleteError(undefined);
        setActionError(NOT_FOUND_MESSAGE);
        if (target.kind === "book") {
          refreshAfterBookDelete(queryClient, target.bookId);
        } else {
          refreshAfterChapterDelete(queryClient, target.bookId, target.chapterId);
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
    const key = needsKey
      ? (idempotencyKey.current ?? newIdempotencyKey())
      : null;
    if (key !== null) {
      idempotencyKey.current = key;
    }
    sheetSubmitting.current = true;
    setSheetError(undefined);
    sheetMutation.mutate({ sheet, value: sheetValue, idempotencyKey: key });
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

  function handleToggleBook(bookId: string): void {
    if (busy) {
      return;
    }
    setExpandedBookIds((previous) => {
      const next = new Set(previous);
      if (next.has(bookId)) {
        next.delete(bookId);
      } else {
        next.add(bookId);
      }
      return next;
    });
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
    moveMutation.mutate({ bookId, chapterId, direction });
  }

  function handleOpenChapter(book: ApiBook, chapter: ApiChapterSummary): void {
    if (busy || actionInFlight.current || deleting.current) {
      return;
    }
    actionInFlight.current = true;
    setActionError(undefined);
    openChapterMutation.mutate({
      book,
      chapterId: chapter.id,
      chapterTitle: chapter.title,
    });
  }

  function startDelete(target: DeleteTarget): void {
    if (busy || deleting.current) {
      return;
    }
    setActionError(undefined);
    setDeleteError(undefined);
    setDeleteTarget(target);
  }

  function closeDeleteSheet(): void {
    if (deleting.current || deleteMutation.isPending) {
      return;
    }
    setDeleteTarget(null);
    setDeleteError(undefined);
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

  const cloudBook: ApiBook | null =
    activeBookFromState ??
    (books.length > 0
      ? (books.find((book) => book.id === sessionActiveBook?.id) ??
        books[0] ??
        null)
      : sessionActiveBook
        ? {
            id: sessionActiveBook.id,
            title: sessionActiveBook.title,
            isActive: true,
            createdAt: "",
          }
        : null);
  const hasBooks = booksQuery.isSuccess
    ? books.length > 0
    : booksQuery.isError
      ? true
      : cloudBook !== null;
  const cloudStructure = cloudBook
    ? structureById.get(cloudBook.id)?.data
    : undefined;
  const cloudMeta = cloudStructure
    ? `${chaptersLabel(cloudStructure.chapters.length)} · ${wordsLabel(cloudStructure.totalWords)}`
    : null;

  const bookEntries: BookListBook[] = orderedBooks.map((book) => {
    const query = structureById.get(book.id);
    const data = query?.data;
    const queryError = query?.isError === true ? query.error : null;
    const structureNotFound = queryError !== null && isNotFound(queryError);
    return {
      book,
      open: expandedBookIds.has(book.id),
      structure: data,
      structureLoading: data === undefined && queryError === null,
      structureError:
        queryError !== null && !structureNotFound
          ? describeError(queryError, LOAD_CHAPTERS_FAILED_MESSAGE)
          : undefined,
      structureNotFound,
      onRetryStructure: () => {
        void query?.refetch();
      },
    };
  });

  const booksError = booksQuery.isError
    ? describeError(booksQuery.error, LOAD_BOOKS_FAILED_MESSAGE)
    : undefined;

  return (
    <>
      <BookCloud
        hasBooks={hasBooks}
        activeBookTitle={cloudBook?.title ?? null}
        activeMeta={cloudMeta}
        open={booksOpen}
        onToggle={onToggleBooks}
        onCreateBook={() => {
          openSheet({ kind: "new-book" });
        }}
      />

      <div
        id="booklist"
        className="desk-booklist"
        hidden={!booksOpen}
        aria-label={DESK_BOOKLIST_TITLE}
      >
        <BookList
          books={bookEntries}
          booksLoading={booksQuery.isPending}
          booksError={booksError}
          onRetryBooks={() => {
            void booksQuery.refetch();
          }}
          onCollapse={onCloseBooks}
          disabled={busy}
          onToggleBook={handleToggleBook}
          onOpenBookActions={(book, trigger) => {
            openActionMenu(
              { kind: "book", bookId: book.id, title: book.title },
              trigger,
            );
          }}
          onOpenChapter={handleOpenChapter}
          onOpenChapterActions={(book, chapter, trigger) => {
            openActionMenu(
              {
                kind: "chapter",
                bookId: book.id,
                chapterId: chapter.id,
                title: chapter.title,
              },
              trigger,
            );
          }}
          onAddChapter={(book) => {
            openSheet({ kind: "add-chapter", book });
          }}
          onAddBook={() => {
            openSheet({ kind: "new-book" });
          }}
        />
      </div>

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
            className="desk-booklist__form"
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
            <div className="desk-booklist__form-actions">
              <Button type="submit" loading={sheetPending} disabled={busy}>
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
              onCancel={closeDeleteSheet}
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
    </>
  );
}
