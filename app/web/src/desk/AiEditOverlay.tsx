/**
 * Оверлей «ИИ-правка» главы «Стола» (specs/011-sofia-desk/spec.md FR-9,
 * design-system.md §6.8, §8.2, T-025).
 *
 * Верх «‹» и «ИИ-правка» даёт `DeskOverlayStack`. Внутри — сегмент
 * «Голосом»/«Текстом», поле «Что изменить? Например: сократи первый абзац»
 * (или запись голосовой инструкции), карточка «До»/«После» с текстом
 * затронутого абзаца и внизу «Отмена»/«Применить». Пустая глава или
 * отсутствующий абзац показывают «В главе пока нечего править» и не тратят
 * запрос.
 *
 * Сохранены существующие контракты `POST /api/edits/text|audio` с
 * `paragraphIndex`/`X-Edit-Paragraph-Index`, `Idempotency-Key` на попытку и
 * повтором с тем же ключом, `POST /api/edits/:id/apply|reject` и
 * `POST /api/edits/undo`. Книга и глава активируются перед правкой
 * (`books.activate → chapters.activate`), иначе сервер ищет активную главу в
 * другой книге. Ошибки `409 edit_stale`, `edit_already_decided`,
 * `no_active_chapter`, `nothing_to_undo`, `chapter_changed`, сеть и `503`
 * показываются русским текстом с «Повторить», не теряя инструкцию и
 * предпросмотр. «Применить» кладёт обновлённую главу в кэши и возвращает в
 * главу с тостом «Глава поправлена» + «Отменить» (6,5 с); «Отменить» вызывает
 * `POST /api/edits/undo` и обновляет главу/структуру. Разметка — только
 * React-узлы, без небезопасной вставки HTML.
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ChapterStructure,
  EditPreviewResponse,
} from "@contracts";
import { ApiError } from "../api/client";
import { useBooksApi, useChaptersApi, useEditsApi } from "../api/context";
import { EDITS_AUDIO_PATH } from "../api/edits";
import { queryKeys } from "../api/query";
import {
  audioUploader,
  type AudioUploader,
  type UploadHandle,
  type UploadRequestOptions,
} from "../api/upload";
import { Icon } from "../components/Icon";
import { ErrorState, Loading } from "../components/States";
import { SegmentedTabs, TabsPanel } from "../components/Tabs";
import { TOAST_ACTION_DURATION_MS, type ToastMessage } from "../components/ToastHost";
import { Waveform } from "../components/Waveform";
import { putActivatedBook } from "../lib/books-cache";
import {
  forgetEditChapter,
  forgetEditScope,
  readEditChapter,
  readEditScope,
  rememberEditChapter,
  rememberEditScope,
} from "../lib/edit-chapter";
import { describeError, isNotFound } from "../lib/errors";
import { PATHS } from "../paths";
import { splitParagraphs } from "../lib/paragraphs";
import { isUuid, newIdempotencyKey } from "../lib/uuid";
import {
  EDIT_INSTRUCTION_MAX_LENGTH,
  validateEditInstruction,
} from "../lib/validation";
import {
  createVoiceRecorder,
  formatRecordingTime,
  RecordingError,
  type RecordedClip,
  type VoiceRecorder,
} from "../media/recorder";
import type { MicrophoneSession } from "../media/microphoneSession";
import { useMicrophoneSession } from "../media/microphoneContext";
import { applyAiEditedChapter } from "./chapterCache";
import { useDeskOverlays } from "./DeskOverlayStack";

export const AI_EDIT_TAB_VOICE = "Голосом";
export const AI_EDIT_TAB_TEXT = "Текстом";
export const AI_EDIT_PLACEHOLDER =
  "Что изменить? Например: сократи первый абзац";
export const AI_EDIT_FIELD_LABEL = "Что изменить в главе";
export const AI_EDIT_BEFORE_LABEL = "До";
export const AI_EDIT_AFTER_LABEL = "После";
export const AI_EDIT_CANCEL_LABEL = "Отмена";
export const AI_EDIT_APPLY_LABEL = "Применить";
export const AI_EDIT_EMPTY = "В главе пока нечего править";
export const AI_EDIT_RECORD_START = "Начать запись";
export const AI_EDIT_RECORD_STOP = "Остановить и отправить";
export const AI_EDIT_RECORD_CANCEL = "Отменить запись";
export const AI_EDIT_RETRY_LABEL = "Повторить";
export const AI_EDIT_REBUILD_LABEL = "Построить правку заново";
export const AI_EDIT_APPLIED_TOAST = "Глава поправлена";
export const AI_EDIT_UNDO_LABEL = "Отменить";
export const AI_EDIT_UNDO_DONE_TOAST = "Правка отменена";
export const AI_EDIT_LOADING = "Загрузка главы…";
export const AI_EDIT_ACTIVATING = "Выбираю главу…";
export const AI_EDIT_LOAD_ERROR =
  "Не удалось загрузить главу. Попробуйте ещё раз.";
export const AI_EDIT_NOT_FOUND = "Не найдено.";
export const AI_EDIT_NOT_FOUND_MESSAGE =
  "Глава не найдена среди ваших глав.";
export const AI_EDIT_PREVIEW_LOADING = "Загружаю предпросмотр…";
export const AI_EDIT_PREVIEW_LOAD_ERROR =
  "Не удалось загрузить предпросмотр. Попробуйте ещё раз.";
export const AI_EDIT_PREVIEW_NOT_FOUND_MESSAGE =
  "Правка не найдена среди ваших правок.";
export const AI_EDIT_ACTIVATE_FAILED =
  "Не удалось выбрать главу. Попробуйте ещё раз.";
export const AI_EDIT_VOICE_FAILED =
  "Не удалось отправить запись. Попробуйте ещё раз.";
export const AI_EDIT_TEXT_FAILED =
  "Не удалось отправить инструкцию. Попробуйте ещё раз.";
export const AI_EDIT_APPLY_FAILED =
  "Не удалось применить правку. Попробуйте ещё раз.";
export const AI_EDIT_REJECT_FAILED =
  "Не удалось отменить правку. Попробуйте ещё раз.";
export const AI_EDIT_UNDO_FAILED =
  "Не удалось отменить правку. Попробуйте ещё раз.";
export const AI_EDIT_SENDING = "Готовлю правку…";
export const AI_EDIT_PROPOSE_TITLE = "Не удалось построить правку";
export const AI_EDIT_DECISION_TITLE = "Не удалось завершить правку";
export const AI_EDIT_BUSY_MESSAGE = "Дождитесь окончания обработки.";
export const AI_EDIT_UNAVAILABLE =
  "Запись голоса недоступна. Опишите правку текстом — так тоже работает.";
export const AI_EDIT_START_FAILED_TITLE = "Не удалось начать запись";
/**
 * Потолок длительности голосовой инструкции — серверный лимит 3600 с
 * (`MAX_VOICE_DURATION_SEC`); жёсткого лимита 10 минут и предупреждений нет.
 */
export const AI_EDIT_MAX_DURATION_SEC = 60 * 60;
export const AI_EDIT_RECORDING_CANCELLED = "Запись отменена.";
export const AI_EDIT_STALE_MESSAGE =
  "Глава изменилась после предпросмотра. Постройте правку заново.";
export const AI_EDIT_ALREADY_DECIDED_MESSAGE = "Решение по правке уже принято.";
export const AI_EDIT_CHAPTER_CHANGED_MESSAGE =
  "Глава изменилась после правки. Отмена невозможна.";
export const AI_EDIT_NOTHING_TO_UNDO_MESSAGE = "Нечего отменять.";
export const AI_EDIT_NO_ACTIVE_CHAPTER_MESSAGE = "Сначала выберите главу.";
export const AI_EDIT_NOT_ACTIVE_CHAPTER_MESSAGE =
  "Правка относится к другой главе. Выберите её и повторите.";

/** id оверлея возобновлённой ИИ-правки по `editId` (T-033). */
export const AI_EDIT_PREVIEW_OVERLAY_PREFIX = "ai-edit-preview:" as const;

export function aiEditPreviewOverlayId(editId: string): string {
  return `${AI_EDIT_PREVIEW_OVERLAY_PREFIX}${editId}`;
}

export function parseAiEditPreviewOverlayId(overlayId: string): string | null {
  if (!overlayId.startsWith(AI_EDIT_PREVIEW_OVERLAY_PREFIX)) {
    return null;
  }
  const editId = overlayId.slice(AI_EDIT_PREVIEW_OVERLAY_PREFIX.length);
  return isUuid(editId) ? editId : null;
}

/** Пуш тоста в общий слот «Стола» (id и таймер ведёт `ToastHost`). */
export type PushAiEditToast = (toast: Omit<ToastMessage, "id">) => void;

type EditMode = "voice" | "text";
type SendingKind = "audio" | "text";

interface PendingClip {
  readonly clip: RecordedClip;
  readonly durationSec: number;
}

interface ActionFailure {
  readonly action: "apply" | "reject";
  readonly message: string;
}

export interface AiEditOverlayProps {
  /** Глава правки; при возобновлении по `editId` подсказка из сессии. */
  readonly chapterId?: string | undefined;
  /**
   * Возобновление сохранённой правки (`/edits/:editId`): оверлей читает
   * `GET /api/edits/:editId` и показывает предпросмотр «До»/«После».
   */
  readonly editId?: string | undefined;
  /** id слоя в `DeskOverlayStack` (проверка закрытия при предпросмотре). */
  readonly overlayId: string;
  /** 0-основанный номер абзаца; без него правится глава целиком. */
  readonly paragraphIndex?: number | undefined;
  /** Порт записи голосовой инструкции (подменяется в тестах/e2e). */
  readonly recorder?: VoiceRecorder | undefined;
  /** Общий на сеанс микрофон; по умолчанию — сеанс TMA из провайдера. */
  readonly microphone?: MicrophoneSession | undefined;
  /** Загрузчик аудио инструкции (подменяется в тестах/e2e). */
  readonly uploader?: AudioUploader | undefined;
  /** Общий слот тостов «Стола»: «Глава поправлена» + «Отменить» (6,5 с). */
  readonly pushToast?: PushAiEditToast | undefined;
  /** Переход по маршруту (отказ/повтор из `/edits/:editId`); вне Router — нет. */
  readonly onNavigate?: ((path: string) => void) | undefined;
}

function isAborted(error: unknown): boolean {
  return error instanceof ApiError && error.code === "aborted";
}

/** `409 busy` даёт русскую подсказку; остальное — текст API или запасной. */
function describeEditError(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.status === 409 && error.code === "busy") {
    return AI_EDIT_BUSY_MESSAGE;
  }
  return describeError(error, fallback);
}

/** Русские тексты решений `apply`/`reject` по кодам доменных ошибок. */
function describeDecisionError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === "edit_stale") {
      return error.message.trim() !== "" ? error.message : AI_EDIT_STALE_MESSAGE;
    }
    if (error.code === "edit_already_decided") {
      return error.message.trim() !== ""
        ? error.message
        : AI_EDIT_ALREADY_DECIDED_MESSAGE;
    }
    if (error.code === "edit_not_active_chapter") {
      return error.message.trim() !== ""
        ? error.message
        : AI_EDIT_NOT_ACTIVE_CHAPTER_MESSAGE;
    }
    if (error.code === "no_active_chapter") {
      return error.message.trim() !== ""
        ? error.message
        : AI_EDIT_NO_ACTIVE_CHAPTER_MESSAGE;
    }
  }
  return describeError(error, fallback);
}

/** Русский текст отказа отмены (`nothing_to_undo`/`chapter_changed`/нет главы). */
function describeUndoError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.message.trim() !== "") {
      return error.message;
    }
    if (error.code === "chapter_changed") {
      return AI_EDIT_CHAPTER_CHANGED_MESSAGE;
    }
    if (error.code === "nothing_to_undo") {
      return AI_EDIT_NOTHING_TO_UNDO_MESSAGE;
    }
    if (error.code === "no_active_chapter") {
      return AI_EDIT_NO_ACTIVE_CHAPTER_MESSAGE;
    }
  }
  return describeError(error, AI_EDIT_UNDO_FAILED);
}

export function AiEditOverlay(props: AiEditOverlayProps): ReactNode {
  if (props.editId !== undefined) {
    return <AiEditPreviewOverlay {...props} editId={props.editId} />;
  }
  if (props.chapterId === undefined) {
    return (
      <ErrorState
        title={AI_EDIT_NOT_FOUND}
        message={AI_EDIT_NOT_FOUND_MESSAGE}
      />
    );
  }
  return <AiEditOverlayEditor {...props} chapterId={props.chapterId} />;
}

function AiEditOverlayEditor({
  chapterId,
  overlayId,
  paragraphIndex,
  recorder: recorderProp,
  microphone: microphoneProp,
  uploader: uploaderProp,
  pushToast,
}: AiEditOverlayProps & { readonly chapterId: string }): ReactNode {
  const booksApi = useBooksApi();
  const chaptersApi = useChaptersApi();
  const editsApi = useEditsApi();
  const queryClient = useQueryClient();
  const overlays = useDeskOverlays();
  const session = useMicrophoneSession();
  const recorder = useMemo(
    () =>
      recorderProp ??
      createVoiceRecorder({ microphone: microphoneProp ?? session }),
    [recorderProp, microphoneProp, session],
  );
  const uploader = uploaderProp ?? audioUploader;
  const errorFieldId = useId();

  const [mode, setMode] = useState<EditMode>("voice");
  const [isRecording, setIsRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [sending, setSending] = useState<SendingKind | null>(null);
  const [progress, setProgress] = useState(0);
  const [text, setText] = useState("");
  const [textError, setTextError] = useState<string | null>(null);
  const [textServerError, setTextServerError] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [microphoneError, setMicrophoneError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(() =>
    recorder.supported ? null : AI_EDIT_UNAVAILABLE,
  );
  const [preview, setPreview] = useState<EditPreviewResponse | null>(null);
  const [actionFailure, setActionFailure] = useState<ActionFailure | null>(null);
  const [applying, setApplying] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [activated, setActivated] = useState(false);
  const [activationError, setActivationError] = useState<unknown>(null);

  const mountedRef = useRef(true);
  const startedAtRef = useRef(0);
  const startingRef = useRef(false);
  const stoppingRef = useRef(false);
  const busyRef = useRef(false);
  const clipRef = useRef<PendingClip | null>(null);
  const audioKeyRef = useRef<string | null>(null);
  const textKeyRef = useRef<string | null>(null);
  const uploadHandleRef = useRef<UploadHandle<unknown> | null>(null);
  const textAbortRef = useRef<AbortController | null>(null);
  const activationRequestedRef = useRef(false);
  const activationLoadingRef = useRef(false);
  const previewRef = useRef<EditPreviewResponse | null>(null);
  /** `editId`, чей `reject` уже отправлен из `clearPreview` (без дублей). */
  const clearedEditIdsRef = useRef<Set<string>>(new Set());
  const applyingRef = useRef(false);
  const rejectingRef = useRef(false);
  const allowCloseRef = useRef(false);
  const undoingRef = useRef(false);

  previewRef.current = preview;

  const chapterQuery = useQuery({
    queryKey: queryKeys.chapter(chapterId),
    queryFn: ({ signal }) => chaptersApi.text(chapterId, { signal }),
    staleTime: 0,
  });

  const data = chapterQuery.data ?? null;
  const paragraphs = data === null ? [] : splitParagraphs(data.chapter.text);
  const noTarget =
    data !== null &&
    (paragraphs.length === 0 ||
      (paragraphIndex !== undefined && paragraphs[paragraphIndex] === undefined));
  const noTargetRef = useRef(noTarget);
  noTargetRef.current = noTarget;
  const paragraphIndexRef = useRef(paragraphIndex);
  paragraphIndexRef.current = paragraphIndex;
  const pushToastRef = useRef(pushToast);
  useEffect(() => {
    pushToastRef.current = pushToast;
  }, [pushToast]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recorder.cancel();
      uploadHandleRef.current?.abort();
      uploadHandleRef.current = null;
      textAbortRef.current?.abort();
      textAbortRef.current = null;
    };
  }, [recorder]);

  const runActivation = useCallback(async (): Promise<void> => {
    if (activationLoadingRef.current) {
      return;
    }
    const current = chapterQuery.data;
    if (!current) {
      return;
    }
    activationLoadingRef.current = true;
    if (mountedRef.current) {
      setActivationError(null);
      setActivated(false);
      setVoiceError(null);
      setNotice(null);
    }
    try {
      if (!current.book.isActive) {
        const activatedBook = await booksApi.activate(current.book.id);
        putActivatedBook(queryClient, activatedBook);
      }
      const response = await chaptersApi.activate(chapterId);
      queryClient.setQueryData<ChapterStructure>(
        queryKeys.structure(response.structure.book.id),
        response.structure,
      );
      if (mountedRef.current) {
        setActivated(true);
        setActivationError(null);
      } else {
        // Активация завершилась после закрытия: состояние обновлять не нужно.
      }
    } catch (failure) {
      if (mountedRef.current) {
        setActivationError(failure);
      }
    } finally {
      activationLoadingRef.current = false;
    }
  }, [booksApi, chapterId, chapterQuery.data, chaptersApi, queryClient]);

  // Книга → глава: делаем главу активной один раз после чтения, до любых
  // запросов правки, иначе сервер ищет активную главу в другой книге.
  useEffect(() => {
    if (!chapterQuery.isSuccess || activationRequestedRef.current) {
      return;
    }
    activationRequestedRef.current = true;
    void runActivation();
  }, [chapterQuery.isSuccess, runActivation]);

  useEffect(() => {
    if (!isRecording) {
      return;
    }
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAtRef.current) / 1000);
      setElapsedSec(Math.max(0, elapsed));
    }, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [isRecording]);

  const clearPreview = useCallback((): void => {
    const current = previewRef.current;
    if (current === null) {
      return;
    }
    previewRef.current = null;
    setPreview(null);
    setActionFailure(null);
    // Старый `proposed` отклоняем на сервере, чтобы он не висел в статусе
    // `proposed`. Повторный `reject` для того же `editId` не отправляется, а
    // ошибка/сеть фонового отказа не блокирует новую инструкцию и запись:
    // локальный предпросмотр уже сброшен, сервер сам истечёт по TTL.
    if (clearedEditIdsRef.current.has(current.editId)) {
      return;
    }
    clearedEditIdsRef.current.add(current.editId);
    try {
      void editsApi.reject(current.editId).catch(() => undefined);
    } catch {
      // Синхронный сбой адаптера не должен ломать ввод/новую запись.
    }
  }, [editsApi]);

  const failRequest = useCallback(
    (failure: unknown, kind: SendingKind): void => {
      if (!mountedRef.current) {
        return;
      }
      if (isAborted(failure)) {
        clipRef.current = null;
        audioKeyRef.current = null;
        setVoiceError(null);
        setNotice(AI_EDIT_RECORDING_CANCELLED);
        return;
      }
      // Устаревший номер абзаца: глава изменилась — обновляем её, не теряя
      // введённую инструкцию и тот же ключ попытки.
      if (
        failure instanceof ApiError &&
        failure.status === 400 &&
        failure.code === "invalid_paragraph"
      ) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.chapter(chapterId),
        });
      }
      const message = describeEditError(
        failure,
        kind === "audio" ? AI_EDIT_VOICE_FAILED : AI_EDIT_TEXT_FAILED,
      );
      if (kind === "audio") {
        setVoiceError(message);
      } else {
        setTextServerError(message);
      }
    },
    [chapterId, queryClient],
  );

  const sendClip = useCallback(
    (pending: PendingClip): void => {
      if (busyRef.current || noTargetRef.current) {
        return;
      }
      busyRef.current = true;
      const key = audioKeyRef.current ?? newIdempotencyKey();
      audioKeyRef.current = key;
      setSending("audio");
      setProgress(0);
      setVoiceError(null);
      setNotice(null);
      setActionFailure(null);

      const currentParagraph = paragraphIndexRef.current;
      const request: UploadRequestOptions = {
        path: EDITS_AUDIO_PATH,
        audio: pending.clip.blob,
        contentType: pending.clip.contentType,
        durationSec: pending.durationSec,
        idempotencyKey: key,
        ...(currentParagraph === undefined
          ? {}
          : { paragraphIndex: currentParagraph }),
        onProgress: (next) => {
          if (mountedRef.current) {
            setProgress(next.percent);
          }
        },
      };
      const handle = uploader.upload<EditPreviewResponse>(request);
      uploadHandleRef.current = handle;

      handle.promise.then(
        (response) => {
          uploadHandleRef.current = null;
          busyRef.current = false;
          if (!mountedRef.current) {
            return;
          }
          setSending(null);
          setProgress(0);
          clipRef.current = null;
          audioKeyRef.current = null;
          setVoiceError(null);
          setActionFailure(null);
          rememberEditChapter(response.editId, chapterId);
          rememberEditScope(response.editId, paragraphIndexRef.current);
          previewRef.current = response;
          setPreview(response);
        },
        (failure: unknown) => {
          uploadHandleRef.current = null;
          busyRef.current = false;
          if (!mountedRef.current) {
            return;
          }
          setSending(null);
          setProgress(0);
          failRequest(failure, "audio");
        },
      );
    },
    [chapterId, failRequest, uploader],
  );

  const stopRecording = useCallback(async (): Promise<void> => {
    if (stoppingRef.current) {
      return;
    }
    stoppingRef.current = true;
    const measured = Math.floor((Date.now() - startedAtRef.current) / 1000);
    const durationSec = Math.min(
      AI_EDIT_MAX_DURATION_SEC,
      Math.max(1, measured),
    );
    setIsRecording(false);
    setElapsedSec(0);

    let clip: RecordedClip;
    try {
      clip = await recorder.stop();
    } catch (failure) {
      stoppingRef.current = false;
      if (mountedRef.current) {
        setVoiceError(
          failure instanceof RecordingError ? failure.message : AI_EDIT_VOICE_FAILED,
        );
      }
      return;
    }
    stoppingRef.current = false;
    if (busyRef.current || noTargetRef.current) {
      return;
    }
    const pending: PendingClip = { clip, durationSec };
    clipRef.current = pending;
    sendClip(pending);
  }, [recorder, sendClip]);

  const startRecording = useCallback(async (): Promise<void> => {
    if (
      busyRef.current ||
      startingRef.current ||
      applyingRef.current ||
      rejectingRef.current ||
      noTargetRef.current
    ) {
      return;
    }
    startingRef.current = true;
    stoppingRef.current = false;
    setVoiceError(null);
    setMicrophoneError(null);
    setNotice(null);
    clearPreview();
    clipRef.current = null;
    audioKeyRef.current = null;
    setProgress(0);

    if (!recorder.supported) {
      startingRef.current = false;
      setUnavailable(AI_EDIT_UNAVAILABLE);
      return;
    }

    setStarting(true);
    try {
      await recorder.start();
    } catch (failure) {
      startingRef.current = false;
      if (mountedRef.current) {
        setStarting(false);
        setMicrophoneError(
          failure instanceof RecordingError && failure.message.trim() !== ""
            ? failure.message
            : AI_EDIT_VOICE_FAILED,
        );
      }
      return;
    }
    startingRef.current = false;
    if (!mountedRef.current) {
      recorder.cancel();
      return;
    }
    setStarting(false);
    setUnavailable(null);
    setMicrophoneError(null);
    startedAtRef.current = Date.now();
    setElapsedSec(0);
    setIsRecording(true);
  }, [clearPreview, recorder]);

  const cancelRecording = useCallback((): void => {
    recorder.cancel();
    setIsRecording(false);
    setElapsedSec(0);
    clipRef.current = null;
    audioKeyRef.current = null;
    setVoiceError(null);
    setMicrophoneError(null);
    setNotice(AI_EDIT_RECORDING_CANCELLED);
  }, [recorder]);

  const submitText = useCallback(async (): Promise<void> => {
    if (
      busyRef.current ||
      applyingRef.current ||
      rejectingRef.current ||
      noTargetRef.current
    ) {
      return;
    }
    if (previewRef.current !== null) {
      return;
    }
    const validation = validateEditInstruction(text);
    if (!validation.ok) {
      setTextError(validation.error);
      return;
    }
    setTextError(null);
    busyRef.current = true;
    const key = textKeyRef.current ?? newIdempotencyKey();
    textKeyRef.current = key;
    const controller = new AbortController();
    textAbortRef.current = controller;
    setSending("text");
    setTextServerError(null);
    setNotice(null);
    setActionFailure(null);
    try {
      const currentParagraph = paragraphIndexRef.current;
      const response = await editsApi.proposeText(validation.value, key, {
        signal: controller.signal,
        ...(currentParagraph === undefined
          ? {}
          : { paragraphIndex: currentParagraph }),
      });
      textKeyRef.current = null;
      if (mountedRef.current) {
        setVoiceError(null);
        setActionFailure(null);
        rememberEditChapter(response.editId, chapterId);
        rememberEditScope(response.editId, paragraphIndexRef.current);
        previewRef.current = response;
        setPreview(response);
      }
    } catch (failure) {
      if (!mountedRef.current) {
        return;
      }
      failRequest(failure, "text");
    } finally {
      if (textAbortRef.current === controller) {
        textAbortRef.current = null;
      }
      busyRef.current = false;
      if (mountedRef.current) {
        setSending(null);
      }
    }
  }, [chapterId, editsApi, failRequest, text]);

  const retryVoice = useCallback((): void => {
    const pending = clipRef.current;
    if (pending) {
      sendClip(pending);
    }
  }, [sendClip]);

  const retryText = useCallback((): void => {
    void submitText();
  }, [submitText]);

  const rebuildPreview = useCallback((): void => {
    if (applyingRef.current || rejectingRef.current) {
      return;
    }
    clearPreview();
    setTextServerError(null);
    setVoiceError(null);
    setNotice(null);
  }, [clearPreview]);

  const runUndo = useCallback(async (): Promise<void> => {
    if (undoingRef.current) {
      return;
    }
    undoingRef.current = true;
    try {
      const response = await editsApi.undo();
      applyAiEditedChapter(queryClient, response.chapter);
      pushToastRef.current?.({ text: AI_EDIT_UNDO_DONE_TOAST });
    } catch (failure) {
      pushToastRef.current?.({
        tone: "error",
        text: describeUndoError(failure),
      });
    } finally {
      undoingRef.current = false;
    }
  }, [editsApi, queryClient]);

  const runApply = useCallback(async (): Promise<void> => {
    const current = previewRef.current;
    if (
      current === null ||
      applyingRef.current ||
      rejectingRef.current ||
      noTargetRef.current
    ) {
      return;
    }
    applyingRef.current = true;
    setApplying(true);
    setActionFailure(null);
    try {
      const response = await editsApi.apply(current.editId);
      applyAiEditedChapter(queryClient, response.chapter);
      forgetEditChapter(current.editId);
      forgetEditScope(current.editId);
      queryClient.removeQueries({ queryKey: queryKeys.edit(current.editId) });
      allowCloseRef.current = true;
      if (mountedRef.current) {
        previewRef.current = null;
        setPreview(null);
      }
      pushToastRef.current?.({
        text: AI_EDIT_APPLIED_TOAST,
        actionLabel: AI_EDIT_UNDO_LABEL,
        durationMs: TOAST_ACTION_DURATION_MS,
        onAction: () => {
          void runUndo();
        },
      });
      overlays.closeTop();
    } catch (failure) {
      if (mountedRef.current) {
        setActionFailure({
          action: "apply",
          message: describeDecisionError(failure, AI_EDIT_APPLY_FAILED),
        });
      }
    } finally {
      applyingRef.current = false;
      if (mountedRef.current) {
        setApplying(false);
      }
    }
  }, [editsApi, overlays, queryClient, runUndo]);

  const runReject = useCallback(async (): Promise<void> => {
    const current = previewRef.current;
    if (current === null || applyingRef.current || rejectingRef.current) {
      return;
    }
    rejectingRef.current = true;
    setRejecting(true);
    setActionFailure(null);
    try {
      await editsApi.reject(current.editId);
      forgetEditChapter(current.editId);
      forgetEditScope(current.editId);
      queryClient.removeQueries({ queryKey: queryKeys.edit(current.editId) });
      allowCloseRef.current = true;
      if (mountedRef.current) {
        previewRef.current = null;
        setPreview(null);
      }
      overlays.closeTop();
    } catch (failure) {
      if (mountedRef.current) {
        setActionFailure({
          action: "reject",
          message: describeDecisionError(failure, AI_EDIT_REJECT_FAILED),
        });
      }
    } finally {
      rejectingRef.current = false;
      if (mountedRef.current) {
        setRejecting(false);
      }
    }
  }, [editsApi, overlays]);

  const retryApply = useCallback((): void => {
    void runApply();
  }, [runApply]);

  const retryReject = useCallback((): void => {
    void runReject();
  }, [runReject]);

  const requestCancel = useCallback((): void => {
    if (applyingRef.current || rejectingRef.current) {
      return;
    }
    if (previewRef.current !== null) {
      void runReject();
      return;
    }
    allowCloseRef.current = true;
    overlays.closeTop();
  }, [overlays, runReject]);

  // Закрытие («‹», Escape, фон, BackButton) при предпросмотре сначала
  // отклоняет план (`reject`), а во время решения слой не закрывается, чтобы
  // ошибка и введённая инструкция не терялись.
  useEffect(() => {
    overlays.setBeforeClose(overlayId, () => {
      if (allowCloseRef.current) {
        return true;
      }
      if (applyingRef.current || rejectingRef.current) {
        return false;
      }
      if (previewRef.current !== null) {
        void runReject();
        return false;
      }
      return true;
    });
    return () => {
      overlays.setBeforeClose(overlayId, null);
    };
  }, [overlays, overlayId, runReject]);

  const handleTextChange = (value: string): void => {
    setText(value);
    setTextError(null);
    setTextServerError(null);
    setVoiceError(null);
    setNotice(null);
    // Инструкция изменилась — это новая попытка, а не повтор с тем же ключом.
    textKeyRef.current = null;
    clearPreview();
  };

  const busy = sending !== null || starting || isRecording;
  const decisionPending = applying || rejecting;
  const canRetryVoice = voiceError !== null && clipRef.current !== null;
  const canRetryText = textServerError !== null && text.trim() !== "";

  const handlePrimary = (): void => {
    if (decisionPending || sending !== null || noTarget) {
      return;
    }
    if (previewRef.current !== null) {
      void runApply();
      return;
    }
    if (mode === "text") {
      void submitText();
    }
  };

  const primaryDisabled =
    noTarget ||
    decisionPending ||
    sending !== null ||
    (previewRef.current === null && (mode !== "text" || busy));

  if (chapterQuery.isError && data === null) {
    if (isNotFound(chapterQuery.error)) {
      return (
        <ErrorState
          title={AI_EDIT_NOT_FOUND}
          message={AI_EDIT_NOT_FOUND_MESSAGE}
        />
      );
    }
    return (
      <ErrorState
        message={describeError(chapterQuery.error, AI_EDIT_LOAD_ERROR)}
        onRetry={() => {
          void chapterQuery.refetch();
        }}
      />
    );
  }

  if (data === null) {
    return <Loading label={AI_EDIT_LOADING} />;
  }

  if (activationError !== null && !activated) {
    if (isNotFound(activationError)) {
      return (
        <ErrorState
          title={AI_EDIT_NOT_FOUND}
          message={AI_EDIT_NOT_FOUND_MESSAGE}
        />
      );
    }
    return (
      <ErrorState
        message={describeError(activationError, AI_EDIT_ACTIVATE_FAILED)}
        onRetry={() => {
          void runActivation();
        }}
      />
    );
  }

  if (!activated) {
    return <Loading label={AI_EDIT_ACTIVATING} />;
  }

  if (noTarget) {
    return (
      <div className="ai-edit" data-stage="empty">
        <p className="ai-edit__empty" role="status">
          {AI_EDIT_EMPTY}
        </p>
        <div className="ai-edit__actions">
          <button
            type="button"
            className="desk-button desk-button--ghost ai-edit__cancel"
            onClick={requestCancel}
          >
            {AI_EDIT_CANCEL_LABEL}
          </button>
          <button
            type="button"
            className="desk-button desk-button--sheet ai-edit__apply"
            disabled
          >
            {AI_EDIT_APPLY_LABEL}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="ai-edit"
      data-stage={preview !== null ? "preview" : "instruction"}
    >
      <SegmentedTabs
        className="ai-edit__segments"
        items={[
          { id: "voice", label: AI_EDIT_TAB_VOICE },
          { id: "text", label: AI_EDIT_TAB_TEXT },
        ]}
        value={mode}
        onChange={(next) => {
          setMode(next === "text" ? "text" : "voice");
        }}
        ariaLabel="Способ инструкции"
      >
        <TabsPanel tabId="voice" className="ai-edit__panel ai-edit__panel--voice">
          {unavailable !== null ? (
            <p className="ai-edit__hint" role="status">
              {unavailable}
            </p>
          ) : null}
          {microphoneError !== null ? (
            <ErrorState
              title={AI_EDIT_START_FAILED_TITLE}
              message={microphoneError}
              onRetry={() => {
                void startRecording();
              }}
              retryLabel={AI_EDIT_RETRY_LABEL}
            />
          ) : null}
          <Waveform active={isRecording} className="ai-edit__waveform" />
          {isRecording ? (
            <p
              className="ai-edit__timer"
              role="timer"
              aria-live="off"
              aria-label="Длительность записи"
            >
              {formatRecordingTime(elapsedSec)}
            </p>
          ) : null}
          {isRecording ? (
            <div className="ai-edit__row">
              <button
                type="button"
                className="desk-button desk-button--sheet"
                disabled={decisionPending || sending !== null}
                onClick={() => {
                  void stopRecording();
                }}
              >
                {AI_EDIT_RECORD_STOP}
              </button>
              <button
                type="button"
                className="desk-button desk-button--ghost"
                disabled={decisionPending}
                onClick={cancelRecording}
              >
                {AI_EDIT_RECORD_CANCEL}
              </button>
            </div>
          ) : microphoneError !== null ? null : (
            <button
              type="button"
              className="desk-button desk-button--sheet ai-edit__record"
              disabled={
                busy || sending !== null || unavailable !== null || decisionPending
              }
              aria-busy={starting ? "true" : undefined}
              onClick={() => {
                void startRecording();
              }}
            >
              <Icon name="mic" />
              {AI_EDIT_RECORD_START}
            </button>
          )}
          {notice !== null ? (
            <p className="ai-edit__hint" role="status">
              {notice}
            </p>
          ) : null}
          {voiceError !== null ? (
            <ErrorState
              title={AI_EDIT_PROPOSE_TITLE}
              message={voiceError}
              {...(canRetryVoice
                ? { onRetry: retryVoice, retryLabel: AI_EDIT_RETRY_LABEL }
                : {})}
            />
          ) : null}
        </TabsPanel>

        <TabsPanel tabId="text" className="ai-edit__panel ai-edit__panel--text">
          <textarea
            className="desk-field__control ai-edit__input"
            aria-label={AI_EDIT_FIELD_LABEL}
            value={text}
            onChange={(event) => {
              handleTextChange(event.target.value);
            }}
            placeholder={AI_EDIT_PLACEHOLDER}
            rows={2}
            maxLength={EDIT_INSTRUCTION_MAX_LENGTH}
            disabled={decisionPending || sending !== null}
            aria-invalid={textError !== null ? true : undefined}
            aria-describedby={textError !== null ? errorFieldId : undefined}
          />
          {textError !== null ? (
            <p className="ai-edit__error" id={errorFieldId} role="alert">
              {textError}
            </p>
          ) : null}
          {textServerError !== null ? (
            <ErrorState
              title={AI_EDIT_PROPOSE_TITLE}
              message={textServerError}
              {...(canRetryText
                ? { onRetry: retryText, retryLabel: AI_EDIT_RETRY_LABEL }
                : {})}
            />
          ) : null}
        </TabsPanel>
      </SegmentedTabs>

      {sending !== null ? (
        <div className="ai-edit__sending">
          <Loading label={AI_EDIT_SENDING} />
          {sending === "audio" && progress > 0 ? (
            <p className="ai-edit__hint" role="status">
              {`Загружено ${progress}%`}
            </p>
          ) : null}
        </div>
      ) : null}

      {preview !== null ? (
        <div className="ai-edit__card">
          <div className="ai-edit__part ai-edit__part--before">
            <span className="ai-edit__card-label">
              {AI_EDIT_BEFORE_LABEL}
            </span>
            <p className="ai-edit__card-text">{preview.fragment.before}</p>
          </div>
          <div className="ai-edit__part ai-edit__part--after">
            <span className="ai-edit__card-label">
              {AI_EDIT_AFTER_LABEL}
            </span>
            <p className="ai-edit__card-text">{preview.fragment.after}</p>
          </div>
        </div>
      ) : null}

      {actionFailure !== null ? (
        <div className="ai-edit__decision-error">
          <ErrorState
            title={AI_EDIT_DECISION_TITLE}
            message={actionFailure.message}
            onRetry={actionFailure.action === "reject" ? retryReject : retryApply}
            retryLabel={AI_EDIT_RETRY_LABEL}
          />
          {preview !== null ? (
            <button
              type="button"
              className="desk-button desk-button--ghost ai-edit__rebuild"
              disabled={decisionPending}
              onClick={rebuildPreview}
            >
              {AI_EDIT_REBUILD_LABEL}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="ai-edit__actions">
        <button
          type="button"
          className="desk-button desk-button--ghost ai-edit__cancel"
          disabled={decisionPending}
          onClick={requestCancel}
        >
          {AI_EDIT_CANCEL_LABEL}
        </button>
        <button
          type="button"
          className="desk-button desk-button--sheet ai-edit__apply"
          disabled={primaryDisabled}
          aria-busy={applying ? "true" : undefined}
          onClick={handlePrimary}
        >
          {AI_EDIT_APPLY_LABEL}
        </button>
      </div>
    </div>
  );
}


/**
 * Возобновление сохранённой ИИ-правки по `/edits/:editId` (T-033): читает
 * `GET /api/edits/:editId`, показывает «До»/«После» и даёт применить или
 * отклонить. Подсказки главы/области из этой вкладки возвращают после отказа к
 * шагу инструкции с тем же `?paragraph=N`; без подсказки — на «Стол».
 */
function AiEditPreviewOverlay({
  editId,
  overlayId,
  pushToast,
  onNavigate,
}: AiEditOverlayProps & { readonly editId: string }): ReactNode {
  const editsApi = useEditsApi();
  const queryClient = useQueryClient();
  const overlays = useDeskOverlays();
  const [chapterHint] = useState<string | null>(() => readEditChapter(editId));
  const [scope] = useState(() => readEditScope(editId));
  const [actionFailure, setActionFailure] = useState<ActionFailure | null>(null);
  const [applying, setApplying] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const applyingRef = useRef(false);
  const rejectingRef = useRef(false);
  const undoingRef = useRef(false);
  const allowCloseRef = useRef(false);
  const mountedRef = useRef(true);
  const pushToastRef = useRef(pushToast);
  useEffect(() => {
    pushToastRef.current = pushToast;
  }, [pushToast]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const previewQuery = useQuery({
    queryKey: queryKeys.edit(editId),
    queryFn: ({ signal }) => editsApi.preview(editId, { signal }),
    staleTime: 0,
  });
  const preview = previewQuery.data ?? null;
  const previewRef = useRef<EditPreviewResponse | null>(preview);
  previewRef.current = preview;

  useEffect(() => {
    if (previewQuery.isError && isNotFound(previewQuery.error)) {
      forgetEditChapter(editId);
      forgetEditScope(editId);
    }
  }, [editId, previewQuery.isError, previewQuery.error]);

  const runUndo = useCallback(async (): Promise<void> => {
    if (undoingRef.current) {
      return;
    }
    undoingRef.current = true;
    try {
      const response = await editsApi.undo();
      applyAiEditedChapter(queryClient, response.chapter);
      pushToastRef.current?.({ text: AI_EDIT_UNDO_DONE_TOAST });
    } catch (failure) {
      pushToastRef.current?.({
        tone: "error",
        text: describeUndoError(failure),
      });
    } finally {
      undoingRef.current = false;
    }
  }, [editsApi, queryClient]);

  const rebuildPath = useCallback((): string => {
    if (chapterHint === null) {
      return PATHS.home;
    }
    const paragraphIndex = scope?.paragraphIndex ?? null;
    return paragraphIndex !== null
      ? PATHS.editParagraph(chapterHint, paragraphIndex)
      : PATHS.edit(chapterHint);
  }, [chapterHint, scope]);

  const runApply = useCallback(async (): Promise<void> => {
    if (previewRef.current === null || applyingRef.current || rejectingRef.current) {
      return;
    }
    applyingRef.current = true;
    setApplying(true);
    setActionFailure(null);
    try {
      const response = await editsApi.apply(editId);
      applyAiEditedChapter(queryClient, response.chapter);
      forgetEditChapter(editId);
      forgetEditScope(editId);
      queryClient.removeQueries({ queryKey: queryKeys.edit(editId) });
      allowCloseRef.current = true;
      pushToastRef.current?.({
        text: AI_EDIT_APPLIED_TOAST,
        actionLabel: AI_EDIT_UNDO_LABEL,
        durationMs: TOAST_ACTION_DURATION_MS,
        onAction: () => {
          void runUndo();
        },
      });
      overlays.closeTop();
    } catch (failure) {
      if (mountedRef.current) {
        setActionFailure({
          action: "apply",
          message: describeDecisionError(failure, AI_EDIT_APPLY_FAILED),
        });
      }
    } finally {
      applyingRef.current = false;
      if (mountedRef.current) {
        setApplying(false);
      }
    }
  }, [editId, editsApi, overlays, queryClient, runUndo]);

  const runReject = useCallback(async (): Promise<void> => {
    if (
      previewRef.current === null ||
      applyingRef.current ||
      rejectingRef.current
    ) {
      return;
    }
    rejectingRef.current = true;
    setRejecting(true);
    setActionFailure(null);
    try {
      await editsApi.reject(editId);
      forgetEditChapter(editId);
      forgetEditScope(editId);
      queryClient.removeQueries({ queryKey: queryKeys.edit(editId) });
      allowCloseRef.current = true;
      if (onNavigate !== undefined) {
        onNavigate(rebuildPath());
      } else {
        overlays.closeTop();
      }
    } catch (failure) {
      if (mountedRef.current) {
        setActionFailure({
          action: "reject",
          message: describeDecisionError(failure, AI_EDIT_REJECT_FAILED),
        });
      }
    } finally {
      rejectingRef.current = false;
      if (mountedRef.current) {
        setRejecting(false);
      }
    }
  }, [editId, editsApi, onNavigate, overlays, queryClient, rebuildPath]);

  useEffect(() => {
    overlays.setBeforeClose(overlayId, () => {
      if (allowCloseRef.current) {
        return true;
      }
      if (applyingRef.current || rejectingRef.current) {
        return false;
      }
      if (previewRef.current !== null) {
        void runReject();
        return false;
      }
      return true;
    });
    return () => {
      overlays.setBeforeClose(overlayId, null);
    };
  }, [overlays, overlayId, runReject]);

  const busy = applying || rejecting;
  const requestCancel = (): void => {
    if (busy) {
      return;
    }
    if (previewRef.current !== null) {
      void runReject();
    } else {
      overlays.closeTop();
    }
  };
  const retryAction = (): void => {
    if (actionFailure?.action === "reject") {
      void runReject();
    } else {
      void runApply();
    }
  };
  const rebuild = (): void => {
    if (busy) {
      return;
    }
    if (onNavigate !== undefined) {
      onNavigate(rebuildPath());
    } else {
      overlays.closeTop();
    }
  };

  if (previewQuery.isError && preview === null) {
    if (isNotFound(previewQuery.error)) {
      return (
        <ErrorState
          title={AI_EDIT_NOT_FOUND}
          message={AI_EDIT_PREVIEW_NOT_FOUND_MESSAGE}
        />
      );
    }
    return (
      <ErrorState
        message={describeError(previewQuery.error, AI_EDIT_PREVIEW_LOAD_ERROR)}
        onRetry={() => {
          void previewQuery.refetch();
        }}
      />
    );
  }

  if (preview === null) {
    return <Loading label={AI_EDIT_PREVIEW_LOADING} />;
  }

  return (
    <div className="ai-edit" data-stage="preview">
      <div className="ai-edit__card">
        <div className="ai-edit__part ai-edit__part--before">
          <span className="ai-edit__card-label">{AI_EDIT_BEFORE_LABEL}</span>
          <p className="ai-edit__card-text">{preview.fragment.before}</p>
        </div>
        <div className="ai-edit__part ai-edit__part--after">
          <span className="ai-edit__card-label">{AI_EDIT_AFTER_LABEL}</span>
          <p className="ai-edit__card-text">{preview.fragment.after}</p>
        </div>
      </div>

      {actionFailure !== null ? (
        <div className="ai-edit__decision-error">
          <ErrorState
            title={AI_EDIT_DECISION_TITLE}
            message={actionFailure.message}
            onRetry={retryAction}
            retryLabel={AI_EDIT_RETRY_LABEL}
          />
          <button
            type="button"
            className="desk-button desk-button--ghost ai-edit__rebuild"
            disabled={busy}
            onClick={rebuild}
          >
            {AI_EDIT_REBUILD_LABEL}
          </button>
        </div>
      ) : null}

      <div className="ai-edit__actions">
        <button
          type="button"
          className="desk-button desk-button--ghost ai-edit__cancel"
          disabled={busy}
          onClick={requestCancel}
        >
          {AI_EDIT_CANCEL_LABEL}
        </button>
        <button
          type="button"
          className="desk-button desk-button--sheet ai-edit__apply"
          disabled={busy}
          aria-busy={applying ? "true" : undefined}
          onClick={() => {
            void runApply();
          }}
        >
          {AI_EDIT_APPLY_LABEL}
        </button>
      </div>
    </div>
  );
}
