/**
 * Поток прикрепления листа и отката через тост «Отменить» (T-023).
 *
 * `completeAttach` обновляет кэши (`applyAttachSuccess`) и показывает тост
 * «Текст добавлен в «<глава>»» / «Новая глава в «<книга>»» с подчёркнутой
 * «Отменить» на 6,5 с. Действие вызывает
 * `POST /api/operations/:operationId/undo` с `Idempotency-Key`, возвращает
 * лист/абзацы и показывает результат; при `409 undo_conflict`/`undo_expired`,
 * сети или иной ошибке показывает понятную русскую ошибку, не теряя данные
 * главы/листа на сервере. `runAttach` — общий путь для drag-зон (T-030):
 * тот же контракт, кэши и тост.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AttachSheetResponse, AttachmentTarget } from "@contracts";
import { useAttachmentsApi } from "../api/context";
import {
  TOAST_ACTION_DURATION_MS,
  type ToastMessage,
} from "../components/ToastHost";
import { describeError } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import {
  ATTACH_TOAST_UNDO_LABEL,
  ATTACH_UNDO_DONE_TOAST,
  ATTACH_UNDO_FAILED_MESSAGE,
  attachToastText,
} from "./AttachPicker";
import { applyAttachSuccess, applyAttachUndo } from "./attachCache";
import type { SheetTextVariant } from "./sheetFormat";

/** Пуш тоста в общий слот «Стола» (id и таймер ведёт `ToastHost`). */
export type PushDeskToast = (toast: Omit<ToastMessage, "id">) => void;

export interface AttachCompleteInput {
  readonly textId: string;
  readonly target: AttachmentTarget;
}

export interface RunAttachInput {
  readonly textId: string;
  readonly variant: SheetTextVariant;
  readonly target: AttachmentTarget;
  /** Ключ идемпотентности попытки; без него создаётся новый UUID. */
  readonly idempotencyKey?: string | undefined;
}

export interface AttachFlow {
  /** Применяет успешное прикрепление и показывает тост с «Отменить». */
  completeAttach(result: AttachSheetResponse, input: AttachCompleteInput): void;
  /** Прямое прикрепление без шторки (drag-зоны): запрос, кэши и тост. */
  runAttach(input: RunAttachInput): Promise<AttachSheetResponse>;
}

export function useAttachFlow(pushToast: PushDeskToast): AttachFlow {
  const attachmentsApi = useAttachmentsApi();
  const queryClient = useQueryClient();
  const undoingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const completeAttach = useCallback(
    (result: AttachSheetResponse, { textId, target }: AttachCompleteInput) => {
      applyAttachSuccess(queryClient, result, textId);
      pushToast({
        text: attachToastText(result, target),
        actionLabel: ATTACH_TOAST_UNDO_LABEL,
        durationMs: TOAST_ACTION_DURATION_MS,
        onAction: () => {
          void (async () => {
            if (undoingRef.current) {
              return;
            }
            undoingRef.current = true;
            try {
              const response = await attachmentsApi.undo(
                result.operationId,
                newIdempotencyKey(),
              );
              applyAttachUndo(queryClient, response, {
                bookId: result.book?.id ?? null,
                chapterId: result.chapter.id,
                createdBook: result.created.book,
                createdChapter: result.created.chapter,
              });
              if (mountedRef.current) {
                pushToast({ text: ATTACH_UNDO_DONE_TOAST });
              }
            } catch (failure) {
              if (mountedRef.current) {
                pushToast({
                  tone: "error",
                  text: describeError(failure, ATTACH_UNDO_FAILED_MESSAGE),
                });
              }
            } finally {
              undoingRef.current = false;
            }
          })();
        },
      });
    },
    [attachmentsApi, pushToast, queryClient],
  );

  const runAttach = useCallback(
    async ({
      textId,
      variant,
      target,
      idempotencyKey,
    }: RunAttachInput): Promise<AttachSheetResponse> => {
      const response = await attachmentsApi.attach(
        { textId, variant, target },
        idempotencyKey ?? newIdempotencyKey(),
      );
      completeAttach(response, { textId, target });
      return response;
    },
    [attachmentsApi, completeAttach],
  );

  return useMemo(
    () => ({ completeAttach, runAttach }),
    [completeAttach, runAttach],
  );
}
