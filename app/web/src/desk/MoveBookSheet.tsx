/**
 * Нижняя шторка «Перенести главу в книгу» «Стола»
 * (specs/011-sofia-desk/plan.md §2.7, design-system.md §6.9, T-027).
 *
 * Показывает список других книг автора (текущая книга главы исключена):
 * «<название>» и мета `<N глав> · <M слов>` или «пока без глав». Если других
 * книг нет — «Других книг нет — создайте книгу на столе.». Загрузка/ошибка
 * списка используют существующие `Loading`/`ErrorState` на токенах.
 *
 * Выбор книги вызывает `POST /api/chapters/:chapterId/move-to-book` с
 * обязательным `Idempotency-Key`: сервер переносит главу в конец целевой
 * книги, перенумеровывает обе книги и согласует активные настройки. Успех
 * обновляет книги/структуру/сессию (`applyChapterMovedToBook`), закрывает
 * шторку и показывает тост «Глава перенесена в «<книга>»». Ошибки/конфликт/
 * сеть не теряют список и выбранную книгу: показывается русская ошибка с
 * «Повторить», повтор идёт с тем же ключом для той же цели. Разметка — только
 * React-узлы, без небезопасной вставки HTML.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MoveChapterToBookResponse } from "@contracts";
import { useBooksApi, useChaptersApi } from "../api/context";
import { queryKeys } from "../api/query";
import { BottomSheet } from "../components/BottomSheet";
import { ErrorState, Loading } from "../components/States";
import { describeError } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import type { PushDeskToast } from "./attachFlow";
import { applyChapterMovedToBook } from "./actionCache";
import { deskBookMetaLabel } from "./BookList";
import { DESK_LOCAL_SAVED_TOAST, useDeskOffline } from "./offline";
import { useDeskToast } from "./useDeskToast";
import { useReturnFocus } from "./useReturnFocus";

export const MOVE_BOOK_SHEET_TITLE = "Перенести главу в книгу";
export const MOVE_BOOK_EMPTY = "Других книг нет — создайте книгу на столе.";
export const MOVE_BOOK_LOADING = "Загрузка книг…";
export const MOVE_BOOK_LOAD_ERROR =
  "Не удалось загрузить книги. Попробуйте ещё раз.";
export const MOVE_BOOK_MOVE_FAILED_MESSAGE =
  "Не удалось перенести главу. Попробуйте ещё раз.";
export const MOVE_BOOK_RETRY_LABEL = "Повторить";

/** Тост успешного переноса: «Глава перенесена в «<книга>»». */
export function moveBookToastText(bookTitle: string): string {
  return `Глава перенесена в «${bookTitle}»`;
}

export interface MoveBookSheetProps {
  readonly open: boolean;
  readonly chapterId: string;
  /** Книга, в которой глава находится сейчас: исключается из списка. */
  readonly currentBookId: string;
  readonly onClose: () => void;
  readonly returnFocusRef?: RefObject<HTMLElement | null> | undefined;
  readonly onMoved?:
    | ((response: MoveChapterToBookResponse) => void)
    | undefined;
  readonly onToast?: PushDeskToast | undefined;
}

export function MoveBookSheet({
  open,
  chapterId,
  currentBookId,
  onClose,
  returnFocusRef,
  onMoved,
  onToast,
}: MoveBookSheetProps): ReactNode {
  const booksApi = useBooksApi();
  const chaptersApi = useChaptersApi();
  const queryClient = useQueryClient();
  const offline = useDeskOffline();
  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inflightRef = useRef(false);
  const retryTargetRef = useRef<string | null>(null);
  const keysRef = useRef(new Map<string, string>());
  const mountedRef = useRef(true);
  const { pushToast, toastElement } = useDeskToast(onToast);
  const onCloseRef = useRef(onClose);
  const onMovedRef = useRef(onMoved);

  useEffect(() => {
    onCloseRef.current = onClose;
    onMovedRef.current = onMoved;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      inflightRef.current = false;
    };
  }, []);

  // Новая глава/книга — новая попытка: старые ошибки и ключи не относятся к
  // другому переносу.
  useEffect(() => {
    setSubmitting(false);
    setError(null);
    inflightRef.current = false;
    retryTargetRef.current = null;
    keysRef.current.clear();
  }, [chapterId, currentBookId, open]);

  useReturnFocus(open, returnFocusRef);

  const booksQuery = useQuery({
    queryKey: queryKeys.books,
    queryFn: ({ signal }) => booksApi.list({ signal }),
    enabled: open,
  });
  const otherBooks =
    booksQuery.data?.books.filter((book) => book.id !== currentBookId) ?? [];
  const structureQueries = useQueries({
    queries: otherBooks.map((book) => ({
      queryKey: queryKeys.structure(book.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        chaptersApi.structure(book.id, { signal }),
      enabled: open,
    })),
  });

  const loadError =
    booksQuery.isError === true
      ? booksQuery.error
      : (structureQueries.find((query) => query.isError)?.error ?? null);
  const loading =
    booksQuery.isPending === true ||
    structureQueries.some((query) => query.isPending === true);

  const retryLoad = (): void => {
    void booksQuery.refetch();
    for (const query of structureQueries) {
      if (query.isError) {
        void query.refetch();
      }
    }
  };

  const submit = useCallback(
    (targetBookId: string): void => {
      if (inflightRef.current) {
        return;
      }
      inflightRef.current = true;
      retryTargetRef.current = targetBookId;
      let key = keysRef.current.get(targetBookId);
      if (key === undefined) {
        key = newIdempotencyKey();
        keysRef.current.set(targetBookId, key);
      }
      if (mountedRef.current) {
        setSubmitting(true);
        setError(null);
      }
      void (async () => {
        try {
          let response: MoveChapterToBookResponse;
          const controller = offlineRef.current;
          if (controller === null) {
            response = await chaptersApi.moveToBook(
              chapterId,
              targetBookId,
              key,
            );
          } else {
            const outcome = await controller.run<MoveChapterToBookResponse>({
              kind: "moveChapter",
              payload: { chapterId, targetBookId },
              idempotencyKey: key,
              run: () =>
                chaptersApi.moveToBook(chapterId, targetBookId, key),
            });
            if (outcome.status === "queued") {
              keysRef.current.delete(targetBookId);
              retryTargetRef.current = null;
              if (
                mountedRef.current &&
                outcome.announced !== true
              ) {
                pushToast({ text: DESK_LOCAL_SAVED_TOAST });
              }
              onCloseRef.current();
              return;
            }
            if (outcome.status === "failed") {
              throw outcome.error;
            }
            response = outcome.value;
          }
          keysRef.current.delete(targetBookId);
          retryTargetRef.current = null;
          applyChapterMovedToBook(queryClient, response);
          pushToast({
            text: moveBookToastText(response.targetBook.book.title),
          });
          onMovedRef.current?.(response);
          onCloseRef.current();
        } catch (failure) {
          if (mountedRef.current) {
            setError(
              describeError(failure, MOVE_BOOK_MOVE_FAILED_MESSAGE),
            );
          }
        } finally {
          inflightRef.current = false;
          if (mountedRef.current) {
            setSubmitting(false);
          }
        }
      })();
    },
    [chapterId, chaptersApi, pushToast, queryClient],
  );

  let content: ReactNode;
  if (loadError !== null) {
    content = (
      <ErrorState
        message={describeError(loadError, MOVE_BOOK_LOAD_ERROR)}
        onRetry={retryLoad}
      />
    );
  } else if (loading) {
    content = <Loading label={MOVE_BOOK_LOADING} />;
  } else if (otherBooks.length === 0) {
    content = <p className="desk-move-book__empty">{MOVE_BOOK_EMPTY}</p>;
  } else {
    content = (
      <ul className="desk-move-book__list">
        {otherBooks.map((book, index) => {
          const structure = structureQueries[index]?.data;
          const chapters = structure?.chapters ?? [];
          const meta = deskBookMetaLabel(chapters.length, structure?.totalWords ?? 0);
          return (
            <li key={book.id} className="desk-move-book__item">
              <button
                type="button"
                className="desk-move-book__row"
                data-target-book={book.id}
                disabled={submitting}
                onClick={() => {
                  submit(book.id);
                }}
              >
                <span className="desk-move-book__title">{book.title}</span>
                <small className="desk-move-book__meta">{meta}</small>
              </button>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <>
      <BottomSheet open={open} title={MOVE_BOOK_SHEET_TITLE} onClose={onClose}>
        <div
          className="desk-move-book"
          aria-busy={submitting ? "true" : undefined}
        >
          {error !== null ? (
            <div className="desk-move-book__error" role="alert">
              <p className="desk-move-book__error-text">{error}</p>
              <button
                type="button"
                className="desk-move-book__retry"
                disabled={submitting}
                onClick={() => {
                  const target = retryTargetRef.current;
                  if (target !== null) {
                    submit(target);
                  }
                }}
              >
                {MOVE_BOOK_RETRY_LABEL}
              </button>
            </div>
          ) : null}
          {content}
        </div>
      </BottomSheet>
      {toastElement}
    </>
  );
}
