/**
 * Нижняя шторка «Куда прикрепить лист?» (specs/011-sofia-desk/spec.md FR-7,
 * design-system.md §6.5, T-023).
 *
 * Для каждой книги — заголовок и строки глав («Название» + `<N слов>`), затем
 * «＋ Новая глава в «<книга>»». Без книг — «Сначала создайте книгу.».
 * Загрузка/ошибка/повтор — существующие `Loading`/`ErrorState` на токенах.
 * Шапку «Куда прикрепить лист?» с «✕», фокус-ловушку, Escape/фон и возврат
 * фокуса даёт `DeskOverlayStack`.
 *
 * Тап по главе/новой главе вызывает `POST /api/attachments` с выбранным
 * вариантом текста (`formatted`/`raw` по текущему отображению) и
 * `Idempotency-Key`. Во время запроса пункты блокируются; при ошибке
 * (`409`/`404`/сеть) шторка остаётся открытой, выбор сохраняется, показывается
 * русская ошибка с «Повторить», повтор идёт с тем же ключом и не дублирует
 * абзацы. При успехе вызывается `onAttached` (кэши/тост с «Отменить» в
 * `DeskScreen`) и шторка закрывается. Создание новой главы/книги отправляет
 * контракт без явных названий — сервер подставляет названия листа/«Глава N»/
 * «Моя первая книга». Разметка — только React-узлы, без небезопасной вставки
 * HTML.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import type {
  ApiBook,
  AttachSheetResponse,
  AttachmentTarget,
} from "@contracts";
import {
  useAttachmentsApi,
  useBooksApi,
  useChaptersApi,
} from "../api/context";
import { queryKeys } from "../api/query";
import { ErrorState, Loading } from "../components/States";
import { describeError } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import { wordsLabel } from "../lib/words";
import { useDeskOverlays } from "./DeskOverlayStack";
import { useDeskOffline } from "./offline";
import type { SheetTextVariant } from "./sheetFormat";

export const ATTACH_PICKER_TITLE = "Куда прикрепить лист?";
export const ATTACH_PICKER_EMPTY = "Сначала создайте книгу.";
export const ATTACH_PICKER_LOADING = "Загрузка книг и глав…";
export const ATTACH_PICKER_LOAD_ERROR =
  "Не удалось загрузить книги и главы. Попробуйте ещё раз.";
export const ATTACH_PICKER_ATTACH_FAILED_MESSAGE =
  "Не удалось прикрепить лист. Попробуйте ещё раз.";
export const ATTACH_PICKER_RETRY_LABEL = "Повторить";
export const ATTACH_TOAST_UNDO_LABEL = "Отменить";
export const ATTACH_UNDO_DONE_TOAST = "Лист возвращён в «Листы»";
export const ATTACH_UNDO_FAILED_MESSAGE =
  "Не удалось отменить прикрепление. Попробуйте ещё раз.";

/** Подпись строки новой главы в книге. */
export function attachNewChapterLabel(bookTitle: string): string {
  return `＋ Новая глава в «${bookTitle}»`;
}

/** Тост успешного прикрепления к существующей главе. */
export function attachAddedToastText(chapterTitle: string): string {
  return `Текст добавлен в «${chapterTitle}»`;
}

/** Тост создания новой главы/книги с листом. */
export function attachNewChapterToastText(bookTitle: string): string {
  return `Новая глава в «${bookTitle}»`;
}

/** Текст тоста по результату прикрепления и выбранной цели. */
export function attachToastText(
  result: AttachSheetResponse,
  target: AttachmentTarget,
): string {
  if (target.kind === "chapter") {
    return attachAddedToastText(result.chapter.title);
  }
  return attachNewChapterToastText(result.book?.title ?? "");
}

/** Стабильный ключ попытки для цели: повтор той же цели переиспользует ключ. */
export function attachTargetKey(target: AttachmentTarget): string {
  switch (target.kind) {
    case "chapter":
      return `chapter:${target.chapterId}`;
    case "newChapter":
      return `newChapter:${target.bookId}`;
    case "newBook":
      return "newBook";
  }
}

export interface AttachPickerProps {
  readonly textId: string;
  /** Вариант текста, который сейчас показан в оверлее листа. */
  readonly variant: SheetTextVariant;
  /** Ограничить выбор одной книгой (например, бросок на `cloud`). */
  readonly onlyBookId?: string | undefined;
  /** Показать только первую книгу списка (бросок на `cloud`). */
  readonly onlyFirstBook?: boolean | undefined;
  /** id слоя в `DeskOverlayStack` для блокировки закрытия во время запроса. */
  readonly overlayId?: string | undefined;
  /** Успешное прикрепление: обновление кэшей и тост с «Отменить». */
  readonly onAttached?:
    | ((result: AttachSheetResponse, target: AttachmentTarget) => void)
    | undefined;
  /** Прикрепление отложено офлайн-очередью: локальное сохранение. */
  readonly onQueued?: ((target: AttachmentTarget) => void) | undefined;
}

interface AttachErrorState {
  readonly message: string;
  readonly target: AttachmentTarget;
}

const EMPTY_BOOKS: readonly ApiBook[] = [];

export function AttachPicker({
  textId,
  variant,
  onlyBookId,
  onlyFirstBook = false,
  overlayId,
  onAttached,
  onQueued,
}: AttachPickerProps): ReactNode {
  const attachmentsApi = useAttachmentsApi();
  const booksApi = useBooksApi();
  const chaptersApi = useChaptersApi();
  const overlays = useDeskOverlays();
  const offline = useDeskOffline();
  const { closeAll, setBeforeClose } = overlays;

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<AttachErrorState | null>(null);
  const inflightRef = useRef(false);
  const keysRef = useRef(new Map<string, string>());
  const mountedRef = useRef(true);
  const onAttachedRef = useRef(onAttached);
  const onQueuedRef = useRef(onQueued);
  const offlineRef = useRef(offline);

  useEffect(() => {
    onAttachedRef.current = onAttached;
  }, [onAttached]);

  useEffect(() => {
    onQueuedRef.current = onQueued;
  }, [onQueued]);

  useEffect(() => {
    offlineRef.current = offline;
  }, [offline]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Во время запроса слой не закрывается (Escape/фон/«✕»), чтобы ошибка и
  // выбранная цель не терялись; после ответа guard снимается.
  useEffect(() => {
    if (overlayId === undefined) {
      return;
    }
    if (!submitting) {
      setBeforeClose(overlayId, null);
      return;
    }
    setBeforeClose(overlayId, () => false);
    return () => {
      setBeforeClose(overlayId, null);
    };
  }, [overlayId, setBeforeClose, submitting]);

  const booksQuery = useQuery({
    queryKey: queryKeys.books,
    queryFn: ({ signal }) => booksApi.list({ signal }),
  });
  const allBooks = booksQuery.data?.books ?? EMPTY_BOOKS;
  const books = useMemo(() => {
    if (onlyBookId !== undefined) {
      return allBooks.filter((book) => book.id === onlyBookId);
    }
    return onlyFirstBook ? allBooks.slice(0, 1) : allBooks;
  }, [allBooks, onlyBookId, onlyFirstBook]);
  const structureQueries = useQueries({
    queries: books.map((book) => ({
      queryKey: queryKeys.structure(book.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        chaptersApi.structure(book.id, { signal }),
    })),
  });

  const loadError = booksQuery.isError
    ? booksQuery.error
    : (structureQueries.find((query) => query.isError)?.error ?? null);
  const loading =
    booksQuery.isPending ||
    structureQueries.some((query) => query.isPending);

  const retryLoad = (): void => {
    void booksQuery.refetch();
    for (const query of structureQueries) {
      if (query.isError) {
        void query.refetch();
      }
    }
  };

  const submit = useCallback(
    (target: AttachmentTarget): void => {
      if (inflightRef.current) {
        return;
      }
      inflightRef.current = true;
      const keyFor = attachTargetKey(target);
      let key = keysRef.current.get(keyFor);
      if (key === undefined) {
        key = newIdempotencyKey();
        keysRef.current.set(keyFor, key);
      }
      if (mountedRef.current) {
        setSubmitting(true);
        setError(null);
      }
      void (async () => {
        try {
          const controller = offlineRef.current;
          if (controller === null) {
            const response = await attachmentsApi.attach(
              { textId, variant, target },
              key,
            );
            keysRef.current.delete(keyFor);
            const attached = onAttachedRef.current;
            if (mountedRef.current) {
              setSubmitting(false);
              attached?.(response, target);
              closeAll();
            } else {
              attached?.(response, target);
            }
            return;
          }
          const outcome = await controller.run<AttachSheetResponse>({
            kind: "attach",
            payload: { textId, variant, target },
            idempotencyKey: key,
            run: () => attachmentsApi.attach({ textId, variant, target }, key),
          });
          if (outcome.status === "done") {
            keysRef.current.delete(keyFor);
            const attached = onAttachedRef.current;
            if (mountedRef.current) {
              setSubmitting(false);
              attached?.(outcome.value, target);
              closeAll();
            } else {
              attached?.(outcome.value, target);
            }
            return;
          }
          if (outcome.status === "queued") {
            keysRef.current.delete(keyFor);
            if (mountedRef.current) {
              setSubmitting(false);
              if (outcome.announced !== true) {
                onQueuedRef.current?.(target);
              }
              closeAll();
            } else if (outcome.announced !== true) {
              onQueuedRef.current?.(target);
            }
            return;
          }
          throw outcome.error;
        } catch (failure) {
          if (mountedRef.current) {
            setSubmitting(false);
            setError({
              message: describeError(
                failure,
                ATTACH_PICKER_ATTACH_FAILED_MESSAGE,
              ),
              target,
            });
          }
        } finally {
          inflightRef.current = false;
        }
      })();
    },
    [attachmentsApi, closeAll, textId, variant],
  );

  let content: ReactNode;
  if (loadError !== null) {
    content = (
      <ErrorState
        message={describeError(loadError, ATTACH_PICKER_LOAD_ERROR)}
        onRetry={retryLoad}
      />
    );
  } else if (loading) {
    content = <Loading label={ATTACH_PICKER_LOADING} />;
  } else if (books.length === 0) {
    content = <p className="attach-picker__empty">{ATTACH_PICKER_EMPTY}</p>;
  } else {
    content = (
      <div className="attach-picker__books">
        {books.map((book, index) => {
          const structure = structureQueries[index]?.data;
          const chapters = structure
            ? [...structure.chapters].sort(
                (left, right) => left.position - right.position,
              )
            : [];
          return (
            <section
              key={book.id}
              className="attach-picker__book"
              data-book-id={book.id}
              aria-label={book.title}
            >
              <h3 className="attach-picker__book-title">{book.title}</h3>
              <ul className="attach-picker__chapters">
                {chapters.map((chapter) => (
                  <li key={chapter.id} className="attach-picker__item">
                    <button
                      type="button"
                      className="attach-picker__row"
                      data-attach-chapter={chapter.id}
                      disabled={submitting}
                      onClick={() => {
                        submit({ kind: "chapter", chapterId: chapter.id });
                      }}
                    >
                      <span className="attach-picker__row-title">
                        {chapter.title}
                      </span>
                      <span className="attach-picker__row-meta">
                        {wordsLabel(chapter.wordCount)}
                      </span>
                    </button>
                  </li>
                ))}
                <li className="attach-picker__item">
                  <button
                    type="button"
                    className="attach-picker__row attach-picker__row--add"
                    disabled={submitting}
                    onClick={() => {
                      submit({ kind: "newChapter", bookId: book.id });
                    }}
                  >
                    <span className="attach-picker__row-title">
                      {attachNewChapterLabel(book.title)}
                    </span>
                  </button>
                </li>
              </ul>
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className="attach-picker"
      aria-busy={submitting ? "true" : undefined}
    >
      {error !== null ? (
        <div className="attach-picker__error" role="alert">
          <p className="attach-picker__error-text">{error.message}</p>
          <button
            type="button"
            className="attach-picker__retry"
            disabled={submitting}
            onClick={() => {
              submit(error.target);
            }}
          >
            {ATTACH_PICKER_RETRY_LABEL}
          </button>
        </div>
      ) : null}
      {content}
    </div>
  );
}
