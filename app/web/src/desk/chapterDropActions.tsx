/**
 * Drop-действия главы «Стола» (specs/011-sofia-desk/spec.md FR-7, plan.md
 * §2.7, T-031).
 *
 * - перестановка внутри книги (`ins-before`/`ins-after`) доступна только
 *   ручке порядка (`item.handle === true`, T-003) и идёт существующим
 *   `POST /api/chapters/:chapterId/move` (несколько шагов по одному, пока
 *   порядок не станет целевым); тело главы порядок не меняет и `insert` не
 *   получает; ручка не бросается в корзину/чат/книгу/листы и на чужую книгу;
 *   при исходной позиции запросов нет, при ошибке кэши не меняются, а
 *   частичный сбой откатывается обратно;
 * - drop на другую книгу (карточку книги или её главу) вызывает
 *   `POST /api/chapters/:chapterId/move-to-book` с `Idempotency-Key`,
 *   переносит главу в конец и показывает тост «Глава перенесена в «<книга>»»;
 * - drop на ленту «Листы» (`drafts`) вызывает
 *   `POST /api/chapters/:chapterId/to-sheet` (`removeChapter: true`), кладёт
 *   лист в ленту и показывает тост «Глава вернулась в листы» с «Отменить»
 *   (6,5 с), откат идёт через `POST /api/operations/:id/undo`;
 * - drop в корзину открывает подтверждение «Удалить «…»?» с «Отмена»/
 *   «Удалить»; удаление без отката — только после подтверждения;
 * - drop в «В чат» (`send`) открывает существующую шторку экспорта главы.
 *
 * Повторный drop во время запроса блокируется синхронным guard-ом, ключ
 * идемпотентности переноса/возврата живёт на попытку и переиспользуется при
 * повторе после ошибки/`409`/сети, чтобы не создать дублей. Ошибки показывают
 * русский текст и не теряют текст главы/листа; разметка — только React-узлы.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  ChapterStructure,
  ChapterStructureResponse,
  ChapterToSheetResponse,
  MoveChapterToBookResponse,
} from "@contracts";
import { useAttachmentsApi, useChaptersApi } from "../api/context";
import { queryKeys } from "../api/query";
import {
  TOAST_ACTION_DURATION_MS,
  type ToastMessage,
} from "../components/ToastHost";
import { describeError, isNotFound } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import {
  applyChapterDeleted,
  applyChapterMovedToBook,
  applyChapterReordered,
  applyChapterToSheetSuccess,
  applyChapterToSheetUndo,
} from "./actionCache";
import {
  EXPORT_OVERLAY_TITLE,
  exportChapterOverlayId,
} from "./ChapterOverlay";
import type {
  DeskDropResult,
  DeskInsertSide,
} from "./drag";
import { isDeskInsertSide } from "./drag";
import { useDeskOverlays } from "./DeskOverlayStack";
import { DESK_LOCAL_SAVED_TOAST, useDeskOffline } from "./offline";
import { runOperationUndo, type PushDeskToast } from "./attachFlow";
import { DropDeleteConfirm } from "./DropDeleteConfirm";

export const CHAPTER_DROP_RETRY_LABEL = "Повторить";
export const CHAPTER_DROP_DELETE_LABEL = "Удалить";
export const CHAPTER_DROP_CANCEL_LABEL = "Отмена";
export const CHAPTER_DROP_DELETED_TOAST = "Удалено";
export const CHAPTER_DROP_DELETE_FAILED_MESSAGE =
  "Не удалось удалить главу. Попробуйте ещё раз.";
export const CHAPTER_DROP_FALLBACK_TITLE = "Глава";
export const CHAPTER_DROP_NOT_FOUND_MESSAGE = "Не найдено.";
export const CHAPTER_DROP_MOVE_FAILED_MESSAGE =
  "Не удалось переставить главу. Попробуйте ещё раз.";
export const CHAPTER_DROP_MOVE_UP_TOAST = "Глава поднята выше";
export const CHAPTER_DROP_MOVE_DOWN_TOAST = "Глава опущена ниже";
export const CHAPTER_DROP_MOVE_BOOK_FAILED_MESSAGE =
  "Не удалось перенести главу. Попробуйте ещё раз.";
export const CHAPTER_DROP_TO_SHEET_FAILED_MESSAGE =
  "Не удалось вернуть главу листом. Попробуйте ещё раз.";
export const CHAPTER_DROP_TO_SHEET_TOAST = "Глава вернулась в листы";
export const CHAPTER_DROP_TO_SHEET_UNDO_DONE_TOAST =
  "Глава возвращена в книгу";
export const CHAPTER_DROP_TO_SHEET_UNDO_FAILED_MESSAGE =
  "Не удалось вернуть главу. Попробуйте ещё раз.";
export const CHAPTER_DROP_TO_SHEET_UNDO_LABEL = "Отменить";

/** Тост успешного переноса: «Глава перенесена в «<книга>»». */
export function moveBookToastText(bookTitle: string): string {
  return `Глава перенесена в «${bookTitle}»`;
}

/** Текст подтверждения удаления главы после drop в корзину: «Удалить «…»?». */
export function chapterDeleteConfirmMessage(title: string): string {
  return `Удалить «${title}»?`;
}

export interface ChapterReorderPlan {
  readonly desiredOrder: readonly string[];
  readonly direction: "up" | "down";
  readonly steps: number;
}

/**
 * Чистый план перестановки: куда встанет глава при drop до/после целевой.
 * `null` — исходная позиция (порядок не меняется) или неизвестные id.
 */
export function planChapterReorder(
  chapterIds: readonly string[],
  sourceId: string,
  targetId: string,
  insert: DeskInsertSide,
): ChapterReorderPlan | null {
  if (sourceId === targetId) {
    return null;
  }
  const sourceIndex = chapterIds.indexOf(sourceId);
  if (sourceIndex < 0 || chapterIds.indexOf(targetId) < 0) {
    return null;
  }
  const withoutSource = chapterIds.filter((id) => id !== sourceId);
  const targetIndex = withoutSource.indexOf(targetId);
  if (targetIndex < 0) {
    return null;
  }
  const insertAt = targetIndex + (insert === "after" ? 1 : 0);
  const desired = [...withoutSource];
  desired.splice(insertAt, 0, sourceId);
  if (desired.every((id, index) => id === chapterIds[index])) {
    return null;
  }
  const finalIndex = desired.indexOf(sourceId);
  const steps = Math.abs(finalIndex - sourceIndex);
  if (steps === 0) {
    return null;
  }
  return {
    desiredOrder: desired,
    direction: finalIndex < sourceIndex ? "up" : "down",
    steps,
  };
}

function bookIdFromElement(element: HTMLElement | null | undefined): string | null {
  const value = element?.closest<HTMLElement>("[data-book-id]")?.dataset.bookId;
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

function findChapterInStructures(
  queryClient: QueryClient,
  chapterId: string,
): { readonly bookId: string; readonly title: string } | null {
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: ["structure"] })) {
    const structure = query.state.data as ChapterStructure | undefined;
    if (structure === undefined || structure === null) {
      continue;
    }
    const chapter = structure.chapters.find((entry) => entry.id === chapterId);
    if (chapter !== undefined) {
      return { bookId: structure.book.id, title: chapter.title };
    }
  }
  return null;
}

function resolveChapterBookId(
  queryClient: QueryClient,
  chapterId: string,
  element: HTMLElement | null | undefined,
): string | null {
  return bookIdFromElement(element) ?? findChapterInStructures(queryClient, chapterId)?.bookId ?? null;
}

function resolveChapterTitle(
  queryClient: QueryClient,
  chapterId: string,
  fallback: string | null | undefined,
): string {
  const fromItem = fallback?.trim() ?? "";
  if (fromItem !== "") {
    return fromItem;
  }
  const fromCache = findChapterInStructures(queryClient, chapterId)?.title.trim() ?? "";
  return fromCache === "" ? CHAPTER_DROP_FALLBACK_TITLE : fromCache;
}

interface PendingChapterDelete {
  readonly chapterId: string;
  readonly bookId: string | null;
  readonly title: string;
}

export interface ChapterDropActionsOptions {
  readonly pushToast: PushDeskToast;
}

export interface ChapterDropActions {
  readonly handleDrop: (result: DeskDropResult) => void;
  /** Панель подтверждения удаления для слота `#confirm` (или `null`). */
  readonly deleteConfirm: ReactNode;
}

export function useChapterDropActions({
  pushToast,
}: ChapterDropActionsOptions): ChapterDropActions {
  const chaptersApi = useChaptersApi();
  const attachmentsApi = useAttachmentsApi();
  const queryClient = useQueryClient();
  const overlays = useDeskOverlays();
  const offline = useDeskOffline();
  const offlineRef = useRef(offline);
  offlineRef.current = offline;

  const mountedRef = useRef(true);
  const reorderInFlightRef = useRef(new Set<string>());
  const moveBookInFlightRef = useRef(new Set<string>());
  const moveBookKeysRef = useRef(new Map<string, string>());
  const toSheetInFlightRef = useRef(new Set<string>());
  const toSheetKeysRef = useRef(new Map<string, string>());
  const undoingRef = useRef(new Set<string>());
  const pendingDeleteRef = useRef<PendingChapterDelete | null>(null);
  const deletingRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const moveBookAttemptRef = useRef<(chapterId: string, targetBookId: string) => void>(
    () => undefined,
  );
  const toSheetAttemptRef = useRef<(chapterId: string) => void>(() => undefined);

  const [pendingDelete, setPendingDelete] =
    useState<PendingChapterDelete | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const notify = useCallback(
    (toast: Omit<ToastMessage, "id">): void => {
      if (mountedRef.current) {
        pushToast(toast);
      }
    },
    [pushToast],
  );

  const reorderChapter = useCallback(
    (
      chapterId: string,
      bookId: string,
      targetId: string,
      insert: DeskInsertSide,
    ): void => {
      if (reorderInFlightRef.current.has(chapterId)) {
        return;
      }
      reorderInFlightRef.current.add(chapterId);
      void (async () => {
        let completed = 0;
        let direction: "up" | "down" | null = null;
        let affectedIds: readonly string[] = [];
        const controller = offlineRef.current;
        const queuedIds: string[] = [];
        try {
          let structure = queryClient.getQueryData<ChapterStructure>(
            queryKeys.structure(bookId),
          );
          if (structure === undefined) {
            try {
              structure = await chaptersApi.structure(bookId);
            } catch (failure) {
              notify(
                {
                  tone: "error",
                  text: describeError(failure, CHAPTER_DROP_MOVE_FAILED_MESSAGE),
                },
              );
              return;
            }
          }
          const ordered = [...structure.chapters]
            .sort((left, right) => left.position - right.position)
            .map((chapter) => chapter.id);
          const plan = planChapterReorder(ordered, chapterId, targetId, insert);
          if (plan === null) {
            return;
          }
          direction = plan.direction;
          affectedIds = plan.desiredOrder;
          let lastStructure: ChapterStructure | null = null;
          let queued = false;
          let announced = false;
          for (let step = 0; step < plan.steps; step += 1) {
            if (controller === null) {
              const response = await chaptersApi.move(chapterId, plan.direction);
              lastStructure = response.structure;
              completed += 1;
              continue;
            }
            const outcome = await controller.run<ChapterStructureResponse>({
              kind: "moveChapter",
              payload: { chapterId, direction: plan.direction },
              idempotencyKey: newIdempotencyKey(),
              run: () => chaptersApi.move(chapterId, plan.direction),
            });
            if (outcome.status === "failed") {
              throw outcome.error;
            }
            if (outcome.status === "done") {
              lastStructure = outcome.value.structure;
              // Откат считает только реально применённые на сервере шаги:
              // поставленный в очередь шаг сервер ещё не выполнял.
              completed += 1;
            } else {
              queued = true;
              queuedIds.push(outcome.record.id);
              if (outcome.announced === true) {
                announced = true;
              }
            }
          }
          if (lastStructure !== null) {
            applyChapterReordered(queryClient, lastStructure);
          }
          if (queued) {
            if (!announced) {
              notify({ text: DESK_LOCAL_SAVED_TOAST });
            }
          } else if (lastStructure !== null) {
            notify({
              text:
                plan.direction === "up"
                  ? CHAPTER_DROP_MOVE_UP_TOAST
                  : CHAPTER_DROP_MOVE_DOWN_TOAST,
            });
          }
        } catch (failure) {
          // Частичный сбой: убираем шаги, вставшие в очередь (сервер их не
          // применял), и откатываем только реально применённые шаги, чтобы
          // данные книги остались прежними (best effort).
          if (controller !== null && queuedIds.length > 0) {
            try {
              const queue = await controller.getQueue();
              for (const id of queuedIds) {
                await queue.remove(id);
              }
              void controller.refreshConflicts();
            } catch {
              // Очередь недоступна: запись останется до следующей попытки.
            }
          }
          let rollbackFailed = false;
          if (completed > 0 && direction !== null) {
            const opposite = direction === "up" ? "down" : "up";
            for (let step = 0; step < completed; step += 1) {
              try {
                await chaptersApi.move(chapterId, opposite);
              } catch {
                rollbackFailed = true;
                break;
              }
            }
          }
          if (rollbackFailed) {
            // Сервер мог остаться в промежуточном порядке: кэш структуры и
            // затронутых глав не совпадает с ним, перечитываем с сервера.
            void queryClient.invalidateQueries({
              queryKey: queryKeys.structure(bookId),
            });
            void queryClient.invalidateQueries({
              queryKey: queryKeys.session,
            });
            for (const id of affectedIds) {
              void queryClient.invalidateQueries({
                queryKey: queryKeys.chapter(id),
              });
            }
          }
          notify({
            tone: "error",
            text: describeError(failure, CHAPTER_DROP_MOVE_FAILED_MESSAGE),
          });
        } finally {
          reorderInFlightRef.current.delete(chapterId);
        }
      })();
    },
    [chaptersApi, notify, queryClient],
  );

  const attemptMoveToBook = useCallback(
    (chapterId: string, targetBookId: string): void => {
      const inFlightKey = `${chapterId}:${targetBookId}`;
      if (moveBookInFlightRef.current.has(inFlightKey)) {
        return;
      }
      moveBookInFlightRef.current.add(inFlightKey);
      let key = moveBookKeysRef.current.get(inFlightKey);
      if (key === undefined) {
        key = newIdempotencyKey();
        moveBookKeysRef.current.set(inFlightKey, key);
      }
      const requestKey = key;
      void (async () => {
        try {
          let response: MoveChapterToBookResponse;
          const controller = offlineRef.current;
          if (controller === null) {
            response = await chaptersApi.moveToBook(
              chapterId,
              targetBookId,
              requestKey,
            );
          } else {
            const outcome = await controller.run<MoveChapterToBookResponse>({
              kind: "moveChapter",
              payload: { chapterId, targetBookId },
              idempotencyKey: requestKey,
              run: () =>
                chaptersApi.moveToBook(chapterId, targetBookId, requestKey),
            });
            if (outcome.status === "queued") {
              moveBookKeysRef.current.delete(inFlightKey);
              if (outcome.announced !== true) {
                notify({ text: DESK_LOCAL_SAVED_TOAST });
              }
              return;
            }
            if (outcome.status === "failed") {
              throw outcome.error;
            }
            response = outcome.value;
          }
          moveBookKeysRef.current.delete(inFlightKey);
          applyChapterMovedToBook(queryClient, response);
          notify({
            text: moveBookToastText(response.targetBook.book.title),
          });
        } catch (failure) {
          notify({
            tone: "error",
            text: describeError(failure, CHAPTER_DROP_MOVE_BOOK_FAILED_MESSAGE),
            actionLabel: CHAPTER_DROP_RETRY_LABEL,
            onAction: () => {
              moveBookAttemptRef.current(chapterId, targetBookId);
            },
          });
        } finally {
          moveBookInFlightRef.current.delete(inFlightKey);
        }
      })();
    },
    [chaptersApi, notify, queryClient],
  );
  moveBookAttemptRef.current = attemptMoveToBook;

  const attemptToSheet = useCallback(
    (chapterId: string): void => {
      if (toSheetInFlightRef.current.has(chapterId)) {
        return;
      }
      toSheetInFlightRef.current.add(chapterId);
      let key = toSheetKeysRef.current.get(chapterId);
      if (key === undefined) {
        key = newIdempotencyKey();
        toSheetKeysRef.current.set(chapterId, key);
      }
      const requestKey = key;
      void (async () => {
        try {
          let response: ChapterToSheetResponse;
          const controller = offlineRef.current;
          if (controller === null) {
            response = await chaptersApi.toSheet(
              chapterId,
              true,
              requestKey,
            );
          } else {
            const outcome = await controller.run<ChapterToSheetResponse>({
              kind: "chapterToSheet",
              payload: { chapterId, removeChapter: true },
              idempotencyKey: requestKey,
              run: () => chaptersApi.toSheet(chapterId, true, requestKey),
            });
            if (outcome.status === "queued") {
              toSheetKeysRef.current.delete(chapterId);
              if (outcome.announced !== true) {
                notify({ text: DESK_LOCAL_SAVED_TOAST });
              }
              return;
            }
            if (outcome.status === "failed") {
              throw outcome.error;
            }
            response = outcome.value;
          }
          toSheetKeysRef.current.delete(chapterId);
          applyChapterToSheetSuccess(queryClient, response, chapterId);
          notify({
            text: CHAPTER_DROP_TO_SHEET_TOAST,
            actionLabel: CHAPTER_DROP_TO_SHEET_UNDO_LABEL,
            durationMs: TOAST_ACTION_DURATION_MS,
            onAction: () => {
              const operationId = response.operationId;
              if (undoingRef.current.has(operationId)) {
                return;
              }
              undoingRef.current.add(operationId);
              void (async () => {
                try {
                  const outcome = await runOperationUndo(
                    offlineRef.current,
                    attachmentsApi,
                    operationId,
                    newIdempotencyKey(),
                  );
                  if (outcome.status === "queued") {
                    if (outcome.announced !== true) {
                      notify({ text: DESK_LOCAL_SAVED_TOAST });
                    }
                    return;
                  }
                  applyChapterToSheetUndo(
                    queryClient,
                    outcome.response,
                    response.text.id,
                  );
                  notify({ text: CHAPTER_DROP_TO_SHEET_UNDO_DONE_TOAST });
                } catch (failure) {
                  notify({
                    tone: "error",
                    text: describeError(
                      failure,
                      CHAPTER_DROP_TO_SHEET_UNDO_FAILED_MESSAGE,
                    ),
                  });
                } finally {
                  undoingRef.current.delete(operationId);
                }
              })();
            },
          });
        } catch (failure) {
          notify({
            tone: "error",
            text: describeError(
              failure,
              CHAPTER_DROP_TO_SHEET_FAILED_MESSAGE,
            ),
            actionLabel: CHAPTER_DROP_RETRY_LABEL,
            onAction: () => {
              toSheetAttemptRef.current(chapterId);
            },
          });
        } finally {
          toSheetInFlightRef.current.delete(chapterId);
        }
      })();
    },
    [attachmentsApi, chaptersApi, notify, queryClient],
  );
  toSheetAttemptRef.current = attemptToSheet;

  const openDeleteConfirm = useCallback(
    (chapterId: string, bookId: string | null, title: string, source: HTMLElement | undefined): void => {
      if (pendingDeleteRef.current !== null || deletingRef.current) {
        return;
      }
      const active =
        source ??
        (typeof document !== "undefined" &&
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null);
      returnFocusRef.current = active;
      const next: PendingChapterDelete = { chapterId, bookId, title };
      pendingDeleteRef.current = next;
      setDeleteError(null);
      setPendingDelete(next);
    },
    [],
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
        await chaptersApi.remove(current.chapterId);
        applyChapterDeleted(queryClient, current.bookId, current.chapterId);
        pendingDeleteRef.current = null;
        if (mountedRef.current) {
          setPendingDelete(null);
          setDeleteError(null);
          pushToast({ text: CHAPTER_DROP_DELETED_TOAST });
        }
      } catch (failure) {
        if (!mountedRef.current) {
          return;
        }
        if (isNotFound(failure)) {
          applyChapterDeleted(queryClient, current.bookId, current.chapterId);
          pendingDeleteRef.current = null;
          setPendingDelete(null);
          setDeleteError(null);
          pushToast({
            tone: "error",
            text: CHAPTER_DROP_NOT_FOUND_MESSAGE,
          });
        } else {
          setDeleteError(
            describeError(failure, CHAPTER_DROP_DELETE_FAILED_MESSAGE),
          );
        }
      } finally {
        deletingRef.current = false;
        if (mountedRef.current) {
          setDeleting(false);
        }
      }
    })();
  }, [chaptersApi, pushToast, queryClient]);

  const handleDrop = useCallback(
    (result: DeskDropResult): void => {
      const { item, drop } = result;
      if (item.kind !== "chapter") {
        return;
      }
      const chapterId = item.id.trim();
      if (chapterId === "") {
        return;
      }

      if (item.handle === true) {
        // Ручка порядка: только вставка до/после главы своей книги,
        // остальные зоны (корзина/чат/книги/листы/облачко/новая книга)
        // отменяются без действий.
        if (drop.zone !== "chapter") {
          return;
        }
        const targetId = drop.id?.trim() ?? "";
        if (targetId === "" || targetId === chapterId) {
          return;
        }
        const insert = drop.insert;
        if (!isDeskInsertSide(insert)) {
          return;
        }
        const sourceBookId = resolveChapterBookId(
          queryClient,
          chapterId,
          result.source,
        );
        const targetBookId = resolveChapterBookId(
          queryClient,
          targetId,
          drop.element,
        );
        if (
          sourceBookId === null ||
          targetBookId === null ||
          sourceBookId !== targetBookId
        ) {
          return;
        }
        reorderChapter(chapterId, sourceBookId, targetId, insert);
        return;
      }

      if (drop.zone === "drafts") {
        attemptToSheet(chapterId);
        return;
      }

      if (drop.zone === "send") {
        const bookId = resolveChapterBookId(queryClient, chapterId, result.source);
        if (bookId === null) {
          return;
        }
        const overlayId = exportChapterOverlayId(bookId, chapterId);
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

      if (drop.zone === "trash") {
        const bookId = resolveChapterBookId(queryClient, chapterId, result.source);
        const title = resolveChapterTitle(queryClient, chapterId, item.title);
        openDeleteConfirm(chapterId, bookId, title, result.source);
        return;
      }

      if (drop.zone === "book") {
        const targetBookId = drop.id?.trim() ?? "";
        if (targetBookId === "") {
          return;
        }
        const sourceBookId = resolveChapterBookId(
          queryClient,
          chapterId,
          result.source,
        );
        if (sourceBookId === targetBookId) {
          return;
        }
        attemptMoveToBook(chapterId, targetBookId);
        return;
      }

      if (drop.zone === "chapter") {
        const targetId = drop.id?.trim() ?? "";
        if (targetId === "" || targetId === chapterId) {
          return;
        }
        const sourceBookId = resolveChapterBookId(
          queryClient,
          chapterId,
          result.source,
        );
        const targetBookId = resolveChapterBookId(
          queryClient,
          targetId,
          drop.element,
        );
        if (targetBookId === null) {
          notify({
            tone: "error",
            text: CHAPTER_DROP_MOVE_FAILED_MESSAGE,
          });
          return;
        }
        if (sourceBookId !== null && sourceBookId !== targetBookId) {
          attemptMoveToBook(chapterId, targetBookId);
          return;
        }
        // Тело главы порядок не меняет: бросок на главу своей книги — no-op.
        return;
      }
    },
    [
      attemptMoveToBook,
      attemptToSheet,
      notify,
      openDeleteConfirm,
      overlays,
      queryClient,
      reorderChapter,
    ],
  );

  const deleteConfirm =
    pendingDelete === null ? null : (
      <DropDeleteConfirm
        message={chapterDeleteConfirmMessage(pendingDelete.title)}
        confirmLabel={CHAPTER_DROP_DELETE_LABEL}
        cancelLabel={CHAPTER_DROP_CANCEL_LABEL}
        pending={deleting}
        error={deleteError}
        returnFocusRef={returnFocusRef}
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
      />
    );

  return { handleDrop, deleteConfirm };
}
