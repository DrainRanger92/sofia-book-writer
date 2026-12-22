/**
 * Шторка «Название и действия» «Стола» (specs/011-sofia-desk/plan.md §2.7,
 * design-system.md §6.9, §6.12, T-027).
 *
 * Открывается из долгого нажатия/контекстного меню книги, главы или листа.
 * Верх и «✕» даёт `BottomSheet`; внутри — поле названия, primary «Сохранить»
 * и ghost «Отправить в чат». Для главы дополнительно ряд «Выше»/«Ниже»/
 * «В книгу…» и доступная без перетаскивания кнопка «Вернуть в листы»
 * (альтернатива drag, WCAG 2.5.7); внизу — danger-ghost «Удалить». Для
 * книги/листа ряда перемещения нет.
 *
 * - «Сохранить» вызывает существующие `PATCH /api/books/:id`,
 *   `PATCH /api/chapters/:id` или `PATCH /api/dictation/texts/:id` с прежней
 *   серверной валидацией 1…200/русскими ошибками; при ошибке ввод остаётся.
 * - «Выше»/«Ниже» используют существующий `POST /api/chapters/:id/move`; на
 *   краю показывают тосты «Выше некуда»/«Ниже некуда», после успеха —
 *   «Глава поднята выше»/«Глава опущена ниже» и обновляют структуру.
 * - «В книгу…» открывает `MoveBookSheet` со списком других книг.
 * - «Вернуть в листы» вызывает `POST /api/chapters/:id/to-sheet` с
 *   `removeChapter: true` и обязательным `Idempotency-Key`, закрывает шторку,
 *   обновляет ленту и показывает тост с «Отменить» на 6,5 с; отмена вызывает
 *   `POST /api/operations/:operationId/undo`.
 * - «Удалить» открывает одну нижнюю панель подтверждения
 *   «Удалить «…»?»/«Отмена»/«Удалить» (без undo); ошибки/404/503 сохраняют
 *   ввод и дают повтор.
 * - «Отправить в чат» открывает шторку экспорта `ExportSheet` с выбранной
 *   целью (книга/глава/лист) поверх стека «Стола».
 *
 * Разметка — только React-узлы, без небезопасной вставки HTML.
 */
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ChapterStructureResponse,
  ChapterToSheetResponse,
} from "@contracts";
import {
  useAttachmentsApi,
  useBooksApi,
  useChaptersApi,
  useDictationTextsApi,
} from "../api/context";
import { queryKeys } from "../api/query";
import { BottomSheet } from "../components/BottomSheet";
import { ConfirmBar } from "../components/ConfirmBar";
import {
  TOAST_ACTION_DURATION_MS,
  type ToastMessage,
} from "../components/ToastHost";
import { describeError, isNotFound } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import {
  applyChapterToSheetSuccess,
  applyChapterToSheetUndo,
} from "./actionCache";
import {
  applyRenamedBook,
  applyStructure,
  refreshAfterBookDelete,
  refreshAfterChapterDelete,
} from "./bookCache";
import {
  EXPORT_OVERLAY_TITLE,
  exportChapterOverlayId,
} from "./ChapterOverlay";
import { useDeskOverlays } from "./DeskOverlayStack";
import { runOperationUndo } from "./attachFlow";
import { DESK_LOCAL_SAVED_TOAST, useDeskOffline } from "./offline";
import {
  exportBookOverlayId,
  exportSheetOverlayId,
} from "./ExportSheet";
import { MoveBookSheet } from "./MoveBookSheet";
import {
  applySheetUpdate,
  invalidateSheetQueries,
  removeSheetFromCaches,
} from "./sheetCache";
import { sheetTitle } from "./SheetsRibbon";
import { useDeskToast } from "./useDeskToast";
import { useReturnFocus } from "./useReturnFocus";

export const ACTION_SHEET_TITLE = "Название и действия";
export const ACTION_SHEET_PLACEHOLDER = "Название";
export const ACTION_SHEET_SAVE_LABEL = "Сохранить";
export const ACTION_SHEET_SHARE_LABEL = "Отправить в чат";
export const ACTION_SHEET_MOVE_UP_LABEL = "Выше";
export const ACTION_SHEET_MOVE_DOWN_LABEL = "Ниже";
export const ACTION_SHEET_MOVE_BOOK_LABEL = "В книгу…";
export const ACTION_SHEET_TO_SHEET_LABEL = "Вернуть в листы";
export const ACTION_SHEET_DELETE_LABEL = "Удалить";
export const ACTION_SHEET_CANCEL_LABEL = "Отмена";
export const ACTION_SHEET_SAVED_TOAST = "Сохранено";
export const ACTION_SHEET_DELETED_TOAST = "Удалено";
export const ACTION_SHEET_MOVE_UP_TOAST = "Глава поднята выше";
export const ACTION_SHEET_MOVE_DOWN_TOAST = "Глава опущена ниже";
export const ACTION_SHEET_MOVE_UP_EDGE_TOAST = "Выше некуда";
export const ACTION_SHEET_MOVE_DOWN_EDGE_TOAST = "Ниже некуда";
export const ACTION_SHEET_TO_SHEET_TOAST = "Глава вернулась в листы";
export const ACTION_SHEET_TO_SHEET_UNDO_DONE_TOAST =
  "Глава возвращена в книгу";
export const ACTION_SHEET_TO_SHEET_UNDO_LABEL = "Отменить";
export const ACTION_SHEET_TO_SHEET_UNDO_FAILED_MESSAGE =
  "Не удалось вернуть главу. Попробуйте ещё раз.";
export const ACTION_SHEET_TO_SHEET_FAILED_MESSAGE =
  "Не удалось вернуть главу листом. Попробуйте ещё раз.";
export const ACTION_SHEET_MOVE_FAILED_MESSAGE =
  "Не удалось переставить главу. Попробуйте ещё раз.";
export const ACTION_SHEET_RENAME_BOOK_FAILED_MESSAGE =
  "Не удалось переименовать книгу. Попробуйте ещё раз.";
export const ACTION_SHEET_RENAME_CHAPTER_FAILED_MESSAGE =
  "Не удалось переименовать главу. Попробуйте ещё раз.";
export const ACTION_SHEET_RENAME_SHEET_FAILED_MESSAGE =
  "Не удалось переименовать лист. Попробуйте ещё раз.";
export const ACTION_SHEET_DELETE_BOOK_FAILED_MESSAGE =
  "Не удалось удалить книгу. Попробуйте ещё раз.";
export const ACTION_SHEET_DELETE_CHAPTER_FAILED_MESSAGE =
  "Не удалось удалить главу. Попробуйте ещё раз.";
export const ACTION_SHEET_DELETE_SHEET_FAILED_MESSAGE =
  "Не удалось удалить лист. Попробуйте ещё раз.";
export const ACTION_SHEET_NOT_FOUND_MESSAGE = "Не найдено.";

export type DeskActionTarget =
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
    }
  | {
      readonly kind: "sheet";
      readonly textId: string;
      readonly title: string | null;
    };

/** Текст подтверждения удаления: «Удалить «…»?» (лист — «Удалить лист «…»?»). */
export function actionDeleteConfirmMessage(target: DeskActionTarget): string {
  if (target.kind === "sheet") {
    return `Удалить лист «${sheetTitle({ title: target.title })}»?`;
  }
  return `Удалить «${target.title}»?`;
}

function targetKey(target: DeskActionTarget | null): string {
  if (target === null) {
    return "";
  }
  switch (target.kind) {
    case "book":
      return `book:${target.bookId}`;
    case "chapter":
      return `chapter:${target.bookId}:${target.chapterId}`;
    case "sheet":
      return `sheet:${target.textId}`;
  }
}

function initialActionName(target: DeskActionTarget): string {
  // Лист без названия стартует с пустого поля (фолбэк «Новая запись» —
  // display-only), чтобы «Сохранить» без правки не превращало null в литерал.
  if (target.kind === "sheet") {
    return target.title ?? "";
  }
  return target.title;
}

function renameFallback(target: DeskActionTarget): string {
  switch (target.kind) {
    case "book":
      return ACTION_SHEET_RENAME_BOOK_FAILED_MESSAGE;
    case "chapter":
      return ACTION_SHEET_RENAME_CHAPTER_FAILED_MESSAGE;
    case "sheet":
      return ACTION_SHEET_RENAME_SHEET_FAILED_MESSAGE;
  }
}

function deleteFallback(target: DeskActionTarget): string {
  switch (target.kind) {
    case "book":
      return ACTION_SHEET_DELETE_BOOK_FAILED_MESSAGE;
    case "chapter":
      return ACTION_SHEET_DELETE_CHAPTER_FAILED_MESSAGE;
    case "sheet":
      return ACTION_SHEET_DELETE_SHEET_FAILED_MESSAGE;
  }
}

export interface ActionSheetProps {
  readonly open: boolean;
  readonly target: DeskActionTarget | null;
  readonly onClose: () => void;
  /** Триггер долгого нажатия/контекстного меню для возврата фокуса. */
  readonly returnFocusRef?: RefObject<HTMLElement | null> | undefined;
  /** Тост в общий слот «Стола»; без него шторка показывает свой `ToastHost`. */
  readonly onToast?: ((toast: Omit<ToastMessage, "id">) => void) | undefined;
}

export function ActionSheet({
  open,
  target,
  onClose,
  returnFocusRef,
  onToast,
}: ActionSheetProps): ReactNode {
  const booksApi = useBooksApi();
  const chaptersApi = useChaptersApi();
  const dictationTextsApi = useDictationTextsApi();
  const attachmentsApi = useAttachmentsApi();
  const queryClient = useQueryClient();
  const overlays = useDeskOverlays();
  const { pushToast, toastElement } = useDeskToast(onToast);

  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [moving, setMoving] = useState<"up" | "down" | null>(null);
  const offline = useDeskOffline();
  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  const [toSheetPending, setToSheetPending] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [moveBookOpen, setMoveBookOpen] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLDivElement | null>(null);
  const savingRef = useRef(false);
  const movingRef = useRef(false);
  const toSheetRef = useRef(false);
  const deletingRef = useRef(false);
  const undoingRef = useRef(false);
  const mountedRef = useRef(true);
  const toSheetKeyRef = useRef<string | null>(null);
  const targetRef = useRef<DeskActionTarget | null>(target);
  targetRef.current = target;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pushToastRef = useRef(pushToast);
  pushToastRef.current = pushToast;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const currentTargetKey = targetKey(target);
  // Новая сущность/открытие начинает чистую попытку: имя из сущности, ошибки
  // и состояние подтверждения сбрасываются.
  useEffect(() => {
    const current = targetRef.current;
    if (!open || current === null) {
      setConfirmingDelete(false);
      setMoveBookOpen(false);
      setError(null);
      setSaving(false);
      setMoving(null);
      setToSheetPending(false);
      setDeleting(false);
      savingRef.current = false;
      movingRef.current = false;
      toSheetRef.current = false;
      deletingRef.current = false;
      toSheetKeyRef.current = null;
      return;
    }
    setName(initialActionName(current));
    setError(null);
    setConfirmingDelete(false);
    setMoveBookOpen(false);
    setSaving(false);
    setMoving(null);
    setToSheetPending(false);
    setDeleting(false);
    savingRef.current = false;
    movingRef.current = false;
    toSheetRef.current = false;
    deletingRef.current = false;
    toSheetKeyRef.current = null;
  }, [open, currentTargetKey]);

  useReturnFocus(open, returnFocusRef);

  const chapterBookId =
    open && target?.kind === "chapter" ? target.bookId : "";
  const structureQuery = useQuery({
    queryKey: queryKeys.structure(chapterBookId),
    queryFn: ({ signal }) => chaptersApi.structure(chapterBookId, { signal }),
    enabled: chapterBookId !== "",
  });

  const busy =
    saving || moving !== null || toSheetPending || deleting || savingRef.current || movingRef.current || toSheetRef.current;

  // Подтверждение удаления — нижняя панель: фокус на «Отмена», Escape отменяет.
  useEffect(() => {
    if (!confirmingDelete) {
      return;
    }
    const node = confirmRef.current;
    const firstButton = node?.querySelector<HTMLElement>("button");
    firstButton?.focus();
    if (typeof document === "undefined") {
      return;
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      if (deletingRef.current) {
        return;
      }
      setConfirmingDelete(false);
      onCloseRef.current();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [confirmingDelete]);

  const handleNameChange = (value: string): void => {
    setName(value);
    setError(null);
  };

  const ensureStructure = async (): Promise<
    | { readonly chapters: readonly { readonly id: string }[] }
    | null
  > => {
    if (targetRef.current?.kind !== "chapter") {
      return null;
    }
    let data = structureQuery.data ?? queryClient.getQueryData(
      queryKeys.structure(targetRef.current.bookId),
    );
    if (data === undefined) {
      try {
        const result = await structureQuery.refetch();
        data = result.data;
      } catch {
        data = undefined;
      }
    }
    if (data === undefined) {
      return null;
    }
    return {
      chapters: [...data.chapters].sort(
        (left, right) => left.position - right.position,
      ),
    };
  };

  const performMove = (
    chapterId: string,
    bookId: string,
    chapters: readonly { readonly id: string }[],
    direction: "up" | "down",
  ): void => {
    const index = chapters.findIndex((chapter) => chapter.id === chapterId);
    if (index < 0) {
      setError(ACTION_SHEET_MOVE_FAILED_MESSAGE);
      return;
    }
    if (direction === "up" && index === 0) {
      pushToastRef.current({ text: ACTION_SHEET_MOVE_UP_EDGE_TOAST });
      return;
    }
    if (direction === "down" && index >= chapters.length - 1) {
      pushToastRef.current({ text: ACTION_SHEET_MOVE_DOWN_EDGE_TOAST });
      return;
    }
    if (movingRef.current) {
      return;
    }
    movingRef.current = true;
    setMoving(direction);
    setError(null);
    void (async () => {
      try {
        let response: ChapterStructureResponse;
        const controller = offlineRef.current;
        if (controller === null) {
          response = await chaptersApi.move(chapterId, direction);
        } else {
          const outcome = await controller.run<ChapterStructureResponse>({
            kind: "moveChapter",
            payload: { chapterId, direction },
            idempotencyKey: newIdempotencyKey(),
            run: () => chaptersApi.move(chapterId, direction),
          });
          if (outcome.status === "queued") {
            if (outcome.announced !== true) {
              pushToastRef.current({ text: DESK_LOCAL_SAVED_TOAST });
            }
            onCloseRef.current();
            return;
          }
          if (outcome.status === "failed") {
            throw outcome.error;
          }
          response = outcome.value;
        }
        applyStructure(queryClient, bookId, response.structure);
        pushToastRef.current({
          text:
            direction === "up"
              ? ACTION_SHEET_MOVE_UP_TOAST
              : ACTION_SHEET_MOVE_DOWN_TOAST,
        });
        onCloseRef.current();
      } catch (failure) {
        if (mountedRef.current) {
          setError(describeError(failure, ACTION_SHEET_MOVE_FAILED_MESSAGE));
        }
      } finally {
        movingRef.current = false;
        if (mountedRef.current) {
          setMoving(null);
        }
      }
    })();
  };

  const handleMove = (direction: "up" | "down"): void => {
    const current = targetRef.current;
    if (current?.kind !== "chapter" || movingRef.current || busy) {
      return;
    }
    const data = structureQuery.data ?? queryClient.getQueryData(
      queryKeys.structure(current.bookId),
    );
    if (data !== undefined) {
      const chapters = [...data.chapters].sort(
        (left, right) => left.position - right.position,
      );
      performMove(current.chapterId, current.bookId, chapters, direction);
      return;
    }
    movingRef.current = true;
    setMoving(direction);
    setError(null);
    void (async () => {
      let structure: {
        readonly chapters: readonly { readonly id: string }[];
      } | null = null;
      try {
        structure = await ensureStructure();
      } catch (failure) {
        movingRef.current = false;
        if (mountedRef.current) {
          setMoving(null);
          setError(describeError(failure, ACTION_SHEET_MOVE_FAILED_MESSAGE));
        }
        return;
      }
      // Сбрасываем guard только перед передачей в performMove: дальше
      // состоянием `movingRef`/`moving` владеет сам `performMove` до конца
      // сетевого запроса (иначе второй клик отправит параллельный move).
      movingRef.current = false;
      if (mountedRef.current) {
        setMoving(null);
      }
      if (structure === null) {
        if (mountedRef.current) {
          setError(ACTION_SHEET_MOVE_FAILED_MESSAGE);
        }
        return;
      }
      performMove(
        current.chapterId,
        current.bookId,
        structure.chapters,
        direction,
      );
    })();
  };

  const handleSave = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const current = targetRef.current;
    if (current === null || savingRef.current || busy) {
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    void (async () => {
      try {
        if (current.kind === "book") {
          const response = await booksApi.rename(current.bookId, name);
          applyRenamedBook(queryClient, response, current.bookId);
        } else if (current.kind === "chapter") {
          const response = await chaptersApi.rename(
            current.chapterId,
            name,
          );
          applyStructure(queryClient, current.bookId, response.structure);
        } else {
          const normalized = name.trim() === "" ? null : name;
          const response = await dictationTextsApi.rename(
            current.textId,
            normalized,
          );
          applySheetUpdate(queryClient, response.text);
          invalidateSheetQueries(queryClient);
        }
        pushToastRef.current({ text: ACTION_SHEET_SAVED_TOAST });
        onCloseRef.current();
      } catch (failure) {
        if (mountedRef.current) {
          setError(describeError(failure, renameFallback(current)));
        }
      } finally {
        savingRef.current = false;
        if (mountedRef.current) {
          setSaving(false);
        }
      }
    })();
  };

  const handleShare = (): void => {
    const current = targetRef.current;
    if (current === null || busy) {
      return;
    }
    const overlayId =
      current.kind === "book"
        ? exportBookOverlayId(current.bookId)
        : current.kind === "chapter"
          ? exportChapterOverlayId(current.bookId, current.chapterId)
          : exportSheetOverlayId(current.textId);
    const trigger = returnFocusRef?.current ?? null;
    overlays.open(overlayId, {
      title: EXPORT_OVERLAY_TITLE,
      closeKind: "close",
      ...(trigger !== null ? { returnFocus: trigger } : {}),
    });
    onCloseRef.current();
  };

  const openMoveBook = (): void => {
    const current = targetRef.current;
    if (current?.kind !== "chapter" || busy) {
      return;
    }
    setError(null);
    setMoveBookOpen(true);
  };

  const handleToSheet = (): void => {
    const current = targetRef.current;
    if (current?.kind !== "chapter" || toSheetRef.current || busy) {
      return;
    }
    toSheetRef.current = true;
    setToSheetPending(true);
    setError(null);
    let key = toSheetKeyRef.current;
    if (key === null) {
      key = newIdempotencyKey();
      toSheetKeyRef.current = key;
    }
    const requestKey = key;
    const chapterId = current.chapterId;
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
            if (outcome.announced !== true) {
              pushToastRef.current({ text: DESK_LOCAL_SAVED_TOAST });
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
        applyChapterToSheetSuccess(queryClient, response, chapterId);
        const toast = pushToastRef.current;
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
        toSheetRef.current = false;
        if (mountedRef.current) {
          setToSheetPending(false);
        }
      }
    })();
  };

  const beginDelete = (): void => {
    if (targetRef.current === null || busy || deletingRef.current) {
      return;
    }
    setError(null);
    setConfirmingDelete(true);
  };

  const cancelDelete = (): void => {
    if (deletingRef.current) {
      return;
    }
    setConfirmingDelete(false);
    onCloseRef.current();
  };

  const refreshAfterDelete = (current: DeskActionTarget): void => {
    if (current.kind === "book") {
      refreshAfterBookDelete(queryClient, current.bookId);
    } else if (current.kind === "chapter") {
      refreshAfterChapterDelete(queryClient, current.bookId, current.chapterId);
    } else {
      removeSheetFromCaches(queryClient, current.textId);
      invalidateSheetQueries(queryClient);
    }
  };

  const confirmDelete = (): void => {
    const current = targetRef.current;
    if (current === null || deletingRef.current) {
      return;
    }
    deletingRef.current = true;
    setDeleting(true);
    setError(null);
    void (async () => {
      try {
        if (current.kind === "book") {
          await booksApi.remove(current.bookId);
        } else if (current.kind === "chapter") {
          await chaptersApi.remove(current.chapterId);
        } else {
          await dictationTextsApi.remove(current.textId);
        }
        refreshAfterDelete(current);
        if (mountedRef.current) {
          setConfirmingDelete(false);
          pushToastRef.current({ text: ACTION_SHEET_DELETED_TOAST });
        }
        onCloseRef.current();
      } catch (failure) {
        if (!mountedRef.current) {
          return;
        }
        if (isNotFound(failure)) {
          refreshAfterDelete(current);
          setConfirmingDelete(false);
          pushToastRef.current({
            tone: "error",
            text: ACTION_SHEET_NOT_FOUND_MESSAGE,
          });
          onCloseRef.current();
        } else {
          pushToastRef.current({
            tone: "error",
            text: describeError(failure, deleteFallback(current)),
          });
        }
      } finally {
        deletingRef.current = false;
        if (mountedRef.current) {
          setDeleting(false);
        }
      }
    })();
  };

  if (!open || target === null) {
    return null;
  }

  if (moveBookOpen && target.kind === "chapter") {
    return (
      <>
        <MoveBookSheet
          open
          chapterId={target.chapterId}
          currentBookId={target.bookId}
          returnFocusRef={returnFocusRef}
          onToast={pushToast}
          onClose={() => {
            setMoveBookOpen(false);
            onCloseRef.current();
          }}
        />
        {toastElement}
      </>
    );
  }

  if (confirmingDelete) {
    const message = actionDeleteConfirmMessage(target);
    const confirmBar =
      typeof document === "undefined"
        ? null
        : createPortal(
            <div className="desk-action-sheet__confirm" ref={confirmRef}>
              <ConfirmBar
                message={message}
                confirmLabel={ACTION_SHEET_DELETE_LABEL}
                cancelLabel={ACTION_SHEET_CANCEL_LABEL}
                tone="danger"
                pending={deleting}
                onConfirm={confirmDelete}
                onCancel={cancelDelete}
              />
            </div>,
            document.body,
          );
    return (
      <>
        {confirmBar}
        {toastElement}
      </>
    );
  }

  const pending = saving || moving !== null || toSheetPending;

  return (
    <>
      <BottomSheet
        open
        title={ACTION_SHEET_TITLE}
        onClose={() => {
          if (!pending && !deletingRef.current) {
            onCloseRef.current();
          }
        }}
        initialFocusRef={inputRef}
      >
        <form
          className="desk-action-sheet"
          onSubmit={handleSave}
          noValidate
          aria-label={ACTION_SHEET_TITLE}
        >
          <input
            ref={inputRef}
            type="text"
            name="title"
            className="desk-field__control desk-action-sheet__input"
            aria-label={ACTION_SHEET_PLACEHOLDER}
            placeholder={ACTION_SHEET_PLACEHOLDER}
            value={name}
            disabled={pending}
            onChange={(event) => {
              handleNameChange(event.target.value);
            }}
          />
          {error !== null ? (
            <p className="field__error desk-action-sheet__error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="desk-action-sheet__row">
            <button
              type="submit"
              className="desk-button desk-action-sheet__save"
              disabled={pending}
              aria-busy={saving ? "true" : undefined}
            >
              {ACTION_SHEET_SAVE_LABEL}
            </button>
            <button
              type="button"
              className="desk-button desk-button--ghost desk-action-sheet__share"
              disabled={pending}
              onClick={handleShare}
            >
              {ACTION_SHEET_SHARE_LABEL}
            </button>
          </div>
          {target.kind === "chapter" ? (
            <>
              <div className="desk-action-sheet__row desk-action-sheet__move-row">
                <button
                  type="button"
                  className="desk-button desk-button--ghost desk-action-sheet__move-up"
                  disabled={pending}
                  aria-busy={moving === "up" ? "true" : undefined}
                  onClick={() => {
                    handleMove("up");
                  }}
                >
                  {ACTION_SHEET_MOVE_UP_LABEL}
                </button>
                <button
                  type="button"
                  className="desk-button desk-button--ghost desk-action-sheet__move-down"
                  disabled={pending}
                  aria-busy={moving === "down" ? "true" : undefined}
                  onClick={() => {
                    handleMove("down");
                  }}
                >
                  {ACTION_SHEET_MOVE_DOWN_LABEL}
                </button>
                <button
                  type="button"
                  className="desk-button desk-button--ghost desk-action-sheet__move-book"
                  disabled={pending}
                  onClick={openMoveBook}
                >
                  {ACTION_SHEET_MOVE_BOOK_LABEL}
                </button>
              </div>
              <button
                type="button"
                className="desk-button desk-button--ghost desk-action-sheet__to-sheet"
                disabled={pending}
                aria-busy={toSheetPending ? "true" : undefined}
                onClick={handleToSheet}
              >
                {ACTION_SHEET_TO_SHEET_LABEL}
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="desk-button desk-button--ghost desk-button--danger-ghost desk-action-sheet__delete"
            disabled={pending}
            onClick={beginDelete}
          >
            {ACTION_SHEET_DELETE_LABEL}
          </button>
        </form>
      </BottomSheet>
      {toastElement}
    </>
  );
}
