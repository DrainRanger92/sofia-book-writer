import {
  useEffect,
  useId,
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
} from "@contracts";
import { useBooksApi, useChaptersApi } from "../api/context";
import { queryKeys } from "../api/query";
import { Button, Toast } from "../components";
import { describeError, isNotFound } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import { chaptersLabel, wordsLabel } from "../lib/words";
import { chapterOverlayId } from "./ChapterOverlay";
import { DeskSheet } from "./DeskSheet";
import type { BookFocusRequest } from "./DeskScreen";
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
  applyRenamedChapter,
  applyStructure,
  putSessionActiveChapter,
} from "./bookCache";

const LOAD_BOOKS_FAILED_MESSAGE = "Не удалось загрузить книги. Попробуйте ещё раз.";
const LOAD_CHAPTERS_FAILED_MESSAGE = "Не удалось загрузить главы. Попробуйте ещё раз.";
const CREATE_BOOK_FAILED_MESSAGE = "Не удалось создать книгу. Попробуйте ещё раз.";
const CREATE_CHAPTER_FAILED_MESSAGE = "Не удалось добавить главу. Попробуйте ещё раз.";
const OPEN_CHAPTER_FAILED_MESSAGE = "Не удалось открыть главу. Попробуйте ещё раз.";

const EMPTY_BOOKS: readonly ApiBook[] = [];

type SheetState =
  | { readonly kind: "new-book" }
  | { readonly kind: "add-chapter"; readonly book: ApiBook };

interface SheetSubmit {
  readonly sheet: SheetState;
  readonly value: string;
  readonly idempotencyKey: string;
}

type SheetResult =
  | { readonly kind: "new-book"; readonly response: BookResponse }
  | {
      readonly kind: "add-chapter";
      readonly bookId: string;
      readonly response: ChapterCreatedResponse;
    };

function sheetTitle(sheet: SheetState): string {
  return sheet.kind === "new-book" ? "Новая книга" : "Добавить главу";
}

function sheetFieldLabel(sheet: SheetState): string {
  return sheet.kind === "new-book" ? "Название книги" : "Название главы";
}

function sheetPlaceholder(sheet: SheetState): string {
  return sheet.kind === "new-book"
    ? "Например, «Моя первая книга»"
    : "Например, «Глава 1. Начало»";
}

function sheetSubmitLabel(sheet: SheetState): string {
  return sheet.kind === "new-book" ? "Создать" : "Добавить главу";
}

function sheetFallbackError(sheet: SheetState): string {
  return sheet.kind === "new-book"
    ? CREATE_BOOK_FAILED_MESSAGE
    : CREATE_CHAPTER_FAILED_MESSAGE;
}

export interface DeskBooksProps {
  /** Раскрыт ли список `#booklist` (управляет `DeskScreen`). */
  readonly booksOpen: boolean;
  /** Запрос раскрыть книгу из поиска (T-028). */
  readonly focusBookRequest?: BookFocusRequest | null | undefined;
  /** Однократно открыть форму «Новая книга» (стартовый параметр `newbook`). */
  readonly initialNewBook?: boolean | undefined;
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
 * показывает облачко `BookCloud` и список `BookList`, а действия создания
 * книги/главы и открытия главы выполняет через существующие `BooksApi`/
 * `ChaptersApi` с прежними русскими ошибками, `Idempotency-Key` на создающих
 * запросах и обновлением кэшей `books`/`structure`/`session`/`chapter`.
 * Действия книги, главы и листа выполняются перетаскиванием (drop-действия
 * `DeskScreen`), без шторок действий.
 */
export function DeskBooks({
  booksOpen,
  focusBookRequest = null,
  initialNewBook = false,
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
  const sheetFieldId = useId();
  const sheetErrorId = `${sheetFieldId}-error`;

  const [expandedBookIds, setExpandedBookIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [sheetValue, setSheetValue] = useState("");
  const [sheetError, setSheetError] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const initializedExpanded = useRef(false);
  const sheetSubmitting = useRef(false);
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

  // Тап по книге в поиске (T-028): раскрываем именно эту книгу, остальные
  // сворачиваем; до прихода списка книг выбор запоминается для инициализации.
  useEffect(() => {
    if (focusBookRequest === null) {
      return;
    }
    setExpandedBookIds((previous) => {
      if (
        previous.size === 1 &&
        previous.has(focusBookRequest.bookId)
      ) {
        return previous;
      }
      return new Set([focusBookRequest.bookId]);
    });
  }, [focusBookRequest]);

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
      const focusedId = focusBookRequest?.bookId;
      const focused =
        focusedId !== undefined && ids.has(focusedId)
          ? currentBooks.find((book) => book.id === focusedId)
          : undefined;
      const first =
        focused ??
        currentBooks.find((book) => book.isActive) ??
        currentBooks[0];
      setExpandedBookIds(new Set(first ? [first.id] : []));
      return;
    }
    setExpandedBookIds((previous) => {
      const next = new Set([...previous].filter((id) => ids.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [booksQuery.isSuccess, booksQuery.data, focusBookRequest]);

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
            response: await booksApi.create(value, key),
          };
        case "add-chapter":
          return {
            kind: "add-chapter",
            bookId: current.book.id,
            response: await chaptersApi.create(
              current.book.id,
              value,
              key,
            ),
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
      }
    },
    onError: (error, variables) => {
      setSheetError(describeError(error, sheetFallbackError(variables.sheet)));
    },
    onSettled: () => {
      sheetSubmitting.current = false;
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

  const sheetPending = sheetMutation.isPending;
  const busy = sheetPending || openChapterMutation.isPending;

  function openSheet(next: SheetState): void {
    if (busy) {
      return;
    }
    sheetSubmitting.current = false;
    idempotencyKey.current = null;
    setSheet(next);
    setSheetValue("");
    setSheetError(undefined);
  }

  // Стартовый параметр `newbook` открывает ту же форму, что кнопка создания
  // книги, один раз при монтировании: закрытие формы и ре-рендеры её не
  // открывают повторно, а новый запуск TMA с параметром снова применяет действие.
  const initialSheetAppliedRef = useRef(false);
  useEffect(() => {
    if (initialSheetAppliedRef.current) {
      return;
    }
    initialSheetAppliedRef.current = true;
    if (initialNewBook) {
      openSheet({ kind: "new-book" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- только первый рендер
  }, [initialNewBook]);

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
    const key = idempotencyKey.current ?? newIdempotencyKey();
    idempotencyKey.current = key;
    sheetSubmitting.current = true;
    setSheetError(undefined);
    sheetMutation.mutate({ sheet, value: sheetValue, idempotencyKey: key });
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

  function handleOpenChapter(book: ApiBook, chapter: ApiChapterSummary): void {
    if (busy || actionInFlight.current) {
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

  async function handleRenameBook(bookId: string, title: string): Promise<void> {
    const response = await booksApi.rename(bookId, title);
    applyRenamedBook(queryClient, response, bookId);
  }

  async function handleRenameChapter(
    bookId: string,
    chapterId: string,
    title: string,
  ): Promise<void> {
    const response = await chaptersApi.rename(chapterId, title);
    applyRenamedChapter(queryClient, bookId, chapterId, response.structure);
  }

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
        dragBookId={cloudBook?.id ?? null}
        dragBookTitle={cloudBook?.title ?? null}
        open={booksOpen}
        onToggle={onToggleBooks}
        onCreateBook={() => {
          openSheet({ kind: "new-book" });
        }}
        onRenameBook={
          cloudBook
            ? (title) => handleRenameBook(cloudBook.id, title)
            : undefined
        }
      />

      <div
        id="booklist"
        className="desk-booklist"
        data-desk-scroll="booklist"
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
          onOpenChapter={handleOpenChapter}
          onAddChapter={(book) => {
            openSheet({ kind: "add-chapter", book });
          }}
          onAddBook={() => {
            openSheet({ kind: "new-book" });
          }}
          onRenameChapter={handleRenameChapter}
        />
      </div>

      <DeskSheet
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
            <div className="field">
              <label className="desk-field__label" htmlFor={sheetFieldId}>
                {sheetFieldLabel(sheet)}
              </label>
              <input
                id={sheetFieldId}
                ref={sheetInputRef}
                type="text"
                name="title"
                className="desk-field__control desk-booklist__input"
                value={sheetValue}
                onChange={(event) => {
                  handleSheetValueChange(event.target.value);
                }}
                placeholder={sheetPlaceholder(sheet)}
                disabled={sheetPending}
                aria-invalid={sheetError ? true : undefined}
                aria-describedby={sheetError ? sheetErrorId : undefined}
              />
              {sheetError ? (
                <p
                  className="field__error desk-booklist__error"
                  id={sheetErrorId}
                  role="alert"
                >
                  {sheetError}
                </p>
              ) : null}
            </div>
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
      </DeskSheet>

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
