/**
 * Шторка записи «Стола» (specs/011-sofia-desk/plan.md §2.5, §3,
 * design-system.md §6.3, §8.1, T-020, T-021).
 *
 * Верхнюю часть (круглая «✕» и заголовок «Новая запись») даёт `DeskOverlayStack`.
 * Внутри — сегмент «Голос»/«Текст»:
 * - «Голос» до старта: таймер `00:00`, волна из 14 полос, пустое окно с
 *   подсказкой и кнопка «Начать запись»; служебных демо-ссылок нет;
 * - запись: `MediaRecorder` пишет самостоятельные сегменты: первый чанк части
 *   закрывается через 3–5 с (цель 4 с), последующие — через 15–25 с
 *   (цель 20 с), на одном потоке; закрытый сегмент сразу попадает в локальную
 *   офлайн-очередь и уходит на `POST /api/dictation/recordings/:id/chunks` с
 *   порядковыми `X-Recording-Part`/`X-Chunk-Index`/`X-Chunk-Duration-Sec` и
 *   `Idempotency-Key`; распознанный текст части показывается в окне `rec-live`
 *   сразу по готовности чанка, не дожидаясь паузы/«Готово», и прокручивается
 *   вниз; ошибка сети/ASR сохраняет сегмент и даёт «Повторить» (ASR-ошибка
 *   повторяется через `.../chunks/:chunk/retry` без повторной загрузки);
 *   `visibilitychange`/`pagehide` по возможности досылают текущий сегмент;
 * - «Пауза» останавливает волну, закрывает сегмент и сохраняет таймер и текст;
 *   «Продолжить» начинает новый сегмент; «Готово» вызывает
 *   `parts/:part/finish` и `finish`;
 * - при открытии/возврате в TMA сохранённый id сессии восстанавливается через
 *   `GET /api/dictation/recordings/:id` с уже распознанным текстом;
 * - «Текст» отправляет `POST /api/dictation/notes` с `Idempotency-Key` (без
 *   LLM/ASR); пустой текст не отправляется («Напишите текст»), ошибка сети
 *   сохраняет введённый текст и даёт «Повторить», во время отправки кнопки
 *   заблокированы;
 * - после 20 минут записи под таймером появляется тихая строка «идёт N минут —
 *   можно поставить паузу» (на паузе скрыта), запись не останавливается;
 * - на 60-й минуте (3600 с) часть закрывается (`parts/:N/finish`), новая часть
 *   `N+1` начинается без остановки записи, показывается тост «Часть N — в
 *   «Листах». Запись продолжается в новом листе»; длительность и номер части
 *   считаются по фактическим сегментам;
 * - ошибка доступа к микрофону заменяет блок записи сообщением и «Повторить»,
 *   не теряя уже записанные сегменты и текст; `onFinished` отдаёт созданные
 *   листы для кэша ленты и тостов «Готово» в `DeskScreen`.
 *
 * Все внешние зависимости (API, порт сегментной записи, загрузчик аудио,
 * офлайн-очередь) инъектируются: тесты работают с фейковыми `MediaRecorder`,
 * таймерами, ASR и офлайн-хранилищем без сети, токенов и микрофона.
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";
import type {
  ApiRecording,
  DictationTextDetail,
  NoteResponse,
} from "@contracts";
import { useApiClient } from "../api/context";
import {
  createRecordingsApi,
  type RecordingsApi,
} from "../api/recordings";
import { audioUploader, type AudioUploader } from "../api/upload";
import {
  Button,
  ErrorState,
  Loading,
  SegmentedTabs,
  TabsPanel,
  ToastHost,
  Waveform,
  type ToastMessage,
} from "../components";
import { describeError, isNotFound } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import {
  EMPTY_RECORDING_MESSAGE,
  MICROPHONE_ACCESS_MESSAGE,
  MICROPHONE_DENIED_MESSAGE,
  MICROPHONE_UNAVAILABLE_MESSAGE,
  RECORDER_UNSUPPORTED_MESSAGE,
  RECORDING_FAILED_MESSAGE,
  RecordingError,
  formatRecordingTime,
  type RecordedClip,
} from "../media/recorder";
import {
  clampSegmentDuration,
  createSegmentRecorder,
  segmentDurationSecForChunk,
  type SegmentRecorder,
} from "../media/segments";
import type { MicrophoneSession } from "../media/microphoneSession";
import { useMicrophoneSession } from "../media/microphoneContext";
import { createOutboxQueue, type OutboxQueue } from "../offline/outbox-queue";
import { useTelegram } from "../telegram/context";
import {
  isNetworkChunkCode,
  useDeskOffline,
  type DeskOffline,
} from "./offline";
import {
  CHUNK_QUEUE_SAVE_FAILED_MESSAGE,
  CHUNK_SEND_FAILED_MESSAGE,
  enqueueAudioChunk,
  flushRecordingChunks,
  summarizeQueuedRecordingChunks,
  type ChunkErrorInfo,
  type FlushRecordingChunksResult,
} from "./record-uploads";
import {
  clearStoredRecordingSession,
  readStoredRecordingSession,
  writeStoredRecordingSession,
} from "./record-session";

export const RECORD_SHEET_TITLE = "Новая запись";
export const RECORD_VOICE_TAB = "Голос";
export const RECORD_TEXT_TAB = "Текст";
export const RECORD_START_LABEL = "Начать запись";
export const RECORD_PAUSE_LABEL = "Пауза";
export const RECORD_RESUME_LABEL = "Продолжить";
export const RECORD_DONE_LABEL = "Готово";
export const RECORD_EMPTY_LIVE_HINT =
  "Нажмите «Начать запись» — текст появится здесь по ходу речи.";
export const RECORD_TEXT_PLACEHOLDER = "Напишите, что нужно запомнить…";
export const RECORD_TEXT_REQUIRED_MESSAGE = "Напишите текст";
export const RECORD_TEXT_SEND_FAILED_TITLE = "Не удалось отправить текст";
export const RECORD_TEXT_SEND_FAILED_MESSAGE =
  "Не удалось отправить текст. Попробуйте ещё раз.";
export const RECORD_START_FAILED_TITLE = "Не удалось начать запись";
export const RECORD_START_FAILED_MESSAGE =
  "Не удалось начать запись. Попробуйте ещё раз.";
export const RECORD_FINISH_FAILED_TITLE = "Не удалось завершить запись";
export const RECORD_FINISH_FAILED_MESSAGE =
  "Не удалось завершить запись. Попробуйте ещё раз.";
export const RECORD_RESTORE_FAILED_TITLE = "Не удалось восстановить запись";
export const RECORD_RESTORE_FAILED_MESSAGE =
  "Не удалось восстановить запись. Попробуйте ещё раз.";
export const RECORD_RESTORE_LOADING = "Восстанавливаем запись…";
export const RECORD_CHUNK_FAILED_TITLE = "Не удалось отправить сегмент";
export const RECORD_CHUNK_OFFLINE_SAVED_MESSAGE =
  "Сегмент сохранён локально и отправится, когда появится сеть.";
export const RECORD_RETRY_LABEL = "Повторить";
export const RECORD_MICROPHONE_ERROR_MESSAGE = MICROPHONE_ACCESS_MESSAGE;

/**
 * Правила длинной записи (design-system.md §6.3, §8.1, T-021):
 * после 20 минут — тихое напоминание под таймером; на 60-й минуте текущая
 * часть закрывается и запись без остановки продолжается в новой части.
 */
export const RECORD_REMINDER_AFTER_SEC = 20 * 60;
export const RECORD_PART_MAX_SEC = 60 * 60;

/** Тихая строка под таймером: N — целые минуты записи без паузы. */
export function recordReminderText(minutes: number): string {
  const value = Math.max(0, Math.trunc(minutes));
  const mod10 = value % 10;
  const mod100 = value % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? "минута"
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? "минуты"
        : "минут";
  return `идёт ${value} ${word} — можно поставить паузу`;
}

/** Тост авто-разбиения на 60-й минуте: закрытая часть уже в «Листах». */
export function recordPartSplitToast(partIndex: number): string {
  return `Часть ${partIndex} — в «Листах». Запись продолжается в новом листе`;
}

export interface RecordSheetFinishResult {
  readonly kind: "voice" | "text";
  /** Листы, созданные/закрытые этим «Готово» (для кэша ленты и тоста). */
  readonly sheets: readonly DictationTextDetail[];
  /** Запись сохранена в офлайн-очереди и отправится при появлении сети. */
  readonly queued?: boolean | undefined;
  /** Тост офлайна уже показан переходом — локальный тост не нужен. */
  readonly offlineAnnounced?: boolean | undefined;
}

type RecordMode = "voice" | "text";
type VoicePhase = "idle" | "starting" | "recording" | "paused" | "finishing";
type VoiceErrorRetry = "start" | "continue";

interface VoiceErrorState {
  readonly kind: "generic" | "microphone";
  readonly title: string;
  readonly message: string;
  readonly retry: VoiceErrorRetry;
}

interface PendingPartFinish {
  readonly partIndex: number;
  readonly durationSec: number;
  readonly idempotencyKey: string;
}

function isMicrophoneAccessError(error: unknown): boolean {
  return (
    error instanceof RecordingError &&
    (error.message === MICROPHONE_DENIED_MESSAGE ||
      error.message === MICROPHONE_UNAVAILABLE_MESSAGE)
  );
}

/** Длительность части: целые секунды 1…3600 (потолок части — 60 минут). */
function clampPartDuration(durationSec: number): number {
  if (!Number.isFinite(durationSec)) {
    return 1;
  }
  const whole = Math.trunc(durationSec);
  return Math.max(1, Math.min(RECORD_PART_MAX_SEC, whole));
}

interface ClosedSegment {
  readonly clip: RecordedClip;
  readonly durationSec: number;
}

interface PendingClipEntry {
  readonly recordingId: string;
  readonly partIndex: number;
  readonly chunkIndex: number;
  readonly durationSec: number;
  readonly clip: RecordedClip;
}

interface RecordingRuntime {
  phase: VoicePhase;
  recordingId: string | null;
  partIndex: number;
  nextChunkIndex: number;
  elapsedSec: number;
  segmentElapsedSec: number;
  /** Текущая часть: таймер и сумма фактически закрытых сегментов. */
  partDurationSec: number;
  hasPartChunks: boolean;
  pendingFinish: boolean;
}

export interface RecordSheetProps {
  /** API записи; по умолчанию создаётся из `ApiClient` и загрузчика. */
  readonly recordings?: RecordingsApi | undefined;
  /** Загрузчик аудио чанков (если `recordings` не передан). */
  readonly uploader?: AudioUploader | undefined;
  /** Порт сегментной записи; по умолчанию настоящий `MediaRecorder`. */
  readonly recorder?: SegmentRecorder | undefined;
  /** Общий на сеанс микрофон; по умолчанию — сеанс TMA из провайдера. */
  readonly microphone?: MicrophoneSession | undefined;
  /** Готовая офлайн-очередь (тесты/интеграция); иначе лениво над IndexedDB. */
  readonly outbox?: OutboxQueue | undefined;
  /** Владелец очереди; по умолчанию из `TelegramContext.ownerScope`. */
  readonly ownerScope?: string | null | undefined;
  /** Успешное «Готово» голоса или текста (закрытие шторки/обновление ленты). */
  readonly onFinished?: ((result: RecordSheetFinishResult) => void) | undefined;
}

export function RecordSheet(props: RecordSheetProps = {}): ReactNode {
  const client = useApiClient();
  const telegram = useTelegram();
  const uploader = props.uploader ?? audioUploader;
  const recordingsApi = useMemo(
    () =>
      props.recordings ??
      createRecordingsApi(client, { uploader }),
    [props.recordings, client, uploader],
  );
  const session = useMicrophoneSession();
  const recorder = useMemo(
    () =>
      props.recorder ??
      createSegmentRecorder({ microphone: props.microphone ?? session }),
    [props.recorder, props.microphone, session],
  );
  const offline = useDeskOffline();
  const ownerScope =
    props.ownerScope !== undefined
      ? props.ownerScope
      : (telegram.ownerScope ?? null);
  return (
    <RecordSheetView
      recordingsApi={recordingsApi}
      recorder={recorder}
      ownerScope={ownerScope}
      outbox={props.outbox}
      offline={offline}
      onFinished={props.onFinished}
    />
  );
}

interface RecordSheetViewProps {
  readonly recordingsApi: RecordingsApi;
  readonly recorder: SegmentRecorder;
  readonly ownerScope: string | null;
  readonly outbox?: OutboxQueue | undefined;
  readonly offline?: DeskOffline | null | undefined;
  readonly onFinished?: ((result: RecordSheetFinishResult) => void) | undefined;
}

function queueErrorMessage(error: unknown): string {
  return describeError(error, CHUNK_QUEUE_SAVE_FAILED_MESSAGE);
}

function RecordSheetView({
  recordingsApi,
  recorder,
  ownerScope,
  outbox,
  offline = null,
  onFinished,
}: RecordSheetViewProps): ReactNode {
  const textareaId = useId();
  const [mode, setMode] = useState<RecordMode>("voice");
  const [phase, setPhaseState] = useState<VoicePhase>("idle");
  const [elapsedSec, setElapsedSec] = useState(0);
  const [liveText, setLiveText] = useState("");
  const [chunkError, setChunkError] = useState<ChunkErrorInfo | null>(null);
  const [voiceError, setVoiceError] = useState<VoiceErrorState | null>(null);
  const [finishError, setFinishError] = useState<string | null>(null);
  const storedOnMountRef = useRef<string | null | undefined>(undefined);
  if (storedOnMountRef.current === undefined) {
    storedOnMountRef.current = readStoredRecordingSession(ownerScope);
  }
  const [restoreLoading, setRestoreLoading] = useState(
    () => storedOnMountRef.current !== null,
  );
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [noteText, setNoteText] = useState("");
  const [noteError, setNoteError] = useState<
    { kind: "validation" } | { kind: "send"; message: string } | null
  >(null);
  const [noteSending, setNoteSending] = useState(false);
  const [recordToast, setRecordToast] = useState<ToastMessage | null>(null);

  const recordToastSeqRef = useRef(0);
  const completedSheetsRef = useRef<DictationTextDetail[]>([]);
  const pendingPartFinishesRef = useRef<PendingPartFinish[]>([]);

  const liveRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const runtimeRef = useRef<RecordingRuntime>({
    phase: "idle",
    recordingId: null,
    partIndex: 1,
    nextChunkIndex: 0,
    elapsedSec: 0,
    segmentElapsedSec: 0,
    partDurationSec: 0,
    hasPartChunks: false,
    pendingFinish: false,
  });
  const segmentOpenRef = useRef(false);
  const hasStreamRef = useRef(false);
  const rotationPendingRef = useRef(false);
  const opsChainRef = useRef<Promise<void>>(Promise.resolve());
  const flushChainRef = useRef<Promise<void>>(Promise.resolve());
  const pendingClipsRef = useRef<PendingClipEntry[]>([]);
  const blockedRef = useRef(false);
  const lastChunkErrorRef = useRef<ChunkErrorInfo | null>(null);
  const lastEnqueueErrorRef = useRef<ChunkErrorInfo | null>(null);

  const apiRef = useRef(recordingsApi);
  apiRef.current = recordingsApi;
  const recorderRef = useRef(recorder);
  recorderRef.current = recorder;
  const ownerScopeRef = useRef(ownerScope);
  ownerScopeRef.current = ownerScope;
  const outboxPropRef = useRef<OutboxQueue | undefined>(outbox);
  outboxPropRef.current = outbox;
  const offlineRef = useRef<DeskOffline | null | undefined>(offline);
  offlineRef.current = offline;
  const outboxPromiseRef = useRef<Promise<OutboxQueue> | null>(null);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  const updatePhase = useCallback((next: VoicePhase): void => {
    runtimeRef.current.phase = next;
    if (mountedRef.current) {
      setPhaseState(next);
    }
  }, []);

  const setChunkErrorState = useCallback((next: ChunkErrorInfo | null): void => {
    lastChunkErrorRef.current = next;
    if (mountedRef.current) {
      setChunkError(next);
    }
  }, []);

  const showRecordToast = useCallback(
    (text: string, tone: ToastMessage["tone"] = "service"): void => {
      if (!mountedRef.current) {
        return;
      }
      recordToastSeqRef.current += 1;
      setRecordToast({
        id: `record-toast-${String(recordToastSeqRef.current)}`,
        text,
        tone,
      });
    },
    [],
  );

  const dismissRecordToast = useCallback((id: string): void => {
    setRecordToast((current) => (current?.id === id ? null : current));
  }, []);

  const recordCreatedSheet = useCallback(
    (text: DictationTextDetail): void => {
      if (completedSheetsRef.current.some((item) => item.id === text.id)) {
        return;
      }
      completedSheetsRef.current.push(text);
    },
    [],
  );

  const pushPendingPartFinish = useCallback(
    (partIndex: number, durationSec: number): void => {
      if (
        pendingPartFinishesRef.current.some(
          (item) => item.partIndex === partIndex,
        )
      ) {
        return;
      }
      pendingPartFinishesRef.current.push({
        partIndex,
        durationSec,
        idempotencyKey: newIdempotencyKey(),
      });
    },
    [],
  );

  /**
   * Дозакрывает части, которые не удалось закрыть из-за сети в момент
   * авто-разбиения. Ошибка не останавливает запись: часть остаётся в списке
   * до успешного повтора или «Готово».
   */
  const finishPendingParts = useCallback(
    async (recordingId: string): Promise<void> => {
      const pending = [...pendingPartFinishesRef.current];
      for (const item of pending) {
        if (runtimeRef.current.recordingId !== recordingId) {
          return;
        }
        try {
          const response = await apiRef.current.finishPart(
            recordingId,
            item.partIndex,
            { durationSec: item.durationSec },
            item.idempotencyKey,
          );
          recordCreatedSheet(response.text);
          pendingPartFinishesRef.current = pendingPartFinishesRef.current.filter(
            (entry) => entry.partIndex !== item.partIndex,
          );
        } catch {
          // Повторим закрытие части при следующем повторе/«Готово».
        }
      }
    },
    [recordCreatedSheet],
  );

  const getOutbox = useCallback((): Promise<OutboxQueue> => {
    const provided = outboxPropRef.current;
    if (provided !== undefined) {
      return Promise.resolve(provided);
    }
    const shared = offlineRef.current;
    if (shared !== null && shared !== undefined) {
      return shared.getQueue();
    }
    if (outboxPromiseRef.current === null) {
      outboxPromiseRef.current = createOutboxQueue({
        ownerScope: ownerScopeRef.current,
        onWarning: () => undefined,
      });
    }
    return outboxPromiseRef.current;
  }, []);

  const scheduleOp = useCallback(
    (op: () => Promise<void>): Promise<void> => {
      const run = opsChainRef.current.then(op, op);
      opsChainRef.current = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    [],
  );

  const applyPartText = useCallback(
    (partIndex: number, rawText: string, durationSec: number): void => {
      const runtime = runtimeRef.current;
      if (partIndex !== runtime.partIndex) {
        return;
      }
      runtime.hasPartChunks = true;
      // Длительность части — по фактическим сегментам: сумма уже закрытых
      // сегментов и длительности, подтверждённой сервером для текущей части.
      runtime.partDurationSec = Math.max(
        runtime.partDurationSec,
        clampPartDuration(durationSec),
      );
      if (mountedRef.current) {
        setLiveText(rawText);
      }
    },
    [],
  );

  const runFlushNow = useCallback(
    async (recordingId: string): Promise<FlushRecordingChunksResult> => {
      const queue = await getOutbox();
      return flushRecordingChunks({
        queue,
        recordingId,
        uploadChunk: (input, key) => apiRef.current.uploadChunk(input, key),
        retryChunk: (id, partIndex, chunkIndex, key) =>
          apiRef.current.retryChunk(id, partIndex, chunkIndex, key),
        onText: applyPartText,
      });
    },
    [getOutbox, applyPartText],
  );

  const runFlush = useCallback(
    (
      recordingId: string,
      options: { manual?: boolean } = {},
    ): Promise<FlushRecordingChunksResult> => {
      const run = flushChainRef.current.then(
        async (): Promise<FlushRecordingChunksResult> => {
          if (blockedRef.current && options.manual !== true) {
            return {
              ok: false,
              pending: Math.max(1, pendingClipsRef.current.length),
              error:
                lastChunkErrorRef.current ?? {
                  code: "blocked",
                  message: CHUNK_SEND_FAILED_MESSAGE,
                },
            };
          }
          let outcome: FlushRecordingChunksResult;
          try {
            outcome = await runFlushNow(recordingId);
          } catch (error) {
            outcome = {
              ok: false,
              pending: 1,
              error: {
                code: "flush_failed",
                message: error instanceof Error && error.message.trim() !== ""
                  ? error.message
                  : CHUNK_SEND_FAILED_MESSAGE,
              },
            };
          }
          if (outcome.ok) {
            blockedRef.current = false;
            if (pendingClipsRef.current.length === 0) {
              setChunkErrorState(null);
            }
          } else {
            blockedRef.current = true;
            if (outcome.error) {
              const controller = offlineRef.current ?? null;
              const offlineError =
                controller !== null &&
                isNetworkChunkCode(outcome.error.code);
              if (offlineError) {
                controller.reportNetworkError();
              }
              setChunkErrorState(
                offlineError
                  ? {
                      code: outcome.error.code,
                      message: RECORD_CHUNK_OFFLINE_SAVED_MESSAGE,
                    }
                  : outcome.error,
              );
            }
          }
          return outcome;
        },
      );
      flushChainRef.current = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    [runFlushNow, setChunkErrorState],
  );

  const enqueueChainRef = useRef<Promise<void>>(Promise.resolve());
  const enqueuePendingClips = useCallback(async (): Promise<boolean> => {
    if (pendingClipsRef.current.length === 0) {
      lastEnqueueErrorRef.current = null;
      return true;
    }
    let queue: OutboxQueue;
    try {
      queue = await getOutbox();
    } catch (error) {
      const info: ChunkErrorInfo = {
        code: "queue_unavailable",
        message: queueErrorMessage(error),
      };
      lastEnqueueErrorRef.current = info;
      return false;
    }
    while (pendingClipsRef.current.length > 0) {
      const entry = pendingClipsRef.current[0];
      if (entry === undefined) {
        break;
      }
      try {
        await enqueueAudioChunk(queue, {
          recordingId: entry.recordingId,
          partIndex: entry.partIndex,
          chunkIndex: entry.chunkIndex,
          durationSec: entry.durationSec,
          contentType: entry.clip.contentType,
          blob: entry.clip.blob,
        });
        pendingClipsRef.current.shift();
      } catch (error) {
        lastEnqueueErrorRef.current = {
          code: "queue_error",
          message:
            error instanceof RecordingError
              ? error.message
              : describeError(error, CHUNK_QUEUE_SAVE_FAILED_MESSAGE),
        };
        return false;
      }
    }
    lastEnqueueErrorRef.current = null;
    return true;
  }, [getOutbox]);

  /**
   * Сериализует запись сегментов в очередь: два одновременных завершения
   * сегмента не должны добавить один и тот же Blob дважды с разными ключами.
   * Сеть не блокирует постановку следующих сегментов — очередь отдельная.
   */
  const enqueuePendingSerialized = useCallback((): Promise<boolean> => {
    const run = enqueueChainRef.current.then(() => enqueuePendingClips());
    enqueueChainRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }, [enqueuePendingClips]);

  const syncAndFlush = useCallback(
    async (
      recordingId: string,
      options: { manual?: boolean } = {},
    ): Promise<FlushRecordingChunksResult> => {
      const enqueued = await enqueuePendingSerialized();
      if (!enqueued) {
        blockedRef.current = true;
        const error =
          lastEnqueueErrorRef.current ?? {
            code: "queue_error",
            message: CHUNK_QUEUE_SAVE_FAILED_MESSAGE,
          };
        setChunkErrorState(error);
        return {
          ok: false,
          pending: Math.max(1, pendingClipsRef.current.length),
          error,
        };
      }
      return runFlush(recordingId, options);
    },
    [enqueuePendingSerialized, runFlush, setChunkErrorState],
  );

  const closeCurrentSegment = useCallback(async (): Promise<ClosedSegment | null> => {
    if (!segmentOpenRef.current) {
      return null;
    }
    segmentOpenRef.current = false;
    const durationSec = clampSegmentDuration(
      runtimeRef.current.segmentElapsedSec,
    );
    try {
      const clip = await recorderRef.current.stopSegment();
      if (clip.blob.size <= 0) {
        return null;
      }
      return { clip, durationSec };
    } catch (error) {
      if (
        error instanceof RecordingError &&
        error.message === EMPTY_RECORDING_MESSAGE
      ) {
        return null;
      }
      const info: ChunkErrorInfo = {
        code: "recording_failed",
        message:
          error instanceof Error && error.message.trim() !== ""
            ? error.message
            : RECORDING_FAILED_MESSAGE,
      };
      setChunkErrorState(info);
      return null;
    }
  }, [setChunkErrorState]);

  const queueClosedSegment = useCallback(
    async (recordingId: string, closed: ClosedSegment): Promise<void> => {
      const runtime = runtimeRef.current;
      runtime.partDurationSec = Math.min(
        RECORD_PART_MAX_SEC,
        runtime.partDurationSec + closed.durationSec,
      );
      const entry: PendingClipEntry = {
        recordingId,
        partIndex: runtime.partIndex,
        chunkIndex: runtime.nextChunkIndex,
        durationSec: closed.durationSec,
        clip: closed.clip,
      };
      runtime.nextChunkIndex += 1;
      pendingClipsRef.current.push(entry);
    },
    [],
  );

  const startRecorderForNewSegment = useCallback(
    async (
      reuseStream: boolean,
      fallbackRetry: VoiceErrorRetry,
    ): Promise<boolean> => {
      const useExistingStream = reuseStream && hasStreamRef.current;
      try {
        if (useExistingStream) {
          await recorderRef.current.startSegment();
        } else {
          await recorderRef.current.start();
          hasStreamRef.current = true;
        }
        segmentOpenRef.current = true;
        const runtime = runtimeRef.current;
        runtime.segmentElapsedSec = 0;
        rotationPendingRef.current = false;
        return true;
      } catch (error) {
        const message =
          error instanceof Error && error.message.trim() !== ""
            ? error.message
            : RECORDING_FAILED_MESSAGE;
        if (mountedRef.current) {
          setVoiceError(
            isMicrophoneAccessError(error)
              ? {
                  kind: "microphone",
                  title: RECORD_START_FAILED_TITLE,
                  message: RECORD_MICROPHONE_ERROR_MESSAGE,
                  retry: fallbackRetry,
                }
              : {
                  kind: "generic",
                  title: RECORD_START_FAILED_TITLE,
                  message,
                  retry: fallbackRetry,
                },
          );
        }
        return false;
      }
    },
    [],
  );

  const beginLocked = useCallback(
    (op: () => Promise<void>): void => {
      const run = scheduleOp(op);
      void run.catch(() => undefined);
    },
    [scheduleOp],
  );

  const rotateSegmentOp = useCallback(async (): Promise<void> => {
    const runtime = runtimeRef.current;
    const recordingId = runtime.recordingId;
    if (recordingId === null) {
      rotationPendingRef.current = false;
      return;
    }
    const closed = await closeCurrentSegment();
    if (closed === null) {
      rotationPendingRef.current = false;
      if (runtimeRef.current.phase === "recording") {
        const started = await startRecorderForNewSegment(true, "continue");
        if (!started) {
          updatePhase("paused");
        }
      }
      return;
    }
    if (runtimeRef.current.phase === "recording") {
      const started = await startRecorderForNewSegment(true, "continue");
      if (!started) {
        updatePhase("paused");
      }
    } else {
      rotationPendingRef.current = false;
    }
    await queueClosedSegment(recordingId, closed);
    void syncAndFlush(recordingId);
  }, [
    closeCurrentSegment,
    queueClosedSegment,
    startRecorderForNewSegment,
    syncAndFlush,
    updatePhase,
  ]);

  /**
   * Авто-разбиение на 60-й минуте (design-system.md §6.3, §8.1): закрывает
   * текущую часть `N` через `parts/:N/finish`, сразу начинает часть `N+1` на
   * том же потоке (запись не останавливается) и показывает тост. Номер части и
   * её длительность считаются по фактическим сегментам.
   */
  const autoSplitPartOp = useCallback(async (): Promise<void> => {
    const runtime = runtimeRef.current;
    const recordingId = runtime.recordingId;
    if (recordingId === null) {
      rotationPendingRef.current = false;
      return;
    }
    const closingPartIndex = runtime.partIndex;
    const closed = await closeCurrentSegment();
    if (closed !== null) {
      await queueClosedSegment(recordingId, closed);
    }
    const closingDuration = clampPartDuration(runtime.partDurationSec);
    // Новая часть начинается сразу, без ожидания сети: поток и запись живы.
    const current = runtimeRef.current;
    current.partIndex = closingPartIndex + 1;
    current.nextChunkIndex = 0;
    current.elapsedSec = 0;
    current.segmentElapsedSec = 0;
    current.partDurationSec = 0;
    current.hasPartChunks = false;
    if (mountedRef.current) {
      setElapsedSec(0);
      setLiveText("");
    }
    let startedNewSegment = false;
    if (
      runtimeRef.current.phase === "recording" &&
      runtimeRef.current.recordingId === recordingId
    ) {
      startedNewSegment = await startRecorderForNewSegment(true, "continue");
      if (!startedNewSegment) {
        updatePhase("paused");
      }
    }
    rotationPendingRef.current = false;

    let flushed = false;
    try {
      const outcome = await syncAndFlush(recordingId, { manual: true });
      flushed = outcome.ok;
    } catch {
      flushed = false;
    }
    if (flushed) {
      try {
        const response = await apiRef.current.finishPart(
          recordingId,
          closingPartIndex,
          { durationSec: closingDuration },
          newIdempotencyKey(),
        );
        recordCreatedSheet(response.text);
      } catch {
        pushPendingPartFinish(closingPartIndex, closingDuration);
      }
    } else {
      pushPendingPartFinish(closingPartIndex, closingDuration);
    }
    showRecordToast(recordPartSplitToast(closingPartIndex));
  }, [
    closeCurrentSegment,
    pushPendingPartFinish,
    queueClosedSegment,
    recordCreatedSheet,
    showRecordToast,
    startRecorderForNewSegment,
    syncAndFlush,
    updatePhase,
  ]);

  const startRecording = useCallback((): void => {
    const runtime = runtimeRef.current;
    if (runtime.phase !== "idle") {
      return;
    }
    if (mountedRef.current) {
      setVoiceError(null);
      setFinishError(null);
    }
    if (recorderRef.current.supported === false) {
      setVoiceError({
        kind: "generic",
        title: RECORD_START_FAILED_TITLE,
        message: RECORDER_UNSUPPORTED_MESSAGE,
        retry: "start",
      });
      return;
    }
    updatePhase("starting");
    beginLocked(async () => {
      try {
        let recordingId = runtimeRef.current.recordingId;
        if (recordingId === null) {
          const response = await apiRef.current.create(newIdempotencyKey());
          recordingId = response.recording.id;
          const current = runtimeRef.current;
          current.recordingId = recordingId;
          current.partIndex = response.recording.partIndex;
          current.nextChunkIndex = 0;
          current.elapsedSec = 0;
          current.segmentElapsedSec = 0;
          current.partDurationSec = 0;
          current.hasPartChunks = false;
          current.pendingFinish = false;
          completedSheetsRef.current = [];
          pendingPartFinishesRef.current = [];
          writeStoredRecordingSession(ownerScopeRef.current, recordingId);
        }
        const started = await startRecorderForNewSegment(false, "start");
        if (!started) {
          updatePhase("idle");
          return;
        }
        const current = runtimeRef.current;
        current.elapsedSec = 0;
        if (mountedRef.current) {
          setElapsedSec(0);
        }
        updatePhase("recording");
      } catch (error) {
        updatePhase("idle");
        if (mountedRef.current) {
          setVoiceError({
            kind: "generic",
            title: RECORD_START_FAILED_TITLE,
            message: describeError(error, RECORD_START_FAILED_MESSAGE),
            retry: "start",
          });
        }
      }
    });
  }, [
    beginLocked,
    startRecorderForNewSegment,
    updatePhase,
  ]);

  const continueRecording = useCallback((): void => {
    const runtime = runtimeRef.current;
    if (runtime.phase !== "paused") {
      return;
    }
    if (runtime.recordingId === null) {
      startRecording();
      return;
    }
    if (mountedRef.current) {
      setVoiceError(null);
      setFinishError(null);
    }
    runtime.pendingFinish = false;
    updatePhase("starting");
    beginLocked(async () => {
      const started = await startRecorderForNewSegment(
        hasStreamRef.current,
        "continue",
      );
      if (!started) {
        updatePhase("paused");
        return;
      }
      updatePhase("recording");
    });
  }, [beginLocked, startRecorderForNewSegment, startRecording, updatePhase]);

  const pauseRecording = useCallback((): void => {
    const runtime = runtimeRef.current;
    if (runtime.phase !== "recording") {
      return;
    }
    const recordingId = runtime.recordingId;
    updatePhase("paused");
    beginLocked(async () => {
      const closed = await closeCurrentSegment();
      if (closed !== null && recordingId !== null) {
        await queueClosedSegment(recordingId, closed);
      }
      if (recordingId !== null) {
        void syncAndFlush(recordingId);
      }
    });
  }, [
    beginLocked,
    closeCurrentSegment,
    queueClosedSegment,
    syncAndFlush,
    updatePhase,
  ]);

  const completeFinishNow = useCallback(
    async (recordingId: string): Promise<void> => {
      const runtime = runtimeRef.current;
      try {
        await finishPendingParts(recordingId);
        if (runtime.hasPartChunks) {
          const response = await apiRef.current.finishPart(
            recordingId,
            runtime.partIndex,
            { durationSec: clampPartDuration(runtime.partDurationSec) },
            newIdempotencyKey(),
          );
          recordCreatedSheet(response.text);
        }
        await apiRef.current.finish(recordingId, newIdempotencyKey());
      } catch (error) {
        if (mountedRef.current) {
          setFinishError(describeError(error, RECORD_FINISH_FAILED_MESSAGE));
        }
        updatePhase("paused");
        return;
      }
      const createdSheets = [...completedSheetsRef.current];
      completedSheetsRef.current = [];
      pendingPartFinishesRef.current = [];
      clearStoredRecordingSession();
      const current = runtimeRef.current;
      current.recordingId = null;
      current.partIndex = 1;
      current.nextChunkIndex = 0;
      current.elapsedSec = 0;
      current.segmentElapsedSec = 0;
      current.partDurationSec = 0;
      current.hasPartChunks = false;
      current.pendingFinish = false;
      pendingClipsRef.current = [];
      blockedRef.current = false;
      rotationPendingRef.current = false;
      lastChunkErrorRef.current = null;
      lastEnqueueErrorRef.current = null;
      segmentOpenRef.current = false;
      try {
        recorderRef.current.release();
      } catch {
        // Освобождение микрофона вспомогательное.
      }
      hasStreamRef.current = false;
      if (mountedRef.current) {
        setLiveText("");
        setElapsedSec(0);
        setChunkError(null);
        setVoiceError(null);
        setFinishError(null);
      }
      updatePhase("idle");
      if (mountedRef.current) {
        onFinishedRef.current?.({ kind: "voice", sheets: createdSheets });
      }
    },
    [finishPendingParts, recordCreatedSheet, updatePhase],
  );

  const finishRecording = useCallback((): void => {
    const runtime = runtimeRef.current;
    if (runtime.phase !== "recording" && runtime.phase !== "paused") {
      return;
    }
    const recordingId = runtime.recordingId;
    if (recordingId === null) {
      return;
    }
    runtime.pendingFinish = true;
    if (mountedRef.current) {
      setFinishError(null);
      setVoiceError(null);
    }
    updatePhase("finishing");
    beginLocked(async () => {
      const closed = await closeCurrentSegment();
      if (closed !== null) {
        await queueClosedSegment(recordingId, closed);
      }
      const outcome = await syncAndFlush(recordingId, { manual: true });
      if (!outcome.ok) {
        updatePhase("paused");
        return;
      }
      await completeFinishNow(recordingId);
    });
  }, [
    beginLocked,
    closeCurrentSegment,
    completeFinishNow,
    queueClosedSegment,
    syncAndFlush,
    updatePhase,
  ]);

  const retryChunks = useCallback((): void => {
    const runtime = runtimeRef.current;
    const recordingId = runtime.recordingId;
    if (recordingId === null) {
      return;
    }
    const finishAfter = runtime.pendingFinish;
    if (finishAfter) {
      updatePhase("finishing");
    }
    beginLocked(async () => {
      const outcome = await syncAndFlush(recordingId, { manual: true });
      if (!outcome.ok) {
        if (finishAfter) {
          updatePhase("paused");
        }
        return;
      }
      await finishPendingParts(recordingId);
      if (finishAfter) {
        await completeFinishNow(recordingId);
      }
    });
  }, [
    beginLocked,
    completeFinishNow,
    finishPendingParts,
    syncAndFlush,
    updatePhase,
  ]);

  const applyRestoredRecording = useCallback(
    (recording: ApiRecording): void => {
      const runtime = runtimeRef.current;
      const parts = recording.parts;
      const part =
        parts.find((item) => item.partIndex === recording.partIndex) ??
        parts[parts.length - 1];
      const chunks = [
        ...(recording.chunks ?? []),
        ...parts.flatMap((item) => item.chunks ?? []),
      ];
      const partChunks = chunks.filter(
        (chunk) => chunk.partIndex === recording.partIndex,
      );
      let maxChunkIndex = -1;
      for (const chunk of partChunks) {
        if (chunk.chunkIndex > maxChunkIndex) {
          maxChunkIndex = chunk.chunkIndex;
        }
      }
      // Таймер, длительность и номер части — по фактическим сегментам
      // текущей части (после авто-разбиения таймер начинается с нуля).
      const currentPartDuration = Math.min(
        RECORD_PART_MAX_SEC,
        Math.max(0, Math.trunc(part?.durationSec ?? 0)),
      );
      runtime.recordingId = recording.id;
      runtime.partIndex = recording.partIndex;
      runtime.nextChunkIndex = maxChunkIndex + 1;
      runtime.elapsedSec = currentPartDuration;
      runtime.segmentElapsedSec = 0;
      runtime.partDurationSec = currentPartDuration;
      runtime.hasPartChunks =
        partChunks.length > 0 || (part?.chunks?.length ?? 0) > 0;
      runtime.pendingFinish = false;
      rotationPendingRef.current = false;
      if (mountedRef.current) {
        setLiveText(part?.rawText ?? "");
        setElapsedSec(currentPartDuration);
        setChunkError(null);
        setFinishError(null);
        setVoiceError(null);
      }
      updatePhase("paused");
    },
    [updatePhase],
  );

  const syncQueuedAfterRestore = useCallback(
    async (recordingId: string): Promise<void> => {
      let queue: OutboxQueue;
      try {
        queue = await getOutbox();
      } catch {
        return;
      }
      let summary;
      try {
        summary = await summarizeQueuedRecordingChunks(queue, recordingId);
      } catch {
        return;
      }
      const runtime = runtimeRef.current;
      if (runtime.recordingId !== recordingId) {
        return;
      }
      const maxForPart = summary.maxChunkIndexByPart.get(runtime.partIndex);
      if (maxForPart !== undefined) {
        runtime.nextChunkIndex = Math.max(
          runtime.nextChunkIndex,
          maxForPart + 1,
        );
      }
      if (summary.count > 0) {
        await scheduleOp(async () => {
          if (runtimeRef.current.recordingId !== recordingId) {
            return;
          }
          await syncAndFlush(recordingId);
        });
      }
    },
    [getOutbox, scheduleOp, syncAndFlush],
  );

  const restoreSession = useCallback(
    async (storedId: string): Promise<void> => {
      if (mountedRef.current) {
        setRestoreLoading(true);
        setRestoreError(null);
      }
      try {
        const response = await apiRef.current.get(storedId);
        if (!mountedRef.current) {
          return;
        }
        const recording = response.recording;
        if (recording.status !== "recording") {
          clearStoredRecordingSession();
          setRestoreLoading(false);
          setRestoreError(null);
          updatePhase("idle");
          return;
        }
        applyRestoredRecording(recording);
        writeStoredRecordingSession(ownerScopeRef.current, recording.id);
        setRestoreLoading(false);
        void syncQueuedAfterRestore(recording.id);
      } catch (error) {
        if (!mountedRef.current) {
          return;
        }
        setRestoreLoading(false);
        if (isNotFound(error)) {
          clearStoredRecordingSession();
          setRestoreError(null);
          updatePhase("idle");
          return;
        }
        setRestoreError(describeError(error, RECORD_RESTORE_FAILED_MESSAGE));
      }
    },
    [applyRestoredRecording, syncQueuedAfterRestore, updatePhase],
  );

  const retryRestore = useCallback((): void => {
    const storedId = storedOnMountRef.current;
    if (storedId === null || storedId === undefined) {
      return;
    }
    void restoreSession(storedId);
  }, [restoreSession, storedOnMountRef]);

  const refreshFromServer = useCallback(async (): Promise<void> => {
    const runtime = runtimeRef.current;
    const recordingId = runtime.recordingId;
    if (recordingId === null) {
      return;
    }
    try {
      const response = await apiRef.current.get(recordingId);
      if (!mountedRef.current) {
        return;
      }
      const recording = response.recording;
      if (recording.status !== "recording") {
        if (
          runtimeRef.current.phase !== "recording" &&
          runtimeRef.current.phase !== "finishing" &&
          runtimeRef.current.phase !== "starting"
        ) {
          clearStoredRecordingSession();
          const current = runtimeRef.current;
          current.recordingId = null;
          current.elapsedSec = 0;
          current.hasPartChunks = false;
          current.partDurationSec = 0;
          setLiveText("");
          setElapsedSec(0);
          setChunkErrorState(null);
          updatePhase("idle");
        }
        return;
      }
      const parts = recording.parts;
      const part =
        parts.find((item) => item.partIndex === runtimeRef.current.partIndex) ??
        parts[parts.length - 1];
      if (part === undefined) {
        return;
      }
      runtimeRef.current.partDurationSec = Math.max(
        runtimeRef.current.partDurationSec,
        part.durationSec,
      );
      if (
        part.rawText.trim() !== "" ||
        runtimeRef.current.phase !== "recording"
      ) {
        setLiveText(part.rawText);
      }
    } catch (error) {
      if (!isNotFound(error)) {
        return;
      }
      const current = runtimeRef.current;
      if (
        current.phase === "recording" ||
        current.phase === "finishing" ||
        current.phase === "starting"
      ) {
        return;
      }
      clearStoredRecordingSession();
      current.recordingId = null;
      current.elapsedSec = 0;
      current.hasPartChunks = false;
      current.partDurationSec = 0;
      if (mountedRef.current) {
        setLiveText("");
        setElapsedSec(0);
        setChunkErrorState(null);
      }
      updatePhase("idle");
    }
  }, [setChunkErrorState, updatePhase]);

  const handleHidden = useCallback((): void => {
    const runtime = runtimeRef.current;
    if (runtime.phase === "recording") {
      pauseRecording();
      return;
    }
    if (
      runtime.phase === "starting" ||
      runtime.phase === "finishing" ||
      runtime.recordingId === null
    ) {
      return;
    }
    const recordingId = runtime.recordingId;
    void scheduleOp(async () => {
      if (runtimeRef.current.recordingId === recordingId) {
        await syncAndFlush(recordingId);
      }
    });
  }, [pauseRecording, scheduleOp, syncAndFlush]);

  const handleVisible = useCallback((): void => {
    void refreshFromServer();
  }, [refreshFromServer]);

  // Таймер записи: секунды идут только в фазе записи; на паузе/завершении
  // интервал снимается, сохранённое время остаётся в состоянии.
  useEffect(() => {
    if (phase !== "recording") {
      return;
    }
    const handle = setInterval(() => {
      const runtime = runtimeRef.current;
      if (!mountedRef.current || runtime.phase !== "recording") {
        return;
      }
      runtime.elapsedSec += 1;
      setElapsedSec(runtime.elapsedSec);
      if (rotationPendingRef.current) {
        return;
      }
      runtime.segmentElapsedSec += 1;
      // Потолок части — 60 минут (3600 с) по фактическим сегментам: на
      // границе закрываем часть N и без остановки начинаем N+1.
      if (
        runtime.elapsedSec >= RECORD_PART_MAX_SEC ||
        runtime.partDurationSec + runtime.segmentElapsedSec >=
          RECORD_PART_MAX_SEC
      ) {
        rotationPendingRef.current = true;
        void scheduleOp(autoSplitPartOp).catch(() => undefined);
        return;
      }
      if (
        runtime.segmentElapsedSec >=
        segmentDurationSecForChunk(runtime.nextChunkIndex)
      ) {
        rotationPendingRef.current = true;
        void scheduleOp(rotateSegmentOp).catch(() => undefined);
      }
    }, 1000);
    return () => {
      clearInterval(handle);
    };
  }, [autoSplitPartOp, phase, rotateSegmentOp, scheduleOp]);

  // Прокрутка живого окна вниз по мере поступления текста.
  useEffect(() => {
    const box = liveRef.current;
    if (box !== null) {
      box.scrollTop = box.scrollHeight;
    }
  }, [liveText]);

  // Восстановление активной сессии при открытии шторки (и после перезагрузки).
  useEffect(() => {
    const storedId = storedOnMountRef.current;
    if (storedId === null || storedId === undefined) {
      return;
    }
    void restoreSession(storedId);
  }, [restoreSession]);

  // Возврат в TMA/сворачивание: досылаем текущий сегмент по возможности и
  // обновляем распознанный текст из сессии при возврате.
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") {
      return;
    }
    const onVisibilityChange = (): void => {
      if (document.visibilityState === "hidden" || document.hidden === true) {
        handleHidden();
      } else {
        handleVisible();
      }
    };
    const onPageHide = (): void => {
      handleHidden();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [handleHidden, handleVisible]);

  // Уборка при закрытии шторки: освобождаем порт записи (общий поток сеанса
  // остаётся до ухода из TMA) и созданную очередь.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      rotationPendingRef.current = false;
      segmentOpenRef.current = false;
      hasStreamRef.current = false;
      try {
        recorderRef.current.release();
      } catch {
        // Освобождение микрофона вспомогательное.
      }
      if (
        outboxPropRef.current === undefined &&
        outboxPromiseRef.current !== null
      ) {
        const pending = outboxPromiseRef.current;
        outboxPromiseRef.current = null;
        void pending
          .then((queue) => {
            queue.close();
          })
          .catch(() => undefined);
      }
    };
  }, []);

  // Текстовая заметка: тот же Idempotency-Key на повтор того же текста.
  const noteAttemptRef = useRef<{ text: string; key: string } | null>(null);
  const noteSendingRef = useRef(false);

  const submitNote = useCallback((): void => {
    if (noteSendingRef.current) {
      return;
    }
    const text = noteText;
    if (text.trim() === "") {
      setNoteError({ kind: "validation" });
      return;
    }
    const previous = noteAttemptRef.current;
    const key =
      previous !== null && previous.text === text
        ? previous.key
        : newIdempotencyKey();
    noteAttemptRef.current = { text, key };
    noteSendingRef.current = true;
    setNoteSending(true);
    setNoteError(null);
    const finishNote = (response: NoteResponse): void => {
      noteSendingRef.current = false;
      noteAttemptRef.current = null;
      if (mountedRef.current) {
        setNoteSending(false);
        setNoteText("");
        setNoteError(null);
        onFinishedRef.current?.({
          kind: "text",
          sheets: [response.text],
        });
      }
    };
    const failNote = (error: unknown): void => {
      noteSendingRef.current = false;
      if (mountedRef.current) {
        setNoteSending(false);
        setNoteError({
          kind: "send",
          message: describeError(error, RECORD_TEXT_SEND_FAILED_MESSAGE),
        });
      }
    };
    const controller = offlineRef.current ?? null;
    if (controller === null) {
      void apiRef.current.note(text, key).then(finishNote, failNote);
      return;
    }
    void (async () => {
      const outcome = await controller.run<NoteResponse>({
        kind: "textNote",
        payload: { text },
        idempotencyKey: key,
        run: () => apiRef.current.note(text, key),
      });
      if (outcome.status === "done") {
        finishNote(outcome.value);
        return;
      }
      if (outcome.status === "queued") {
        noteSendingRef.current = false;
        noteAttemptRef.current = null;
        if (mountedRef.current) {
          setNoteSending(false);
          setNoteText("");
          setNoteError(null);
          onFinishedRef.current?.({
            kind: "text",
            sheets: [],
            queued: true,
            offlineAnnounced: outcome.announced === true,
          });
        }
        return;
      }
      failNote(outcome.error);
    })();
  }, [noteText]);

  const handleModeChange = useCallback(
    (next: string): void => {
      if (next !== "voice" && next !== "text") {
        return;
      }
      if (next === "text" && runtimeRef.current.phase === "recording") {
        pauseRecording();
      }
      setMode(next);
    },
    [pauseRecording],
  );

  const handleNoteChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>): void => {
      setNoteText(event.target.value);
      setNoteError(null);
    },
    [],
  );

  const voicePanelContent = (() => {
    if (restoreLoading) {
      return <Loading label={RECORD_RESTORE_LOADING} />;
    }
    if (restoreError !== null) {
      return (
        <ErrorState
          title={RECORD_RESTORE_FAILED_TITLE}
          message={restoreError}
          onRetry={retryRestore}
        />
      );
    }
    if (voiceError?.kind === "microphone") {
      return (
        <div className="rec-mic-error" role="alert">
          <p className="rec-mic-error__text">{voiceError.message}</p>
          <Button
            variant="secondary"
            onClick={
              voiceError.retry === "continue"
                ? continueRecording
                : startRecording
            }
          >
            {RECORD_RETRY_LABEL}
          </Button>
        </div>
      );
    }
    const showingHint = phase === "idle" && liveText.trim() === "";
    const showReminder =
      phase === "recording" && elapsedSec >= RECORD_REMINDER_AFTER_SEC;
    return (
      <>
        <div className="rec-status">
          <p
            className="desk-timer desk-timer--sheet timer"
            role="timer"
            aria-label="Время записи"
          >
            {formatRecordingTime(elapsedSec)}
          </p>
          {showReminder ? (
            <p className="rec-reminder" aria-live="polite">
              {recordReminderText(Math.floor(elapsedSec / 60))}
            </p>
          ) : null}
          <Waveform
            bars={14}
            active={phase === "recording"}
            paused={phase === "paused" || phase === "finishing"}
            className="rec-wave"
          />
        </div>
        {voiceError !== null ? (
          <ErrorState
            title={voiceError.title}
            message={voiceError.message}
            onRetry={
              voiceError.retry === "continue"
                ? continueRecording
                : startRecording
            }
          />
        ) : null}
        {finishError !== null ? (
          <ErrorState
            title={RECORD_FINISH_FAILED_TITLE}
            message={finishError}
            onRetry={finishRecording}
          />
        ) : null}
        <div
          ref={liveRef}
          className="desk-record__live rec-live"
          role="log"
          aria-live="polite"
          aria-label="Расшифровка записи"
        >
          {showingHint ? (
            <p className="rec-live-empty">{RECORD_EMPTY_LIVE_HINT}</p>
          ) : liveText.trim() !== "" ? (
            <p className="rec-live-text">{liveText}</p>
          ) : null}
        </div>
        {chunkError !== null ? (
          <ErrorState
            title={RECORD_CHUNK_FAILED_TITLE}
            message={chunkError.message}
            onRetry={retryChunks}
          />
        ) : null}
        <div className="rec-foot">
          {phase === "idle" ? (
            <Button variant="primary" fullWidth onClick={startRecording}>
              {RECORD_START_LABEL}
            </Button>
          ) : null}
          {phase === "starting" ? (
            runtimeRef.current.recordingId === null ? (
              <Button variant="primary" fullWidth loading>
                {RECORD_START_LABEL}
              </Button>
            ) : (
              <Button variant="secondary" loading>
                {RECORD_RESUME_LABEL}
              </Button>
            )
          ) : null}
          {phase === "recording" ? (
            <>
              <Button variant="secondary" onClick={pauseRecording}>
                {RECORD_PAUSE_LABEL}
              </Button>
              <Button variant="primary" onClick={finishRecording}>
                {RECORD_DONE_LABEL}
              </Button>
            </>
          ) : null}
          {phase === "paused" ? (
            <>
              <Button variant="secondary" onClick={continueRecording}>
                {RECORD_RESUME_LABEL}
              </Button>
              <Button variant="primary" onClick={finishRecording}>
                {RECORD_DONE_LABEL}
              </Button>
            </>
          ) : null}
          {phase === "finishing" ? (
            <>
              <Button variant="secondary" disabled>
                {RECORD_RESUME_LABEL}
              </Button>
              <Button variant="primary" loading>
                {RECORD_DONE_LABEL}
              </Button>
            </>
          ) : null}
        </div>
      </>
    );
  })();

  const tabsLocked = noteSending;

  return (
    <div className="desk-record" data-overlay-content="record">
      <SegmentedTabs
        className="recseg"
        ariaLabel="Способ записи"
        value={mode}
        onChange={handleModeChange}
        items={[
          { id: "voice", label: RECORD_VOICE_TAB, disabled: tabsLocked },
          { id: "text", label: RECORD_TEXT_TAB, disabled: tabsLocked },
        ]}
      >
        <TabsPanel tabId="voice" className="rec-voice">
          {voicePanelContent}
        </TabsPanel>
        <TabsPanel tabId="text" className="rec-text">
          <label className="visually-hidden" htmlFor={textareaId}>
            Текст записи
          </label>
          <textarea
            id={textareaId}
            className="desk-field__control desk-record__textarea"
            placeholder={RECORD_TEXT_PLACEHOLDER}
            value={noteText}
            onChange={handleNoteChange}
            disabled={noteSending}
            aria-invalid={noteError?.kind === "validation" ? true : undefined}
            aria-describedby={
              noteError?.kind === "validation" ? `${textareaId}-error` : undefined
            }
          />
          {noteError?.kind === "validation" ? (
            <p
              id={`${textareaId}-error`}
              className="desk-record__error"
              role="alert"
            >
              {RECORD_TEXT_REQUIRED_MESSAGE}
            </p>
          ) : null}
          {noteError?.kind === "send" ? (
            <ErrorState
              title={RECORD_TEXT_SEND_FAILED_TITLE}
              message={noteError.message}
              onRetry={submitNote}
            />
          ) : null}
          <div className="rec-foot">
            <Button
              variant="primary"
              fullWidth
              loading={noteSending}
              disabled={noteSending}
              onClick={submitNote}
            >
              {RECORD_DONE_LABEL}
            </Button>
          </div>
        </TabsPanel>
      </SegmentedTabs>
      <ToastHost toast={recordToast} onDismiss={dismissRecordToast} />
    </div>
  );
}


