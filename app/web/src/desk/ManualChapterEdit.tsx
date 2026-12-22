/**
 * Ручная правка главы и абзаца «Стола» без ИИ (specs/011-sofia-desk/spec.md
 * FR-8, design-system.md §6.7, §8.3, T-024).
 *
 * Верх «‹» и заголовок «Правка текста» / «Правка абзаца» даёт
 * `DeskOverlayStack`. Внутри — подзаголовок `<глава> · абзац N из M` для
 * абзаца или `<глава> · <N слов>` для всего текста, поле с placeholder
 * «Текст главы. Абзацы разделяйте пустой строкой…», внизу «Отмена» и
 * «Сохранить». Системная отмена Ctrl/Cmd+Z не перехватывается.
 *
 * Правка всего текста допускает пустое значение (глава становится пустой);
 * пустой/пробельный абзац при сохранении удаляет абзац (при единственном
 * абзаце глава тоже становится пустой). Выход («‹», «Отмена», Escape, фон,
 * Telegram BackButton) при изменённом тексте открывает панель «Сохранить
 * изменения?» с «Сохранить»/«Не сохранять»; введённый текст не теряется.
 *
 * Сохранение вызывает `PATCH /api/chapters/:chapterId/text` с `scope`
 * (`chapter`/`paragraph`), `expectedText`, `expectedUpdatedAt` и
 * `Idempotency-Key`. `409 chapter_changed` не перезаписывает данные молча:
 * показывается русская ошибка с «Повторить» (повтор сначала получает
 * актуальную версию главы и только потом отправляет текст) и «Скопировать
 * текст»; сеть/ошибка аналогично. Во время запроса кнопки заблокированы.
 * Успех — тост «Сохранено», обновление кэшей `chapter`/`structure`/`session`/
 * `search` и возврат в главу. ИИ/LLM/ASR не вызываются.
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
import type {
  ChapterTextEditRequest,
  ChapterTextEditResponse,
} from "@contracts";
import { ApiError } from "../api/client";
import { useChaptersApi } from "../api/context";
import { queryKeys } from "../api/query";
import { ConfirmBar } from "../components/ConfirmBar";
import { ErrorState, Loading } from "../components/States";
import { describeError, isNotFound } from "../lib/errors";
import { splitParagraphs } from "../lib/paragraphs";
import { newIdempotencyKey } from "../lib/uuid";
import { wordsLabel } from "../lib/words";
import { applyChapterEditSuccess } from "./chapterCache";
import { useDeskOverlays } from "./DeskOverlayStack";
import { DESK_LOCAL_SAVED_TOAST, useDeskOffline } from "./offline";

export const MANUAL_CHAPTER_TITLE = "Правка текста";
export const MANUAL_CHAPTER_PARAGRAPH_TITLE = "Правка абзаца";
export const MANUAL_CHAPTER_PLACEHOLDER =
  "Текст главы. Абзацы разделяйте пустой строкой…";
export const MANUAL_CHAPTER_SAVED_TOAST = "Сохранено";
export const MANUAL_CHAPTER_CONFIRM_EXIT_MESSAGE = "Сохранить изменения?";
export const MANUAL_CHAPTER_CONFIRM_EXIT_SAVE = "Сохранить";
export const MANUAL_CHAPTER_CONFIRM_EXIT_DISCARD = "Не сохранять";
export const MANUAL_CHAPTER_CONFLICT_MESSAGE =
  "Глава изменилась. Обновите её и повторите правку.";
export const MANUAL_CHAPTER_CONFLICT_HINT =
  "Ваш текст сохранён в поле. Нажмите «Повторить», чтобы сохранить его поверх актуальной версии, или скопируйте текст.";
export const MANUAL_CHAPTER_SAVE_FAILED_MESSAGE =
  "Не удалось сохранить главу. Попробуйте ещё раз.";
export const MANUAL_CHAPTER_REFRESH_FAILED_MESSAGE =
  "Не удалось получить актуальную версию главы. Попробуйте ещё раз.";
export const MANUAL_CHAPTER_COPY_DONE_MESSAGE = "Текст скопирован.";
export const MANUAL_CHAPTER_COPY_FAILED_MESSAGE =
  "Не удалось скопировать текст. Текст сохранён в поле.";
export const MANUAL_CHAPTER_LOAD_ERROR =
  "Не удалось загрузить главу. Попробуйте ещё раз.";
export const MANUAL_CHAPTER_LOADING = "Загрузка главы…";
export const MANUAL_CHAPTER_NOT_FOUND = "Не найдено.";
export const MANUAL_CHAPTER_NOT_FOUND_MESSAGE =
  "Глава не найдена среди ваших глав.";
export const MANUAL_CHAPTER_RETRY_LABEL = "Повторить";
export const MANUAL_CHAPTER_COPY_LABEL = "Скопировать текст";

/** Префикс id слоя ручной правки главы/абзаца в `DeskOverlayStack`. */
export const MANUAL_CHAPTER_OVERLAY_PREFIX = "manual-chapter:" as const;

export interface ManualChapterOverlayId {
  readonly chapterId: string;
  readonly paragraphIndex?: number | undefined;
}

/** id слоя: `manual-chapter:<chapterId>` или `manual-chapter:<chapterId>:<N>`. */
export function manualChapterOverlayId(
  chapterId: string,
  paragraphIndex?: number,
): string {
  return paragraphIndex === undefined
    ? `${MANUAL_CHAPTER_OVERLAY_PREFIX}${chapterId}`
    : `${MANUAL_CHAPTER_OVERLAY_PREFIX}${chapterId}:${paragraphIndex}`;
}

/** Разбирает id слоя ручной правки; невалидный — `null`. */
export function parseManualChapterOverlayId(
  overlayId: string,
): ManualChapterOverlayId | null {
  if (!overlayId.startsWith(MANUAL_CHAPTER_OVERLAY_PREFIX)) {
    return null;
  }
  const rest = overlayId.slice(MANUAL_CHAPTER_OVERLAY_PREFIX.length);
  const parts = rest.split(":");
  const chapterId = parts[0] ?? "";
  if (chapterId === "" || parts.length > 2) {
    return null;
  }
  const rawIndex = parts[1];
  if (rawIndex === undefined) {
    return { chapterId };
  }
  if (!/^\d+$/u.test(rawIndex)) {
    return null;
  }
  const paragraphIndex = Number(rawIndex);
  if (!Number.isSafeInteger(paragraphIndex)) {
    return null;
  }
  return { chapterId, paragraphIndex };
}

/** Подзаголовок правки абзаца: `<глава> · абзац N из M` (N — с 1). */
export function manualChapterParagraphSubtitle(
  chapterTitle: string,
  paragraphIndex: number,
  totalParagraphs: number,
): string {
  return `${chapterTitle} · абзац ${paragraphIndex + 1} из ${totalParagraphs}`;
}

/** Подзаголовок правки всего текста: `<глава>` и объём слов, если текст есть. */
export function manualChapterTextSubtitle(
  chapter: { readonly title: string; readonly text: string; readonly wordCount: number },
): string {
  return splitParagraphs(chapter.text).length > 0
    ? `${chapter.title} · ${wordsLabel(chapter.wordCount)}`
    : chapter.title;
}

export interface ChapterClipboard {
  writeText(text: string): Promise<void> | void;
}

type SaveErrorKind = "conflict" | "generic" | "not_found";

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

function isChapterChanged(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === "chapter_changed"
  );
}

function defaultClipboard(): ChapterClipboard | null {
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

export interface ManualChapterEditProps {
  readonly chapterId: string;
  /** id слоя в `DeskOverlayStack` (для проверки несохранённого выхода). */
  readonly overlayId: string;
  /** 0-основанный номер абзаца; без него правится весь текст главы. */
  readonly paragraphIndex?: number | undefined;
  /** Тост «Сохранено» (общий слот «Стола»). */
  readonly onToast?: ((text: string) => void) | undefined;
  /** Буфер обмена для «Скопировать текст»; по умолчанию `navigator.clipboard`. */
  readonly clipboard?: ChapterClipboard | null | undefined;
  /** Успешное сохранение (для будущих обновлений/интеграций). */
  readonly onSaved?: ((response: ChapterTextEditResponse) => void) | undefined;
}

export function ManualChapterEdit({
  chapterId,
  overlayId,
  paragraphIndex,
  onToast,
  clipboard,
  onSaved,
}: ManualChapterEditProps): ReactNode {
  const api = useChaptersApi();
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
  const paragraphSubtitleRef = useRef<string | null>(null);
  const textSubtitleRef = useRef<string | null>(null);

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
    queryKey: queryKeys.chapter(chapterId),
    queryFn: ({ signal }) => api.text(chapterId, { signal }),
    staleTime: 0,
  });
  const detail = detailQuery.data ?? null;

  // Заполняем поле один раз после первой загрузки: фоновое обновление главы
  // не должно затирать введённый пользователем текст.
  useEffect(() => {
    if (initializedRef.current || detail === null) {
      return;
    }
    const { chapter } = detail;
    const paragraphs = splitParagraphs(chapter.text);
    let initial = chapter.text;
    if (paragraphIndex !== undefined) {
      initial = paragraphs[paragraphIndex] ?? "";
      paragraphSubtitleRef.current = manualChapterParagraphSubtitle(
        chapter.title,
        paragraphIndex,
        paragraphs.length,
      );
    } else {
      textSubtitleRef.current = manualChapterTextSubtitle(chapter);
    }
    initializedRef.current = true;
    initialTextRef.current = initial;
    expectedRef.current = {
      text: chapter.text,
      updatedAt: chapter.updatedAt,
    };
    draftRef.current = initial;
    setDraft(initial);
  }, [detail, paragraphIndex]);

  const isDirtyNow = (): boolean => {
    const current = draftRef.current;
    const initial = initialTextRef.current;
    if (current === null || initial === null) {
      return false;
    }
    return normalizeNewlines(current) !== normalizeNewlines(initial);
  };

  // Панель «Сохранить изменения?» исчезает, если пользователь вернул текст
  // к исходному: выход снова становится обычным.
  useEffect(() => {
    if (confirmExit && !isDirtyNow()) {
      setConfirmExit(false);
    }
  }, [draft, confirmExit]);

  // Поле получает фокус после первичной загрузки текста (первый кадр — Loading,
  // поэтому `DeskOverlayStack` фокусирует кнопку «‹»): Ctrl/Cmd+Z сразу
  // работает в поле, а не в шапке.
  useEffect(() => {
    if (draft === null || autoFocusedRef.current) {
      return;
    }
    autoFocusedRef.current = true;
    inputRef.current?.focus();
  }, [draft]);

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
  }, [overlays, overlayId]);

  const copyDraftText = async (): Promise<void> => {
    const value = draftRef.current ?? "";
    const writer = clipboard === undefined ? defaultClipboard() : clipboard;
    if (writer === null) {
      if (mountedRef.current) {
        setCopyMessage(MANUAL_CHAPTER_COPY_FAILED_MESSAGE);
      }
      return;
    }
    try {
      await writer.writeText(value);
      if (mountedRef.current) {
        setCopyMessage(MANUAL_CHAPTER_COPY_DONE_MESSAGE);
      }
    } catch {
      if (mountedRef.current) {
        setCopyMessage(MANUAL_CHAPTER_COPY_FAILED_MESSAGE);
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
        const fresh = await api.text(chapterId);
        queryClient.setQueryData(queryKeys.chapter(chapterId), fresh);
        expected = {
          text: fresh.chapter.text,
          updatedAt: fresh.chapter.updatedAt,
        };
        expectedRef.current = expected;
      }
      phase = "save";
      if (expected === null) {
        throw new Error("expected version is not loaded");
      }
      const input: ChapterTextEditRequest =
        paragraphIndex === undefined
          ? {
              scope: "chapter",
              text,
              expectedText: expected.text,
              expectedUpdatedAt: expected.updatedAt,
            }
          : {
              scope: "paragraph",
              paragraphIndex,
              paragraphText: text,
              expectedText: expected.text,
              expectedUpdatedAt: expected.updatedAt,
            };
      const signature = JSON.stringify([
        input.scope,
        input.scope === "paragraph" ? input.paragraphIndex : null,
        input.scope === "paragraph" ? input.paragraphText : input.text,
        input.expectedText,
        input.expectedUpdatedAt,
      ]);
      if (attemptRef.current?.signature !== signature) {
        attemptRef.current = { signature, key: newIdempotencyKey() };
      }
      const key = attemptRef.current.key;
      let response: ChapterTextEditResponse;
      if (offline !== null) {
        const payload =
          input.scope === "chapter"
            ? {
                chapterId,
                scope: "chapter" as const,
                text: input.text,
                expectedText: input.expectedText,
                expectedUpdatedAt: input.expectedUpdatedAt,
              }
            : {
                chapterId,
                scope: "paragraph" as const,
                paragraphIndex: input.paragraphIndex,
                paragraphText: input.paragraphText,
                expectedText: input.expectedText,
                expectedUpdatedAt: input.expectedUpdatedAt,
              };
        const outcome = await offline.run<ChapterTextEditResponse>({
          kind: "chapterTextEdit",
          payload,
          idempotencyKey: key,
          run: () => api.editText(chapterId, input, key),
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
        response = await api.editText(chapterId, input, key);
      }
      attemptRef.current = null;
      applyChapterEditSuccess(queryClient, response);
      allowCloseRef.current = true;
      onSaved?.(response);
      onToast?.(MANUAL_CHAPTER_SAVED_TOAST);
      overlays.closeTop();
    } catch (failure) {
      if (!mountedRef.current) {
        return;
      }
      if (isNotFound(failure)) {
        setSaveError({
          kind: "not_found",
          message: MANUAL_CHAPTER_NOT_FOUND,
        });
      } else if (isChapterChanged(failure)) {
        const message =
          failure instanceof ApiError && failure.message.trim() !== ""
            ? failure.message
            : MANUAL_CHAPTER_CONFLICT_MESSAGE;
        setSaveError({ kind: "conflict", message });
      } else if (phase === "refresh") {
        // Не удалось получить актуальную версию: оставляем конфликтный
        // сценарий, чтобы «Повторить» снова запросил свежие данные, а не
        // отправлял старую версию.
        setSaveError({
          kind: "conflict",
          message: describeError(
            failure,
            MANUAL_CHAPTER_REFRESH_FAILED_MESSAGE,
          ),
        });
      } else {
        setSaveError({
          kind: "generic",
          message: describeError(failure, MANUAL_CHAPTER_SAVE_FAILED_MESSAGE),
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
  };

  if (detailQuery.isError && detail === null) {
    if (isNotFound(detailQuery.error)) {
      return (
        <ErrorState
          title={MANUAL_CHAPTER_NOT_FOUND}
          message={MANUAL_CHAPTER_NOT_FOUND_MESSAGE}
        />
      );
    }
    return (
      <ErrorState
        message={describeError(detailQuery.error, MANUAL_CHAPTER_LOAD_ERROR)}
        onRetry={() => {
          void detailQuery.refetch();
        }}
      />
    );
  }

  if (detail === null || draft === null) {
    return <Loading label={MANUAL_CHAPTER_LOADING} />;
  }

  const subtitle =
    paragraphIndex === undefined
      ? (textSubtitleRef.current ?? manualChapterTextSubtitle(detail.chapter))
      : (paragraphSubtitleRef.current ??
        manualChapterParagraphSubtitle(
          detail.chapter.title,
          paragraphIndex,
          splitParagraphs(detail.chapter.text).length,
        ));
  const dirty = isDirtyNow();

  return (
    <div
      className="manual-chapter"
      data-scope={paragraphIndex === undefined ? "chapter" : "paragraph"}
    >
      <p className="manual-chapter__sub">{subtitle}</p>
      <textarea
        ref={inputRef}
        className="desk-field__control manual-chapter__input"
        aria-label="Текст главы"
        data-autofocus="true"
        placeholder={MANUAL_CHAPTER_PLACEHOLDER}
        value={draft}
        onChange={handleChange}
        readOnly={saving}
        aria-describedby={saveError !== null ? errorId : undefined}
      />
      {saveError !== null ? (
        <div
          className="manual-chapter__error"
          id={errorId}
          role="alert"
          data-error-kind={saveError.kind}
        >
          <p className="manual-chapter__error-text">{saveError.message}</p>
          {saveError.kind === "conflict" ? (
            <p className="manual-chapter__error-hint">
              {MANUAL_CHAPTER_CONFLICT_HINT}
            </p>
          ) : null}
          <div className="manual-chapter__error-actions">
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
                {MANUAL_CHAPTER_RETRY_LABEL}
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
              {MANUAL_CHAPTER_COPY_LABEL}
            </button>
          </div>
        </div>
      ) : null}
      {copyMessage !== null ? (
        <p className="manual-chapter__copy" role="status">
          {copyMessage}
        </p>
      ) : null}
      <div className="manual-chapter__actions">
        <button
          type="button"
          className="desk-button desk-button--ghost manual-chapter__cancel"
          disabled={saving}
          onClick={requestExit}
        >
          Отмена
        </button>
        <button
          type="button"
          className="desk-button desk-button--sheet manual-chapter__save"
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
          message={MANUAL_CHAPTER_CONFIRM_EXIT_MESSAGE}
          confirmLabel={MANUAL_CHAPTER_CONFIRM_EXIT_SAVE}
          cancelLabel={MANUAL_CHAPTER_CONFIRM_EXIT_DISCARD}
          pending={saving}
          className="manual-chapter__confirm"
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
