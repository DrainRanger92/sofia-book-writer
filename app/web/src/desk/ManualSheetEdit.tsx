/**
 * Ручная правка листа «Стола» без ИИ (specs/011-sofia-desk/spec.md FR-4,
 * design-system.md §6.7, §8.3, T-022).
 *
 * Верх «‹» и заголовок «Правка листа» даёт `DeskOverlayStack`. Внутри —
 * подзаголовок `<название/Лист> · <дата> · <время>`, поле с placeholder
 * «Текст листа. Абзацы разделяйте пустой строкой…», внизу «Отмена» и
 * «Сохранить». Системная отмена Ctrl/Cmd+Z не перехватывается.
 *
 * Пустой/пробельный текст не отправляется («Лист не может быть пустым»).
 * Выход («‹», «Отмена», Escape, фон, Telegram BackButton) при изменённом
 * тексте открывает панель «Сохранить изменения?» с «Сохранить»/«Не
 * сохранять»; решение принимает пользователь, введённый текст не теряется.
 *
 * Сохранение вызывает `PATCH /api/dictation/texts/:textId/text` с выбранным
 * `variant` (`formatted` для «Отформатировал», иначе `raw`), `expectedText`,
 * `expectedUpdatedAt` и `Idempotency-Key`. `409 sheet_changed` не перезаписывает
 * данные молча: показывается русская ошибка с «Повторить» (повтор сначала
 * получает актуальную версию листа и только потом отправляет текст) и
 * «Скопировать текст»; сеть/ошибка аналогично. Во время запроса кнопки
 * заблокированы. Успех — тост «Сохранено», обновление кэшей
 * `dictation-texts`/`search` и возврат на лист. ИИ/LLM/ASR не вызываются.
 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DictationTextDetail } from "@contracts";
import { ApiError } from "../api/client";
import { useDictationTextsApi } from "../api/context";
import { dictationTextQueryKey } from "../api/dictation-texts";
import { ConfirmBar } from "../components/ConfirmBar";
import { ErrorState, Loading } from "../components/States";
import { describeError, isNotFound } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import { useDeskOverlays } from "./DeskOverlayStack";
import { DESK_LOCAL_SAVED_TOAST, useDeskOffline } from "./offline";
import { applySheetUpdate, invalidateSheetQueries } from "./sheetCache";
import {
  manualSheetSubtitle,
  resolveSheetVariant,
  type SheetTextVariant,
} from "./sheetFormat";

export const MANUAL_SHEET_TITLE = "Правка листа";
export const MANUAL_SHEET_PLACEHOLDER =
  "Текст листа. Абзацы разделяйте пустой строкой…";
export const MANUAL_SHEET_EMPTY_MESSAGE = "Лист не может быть пустым";
export const MANUAL_SHEET_CONFLICT_MESSAGE =
  "Лист изменился. Обновите его и повторите правку.";
export const MANUAL_SHEET_CONFLICT_HINT =
  "Ваш текст сохранён в поле. Нажмите «Повторить», чтобы сохранить его поверх актуальной версии, или скопируйте текст.";
export const MANUAL_SHEET_SAVE_FAILED_MESSAGE =
  "Не удалось сохранить лист. Попробуйте ещё раз.";
export const MANUAL_SHEET_REFRESH_FAILED_MESSAGE =
  "Не удалось получить актуальную версию листа. Попробуйте ещё раз.";
export const MANUAL_SHEET_COPY_DONE_MESSAGE = "Текст скопирован.";
export const MANUAL_SHEET_COPY_FAILED_MESSAGE =
  "Не удалось скопировать текст. Текст сохранён в поле.";
export const MANUAL_SHEET_SAVED_TOAST = "Сохранено";
export const MANUAL_SHEET_CONFIRM_EXIT_MESSAGE = "Сохранить изменения?";
export const MANUAL_SHEET_CONFIRM_EXIT_SAVE = "Сохранить";
export const MANUAL_SHEET_CONFIRM_EXIT_DISCARD = "Не сохранять";
export const MANUAL_SHEET_NOT_FOUND = "Не найдено.";
export const MANUAL_SHEET_NOT_FOUND_MESSAGE =
  "Лист не найден среди ваших листов.";
export const MANUAL_SHEET_LOAD_ERROR =
  "Не удалось загрузить лист. Попробуйте ещё раз.";
export const MANUAL_SHEET_LOAD_LOADING = "Загрузка листа…";
export const MANUAL_SHEET_RETRY_LABEL = "Повторить";
export const MANUAL_SHEET_COPY_LABEL = "Скопировать текст";

export interface SheetClipboard {
  writeText(text: string): Promise<void> | void;
}

type SaveErrorKind = "empty" | "conflict" | "generic" | "not_found";

interface SaveErrorState {
  readonly kind: SaveErrorKind;
  readonly message: string;
}

interface ExpectedVersion {
  readonly text: string;
  readonly updatedAt: string;
}

function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/gu, "\n");
}

function isSheetChanged(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.code === "sheet_changed" &&
    error.status === 409
  );
}

function defaultClipboard(): SheetClipboard | null {
  if (typeof navigator === "undefined") {
    return null;
  }
  try {
    const clipboard = (navigator as Navigator).clipboard;
    if (clipboard === undefined || typeof clipboard.writeText !== "function") {
      return null;
    }
    return { writeText: (text) => clipboard.writeText(text) };
  } catch {
    return null;
  }
}

export interface ManualSheetEditProps {
  readonly textId: string;
  /** id слоя в `DeskOverlayStack` (для проверки несохранённого выхода). */
  readonly overlayId: string;
  /** Вариант, который сейчас показан в оверлее листа. */
  readonly variant?: SheetTextVariant | undefined;
  /** Тост «Сохранено» (общий слот «Стола»). */
  readonly onToast?: ((text: string) => void) | undefined;
  /** Буфер обмена для «Скопировать текст»; по умолчанию `navigator.clipboard`. */
  readonly clipboard?: SheetClipboard | null | undefined;
  /** Успешное сохранение (для будущих обновлений/интеграций). */
  readonly onSaved?: ((text: DictationTextDetail) => void) | undefined;
}

export function ManualSheetEdit({
  textId,
  overlayId,
  variant,
  onToast,
  clipboard,
  onSaved,
}: ManualSheetEditProps): ReactNode {
  const api = useDictationTextsApi();
  const queryClient = useQueryClient();
  const overlays = useDeskOverlays();
  const offline = useDeskOffline();
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  const mountedRef = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const autoFocusedRef = useRef(false);
  const initializedRef = useRef(false);
  const allowCloseRef = useRef(false);
  const savingRef = useRef(false);
  const draftRef = useRef<string | null>(null);
  const initialTextRef = useRef<string | null>(null);
  const expectedRef = useRef<ExpectedVersion | null>(null);
  const attemptRef = useRef<{ signature: string; key: string } | null>(null);

  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<SaveErrorState | null>(null);
  const [confirmExit, setConfirmExit] = useState(false);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const detailQuery = useQuery({
    queryKey: dictationTextQueryKey(textId),
    queryFn: ({ signal }) => api.detail(textId, { signal }),
    staleTime: 0,
  });
  const detail = detailQuery.data?.text ?? null;
  const resolvedVariant: SheetTextVariant =
    detail !== null ? resolveSheetVariant(detail, variant) : "raw";

  // Заполняем поле один раз после первой загрузки: фоновое обновление деталей
  // не должно затирать введённый пользователем текст.
  useEffect(() => {
    if (initializedRef.current || detail === null) {
      return;
    }
    const initial =
      resolvedVariant === "formatted"
        ? (detail.formattedText ?? "")
        : detail.rawText;
    initializedRef.current = true;
    initialTextRef.current = initial;
    expectedRef.current = {
      text: resolvedVariant === "formatted"
        ? (detail.formattedText ?? "")
        : detail.rawText,
      updatedAt: detail.updatedAt,
    };
    draftRef.current = initial;
    setDraft(initial);
  }, [detail, resolvedVariant]);

  // Панель «Сохранить изменения?» исчезает, если пользователь вернул текст
  // к исходному: выход снова становится обычным.
  useEffect(() => {
    if (confirmExit && !isDirtyNow()) {
      setConfirmExit(false);
    }
  }, [draft, confirmExit]);

  // Поле получает фокус после первичной загрузки текста (первый кадр — Loading,
  // поэтому `DeskOverlayStack` фокусирует кнопку «‹»): так Ctrl/Cmd+Z сразу
  // работает в поле, а не в шапке.
  useEffect(() => {
    if (draft === null || autoFocusedRef.current) {
      return;
    }
    autoFocusedRef.current = true;
    inputRef.current?.focus();
  }, [draft]);

  const isDirtyNow = (): boolean => {
    const current = draftRef.current;
    const initial = initialTextRef.current;
    if (current === null || initial === null) {
      return false;
    }
    return normalizeNewlines(current) !== normalizeNewlines(initial);
  };

  // Закрытие слоя (Escape/«‹»/фон/Telegram BackButton) при несохранённом
  // тексте показывает панель подтверждения, а на время запроса блокируется.
  useEffect(() => {
    overlays.setBeforeClose(overlayId, () => {
      if (allowCloseRef.current) {
        return true;
      }
      if (savingRef.current) {
        return false;
      }
      if (isDirtyNow()) {
        setConfirmExit(true);
        return false;
      }
      return true;
    });
    return () => {
      overlays.setBeforeClose(overlayId, null);
    };
    // Проверка читает только refs; перерегистрируем при смене идентификаторов.
  }, [overlays, overlayId]);

  const copyDraftText = async (): Promise<void> => {
    const value = draftRef.current ?? "";
    const writer = clipboard === undefined ? defaultClipboard() : clipboard;
    if (writer === null) {
      if (mountedRef.current) {
        setCopyMessage(MANUAL_SHEET_COPY_FAILED_MESSAGE);
      }
      return;
    }
    try {
      await writer.writeText(value);
      if (mountedRef.current) {
        setCopyMessage(MANUAL_SHEET_COPY_DONE_MESSAGE);
      }
    } catch {
      if (mountedRef.current) {
        setCopyMessage(MANUAL_SHEET_COPY_FAILED_MESSAGE);
      }
    }
  };

  const save = async (
    options: { readonly refreshFirst?: boolean } = {},
  ): Promise<void> => {
    if (savingRef.current || draftRef.current === null) {
      return;
    }
    const text = draftRef.current;
    if (text.trim() === "") {
      setConfirmExit(false);
      setSaveError({ kind: "empty", message: MANUAL_SHEET_EMPTY_MESSAGE });
      return;
    }
    savingRef.current = true;
    if (mountedRef.current) {
      setConfirmExit(false);
      setSaving(true);
      setSaveError(null);
      setCopyMessage(null);
    }
    let phase: "refresh" | "save" = options.refreshFirst ? "refresh" : "save";
    try {
      let expected = expectedRef.current;
      if (options.refreshFirst === true) {
        const fresh = await api.detail(textId);
        applySheetUpdate(queryClient, fresh.text);
        expected = {
          text:
            resolvedVariant === "formatted"
              ? (fresh.text.formattedText ?? "")
              : fresh.text.rawText,
          updatedAt: fresh.text.updatedAt,
        };
        expectedRef.current = expected;
      }
      phase = "save";
      if (expected === null) {
        throw new Error("expected version is not loaded");
      }
      const signature = `${resolvedVariant}\u0000${text}\u0000${expected.text}\u0000${expected.updatedAt}`;
      if (attemptRef.current?.signature !== signature) {
        attemptRef.current = { signature, key: newIdempotencyKey() };
      }
      const key = attemptRef.current.key;
      const request = {
        variant: resolvedVariant,
        text,
        expectedText: expected.text,
        expectedUpdatedAt: expected.updatedAt,
      };
      let response: { readonly text: DictationTextDetail };
      if (offline !== null) {
        const outcome = await offline.run<{ readonly text: DictationTextDetail }>({
          kind: "sheetTextEdit",
          payload: {
            textId,
            variant: resolvedVariant,
            text,
            expectedText: expected.text,
            expectedUpdatedAt: expected.updatedAt,
          },
          idempotencyKey: key,
          run: () => api.editText(textId, request, key),
        });
        if (outcome.status === "queued") {
          attemptRef.current = null;
          allowCloseRef.current = true;
          if (mountedRef.current) {
            if (outcome.announced !== true) {
              onToast?.(DESK_LOCAL_SAVED_TOAST);
            }
            overlays.closeTop();
          }
          return;
        }
        if (outcome.status === "failed") {
          throw outcome.error;
        }
        response = outcome.value;
      } else {
        response = await api.editText(textId, request, key);
      }
      attemptRef.current = null;
      applySheetUpdate(queryClient, response.text);
      invalidateSheetQueries(queryClient);
      allowCloseRef.current = true;
      onSaved?.(response.text);
      onToast?.(MANUAL_SHEET_SAVED_TOAST);
      overlays.closeTop();
    } catch (failure) {
      if (!mountedRef.current) {
        return;
      }
      if (isNotFound(failure)) {
        setSaveError({
          kind: "not_found",
          message: MANUAL_SHEET_NOT_FOUND,
        });
      } else if (isSheetChanged(failure)) {
        const message =
          failure instanceof ApiError && failure.message.trim() !== ""
            ? failure.message
            : MANUAL_SHEET_CONFLICT_MESSAGE;
        setSaveError({ kind: "conflict", message });
      } else if (phase === "refresh") {
        // Не удалось получить актуальную версию: оставляем конфликтный
        // сценарий, чтобы «Повторить» снова запросил свежие данные, а не
        // отправлял старую версию.
        setSaveError({
          kind: "conflict",
          message: describeError(
            failure,
            MANUAL_SHEET_REFRESH_FAILED_MESSAGE,
          ),
        });
      } else {
        setSaveError({
          kind: "generic",
          message: describeError(failure, MANUAL_SHEET_SAVE_FAILED_MESSAGE),
        });
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const requestExit = (): void => {
    if (savingRef.current) {
      return;
    }
    if (isDirtyNow()) {
      setConfirmExit(true);
      return;
    }
    allowCloseRef.current = true;
    overlays.closeTop();
  };

  const discardAndClose = (): void => {
    if (savingRef.current) {
      return;
    }
    setConfirmExit(false);
    allowCloseRef.current = true;
    overlays.closeTop();
  };

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    if (savingRef.current) {
      return;
    }
    const value = event.target.value;
    draftRef.current = value;
    setDraft(value);
    setCopyMessage(null);
    if (saveError?.kind === "empty" && value.trim() !== "") {
      setSaveError(null);
    }
  };

  if (detailQuery.isError && detail === null) {
    if (isNotFound(detailQuery.error)) {
      return (
        <ErrorState
          title={MANUAL_SHEET_NOT_FOUND}
          message={MANUAL_SHEET_NOT_FOUND_MESSAGE}
        />
      );
    }
    return (
      <ErrorState
        message={describeError(detailQuery.error, MANUAL_SHEET_LOAD_ERROR)}
        onRetry={() => {
          void detailQuery.refetch();
        }}
      />
    );
  }

  if (detail === null || draft === null) {
    return <Loading label={MANUAL_SHEET_LOAD_LOADING} />;
  }

  const subtitle = manualSheetSubtitle(detail.title, detail.createdAt);
  const dirty = isDirtyNow();
  const invalid = saveError?.kind === "empty";

  return (
    <div className="manual-sheet" data-variant={resolvedVariant}>
      <p className="manual-sheet__sub">{subtitle}</p>
      <textarea
        ref={inputRef}
        className="desk-field__control manual-sheet__input"
        aria-label="Текст листа"
        data-autofocus="true"
        placeholder={MANUAL_SHEET_PLACEHOLDER}
        value={draft}
        onChange={handleChange}
        readOnly={saving}
        aria-invalid={invalid ? "true" : undefined}
        aria-describedby={saveError !== null ? errorId : undefined}
      />
      {saveError !== null ? (
        <div
          className="manual-sheet__error"
          id={errorId}
          role="alert"
          data-error-kind={saveError.kind}
        >
          <p className="manual-sheet__error-text">{saveError.message}</p>
          {saveError.kind === "conflict" ? (
            <p className="manual-sheet__error-hint">
              {MANUAL_SHEET_CONFLICT_HINT}
            </p>
          ) : null}
          {saveError.kind !== "empty" ? (
            <div className="manual-sheet__error-actions">
              {saveError.kind === "conflict" ||
              saveError.kind === "generic" ? (
                <button
                  type="button"
                  className="desk-button desk-button--ghost"
                  disabled={saving}
                  onClick={() => {
                    void save({ refreshFirst: saveError.kind === "conflict" });
                  }}
                >
                  {MANUAL_SHEET_RETRY_LABEL}
                </button>
              ) : null}
              <button
                type="button"
                className="desk-button desk-button--ghost"
                disabled={saving}
                onClick={() => {
                  void copyDraftText();
                }}
              >
                {MANUAL_SHEET_COPY_LABEL}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {copyMessage !== null ? (
        <p className="manual-sheet__copy" role="status">
          {copyMessage}
        </p>
      ) : null}
      <div className="manual-sheet__actions">
        <button
          type="button"
          className="desk-button desk-button--ghost manual-sheet__cancel"
          disabled={saving}
          onClick={requestExit}
        >
          Отмена
        </button>
        <button
          type="button"
          className="desk-button desk-button--sheet manual-sheet__save"
          disabled={saving}
          aria-busy={saving ? "true" : undefined}
          onClick={() => {
            void save();
          }}
        >
          Сохранить
        </button>
      </div>
      {confirmExit && dirty && !saving ? (
        <ConfirmBar
          message={MANUAL_SHEET_CONFIRM_EXIT_MESSAGE}
          confirmLabel={MANUAL_SHEET_CONFIRM_EXIT_SAVE}
          cancelLabel={MANUAL_SHEET_CONFIRM_EXIT_DISCARD}
          pending={saving}
          className="manual-sheet__confirm"
          onConfirm={() => {
            setConfirmExit(false);
            void save();
          }}
          onCancel={discardAndClose}
        />
      ) : null}
    </div>
  );
}
