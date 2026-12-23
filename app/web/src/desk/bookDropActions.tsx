/**
 * Drop-действия книги «Стола» (specs/013-sofia-desk-simplify/spec.md FR-2).
 *
 * Книга перетаскивается только в корзину (удаление с обязательным
 * подтверждением через существующий `DELETE /api/books/:bookId` и очисткой
 * кэшей) и в «В чат» (открытие существующей шторки экспорта книги). Прочие
 * зоны для книги игнорируются. Разметка — только React-узлы.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useBooksApi } from "../api/context";
import { describeError, isNotFound } from "../lib/errors";
import { refreshAfterBookDelete } from "./bookCache";
import { EXPORT_OVERLAY_TITLE } from "./ChapterOverlay";
import type { PushDeskToast } from "./attachFlow";
import { DropDeleteConfirm } from "./DropDeleteConfirm";
import type { DeskDropResult } from "./drag";
import { useDeskOverlays } from "./DeskOverlayStack";
import { exportBookOverlayId } from "./ExportSheet";

export const BOOK_DROP_DELETE_LABEL = "Удалить";
export const BOOK_DROP_CANCEL_LABEL = "Отмена";
export const BOOK_DROP_DELETED_TOAST = "Удалено";
export const BOOK_DROP_DELETE_FAILED_MESSAGE =
  "Не удалось удалить книгу. Попробуйте ещё раз.";
export const BOOK_DROP_NOT_FOUND_MESSAGE = "Не найдено.";
export const BOOK_DROP_FALLBACK_TITLE = "Книга";

/** Текст подтверждения удаления книги после drop в корзину: «Удалить «…»?». */
export function bookDeleteConfirmMessage(title: string): string {
  return `Удалить «${title}»?`;
}

export interface BookDropActionsOptions {
  readonly pushToast: PushDeskToast;
}

export interface BookDropActions {
  readonly handleDrop: (result: DeskDropResult) => void;
  /** Панель подтверждения удаления для слота `#confirm` (или `null`). */
  readonly deleteConfirm: ReactNode;
}

interface PendingBookDelete {
  readonly bookId: string;
  readonly title: string;
}

export function useBookDropActions({
  pushToast,
}: BookDropActionsOptions): BookDropActions {
  const booksApi = useBooksApi();
  const queryClient = useQueryClient();
  const overlays = useDeskOverlays();
  const pendingDeleteRef = useRef<PendingBookDelete | null>(null);
  const deletingRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const mountedRef = useRef(true);
  const [pendingDelete, setPendingDelete] =
    useState<PendingBookDelete | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleDrop = useCallback(
    (result: DeskDropResult): void => {
      const { item, drop } = result;
      if (item.kind !== "book") {
        return;
      }
      const bookId = item.id.trim();
      if (bookId === "") {
        return;
      }
      if (drop.zone === "send") {
        const overlayId = exportBookOverlayId(bookId);
        if (overlays.isOpen(overlayId)) {
          return;
        }
        overlays.open(overlayId, {
          title: EXPORT_OVERLAY_TITLE,
          closeKind: "close",
          ...(result.source !== undefined
            ? { returnFocus: result.source }
            : {}),
        });
        return;
      }
      if (drop.zone !== "trash") {
        return;
      }
      if (pendingDeleteRef.current !== null || deletingRef.current) {
        return;
      }
      const title = item.title?.trim() || BOOK_DROP_FALLBACK_TITLE;
      const source =
        result.source ??
        (typeof document !== "undefined" &&
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null);
      returnFocusRef.current = source;
      const next: PendingBookDelete = { bookId, title };
      pendingDeleteRef.current = next;
      setDeleteError(null);
      setPendingDelete(next);
    },
    [overlays],
  );

  const cancelDelete = useCallback((): void => {
    if (deletingRef.current) {
      return;
    }
    pendingDeleteRef.current = null;
    setPendingDelete(null);
    setDeleteError(null);
  }, []);

  const confirmDelete = useCallback((): void => {
    const current = pendingDeleteRef.current;
    if (current === null || deletingRef.current) {
      return;
    }
    deletingRef.current = true;
    setDeleting(true);
    setDeleteError(null);
    void (async () => {
      try {
        await booksApi.remove(current.bookId);
        refreshAfterBookDelete(queryClient, current.bookId);
        pendingDeleteRef.current = null;
        if (mountedRef.current) {
          setPendingDelete(null);
          setDeleteError(null);
          pushToast({ text: BOOK_DROP_DELETED_TOAST });
        }
      } catch (failure) {
        if (!mountedRef.current) {
          return;
        }
        if (isNotFound(failure)) {
          refreshAfterBookDelete(queryClient, current.bookId);
          pendingDeleteRef.current = null;
          setPendingDelete(null);
          setDeleteError(null);
          pushToast({
            tone: "error",
            text: BOOK_DROP_NOT_FOUND_MESSAGE,
          });
        } else {
          setDeleteError(
            describeError(failure, BOOK_DROP_DELETE_FAILED_MESSAGE),
          );
        }
      } finally {
        deletingRef.current = false;
        if (mountedRef.current) {
          setDeleting(false);
        }
      }
    })();
  }, [booksApi, pushToast, queryClient]);

  const deleteConfirm =
    pendingDelete === null ? null : (
      <DropDeleteConfirm
        message={bookDeleteConfirmMessage(pendingDelete.title)}
        confirmLabel={BOOK_DROP_DELETE_LABEL}
        cancelLabel={BOOK_DROP_CANCEL_LABEL}
        pending={deleting}
        error={deleteError}
        returnFocusRef={returnFocusRef}
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
      />
    );

  return { handleDrop, deleteConfirm };
}
