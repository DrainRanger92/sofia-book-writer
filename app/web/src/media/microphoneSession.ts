/**
 * Общий на сеанс TMA поток микрофона (specs/014-desk-drag-and-session-fixes,
 * FR-5, T-005).
 *
 * Один запрос `getUserMedia` на сеанс: поток лениво создаётся при первом
 * старте записи (лист `RecordSheet` или голосовая ИИ-правка `AiEditOverlay`),
 * переиспользуется обоими портами (`createSegmentRecorder`/
 * `createVoiceRecorder`) и не останавливается при завершении, паузе или отмене
 * отдельной записи/шторки — освобождает дорожки только `release()` сеанса
 * (уход из TMA: размонтирование корня или `pagehide`).
 *
 * Повторный `getUserMedia` возможен только после завершения дорожки
 * (`track.onended`) или ошибки потока либо в новом сеансе. Отказ/ошибка
 * доступа не кешируется и не повторяется автоматически: следующий запрос
 * делает только явное действие пользователя («Начать запись»/«Повторить»).
 *
 * Платформенное ограничение: на холодном старте Telegram Mini App
 * (особенно Android/WebView) платформа может переспросить системное
 * разрешение на микрофон, даже если пользователь уже разрешал его раньше.
 * Приложение это не обходит и не запускает запрос само — первый
 * `getUserMedia` происходит только по нажатию пользователя, поэтому
 * переспрос не ломает сценарий.
 */
import type {
  MediaDevicesLike,
  MediaStreamLike,
  MediaStreamTrackLike,
} from "./recorder";

/** Источник недоступен (нет `mediaDevices.getUserMedia`) без запроса. */
export class MicrophoneSessionUnavailableError extends Error {
  override readonly name = "MicrophoneSessionUnavailableError";
}

/** Доступ к микрофону отклонён/не получен (`getUserMedia` отклонился). */
export class MicrophoneAccessDeniedError extends Error {
  override readonly name = "MicrophoneAccessDeniedError";
}

/** Сеанс освободили, пока запрос `getUserMedia` ещё выполнялся. */
export class MicrophoneSessionReleasedError extends Error {
  override readonly name = "MicrophoneSessionReleasedError";
}

export interface MicrophoneSession {
  /** Есть ли в среде `mediaDevices.getUserMedia` (динамически). */
  readonly available: boolean;
  /** Лениво запрашивает поток один раз и отдаёт общий поток сеанса. */
  acquire(): Promise<MediaStreamLike>;
  /** Сбрасывает текущий поток (например, после ошибки дорожки). */
  invalidate(): void;
  /** Освобождает поток: останавливает дорожки при уходе из TMA. */
  release(): void;
}

export interface MicrophoneSessionOptions {
  /**
   * Инъекция `navigator.mediaDevices` для тестов. Явный `undefined` — среда
   * без устройств (без fallback на `navigator`).
   */
  readonly mediaDevices?: MediaDevicesLike | undefined;
  /** Ограничения микрофона; по умолчанию моно (`channelCount: 1`). */
  readonly constraints?: { audio: { channelCount: number } } | undefined;
}

export const MICROPHONE_AUDIO_CONSTRAINTS: { audio: { channelCount: number } } =
  { audio: { channelCount: 1 } };

function defaultMediaDevices(): MediaDevicesLike | undefined {
  try {
    const navigatorLike = globalThis.navigator as unknown as
      | { mediaDevices?: MediaDevicesLike }
      | undefined;
    const devices = navigatorLike?.mediaDevices;
    return typeof devices?.getUserMedia === "function" ? devices : undefined;
  } catch {
    return undefined;
  }
}

function stopStream(stream: MediaStreamLike | undefined): void {
  if (stream === undefined) {
    return;
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Остановка дорожки не должна мешать освобождению сеанса.
    }
  }
}

function streamIsLive(stream: MediaStreamLike): boolean {
  let tracks: MediaStreamTrackLike[];
  try {
    tracks = stream.getTracks();
  } catch {
    return false;
  }
  if (tracks.length === 0) {
    return false;
  }
  for (const track of tracks) {
    if (track.readyState === "ended") {
      return false;
    }
  }
  return true;
}

/**
 * Создаёт менеджер микрофона. Поток не запрашивается при создании: только
 * первый `acquire()` вызывает `getUserMedia`.
 */
export function createMicrophoneSession(
  options: MicrophoneSessionOptions = {},
): MicrophoneSession {
  const hasExplicitDevices = Object.prototype.hasOwnProperty.call(
    options,
    "mediaDevices",
  );
  const constraints = options.constraints ?? MICROPHONE_AUDIO_CONSTRAINTS;

  const currentDevices = (): MediaDevicesLike | undefined =>
    hasExplicitDevices ? options.mediaDevices : defaultMediaDevices();

  let stream: MediaStreamLike | undefined;
  let pending: Promise<MediaStreamLike> | null = null;
  let generation = 0;
  let detachListeners: (() => void) | null = null;

  const clearCurrent = (stopTracks: boolean): void => {
    generation += 1;
    pending = null;
    const current = stream;
    stream = undefined;
    const detach = detachListeners;
    detachListeners = null;
    detach?.();
    if (stopTracks) {
      stopStream(current);
    }
  };

  const attachTrackListeners = (
    targetStream: MediaStreamLike,
    token: number,
  ): void => {
    const cleanups: Array<() => void> = [];
    const invalidateIfCurrent = (): void => {
      if (generation === token && stream === targetStream) {
        clearCurrent(true);
      }
    };
    for (const track of targetStream.getTracks()) {
      if (typeof track.addEventListener === "function") {
        track.addEventListener("ended", invalidateIfCurrent);
        track.addEventListener("error", invalidateIfCurrent);
      }
      // Свойства `onended`/`onerror` поддерживают и фейки, и старые WebView.
      try {
        track.onended = invalidateIfCurrent;
      } catch {
        // Дорожка только для чтения — достаточно addEventListener.
      }
      try {
        track.onerror = invalidateIfCurrent;
      } catch {
        // Дорожка только для чтения — достаточно addEventListener.
      }
      cleanups.push(() => {
        track.removeEventListener?.("ended", invalidateIfCurrent);
        track.removeEventListener?.("error", invalidateIfCurrent);
        try {
          if (track.onended === invalidateIfCurrent) {
            track.onended = null;
          }
          if (track.onerror === invalidateIfCurrent) {
            track.onerror = null;
          }
        } catch {
          // Свойства только для чтения — достаточно removeEventListener.
        }
      });
    }
    detachListeners = () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  };

  const session: MicrophoneSession = {
    get available(): boolean {
      const devices = currentDevices();
      return (
        devices !== undefined && typeof devices.getUserMedia === "function"
      );
    },

    async acquire(): Promise<MediaStreamLike> {
      if (stream !== undefined) {
        if (streamIsLive(stream)) {
          return stream;
        }
        clearCurrent(true);
      }
      if (pending !== null) {
        return pending;
      }
      const devices = currentDevices();
      if (devices === undefined || typeof devices.getUserMedia !== "function") {
        throw new MicrophoneSessionUnavailableError(
          "Микрофон недоступен в этой среде.",
        );
      }
      const requestGeneration = generation;
      const request = (async (): Promise<MediaStreamLike> => {
        let requested: MediaStreamLike;
        try {
          requested = await devices.getUserMedia(constraints);
        } catch {
          throw new MicrophoneAccessDeniedError(
            "Не удалось получить доступ к микрофону.",
          );
        }
        if (generation !== requestGeneration) {
          stopStream(requested);
          throw new MicrophoneSessionReleasedError(
            "Сеанс микрофона освобождён до получения потока.",
          );
        }
        stream = requested;
        attachTrackListeners(requested, requestGeneration);
        return requested;
      })();
      pending = request;
      try {
        return await request;
      } finally {
        if (pending === request) {
          pending = null;
        }
      }
    },

    invalidate(): void {
      clearCurrent(true);
    },

    release(): void {
      clearCurrent(true);
    },
  };

  return session;
}

let defaultSession: MicrophoneSession | null = null;

/** Общий на сеанс TMA менеджер микрофона приложения. */
export function getDefaultMicrophoneSession(): MicrophoneSession {
  if (defaultSession === null) {
    defaultSession = createMicrophoneSession();
  }
  return defaultSession;
}

/** Освобождает и забывает общий менеджер (уход из TMA, гигиена тестов). */
export function resetDefaultMicrophoneSession(): void {
  const session = defaultSession;
  defaultSession = null;
  session?.release();
}

export interface MicrophoneLifecycleTarget {
  addEventListener(type: "pagehide", listener: () => void): void;
  removeEventListener(type: "pagehide", listener: () => void): void;
}

export interface MicrophoneLifecycleOptions {
  /** Цель событий жизни страницы; по умолчанию `window`. */
  readonly target?: MicrophoneLifecycleTarget | undefined;
}

/**
 * Привязывает освобождение потока к уходу из TMA: `pagehide` и размонтирование
 * корня (возвращённая функция очистки). Переключение шторок внутри сеанса не
 * размонтирует корень и поток не освобождает.
 */
export function attachMicrophoneSessionLifecycle(
  session: Pick<MicrophoneSession, "release">,
  options: MicrophoneLifecycleOptions = {},
): () => void {
  const target =
    options.target ??
    (typeof window === "undefined"
      ? undefined
      : (window as unknown as MicrophoneLifecycleTarget));
  const onPageHide = (): void => {
    session.release();
  };
  target?.addEventListener("pagehide", onPageHide);
  return () => {
    target?.removeEventListener("pagehide", onPageHide);
    session.release();
  };
}
