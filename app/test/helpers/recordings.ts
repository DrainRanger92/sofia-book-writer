/**
 * Обвязка серверных тестов чанковой записи (спека 011, T-012): фейковый ASR,
 * аудиохранилище в памяти и часы. Сеть, токены и `.env` не нужны.
 */
import type { Logger } from "../../src/logging.js";
import type { AsrPort } from "../../src/ports/asr.js";
import type { AudioStoragePort } from "../../src/ports/audio.js";
import type { RecordingChunkRepository } from "../../src/ports/repositories.js";
import { createAudioService, type AudioService } from "../../src/services/audio.js";
import { createIntakeService, type IntakeService } from "../../src/services/intake.js";
import {
  createRecordingService,
  type RecordingService,
} from "../../src/services/recordings.js";
import { createMemoryAudioStorage, type MemoryAudioStorage } from "./audio.js";
import { createFakeAsr, type FakeAsr } from "./dictation.js";
import type { TestServices } from "./services.js";

export interface TestRecordingsOptions {
  app: TestServices;
  logger: Logger;
  asr?: AsrPort;
  storage?: AudioStoragePort;
  /** Подмена репозитория чанков: проверка гонки параллельного дубля. */
  chunks?: RecordingChunkRepository;
  now?: () => Date;
  audioTtlHours?: number;
  sessionTtlHours?: number;
  onFormatRequested?: () => void;
}

export interface TestRecordings {
  service: RecordingService;
  asr: FakeAsr;
  storage: MemoryAudioStorage;
  intake: IntakeService;
  audio: AudioService;
}

export function createTestRecordings(
  options: TestRecordingsOptions,
): TestRecordings {
  const logger = options.logger;
  const asr =
    options.asr === undefined
      ? createFakeAsr()
      : (options.asr as FakeAsr);
  const storage =
    options.storage === undefined
      ? createMemoryAudioStorage()
      : (options.storage as MemoryAudioStorage);
  const now = options.now;
  const audioTtlHours = options.audioTtlHours ?? 24;
  const audio = createAudioService({
    audioFiles: options.app.repositories.audioFiles,
    ...(now === undefined ? {} : { now }),
  });
  const intake = createIntakeService({
    audioFiles: options.app.repositories.audioFiles,
    storage,
    logger,
    audioTtlHours,
    ...(now === undefined ? {} : { now }),
  });
  const service = createRecordingService({
    sessions: options.app.repositories.recordingSessions,
    chunks: options.chunks ?? options.app.repositories.recordingChunks,
    texts: options.app.repositories.dictationTexts,
    intake,
    audio,
    storage,
    audioFiles: options.app.repositories.audioFiles,
    asr,
    logger,
    audioTtlHours,
    ...(options.sessionTtlHours === undefined
      ? {}
      : { sessionTtlHours: options.sessionTtlHours }),
    ...(now === undefined ? {} : { now }),
    ...(options.onFormatRequested === undefined
      ? {}
      : { onFormatRequested: options.onFormatRequested }),
  });
  return { service, asr, storage, intake, audio };
}
