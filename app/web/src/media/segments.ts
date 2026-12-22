/**
 * Сегментная запись «Стола» (specs/011-sofia-desk/plan.md §2.5, T-020).
 *
 * Один запрос `getUserMedia` на всю запись, а `MediaRecorder` перезапускается
 * на том же потоке: каждый сегмент — самостоятельный контейнер (webm/mp4) для
 * `POST /api/dictation/recordings/:id/chunks`. Цель сегмента — 25 с
 * (`SEGMENT_DURATION_SEC`), сервер принимает чанки 1…120 с; жёсткого лимита
 * 10 минут здесь нет. Пауза закрывает текущий сегмент, не отпуская поток (если
 * он уже получен), «Продолжить» начинает новый сегмент на том же потоке.
 *
 * Браузерные зависимости (`MediaRecorder`, `navigator.mediaDevices`)
 * инъектируются, поэтому модуль проверяется в jsdom с фейками без микрофона и
 * разрешений.
 */
import {
  AUDIO_BITS_PER_SECOND,
  AUDIO_MIME_CANDIDATES,
  EMPTY_RECORDING_MESSAGE,
  MICROPHONE_DENIED_MESSAGE,
  MICROPHONE_UNAVAILABLE_MESSAGE,
  RECORDER_UNSUPPORTED_MESSAGE,
  RECORDING_FAILED_MESSAGE,
  RecordingError,
  pickAudioMimeType,
  type MediaDevicesLike,
  type MediaRecorderConstructorLike,
  type MediaRecorderLike,
  type MediaStreamLike,
  type RecordedClip,
  type VoiceRecorderOptions,
} from "./recorder";

/** Целевая длительность одного сегмента: ~25 с (20–30 с по макету). */
export const SEGMENT_DURATION_SEC = 25;

/** Допустимый сервером диапазон длительности чанка. */
export const SEGMENT_MIN_DURATION_SEC = 1;
export const SEGMENT_MAX_DURATION_SEC = 120;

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
 * Порт сегментной записи. `start` запрашивает микрофон и начинает первый
 * сегмент; `stopSegment` закрывает текущий сегмент и отдаёт его Blob, сохраняя
 * поток; `startSegment` начинает следующий `MediaRecorder` на том же потоке;
 * `release` останавливает запись и освобождает дорожки.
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
  /** Останавливает запись и освобождает дорожки микрофона. */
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

function releaseStream(stream: MediaStreamLike | undefined): void {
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
  const mediaDevices = options.mediaDevices ?? defaultMediaDevices();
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
    mediaDevices !== undefined &&
    typeof mediaDevices.getUserMedia === "function";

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
      if (mediaDevices === undefined || typeof mediaDevices.getUserMedia !== "function") {
        throw new RecordingError(MICROPHONE_UNAVAILABLE_MESSAGE);
      }

      let stream = state.stream;
      if (stream === undefined) {
        try {
          stream = await mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
        } catch {
          throw new RecordingError(MICROPHONE_DENIED_MESSAGE);
        }
        state.stream = stream;
      }

      try {
        beginSegment(stream);
      } catch (error) {
        // Если поток только что получен и сегмент не стартовал, вернём микрофон.
        if (state.recorder === undefined) {
          releaseStream(state.stream);
          state.stream = undefined;
        }
        throw error instanceof RecordingError
          ? error
          : new RecordingError(RECORDING_FAILED_MESSAGE);
      }
    },

    startSegment(): Promise<void> {
      const stream = state.stream;
      if (stream === undefined) {
        return Promise.reject(new RecordingError(RECORDING_FAILED_MESSAGE));
      }
      if (state.recorder !== undefined) {
        return Promise.reject(new RecordingError(RECORDING_FAILED_MESSAGE));
      }
      try {
        beginSegment(stream);
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(
          error instanceof RecordingError
            ? error
            : new RecordingError(RECORDING_FAILED_MESSAGE),
        );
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
      releaseStream(stream);
    },
  };
}
