/**
 * Оверлей просмотра листа «Стола» (specs/011-sofia-desk/spec.md FR-4,
 * design-system.md §6.4, T-022).
 *
 * Верх: «‹», название (`title || "Без названия"`) и иконка удаления;
 * подзаголовок `<дата> · <время>`; сегмент «Отформатировал»/«Как сказал» с
 * готовым форматированным или сырым текстом. При `format_status=failed`
 * сегмент скрыт: показывается плашка «Не удалось отформатировать — показываем
 * как сказали.» с «Повторить» и сырой текст. Текст листа — PT Serif 17,5 px,
 * `white-space: pre-wrap`, прокрутка.
 *
 * Действия: primary «Прикрепить к книге или главе…», ghost «Править текст» и
 * «Отправить в чат». Удаление — только через подтверждение
 * «Удалить лист «…»?» с «Отмена»/«Удалить»; при успехе оверлей закрывается,
 * кэши листов и поиска обновляются. «Повторить» использует существующий
 * `POST /api/dictation/texts/:textId/format` с `Idempotency-Key`, не теряет
 * распознанный текст и аудио и обновляет состояние без перезагрузки.
 *
 * Данные читаются существующим `GET /api/dictation/texts/:textId`; состояния
 * загрузки/404/ошибки рисуют существующие `Loading`/`ErrorState` на токенах.
 * Разметка — только React-узлы, без небезопасной вставки HTML.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDictationTextsApi } from "../api/context";
import { dictationTextQueryKey } from "../api/dictation-texts";
import { ConfirmBar } from "../components/ConfirmBar";
import { Icon } from "../components/Icon";
import { ErrorState, Loading } from "../components/States";
import { SegmentedTabs } from "../components/Tabs";
import { describeError, isNotFound } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import { useDeskOverlays } from "./DeskOverlayStack";
import { MANUAL_SHEET_TITLE } from "./ManualSheetEdit";
import {
  applySheetUpdate,
  invalidateSheetQueries,
  removeSheetFromCaches,
} from "./sheetCache";
import {
  isFormattedSheetReady,
  resolveSheetVariant,
  sheetDateTimeSubtitle,
  sheetVariantText,
  type SheetTextVariant,
} from "./sheetFormat";
import {
  DESK_SHEET_FALLBACK_TITLE,
  DESK_SHEET_RETRY_LABEL,
  sheetTitle,
} from "./SheetsRibbon";

export const SHEET_OVERLAY_TITLE_ATTACH = "Прикрепить к книге или главе…";
export const SHEET_OVERLAY_EDIT_LABEL = "Править текст";
export const SHEET_OVERLAY_SHARE_LABEL = "Отправить в чат";
export const SHEET_OVERLAY_FORMATTED = "Отформатировал";
export const SHEET_OVERLAY_RAW = "Как сказал";
export const SHEET_OVERLAY_FAILED_NOTE =
  "Не удалось отформатировать — показываем как сказали.";
export const SHEET_OVERLAY_DELETE_ARIA = "Удалить";
export const SHEET_OVERLAY_BACK_ARIA = "Назад";
export const SHEET_OVERLAY_LOADING = "Загрузка листа…";
export const SHEET_OVERLAY_LOAD_ERROR =
  "Не удалось загрузить лист. Попробуйте ещё раз.";
export const SHEET_OVERLAY_NOT_FOUND = "Не найдено.";
export const SHEET_OVERLAY_NOT_FOUND_MESSAGE =
  "Лист не найден среди ваших листов.";
export const SHEET_OVERLAY_RETRY_FAILED_MESSAGE =
  "Не удалось повторить. Попробуйте ещё раз.";
export const SHEET_OVERLAY_DELETE_FAILED_MESSAGE =
  "Не удалось удалить лист. Попробуйте ещё раз.";
export const SHEET_OVERLAY_POLL_INTERVAL_MS = 1_000;

/** Текст подтверждения удаления: «Удалить лист «…»?». */
export function sheetDeleteConfirmMessage(title: string): string {
  return `Удалить лист «${title}»?`;
}

export interface SheetOverlayProps {
  readonly textId: string;
  /** Название из ленты до загрузки деталей (фолбэк шапки). */
  readonly fallbackTitle?: string | null | undefined;
  /** Выбранный вариант (общий с ручной правкой); без него — локальный. */
  readonly selectedVariant?: SheetTextVariant | undefined;
  readonly onVariantChange?: ((variant: SheetTextVariant) => void) | undefined;
  /** Кнопка «Прикрепить к книге или главе…» (шторка выбора — T-023). */
  readonly onAttach?: ((textId: string) => void) | undefined;
  /** Кнопка «Отправить в чат» (шторка экспорта — T-026). */
  readonly onShare?: ((textId: string) => void) | undefined;
  /** Успешное удаление листа (для будущих уведомлений/обновлений). */
  readonly onDeleted?: ((textId: string) => void) | undefined;
}

export function SheetOverlay({
  textId,
  fallbackTitle,
  selectedVariant,
  onVariantChange,
  onAttach,
  onShare,
  onDeleted,
}: SheetOverlayProps): ReactNode {
  const api = useDictationTextsApi();
  const queryClient = useQueryClient();
  const overlays = useDeskOverlays();
  const [localVariant, setLocalVariant] = useState<SheetTextVariant | null>(
    null,
  );
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const mountedRef = useRef(true);
  const deletingRef = useRef(false);
  const retryingRef = useRef(false);
  const retryAttemptRef = useRef<{ status: string; key: string } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Кнопка удаления живёт в правом краю шапки `DeskOverlayStack`: так «‹»,
  // название и корзина остаются частью верхней строки оверлея.
  useEffect(() => {
    const overlayId = `sheet:${textId}`;
    overlays.setHeaderAction(
      overlayId,
      <button
        type="button"
        className="desk-overlay__close sheet-overlay__delete"
        aria-label={SHEET_OVERLAY_DELETE_ARIA}
        disabled={deleting}
        aria-busy={deleting ? "true" : undefined}
        onClick={() => {
          if (deletingRef.current) {
            return;
          }
          setDeleteError(null);
          setConfirmDelete(true);
        }}
      >
        <Icon name="delete" />
      </button>,
    );
    return () => {
      overlays.setHeaderAction(overlayId, null);
    };
  }, [overlays, textId, deleting]);

  const detailQuery = useQuery({
    queryKey: dictationTextQueryKey(textId),
    queryFn: ({ signal }) => api.detail(textId, { signal }),
    staleTime: 0,
    refetchInterval: (query) => {
      const status = query.state.data?.text.formatStatus;
      return status === "queued" || status === "running"
        ? SHEET_OVERLAY_POLL_INTERVAL_MS
        : false;
    },
  });

  const detail = detailQuery.data?.text ?? null;
  const failed = detail?.formatStatus === "failed";
  // Локальный выбор пользователя важнее начального пропса: переключатель
  // работает сразу, а пропс задаёт вариант при возврате из ручной правки.
  const requestedVariant = localVariant ?? selectedVariant;
  const effectiveVariant =
    detail === null
      ? "raw"
      : resolveSheetVariant(detail, requestedVariant);
  const title =
    detail !== null
      ? sheetTitle(detail)
      : fallbackTitle?.trim()
        ? fallbackTitle.trim()
        : DESK_SHEET_FALLBACK_TITLE;
  useEffect(() => {
    if (detail !== null) {
      overlays.setTitle(`sheet:${textId}`, sheetTitle(detail));
    }
  }, [detail, overlays, textId]);
  const subtitle = detail !== null ? sheetDateTimeSubtitle(detail.createdAt) : "";
  const formattedReady =
    detail !== null && isFormattedSheetReady(detail);

  const selectVariant = (next: SheetTextVariant): void => {
    if (next === "formatted" && !formattedReady) {
      return;
    }
    setLocalVariant(next);
    onVariantChange?.(next);
    setRetryError(null);
  };

  const retryFormat = async (): Promise<void> => {
    if (retryingRef.current) {
      return;
    }
    retryingRef.current = true;
    if (mountedRef.current) {
      setRetrying(true);
      setRetryError(null);
    }
    const status = detail?.formatStatus ?? "idle";
    if (retryAttemptRef.current?.status !== status) {
      retryAttemptRef.current = {
        status,
        key: newIdempotencyKey(),
      };
    }
    const key = retryAttemptRef.current.key;
    try {
      const response = await api.format(textId, key);
      retryAttemptRef.current = null;
      applySheetUpdate(queryClient, response.text);
      invalidateSheetQueries(queryClient);
    } catch (failure) {
      if (mountedRef.current) {
        setRetryError(
          describeError(failure, SHEET_OVERLAY_RETRY_FAILED_MESSAGE),
        );
      }
    } finally {
      retryingRef.current = false;
      if (mountedRef.current) {
        setRetrying(false);
      }
    }
  };

  const deleteSheet = async (): Promise<void> => {
    if (deletingRef.current) {
      return;
    }
    deletingRef.current = true;
    if (mountedRef.current) {
      setDeleting(true);
      setDeleteError(null);
    }
    try {
      await api.remove(textId);
      removeSheetFromCaches(queryClient, textId);
      invalidateSheetQueries(queryClient);
      onDeleted?.(textId);
      if (mountedRef.current) {
        setConfirmDelete(false);
        overlays.closeTop();
      }
    } catch (failure) {
      if (!mountedRef.current) {
        return;
      }
      if (isNotFound(failure)) {
        setConfirmDelete(false);
        setMissing(true);
      } else {
        setDeleteError(
          describeError(failure, SHEET_OVERLAY_DELETE_FAILED_MESSAGE),
        );
      }
    } finally {
      deletingRef.current = false;
      if (mountedRef.current) {
        setDeleting(false);
      }
    }
  };

  const openManual = (): void => {
    onVariantChange?.(effectiveVariant);
    overlays.open(`manual-sheet:${textId}`, {
      title: MANUAL_SHEET_TITLE,
      closeKind: "back",
    });
  };

  const displayText =
    detail !== null ? sheetVariantText(detail, effectiveVariant) : "";

  let content: ReactNode;
  if (missing) {
    content = (
      <ErrorState
        title={SHEET_OVERLAY_NOT_FOUND}
        message={SHEET_OVERLAY_NOT_FOUND_MESSAGE}
      />
    );
  } else if (detail === null && detailQuery.isPending) {
    content = <Loading label={SHEET_OVERLAY_LOADING} />;
  } else if (detail === null && detailQuery.isError) {
    content = isNotFound(detailQuery.error) ? (
      <ErrorState
        title={SHEET_OVERLAY_NOT_FOUND}
        message={SHEET_OVERLAY_NOT_FOUND_MESSAGE}
      />
    ) : (
      <ErrorState
        message={describeError(detailQuery.error, SHEET_OVERLAY_LOAD_ERROR)}
        onRetry={() => {
          void detailQuery.refetch();
        }}
      />
    );
  } else if (detail !== null) {
    content = (
      <>
        {subtitle !== "" ? (
          <p className="sheet-overlay__sub">{subtitle}</p>
        ) : null}
        {failed ? (
          <div className="sheet-overlay__error-note" role="note">
            <span className="sheet-overlay__error-text">
              {SHEET_OVERLAY_FAILED_NOTE}
            </span>
            <button
              type="button"
              className="sheet-overlay__retry"
              disabled={retrying || deleting}
              aria-busy={retrying ? "true" : undefined}
              onClick={() => {
                void retryFormat();
              }}
            >
              {DESK_SHEET_RETRY_LABEL}
            </button>
          </div>
        ) : (
          <SegmentedTabs
            items={[
              {
                id: "formatted",
                label: SHEET_OVERLAY_FORMATTED,
                disabled: !formattedReady,
              },
              { id: "raw", label: SHEET_OVERLAY_RAW },
            ]}
            value={effectiveVariant}
            onChange={(id) => {
              if (id === "raw" || id === "formatted") {
                selectVariant(id);
              }
            }}
            ariaLabel="Вариант текста"
            className="sheet-overlay__segment"
          />
        )}
        {retryError !== null ? (
          <p className="sheet-overlay__error" role="alert">
            {retryError}
          </p>
        ) : null}
        <div
          className="sheet-overlay__text"
          data-variant={effectiveVariant}
        >
          {displayText}
        </div>
        <div className="sheet-overlay__actions">
          <button
            type="button"
            className="desk-button desk-button--sheet sheet-overlay__attach"
            disabled={deleting}
            onClick={() => {
              onAttach?.(textId);
            }}
          >
            {SHEET_OVERLAY_TITLE_ATTACH}
          </button>
          <div className="sheet-overlay__action-row">
            <button
              type="button"
              className="desk-button desk-button--ghost sheet-overlay__edit"
              disabled={deleting}
              onClick={openManual}
            >
              {SHEET_OVERLAY_EDIT_LABEL}
            </button>
            <button
              type="button"
              className="desk-button desk-button--ghost sheet-overlay__share"
              disabled={deleting}
              onClick={() => {
                onShare?.(textId);
              }}
            >
              {SHEET_OVERLAY_SHARE_LABEL}
            </button>
          </div>
        </div>
        {deleteError !== null ? (
          <p className="sheet-overlay__error" role="alert">
            {deleteError}
          </p>
        ) : null}
      </>
    );
  }

  return (
    <>
      <div className="sheet-overlay">{content}</div>
      {confirmDelete ? (
        <ConfirmBar
          message={sheetDeleteConfirmMessage(title)}
          confirmLabel="Удалить"
          cancelLabel="Отмена"
          tone="danger"
          pending={deleting}
          className="sheet-overlay__confirm"
          onConfirm={() => {
            void deleteSheet();
          }}
          onCancel={() => {
            if (!deletingRef.current) {
              setConfirmDelete(false);
              setDeleteError(null);
            }
          }}
        />
      ) : null}
    </>
  );
}
