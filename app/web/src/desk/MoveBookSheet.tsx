/**
 * Нижняя шторка «Перенести главу в книгу» «Стола»
 * (specs/011-sofia-desk/plan.md §2.7, design-system.md §6.9, T-027;
 * specs/012-sofia-desk-fixes/plan.md §2.4 — стили `.desk-overlay__*`
 * на токенах «Рукописи» через `DeskSheet`).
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
 *
 * Внизу шторки всегда — отдельная ghost-кнопка «Вернуть в листы» (доступная
 * без перетаскивания альтернатива drag, design-system.md §6.9): она видна и
 * при пустом списке, загрузке и ошибке списка, блокируется на время отправки/
 * переноса. Нажатие вызывает `POST /api/chapters/:chapterId/to-sheet` с
 * `removeChapter: true` и `Idempotency-Key` (ключ переиспользуется при повторе
 * после ошибки/`409`), проходит через офлайн-очередь `chapterToSheet`, при
 * успехе закрывает шторку, обновляет ленту/структуру/кэши и показывает тост
 * «Глава вернулась в листы» с «Отменить» (6,5 с) → `POST
 * /api/operations/:operationId/undo`. Ошибки/`409`/сеть не теряют текст главы
 * и введённые данные: показывается русская ошибка с повтором.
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
import type {
  ChapterToSheetResponse,
  MoveChapterToBookResponse,
} from "@contracts";
import {
  useAttachmentsApi,
  useBooksApi,
  useChaptersApi,
} from "../api/context";
import { queryKeys } from "../api/query";
import { ErrorState, Loading } from "../components/States";
import { TOAST_ACTION_DURATION_MS } from "../components/ToastHost";
import { describeError } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import { runOperationUndo, type PushDeskToast } from "./attachFlow";
import {
  applyChapterMovedToBook,
  applyChapterToSheetSuccess,
  applyChapterToSheetUndo,
} from "./actionCache";
import { deskBookMetaLabel } from "./BookList";
import { DeskSheet } from "./DeskSheet";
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
export const ACTION_SHEET_TO_SHEET_LABEL = "Вернуть в листы";
export const ACTION_SHEET_TO_SHEET_TOAST = "Глава вернулась в листы";
export const ACTION_SHEET_TO_SHEET_UNDO_DONE_TOAST =
  "Глава возвращена в книгу";
export const ACTION_SHEET_TO_SHEET_UNDO_LABEL = "Отменить";
export const ACTION_SHEET_TO_SHEET_UNDO_FAILED_MESSAGE =
  "Не удалось вернуть главу. Попробуйте ещё раз.";
export const ACTION_SHEET_TO_SHEET_FAILED_MESSAGE =
  "Не удалось вернуть главу листом. Попробуйте ещё раз.";

type RetryAction =
  | { readonly kind: "move"; readonly targetBookId: string }
  | { readonly kind: "to-sheet" };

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
  const attachmentsApi = useAttachmentsApi();
  const queryClient = useQueryClient();
  const offline = useDeskOffline();
  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  const [submitting, setSubmitting] = useState(false);
  const [toSheetPending, setToSheetPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inflightRef = useRef(false);
  const retryActionRef = useRef<RetryAction | null>(null);
  const keysRef = useRef(new Map<string, string>());
  const toSheetKeyRef = useRef<string | null>(null);
  const undoingRef = useRef(false);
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
    setToSheetPending(false);
    setError(null);
    inflightRef.current = false;
    retryActionRef.current = null;
    keysRef.current.clear();
    toSheetKeyRef.current = null;
    undoingRef.current = false;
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
      retryActionRef.current = { kind: "move", targetBookId };
      let key = keysRef.current.get(targetBookId);
      if (key === undefined) {
        key = newIdempotencyKey();
        keysRef.current.set(targetBookId, key);
      }
      if (mountedRef.current) {
        setSubmitting(true);
        setToSheetPending(false);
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
              retryActionRef.current = null;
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
          retryActionRef.current = null;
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

  const submitToSheet = useCallback((): void => {
    if (inflightRef.current) {
      return;
    }
    inflightRef.current = true;
    retryActionRef.current = { kind: "to-sheet" };
    let key = toSheetKeyRef.current;
    if (key === null) {
      key = newIdempotencyKey();
      toSheetKeyRef.current = key;
    }
    const requestKey = key;
    if (mountedRef.current) {
      setSubmitting(true);
      setToSheetPending(true);
      setError(null);
    }
    void (async () => {
      try {
        let response: ChapterToSheetResponse;
        const controller = offlineRef.current;
        if (controller === null) {
          response = await chaptersApi.toSheet(chapterId, true, requestKey);
        } else {
          const outcome = await controller.run<ChapterToSheetResponse>({
            kind: "chapterToSheet",
            payload: { chapterId, removeChapter: true },
            idempotencyKey: requestKey,
            run: () => chaptersApi.toSheet(chapterId, true, requestKey),
          });
          if (outcome.status === "queued") {
            toSheetKeyRef.current = null;
            retryActionRef.current = null;
            if (mountedRef.current && outcome.announced !== true) {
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
        toSheetKeyRef.current = null;
        retryActionRef.current = null;
        applyChapterToSheetSuccess(queryClient, response, chapterId);
        const toast = pushToast;
        toast({
          text: ACTION_SHEET_TO_SHEET_TOAST,
          actionLabel: ACTION_SHEET_TO_SHEET_UNDO_LABEL,
          durationMs: TOAST_ACTION_DURATION_MS,
          onAction: () => {
            if (undoingRef.current) {
              return;
            }
            undoingRef.current = true;
            void (async () => {
              try {
                const outcome = await runOperationUndo(
                  offlineRef.current,
                  attachmentsApi,
                  response.operationId,
                  newIdempotencyKey(),
                );
                if (outcome.status === "queued") {
                  if (outcome.announced !== true) {
                    toast({ text: DESK_LOCAL_SAVED_TOAST });
                  }
                  return;
                }
                applyChapterToSheetUndo(
                  queryClient,
                  outcome.response,
                  response.text.id,
                );
                toast({ text: ACTION_SHEET_TO_SHEET_UNDO_DONE_TOAST });
              } catch (failure) {
                toast({
                  tone: "error",
                  text: describeError(
                    failure,
                    ACTION_SHEET_TO_SHEET_UNDO_FAILED_MESSAGE,
                  ),
                });
              } finally {
                undoingRef.current = false;
              }
            })();
          },
        });
        onCloseRef.current();
      } catch (failure) {
        if (mountedRef.current) {
          setError(
            describeError(failure, ACTION_SHEET_TO_SHEET_FAILED_MESSAGE),
          );
        }
      } finally {
        inflightRef.current = false;
        if (mountedRef.current) {
          setSubmitting(false);
          setToSheetPending(false);
        }
      }
    })();
  }, [attachmentsApi, chapterId, chaptersApi, pushToast, queryClient]);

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
      <DeskSheet open={open} title={MOVE_BOOK_SHEET_TITLE} onClose={onClose}>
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
                  const action = retryActionRef.current;
                  if (action === null) {
                    return;
                  }
                  if (action.kind === "move") {
                    submit(action.targetBookId);
                  } else {
                    submitToSheet();
                  }
                }}
              >
                {MOVE_BOOK_RETRY_LABEL}
              </button>
            </div>
          ) : null}
          {content}
          <button
            type="button"
            className="desk-button desk-button--ghost desk-move-book__to-sheet"
            disabled={submitting}
            aria-busy={toSheetPending ? "true" : undefined}
            onClick={submitToSheet}
          >
            {ACTION_SHEET_TO_SHEET_LABEL}
          </button>
        </div>
      </DeskSheet>
      {toastElement}
    </>
  );
}
