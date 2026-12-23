/**
 * Сегментная запись «Стола» (specs/011-sofia-desk/plan.md §2.5, T-020).
 *
 * Один запрос `getUserMedia` на всю запись, а `MediaRecorder` перезапускается
 * на том же потоке: каждый сегмент — самостоятельный контейнер (webm/mp4) для
 * `POST /api/dictation/recordings/:id/chunks`. Первый сегмент части короткий —
 * 4 с (3–5 с), чтобы расшифровка появилась на лету; последующие — 20 с
 * (15–25 с, `SEGMENT_DURATION_SEC`); сервер принимает чанки 1…120 с; жёсткого
 * лимита 10 минут здесь нет. Пауза закрывает текущий сегмент, не отпуская поток
 * (если он уже получен), «Продолжить» начинает новый сегмент на том же потоке.
 *
 * Браузерные зависимости (`MediaRecorder`, `navigator.mediaDevices`)
 * инъектируются, поэтому модуль проверяется в jsdom с фейками без микрофона и
 * разрешений.
 *
 * По умолчанию порт может работать через общий на сеанс TMA менеджер
 * микрофона (`options.microphone`): тогда `stopSegment`/`release` закрывают
 * только `MediaRecorder` и не останавливают дорожки общего потока. Без
 * менеджера порт автономный: сам запрашивает и освобождает поток (изолированные
 * тесты/старые вызовы).
 */
import {
  AUDIO_BITS_PER_SECOND,
  AUDIO_MIME_CANDIDATES,
  EMPTY_RECORDING_MESSAGE,
  RECORDER_UNSUPPORTED_MESSAGE,
  RECORDING_FAILED_MESSAGE,
  RecordingError,
  acquireMicrophoneStream,
  pickAudioMimeType,
  type MediaDevicesLike,
  type MediaRecorderConstructorLike,
  type MediaRecorderLike,
  type MediaStreamLike,
  type RecordedClip,
  type VoiceRecorderOptions,
} from "./recorder";

/**
 * Порог первого чанка части: 4 с (целевое значение в границах 3–5 с), чтобы
 * ASR вернул первый текст ещё во время продолжающейся записи.
 */
export const FIRST_SEGMENT_MIN_DURATION_SEC = 3;
export const FIRST_SEGMENT_MAX_DURATION_SEC = 5;
export const FIRST_SEGMENT_DURATION_SEC = 4;

/** Порог последующих чанков части: 20 с (целевое значение в границах 15–25 с). */
export const SEGMENT_TARGET_MIN_DURATION_SEC = 15;
export const SEGMENT_TARGET_MAX_DURATION_SEC = 25;
export const SEGMENT_DURATION_SEC = 20;

/** Допустимый сервером диапазон длительности чанка. */
export const SEGMENT_MIN_DURATION_SEC = 1;
export const SEGMENT_MAX_DURATION_SEC = 120;

/**
 * Порог длительности для чанка части по его индексу: первый чанк (индекс 0)
 * закрывается через 3–5 с, все последующие — через 15–25 с.
 */
export function segmentDurationSecForChunk(chunkIndex: number): number {
  return Number.isFinite(chunkIndex) && Math.trunc(chunkIndex) > 0
    ? SEGMENT_DURATION_SEC
    : FIRST_SEGMENT_DURATION_SEC;
}

/**
 * Длительность сегмента в целых секундах для `X-Chunk-Duration-Sec`:
 * 1…120 с (короткий сегмент не превращается в 0, длинный — не выходит за
 * предел контракта).
 */
export function clampSegmentDuration(durationSec: number): number {
  if (!Number.isFinite(durationSec)) {
    return SEGMENT_MIN_DURATION_SEC;
  }
  const whole = Math.trunc(durationSec);
  return Math.max(
    SEGMENT_MIN_DURATION_SEC,
    Math.min(SEGMENT_MAX_DURATION_SEC, whole),
  );
}

/**
 * Порт сегментной записи. `start` запрашивает микрофон (или берёт общий поток
 * сеанса) и начинает первый сегмент; `stopSegment` закрывает текущий сегмент и
 * отдаёт его Blob, сохраняя поток; `startSegment` начинает следующий
 * `MediaRecorder` на том же потоке; `release` останавливает запись и
 * освобождает дорожки только автономного потока (общий поток сеанса живёт до
 * `release()` менеджера микрофона).
 */
export interface SegmentRecorder {
  readonly supported: boolean;
  /** Запрашивает микрофон (если потока ещё нет) и начинает сегмент. */
  start(): Promise<void>;
  /** Останавливает текущий сегмент и отдаёт Blob; поток остаётся открытым. */
  stopSegment(): Promise<RecordedClip>;
  /** Запускает новый `MediaRecorder` на уже открытом потоке. */
  startSegment(): Promise<void>;
  /** Отбрасывает текущий сегмент, не закрывая поток. */
  cancelSegment(): void;
  /** Останавливает запись; автономный поток освобождает, общий — нет. */
  release(): void;
}

export type SegmentRecorderOptions = VoiceRecorderOptions;

interface SegmentState {
  stream: MediaStreamLike | undefined;
  recorder: MediaRecorderLike | undefined;
  chunks: Blob[];
  discard: boolean;
}

function defaultMediaDevices(): MediaDevicesLike | undefined {
  const navigatorLike = globalThis.navigator as unknown as
    | { mediaDevices?: MediaDevicesLike }
    | undefined;
  const devices = navigatorLike?.mediaDevices;
  return typeof devices?.getUserMedia === "function" ? devices : undefined;
}

function defaultRecorderConstructor(): MediaRecorderConstructorLike | undefined {
  const ctor = (
    globalThis as unknown as { MediaRecorder?: MediaRecorderConstructorLike }
  ).MediaRecorder;
  return typeof ctor === "function" ? ctor : undefined;
}

/** Останавливает дорожки только автономного потока (не общего сеанса). */
function releaseOwnedStream(stream: MediaStreamLike | undefined): void {
  if (stream === undefined) {
    return;
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Остановка дорожки не должна мешать отдать запись.
    }
  }
}

/** Создаёт порт сегментной записи поверх `MediaRecorder`. */
export function createSegmentRecorder(
  options: SegmentRecorderOptions = {},
): SegmentRecorder {
  const microphone = options.microphone;
  const mediaDevices =
    microphone === undefined
      ? (options.mediaDevices ?? defaultMediaDevices())
      : undefined;
  const recorderCtor = options.recorderCtor ?? defaultRecorderConstructor();
  const isTypeSupported =
    options.isTypeSupported ??
    (recorderCtor?.isTypeSupported
      ? (mimeType: string) => recorderCtor.isTypeSupported?.(mimeType) === true
      : undefined);

  const mimeType: string | null =
    recorderCtor === undefined
      ? null
      : isTypeSupported
        ? pickAudioMimeType(isTypeSupported)
        : AUDIO_MIME_CANDIDATES[0];

  const supported =
    recorderCtor !== undefined &&
    mimeType !== null &&
    (microphone !== undefined
      ? microphone.available
      : mediaDevices !== undefined &&
        typeof mediaDevices.getUserMedia === "function");

  const state: SegmentState = {
    stream: undefined,
    recorder: undefined,
    chunks: [],
    discard: false,
  };

  function detachRecorder(recorder: MediaRecorderLike | undefined): void {
    if (!recorder) {
      return;
    }
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.onerror = null;
  }

  function beginSegment(stream: MediaStreamLike): void {
    if (recorderCtor === undefined || mimeType === null) {
      throw new RecordingError(RECORDER_UNSUPPORTED_MESSAGE);
    }
    let recorder: MediaRecorderLike;
    try {
      recorder = new recorderCtor(stream, {
        mimeType,
        audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
      });
    } catch {
      throw new RecordingError(RECORDING_FAILED_MESSAGE);
    }
    const chunks: Blob[] = [];
    state.chunks = chunks;
    state.discard = false;
    recorder.ondataavailable = (event) => {
      if (event?.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };
    recorder.onerror = () => undefined;
    try {
      recorder.start();
    } catch {
      detachRecorder(recorder);
      throw new RecordingError(RECORDING_FAILED_MESSAGE);
    }
    state.recorder = recorder;
  }

  return {
    supported,

    async start(): Promise<void> {
      if (recorderCtor === undefined || mimeType === null) {
        throw new RecordingError(RECORDER_UNSUPPORTED_MESSAGE);
      }

      let stream = state.stream;
      if (microphone !== undefined || stream === undefined) {
        stream = await acquireMicrophoneStream({ microphone, mediaDevices });
        state.stream = stream;
      }

      try {
        beginSegment(stream);
      } catch (error) {
        // Автономный поток, не давший старт сегменту, возвращаем сразу; общий
        // поток сеанса не останавливаем — следующий старт его переиспользует.
        if (state.recorder === undefined) {
          if (microphone === undefined) {
            releaseOwnedStream(state.stream);
          }
          state.stream = undefined;
        }
        throw error instanceof RecordingError
          ? error
          : new RecordingError(RECORDING_FAILED_MESSAGE);
      }
    },

    async startSegment(): Promise<void> {
      if (state.recorder !== undefined) {
        throw new RecordingError(RECORDING_FAILED_MESSAGE);
      }
      let stream: MediaStreamLike;
      if (microphone !== undefined) {
        stream = await acquireMicrophoneStream({ microphone });
        state.stream = stream;
      } else {
        const existing = state.stream;
        if (existing === undefined) {
          throw new RecordingError(RECORDING_FAILED_MESSAGE);
        }
        stream = existing;
      }
      try {
        beginSegment(stream);
      } catch (error) {
        throw error instanceof RecordingError
          ? error
          : new RecordingError(RECORDING_FAILED_MESSAGE);
      }
    },

    stopSegment(): Promise<RecordedClip> {
      return new Promise<RecordedClip>((resolve, reject) => {
        const recorder = state.recorder;
        if (!recorder) {
          reject(new RecordingError(RECORDING_FAILED_MESSAGE));
          return;
        }
        const contentType = mimeType ?? recorder.mimeType;
        let settled = false;

        const finish = (failed: boolean): void => {
          if (settled) {
            return;
          }
          settled = true;
          const chunks = state.chunks;
          state.chunks = [];
          state.recorder = undefined;

          if (state.discard) {
            state.discard = false;
            reject(new RecordingError(EMPTY_RECORDING_MESSAGE));
            return;
          }
          if (failed) {
            reject(new RecordingError(RECORDING_FAILED_MESSAGE));
            return;
          }
          const blob = new Blob(chunks, { type: contentType });
          if (blob.size === 0) {
            reject(new RecordingError(EMPTY_RECORDING_MESSAGE));
            return;
          }
          resolve({ blob, contentType });
        };

        recorder.ondataavailable = (event) => {
          if (event?.data && event.data.size > 0) {
            state.chunks.push(event.data);
          }
        };
        recorder.onstop = () => {
          finish(false);
        };
        recorder.onerror = () => {
          finish(true);
        };

        if (recorder.state === "inactive") {
          finish(false);
          return;
        }
        try {
          recorder.stop();
        } catch {
          finish(false);
        }
      });
    },

    cancelSegment(): void {
      const recorder = state.recorder;
      state.recorder = undefined;
      state.chunks = [];
      state.discard = false;
      if (recorder && recorder.state !== "inactive") {
        detachRecorder(recorder);
        try {
          recorder.stop();
        } catch {
          // Запись уже остановлена — отменять нечего.
        }
      }
    },

    release(): void {
      const recorder = state.recorder;
      state.recorder = undefined;
      state.chunks = [];
      state.discard = false;
      if (recorder && recorder.state !== "inactive") {
        detachRecorder(recorder);
        try {
          recorder.stop();
        } catch {
          // Запись уже остановлена.
        }
      }
      const stream = state.stream;
      state.stream = undefined;
      if (microphone === undefined) {
        releaseOwnedStream(stream);
      }
    },
  };
}
