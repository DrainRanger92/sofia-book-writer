/**
 * Общий на сеанс TMA менеджер микрофона (specs/014, T-005): ленивый один
 * `getUserMedia`, общий поток для записи листа и ИИ-правки, отсутствие
 * `track.stop()` при завершении отдельной записи, перезапрос только после
 * `track.onended`/ошибки потока или нового сеанса, отказ без автоповторов и
 * освобождение по `pagehide`/размонтированию.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MICROPHONE_DENIED_MESSAGE,
  MICROPHONE_UNAVAILABLE_MESSAGE,
  createVoiceRecorder,
} from "./recorder";
import { createSegmentRecorder } from "./segments";
import {
  attachMicrophoneSessionLifecycle,
  createMicrophoneSession,
  type MicrophoneLifecycleTarget,
} from "./microphoneSession";
import {
  FakeMediaRecorder,
  FakeStream,
  FakeTrack,
} from "../test/dictation-fakes";

function createMediaDevicesProbe() {
  const constraints: Array<{ audio: { channelCount: number } }> = [];
  const streams: FakeStream[] = [];
  let deny: (() => boolean) | null = null;
  const mediaDevices = {
    getUserMedia: async (request: {
      audio: { channelCount: number };
    }): Promise<FakeStream> => {
      constraints.push(request);
      if (deny?.() === true) {
        throw new Error("NotAllowedError");
      }
      const stream = new FakeStream([new FakeTrack()]);
      streams.push(stream);
      return stream;
    },
  };
  return {
    mediaDevices,
    constraints,
    streams,
    denyMicrophone: (check: (() => boolean) | null): void => {
      deny = check;
    },
  };
}

beforeEach(() => {
  FakeMediaRecorder.reset();
});

describe("микрофон сеанса TMA: один поток и общий сеанс", () => {
  it("лениво запрашивает getUserMedia один раз и переиспользует поток в записи листа и ИИ-правке", async () => {
    const probe = createMediaDevicesProbe();
    const session = createMicrophoneSession({
      mediaDevices: probe.mediaDevices,
    });
    expect(probe.constraints).toHaveLength(0);

    const segment = createSegmentRecorder({
      microphone: session,
      recorderCtor: FakeMediaRecorder,
      isTypeSupported: FakeMediaRecorder.isTypeSupported,
    });
    const voice = createVoiceRecorder({
      microphone: session,
      recorderCtor: FakeMediaRecorder,
      isTypeSupported: FakeMediaRecorder.isTypeSupported,
    });
    expect(segment.supported).toBe(true);
    expect(voice.supported).toBe(true);

    await segment.start();
    expect(probe.constraints).toEqual([{ audio: { channelCount: 1 } }]);
    const firstClip = await segment.stopSegment();
    expect(firstClip.blob.size).toBeGreaterThan(0);
    expect(probe.streams[0]?.tracks[0]?.stopped).toBe(false);

    // Закрытие отдельной шторки/освобождение сегментной записи не трогает
    // общий поток.
    segment.release();
    expect(probe.streams[0]?.tracks[0]?.stopped).toBe(false);

    // ИИ-правка на том же сеансе не запрашивает микрофон повторно.
    await voice.start();
    expect(probe.constraints).toHaveLength(1);
    const voiceClip = await voice.stop();
    expect(voiceClip.blob.size).toBeGreaterThan(0);
    expect(probe.streams[0]?.tracks[0]?.stopped).toBe(false);

    await voice.start();
    voice.cancel();
    expect(probe.streams[0]?.tracks[0]?.stopped).toBe(false);
    expect(probe.constraints).toHaveLength(1);
    expect(
      FakeMediaRecorder.instances.every(
        (instance) => instance.stream === probe.streams[0],
      ),
    ).toBe(true);

    // Следующая запись листа — тот же поток, без нового getUserMedia.
    await segment.start();
    await segment.stopSegment();
    expect(probe.constraints).toHaveLength(1);
    expect(probe.streams[0]?.tracks[0]?.stopped).toBe(false);

    // Освобождение сеанса останавливает дорожки.
    session.release();
    expect(probe.streams[0]?.tracks[0]?.stopped).toBe(true);
  });

  it("после track.onended/ошибки потока следующая запись запрашивает новый поток один раз, без автоповтора", async () => {
    const probe = createMediaDevicesProbe();
    const session = createMicrophoneSession({
      mediaDevices: probe.mediaDevices,
    });
    const segment = createSegmentRecorder({
      microphone: session,
      recorderCtor: FakeMediaRecorder,
      isTypeSupported: FakeMediaRecorder.isTypeSupported,
    });
    const voice = createVoiceRecorder({
      microphone: session,
      recorderCtor: FakeMediaRecorder,
      isTypeSupported: FakeMediaRecorder.isTypeSupported,
    });

    await voice.start();
    expect(probe.constraints).toHaveLength(1);
    voice.cancel();
    const firstTrack = probe.streams[0]?.tracks[0];
    expect(firstTrack).toBeInstanceOf(FakeTrack);
    firstTrack?.fireEnded();
    // Завершение дорожки не запускает запрос само по себе.
    expect(probe.constraints).toHaveLength(1);

    await segment.start();
    expect(probe.constraints).toHaveLength(2);
    const secondStream = probe.streams[1];
    expect(secondStream).toBeDefined();
    expect(secondStream).not.toBe(probe.streams[0]);
    await segment.stopSegment();

    secondStream?.tracks[0]?.fireError();
    expect(probe.constraints).toHaveLength(2);

    await voice.start();
    expect(probe.constraints).toHaveLength(3);
    expect(probe.streams[2]).toBeDefined();
    expect(probe.streams[2]).not.toBe(secondStream);
    voice.cancel();
    session.release();
  });

  it("отказ микрофона не кешируется: повторный запрос только по явному действию пользователя", async () => {
    const probe = createMediaDevicesProbe();
    let deny = true;
    probe.denyMicrophone(() => deny);
    const session = createMicrophoneSession({
      mediaDevices: probe.mediaDevices,
    });
    const voice = createVoiceRecorder({
      microphone: session,
      recorderCtor: FakeMediaRecorder,
      isTypeSupported: FakeMediaRecorder.isTypeSupported,
    });

    expect(voice.supported).toBe(true);
    await expect(voice.start()).rejects.toThrow(MICROPHONE_DENIED_MESSAGE);
    expect(probe.constraints).toHaveLength(1);
    expect(FakeMediaRecorder.instances).toHaveLength(0);

    // Без явного действия (старт/«Повторить») новых запросов нет.
    await Promise.resolve();
    await Promise.resolve();
    expect(probe.constraints).toHaveLength(1);

    deny = false;
    await voice.start();
    expect(probe.constraints).toHaveLength(2);
    expect(probe.streams).toHaveLength(1);
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    voice.cancel();
    session.release();
  });

  it("без mediaDevices сообщает о недоступном микрофоне и не запрашивает поток", async () => {
    const session = createMicrophoneSession({ mediaDevices: undefined });
    expect(session.available).toBe(false);
    const voice = createVoiceRecorder({
      microphone: session,
      recorderCtor: FakeMediaRecorder,
      isTypeSupported: FakeMediaRecorder.isTypeSupported,
    });
    expect(voice.supported).toBe(false);
    await expect(voice.start()).rejects.toThrow(
      MICROPHONE_UNAVAILABLE_MESSAGE,
    );
  });
});

describe("микрофон сеанса TMA: жизненный цикл", () => {
  it("освобождает поток по pagehide и при размонтировании корня, а не при закрытии отдельной записи", async () => {
    const probe = createMediaDevicesProbe();
    const session = createMicrophoneSession({
      mediaDevices: probe.mediaDevices,
    });
    const segment = createSegmentRecorder({
      microphone: session,
      recorderCtor: FakeMediaRecorder,
      isTypeSupported: FakeMediaRecorder.isTypeSupported,
    });
    const listeners = new Set<() => void>();
    const target: MicrophoneLifecycleTarget = {
      addEventListener: (type, listener) => {
        if (type === "pagehide") {
          listeners.add(listener);
        }
      },
      removeEventListener: (type, listener) => {
        if (type === "pagehide") {
          listeners.delete(listener);
        }
      },
    };
    const detach = attachMicrophoneSessionLifecycle(session, { target });

    await segment.start();
    await segment.stopSegment();
    segment.release();
    expect(probe.streams[0]?.tracks[0]?.stopped).toBe(false);
    expect(listeners.size).toBe(1);

    // Уход из TMA: pagehide освобождает дорожки.
    for (const listener of [...listeners]) {
      listener();
    }
    expect(probe.streams[0]?.tracks[0]?.stopped).toBe(true);

    // Возврат/новый старт в том же сеансе после pagehide снова запрашивает
    // поток лениво и при размонтировании корня освобождает его.
    await segment.startSegment();
    expect(probe.streams[1]?.tracks[0]?.stopped).toBe(false);
    detach();
    expect(probe.streams[1]?.tracks[0]?.stopped).toBe(true);
    expect(listeners.size).toBe(0);
  });

  it("pagehide и размонтирование корня App освобождают переданный сеанс", async () => {
    const session = {
      available: true,
      acquire: vi.fn(),
      invalidate: vi.fn(),
      release: vi.fn(),
    };
    const detach = attachMicrophoneSessionLifecycle(session);
    // Проверка на уровне helper: pagehide — release, cleanup — release.
    window.dispatchEvent(new Event("pagehide"));
    expect(session.release).toHaveBeenCalledTimes(1);
    detach();
    expect(session.release).toHaveBeenCalledTimes(2);
  });
});
