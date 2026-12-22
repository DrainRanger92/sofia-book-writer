/**
 * Drop-действия листа «Стола» (specs/011-sofia-desk/plan.md §2.7,
 * spec.md FR-7, FR-11, T-030).
 *
 * - `chapter`/`book`/`newbook` вызывают `POST /api/attachments` с целью
 *   `chapter`/`newChapter`/`newBook` через общий `runAttach`: лист исчезает из
 *   ленты, кэши обновляются, тост с «Отменить» (6,5 с) откатывает операцию.
 * - `cloud` открывает существующую шторку выбора главы первой книги.
 * - `trash` открывает подтверждение «Удалить лист «…»?»; удаление без отката
 *   идёт только после подтверждения.
 * - `send` открывает шторку экспорта с целью-листом.
 *
 * Повторный drop во время запроса блокируется синхронным guard-ом, ключ
 * идемпотентности живёт на пару «лист + цель» до успеха и переиспользуется
 * при повторе после ошибки/сети, чтобы не создать дублей. Ошибки показывают
 * русский текст и не теряют лист/текст.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  AttachmentTarget,
  DictationTextDetailResponse,
  DictationTextsListResponse,
} from "@contracts";
import { useDictationTextsApi } from "../api/context";
import {
  dictationTextQueryKey,
  dictationTextsListQueryKey,
} from "../api/dictation-texts";
import { describeError, isNotFound } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import {
  ATTACH_PICKER_ATTACH_FAILED_MESSAGE,
  attachTargetKey,
} from "./AttachPicker";
import type { AttachFlow, PushDeskToast } from "./attachFlow";
import { EXPORT_OVERLAY_TITLE } from "./ChapterOverlay";
import { useDeskOverlays } from "./DeskOverlayStack";
import { DropDeleteConfirm } from "./DropDeleteConfirm";
import type { DeskDropResult, DeskDropTarget } from "./drag";
import { exportSheetOverlayId } from "./ExportSheet";
import {
  SHEET_OVERLAY_DELETE_FAILED_MESSAGE,
  SHEET_OVERLAY_NOT_FOUND,
  sheetDeleteConfirmMessage,
} from "./SheetOverlay";
import { resolveSheetVariant, type SheetTextVariant } from "./sheetFormat";
import {
  invalidateSheetQueries,
  removeSheetFromCaches,
} from "./sheetCache";
import { sheetTitle } from "./SheetsRibbon";

export const SHEET_DROP_DELETE_FAILED_MESSAGE =
  SHEET_OVERLAY_DELETE_FAILED_MESSAGE;
export const SHEET_DROP_DELETED_TOAST = "Удалено";
export const SHEET_DROP_TRASH_CONFIRM_LABEL = "Удалить";
export const SHEET_DROP_TRASH_CANCEL_LABEL = "Отмена";

/** Цель прикрепления по зоне броска; `null` — зона не прикрепляет лист. */
export function targetForSheetDrop(
  drop: Pick<DeskDropTarget, "zone" | "id">,
): AttachmentTarget | null {
  switch (drop.zone) {
    case "chapter": {
      const chapterId = drop.id?.trim() ?? "";
      return chapterId === ""
        ? null
        : { kind: "chapter", chapterId };
    }
    case "book": {
      const bookId = drop.id?.trim() ?? "";
      return bookId === "" ? null : { kind: "newChapter", bookId };
    }
    case "newbook":
      return { kind: "newBook" };
    default:
      return null;
  }
}

/**
 * Вариант текста для drop из ленты: если детали листа уже загружены —
 * по общему правилу показа, иначе по списку (`formatted`, когда готов и не
 * `failed`), иначе сырой текст.
 */
export function resolveDropSheetVariant(
  queryClient: ReturnType<typeof useQueryClient>,
  textId: string,
): SheetTextVariant {
  const detail = queryClient.getQueryData<DictationTextDetailResponse>(
    dictationTextQueryKey(textId),
  )?.text;
  if (detail !== undefined) {
    return resolveSheetVariant(detail);
  }
  const item = queryClient
    .getQueryData<DictationTextsListResponse>(
      dictationTextsListQueryKey(""),
    )
    ?.items.find((entry) => entry.id === textId);
  if (item !== undefined) {
    return item.formatStatus !== "failed" && item.hasFormatted
      ? "formatted"
      : "raw";
  }
  return "raw";
}

export interface OpenAttachPickerInput {
  readonly textId: string;
  readonly variant: SheetTextVariant;
  readonly firstBookOnly: boolean;
  readonly returnFocus?: HTMLElement | null | undefined;
}

export interface SheetDropActionsOptions {
  readonly pushToast: PushDeskToast;
  readonly attachFlow: Pick<AttachFlow, "runAttach">;
  readonly openAttachPicker: (input: OpenAttachPickerInput) => void;
}

export interface SheetDropActions {
  readonly handleDrop: (result: DeskDropResult) => void;
  /** Панель подтверждения удаления для слота `#confirm` (или `null`). */
  readonly deleteConfirm: ReactNode;
}

interface PendingSheetDelete {
  readonly textId: string;
  readonly title: string;
}

export function useSheetDropActions({
  pushToast,
  attachFlow,
  openAttachPicker,
}: SheetDropActionsOptions): SheetDropActions {
  const queryClient = useQueryClient();
  const dictationTextsApi = useDictationTextsApi();
  const overlays = useDeskOverlays();
  const attachInFlightRef = useRef(new Set<string>());
  const attachKeysRef = useRef(new Map<string, string>());
  const pendingDeleteRef = useRef<PendingSheetDelete | null>(null);
  const deletingRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const mountedRef = useRef(true);
  const [pendingDelete, setPendingDelete] =
    useState<PendingSheetDelete | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const attachSheet = useCallback(
    async (sheetId: string, target: AttachmentTarget): Promise<void> => {
      const keyFor = `${sheetId}:${attachTargetKey(target)}`;
      let key = attachKeysRef.current.get(keyFor);
      if (key === undefined) {
        key = newIdempotencyKey();
        attachKeysRef.current.set(keyFor, key);
      }
      const variant = resolveDropSheetVariant(queryClient, sheetId);
      try {
        await attachFlow.runAttach({
          textId: sheetId,
          variant,
          target,
          idempotencyKey: key,
        });
        attachKeysRef.current.delete(keyFor);
      } catch (failure) {
        if (mountedRef.current) {
          pushToast({
            tone: "error",
            text: describeError(failure, ATTACH_PICKER_ATTACH_FAILED_MESSAGE),
          });
        }
      } finally {
        attachInFlightRef.current.delete(sheetId);
      }
    },
    [attachFlow, pushToast, queryClient],
  );

  const handleDrop = useCallback(
    (result: DeskDropResult): void => {
      const { item, drop } = result;
      if (item.kind !== "sheet") {
        return;
      }
      const sheetId = item.id.trim();
      if (sheetId === "" || attachInFlightRef.current.has(sheetId)) {
        return;
      }
      const title = sheetTitle({ title: item.title ?? null });

      switch (drop.zone) {
        case "chapter":
        case "book":
        case "newbook": {
          const target = targetForSheetDrop(drop);
          if (target === null) {
            pushToast({
              tone: "error",
              text: ATTACH_PICKER_ATTACH_FAILED_MESSAGE,
            });
            return;
          }
          attachInFlightRef.current.add(sheetId);
          void attachSheet(sheetId, target);
          return;
        }
        case "cloud": {
          const overlayId = `attach:${sheetId}`;
          if (overlays.isOpen(overlayId)) {
            return;
          }
          openAttachPicker({
            textId: sheetId,
            variant: resolveDropSheetVariant(queryClient, sheetId),
            firstBookOnly: true,
            returnFocus: result.source ?? null,
          });
          return;
        }
        case "trash": {
          if (pendingDeleteRef.current !== null || deletingRef.current) {
            return;
          }
          const next: PendingSheetDelete = { textId: sheetId, title };
          const source =
            result.source ??
            (typeof document !== "undefined" &&
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null);
          returnFocusRef.current = source;
          pendingDeleteRef.current = next;
          setDeleteError(null);
          setPendingDelete(next);
          return;
        }
        case "send": {
          const overlayId = exportSheetOverlayId(sheetId);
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
        case "drafts":
          return;
      }
    },
    [
      attachSheet,
      openAttachPicker,
      overlays,
      pushToast,
      queryClient,
    ],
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
        await dictationTextsApi.remove(current.textId);
        removeSheetFromCaches(queryClient, current.textId);
        invalidateSheetQueries(queryClient);
        pendingDeleteRef.current = null;
        if (mountedRef.current) {
          setPendingDelete(null);
          pushToast({ text: SHEET_DROP_DELETED_TOAST });
        }
      } catch (failure) {
        if (!mountedRef.current) {
          return;
        }
        if (isNotFound(failure)) {
          removeSheetFromCaches(queryClient, current.textId);
          invalidateSheetQueries(queryClient);
          pendingDeleteRef.current = null;
          setPendingDelete(null);
          setDeleteError(null);
          pushToast({ tone: "error", text: SHEET_OVERLAY_NOT_FOUND });
        } else {
          setDeleteError(
            describeError(failure, SHEET_DROP_DELETE_FAILED_MESSAGE),
          );
        }
      } finally {
        deletingRef.current = false;
        if (mountedRef.current) {
          setDeleting(false);
        }
      }
    })();
  }, [dictationTextsApi, pushToast, queryClient]);

  const deleteConfirm =
    pendingDelete === null ? null : (
      <DropDeleteConfirm
        message={sheetDeleteConfirmMessage(pendingDelete.title)}
        confirmLabel={SHEET_DROP_TRASH_CONFIRM_LABEL}
        cancelLabel={SHEET_DROP_TRASH_CANCEL_LABEL}
        pending={deleting}
        error={deleteError}
        returnFocusRef={returnFocusRef}
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
      />
    );

  return { handleDrop, deleteConfirm };
}
