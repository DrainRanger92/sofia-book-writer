import { beforeEach, describe, expect, it } from "vitest";
import {
  EMPTY_RECORDING_MESSAGE,
  MICROPHONE_DENIED_MESSAGE,
  MICROPHONE_UNAVAILABLE_MESSAGE,
  RECORDER_UNSUPPORTED_MESSAGE,
  RecordingError,
  type MediaRecorderConstructorLike,
} from "./recorder";
import {
  FIRST_SEGMENT_DURATION_SEC,
  FIRST_SEGMENT_MAX_DURATION_SEC,
  FIRST_SEGMENT_MIN_DURATION_SEC,
  SEGMENT_DURATION_SEC,
  SEGMENT_MAX_DURATION_SEC,
  SEGMENT_MIN_DURATION_SEC,
  SEGMENT_TARGET_MAX_DURATION_SEC,
  SEGMENT_TARGET_MIN_DURATION_SEC,
  clampSegmentDuration,
  createSegmentRecorder,
  segmentDurationSecForChunk,
  type SegmentRecorder,
} from "./segments";
import {
  FakeMediaRecorder,
  FakeStream,
  FakeTrack,
  createSharedRecorderHarness,
} from "../test/dictation-fakes";

interface SegmentHarness {
  readonly recorder: SegmentRecorder;
  readonly constraints: Array<{ audio: { channelCount: number } }>;
  readonly streams: FakeStream[];
  instances(): FakeMediaRecorder[];
}

function createSegmentHarness(
  options: { denyMicrophone?: boolean; withoutRecorder?: boolean } = {},
): SegmentHarness {
  FakeMediaRecorder.reset();
  const constraints: Array<{ audio: { channelCount: number } }> = [];
  const streams: FakeStream[] = [];
  const mediaDevices = {
    getUserMedia: async (request: {
      audio: { channelCount: number };
    }): Promise<FakeStream> => {
      constraints.push(request);
      if (options.denyMicrophone === true) {
        throw new Error("NotAllowedError");
      }
      const stream = new FakeStream([new FakeTrack()]);
      streams.push(stream);
      return stream;
    },
  };
  const recorderCtor =
    options.withoutRecorder === true
      ? undefined
      : (FakeMediaRecorder as unknown as MediaRecorderConstructorLike);
  return {
    recorder: createSegmentRecorder({
      mediaDevices,
      recorderCtor,
      isTypeSupported: FakeMediaRecorder.isTypeSupported,
    }),
    constraints,
    streams,
    instances: () => FakeMediaRecorder.instances,
  };
}

beforeEach(() => {
  FakeMediaRecorder.reset();
});

describe("сегментная запись: MIME, поток и границы", () => {
  it("держит пороги первого/последующих чанков и допустимый диапазон 1…120 с", () => {
    expect(FIRST_SEGMENT_MIN_DURATION_SEC).toBe(3);
    expect(FIRST_SEGMENT_MAX_DURATION_SEC).toBe(5);
    expect(FIRST_SEGMENT_DURATION_SEC).toBeGreaterThanOrEqual(
      FIRST_SEGMENT_MIN_DURATION_SEC,
    );
    expect(FIRST_SEGMENT_DURATION_SEC).toBeLessThanOrEqual(
      FIRST_SEGMENT_MAX_DURATION_SEC,
    );
    expect(SEGMENT_TARGET_MIN_DURATION_SEC).toBe(15);
    expect(SEGMENT_TARGET_MAX_DURATION_SEC).toBe(25);
    expect(SEGMENT_DURATION_SEC).toBeGreaterThanOrEqual(
      SEGMENT_TARGET_MIN_DURATION_SEC,
    );
    expect(SEGMENT_DURATION_SEC).toBeLessThanOrEqual(
      SEGMENT_TARGET_MAX_DURATION_SEC,
    );
    expect(segmentDurationSecForChunk(0)).toBe(FIRST_SEGMENT_DURATION_SEC);
    expect(segmentDurationSecForChunk(0)).toBeGreaterThanOrEqual(3);
    expect(segmentDurationSecForChunk(0)).toBeLessThanOrEqual(5);
    expect(segmentDurationSecForChunk(1)).toBe(SEGMENT_DURATION_SEC);
    expect(segmentDurationSecForChunk(2)).toBe(SEGMENT_DURATION_SEC);
    expect(segmentDurationSecForChunk(7)).toBe(SEGMENT_DURATION_SEC);
    expect(segmentDurationSecForChunk(1)).toBeGreaterThanOrEqual(15);
    expect(segmentDurationSecForChunk(1)).toBeLessThanOrEqual(25);
    expect(SEGMENT_MIN_DURATION_SEC).toBe(1);
    expect(SEGMENT_MAX_DURATION_SEC).toBe(120);
    expect(clampSegmentDuration(0)).toBe(1);
    expect(clampSegmentDuration(-5)).toBe(1);
    expect(clampSegmentDuration(0.9)).toBe(1);
    expect(clampSegmentDuration(4)).toBe(4);
    expect(clampSegmentDuration(20)).toBe(20);
    expect(clampSegmentDuration(25)).toBe(25);
    expect(clampSegmentDuration(120)).toBe(120);
    expect(clampSegmentDuration(121)).toBe(120);
    expect(clampSegmentDuration(Number.NaN)).toBe(1);
    expect(clampSegmentDuration(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it("запрашивает моно и битрейт один раз, а новый сегмент стартует на том же потоке", async () => {
    const harness = createSegmentHarness();
    expect(harness.recorder.supported).toBe(true);
    await harness.recorder.start();

    expect(harness.constraints).toEqual([{ audio: { channelCount: 1 } }]);
    const first = harness.instances()[0];
    expect(first?.options).toEqual({
      mimeType: "audio/webm;codecs=opus",
      audioBitsPerSecond: 32_000,
    });
    expect(first?.state).toBe("recording");

    const firstClip = await harness.recorder.stopSegment();
    expect(firstClip.contentType).toBe("audio/webm;codecs=opus");
    expect(firstClip.blob.size).toBeGreaterThan(0);
    expect(harness.streams[0]?.tracks[0]?.stopped).toBe(false);
    expect(first?.state).toBe("inactive");

    await harness.recorder.startSegment();
    const instances = harness.instances();
    expect(instances).toHaveLength(2);
    expect(instances[1]?.stream).toBe(instances[0]?.stream);
    expect(harness.constraints).toHaveLength(1);
    expect(instances[1]?.state).toBe("recording");

    const secondClip = await harness.recorder.stopSegment();
    expect(secondClip.blob.size).toBeGreaterThan(0);
    expect(harness.streams[0]?.tracks[0]?.stopped).toBe(false);

    harness.recorder.release();
    expect(harness.streams[0]?.tracks[0]?.stopped).toBe(true);
  });

  it("пустой сегмент даёт ошибку и не закрывает поток", async () => {
    const harness = createSegmentHarness();
    await harness.recorder.start();
    const first = harness.instances()[0];
    if (first) {
      first.payload = null;
    }

    await expect(harness.recorder.stopSegment()).rejects.toThrow(
      EMPTY_RECORDING_MESSAGE,
    );
    expect(harness.streams[0]?.tracks[0]?.stopped).toBe(false);

    await harness.recorder.startSegment();
    expect(harness.instances()).toHaveLength(2);
    harness.recorder.release();
  });

  it("без MediaRecorder или микрофона объясняет недоступность по-русски", async () => {
    const withoutRecorder = createSegmentHarness({ withoutRecorder: true });
    expect(withoutRecorder.recorder.supported).toBe(false);
    await expect(withoutRecorder.recorder.start()).rejects.toThrow(
      RECORDER_UNSUPPORTED_MESSAGE,
    );

    const denied = createSegmentHarness({ denyMicrophone: true });
    const failure = await denied.recorder.start().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RecordingError);
    expect((failure as Error).message).toBe(MICROPHONE_DENIED_MESSAGE);
    expect(denied.instances()).toHaveLength(0);

    const noDevices = createSegmentRecorder({
      mediaDevices: undefined,
      recorderCtor: FakeMediaRecorder as unknown as MediaRecorderConstructorLike,
      isTypeSupported: FakeMediaRecorder.isTypeSupported,
    });
    expect(noDevices.supported).toBe(false);
    await expect(noDevices.start()).rejects.toThrow(
      MICROPHONE_UNAVAILABLE_MESSAGE,
    );
  });

  it("startSegment до старта отклоняется, а release освобождает дорожки повторно безопасно", async () => {
    const harness = createSegmentHarness();
    await expect(harness.recorder.startSegment()).rejects.toThrow(
      "Не удалось записать голос. Попробуйте ещё раз.",
    );

    await harness.recorder.start();
    harness.recorder.release();
    harness.recorder.release();
    expect(harness.streams[0]?.tracks[0]?.stopped).toBe(true);
  });

  it("cancelSegment отбрасывает текущий сегмент и оставляет поток для нового", async () => {
    const harness = createSegmentHarness();
    await harness.recorder.start();
    harness.recorder.cancelSegment();
    expect(harness.streams[0]?.tracks[0]?.stopped).toBe(false);
    await harness.recorder.startSegment();
    expect(harness.instances()).toHaveLength(2);
    expect((await harness.recorder.stopSegment()).blob.size).toBeGreaterThan(0);
    harness.recorder.release();
  });
});

describe("сегментная запись на общем потоке сеанса TMA", () => {
  it("stopSegment/startSegment/cancelSegment/release не останавливают общий поток, а release сеанса — останавливает", async () => {
    const harness = createSharedRecorderHarness();
    const recorder = harness.segmentRecorder;
    expect(recorder.supported).toBe(true);

    await recorder.start();
    expect(harness.constraints).toEqual([{ audio: { channelCount: 1 } }]);
    const track = harness.streams[0]?.tracks[0];
    expect(track).toBeDefined();

    const first = await recorder.stopSegment();
    expect(first.blob.size).toBeGreaterThan(0);
    expect(track?.stopped).toBe(false);

    await recorder.startSegment();
    await recorder.stopSegment();
    recorder.cancelSegment();
    await recorder.startSegment();
    recorder.release();
    expect(track?.stopped).toBe(false);
    expect(harness.constraints).toHaveLength(1);

    harness.microphone.release();
    expect(track?.stopped).toBe(true);
  });

  it("завершение дорожки даёт новый поток только на следующем сегменте", async () => {
    const harness = createSharedRecorderHarness();
    const recorder = harness.segmentRecorder;
    await recorder.start();
    await recorder.stopSegment();
    const firstTrack = harness.streams[0]?.tracks[0];
    firstTrack?.fireEnded();
    expect(harness.constraints).toHaveLength(1);

    await recorder.startSegment();
    expect(harness.constraints).toHaveLength(2);
    expect(harness.streams[1]).toBeDefined();
    const clip = await recorder.stopSegment();
    expect(clip.blob.size).toBeGreaterThan(0);
    recorder.release();
    harness.microphone.release();
  });
});
