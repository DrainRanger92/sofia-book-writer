import type {
  ApiRequestRepository,
  ApiRequestRetentionRepository,
  AudioFileRepository,
  AuthorRepository,
  BookRepository,
  ChapterRepository,
  ContentOperationRepository,
  DictationRunRepository,
  DictationTextQueueRepository,
  DictationTextRepository,
  EditRepository,
  FragmentRepository,
  PendingDictationRepository,
  RecordingChunkRepository,
  RecordingRetentionRepository,
  RecordingSessionRepository,
  RetentionRepository,
  SemanticEmbeddingRepository,
  SemanticIndexQueueRepository,
} from "../../ports/repositories.js";
import type { Queryable } from "../query.js";
import {
  createApiRequestRepository,
  createApiRequestRetentionRepository,
} from "./api-requests.js";
import {
  createAudioFileRepository,
  createRetentionRepository,
} from "./audio-files.js";
import { createAuthorRepository } from "./authors.js";
import { createBookRepository } from "./books.js";
import { createChapterRepository } from "./chapters.js";
import { createContentOperationRepository } from "./content-operations.js";
import { createEditRepository } from "./edits.js";
import {
  createDictationRunRepository,
  createFragmentRepository,
} from "./dictation.js";
import {
  createDictationTextQueueRepository,
  createDictationTextRepository,
} from "./dictation-texts.js";
import { createPendingDictationRepository } from "./pending-dictations.js";
import {
  createRecordingChunkRepository,
  createRecordingRetentionRepository,
  createRecordingSessionRepository,
} from "./recordings.js";
import {
  createSemanticEmbeddingRepository,
  createSemanticIndexQueueRepository,
} from "./semantic-embeddings.js";

export interface Repositories {
  authors: AuthorRepository;
  books: BookRepository;
  chapters: ChapterRepository;
  audioFiles: AudioFileRepository;
  fragments: FragmentRepository;
  dictationRuns: DictationRunRepository;
  pendingDictations: PendingDictationRepository;
  dictationTexts: DictationTextRepository;
  dictationTextQueue: DictationTextQueueRepository;
  edits: EditRepository;
  contentOperations: ContentOperationRepository;
  recordingSessions: RecordingSessionRepository;
  recordingChunks: RecordingChunkRepository;
  recordingRetention: RecordingRetentionRepository;
  retention: RetentionRepository;
  apiRequests: ApiRequestRepository;
  apiRequestRetention: ApiRequestRetentionRepository;
  semanticEmbeddings: SemanticEmbeddingRepository;
  semanticIndexQueue: SemanticIndexQueueRepository;
}

/** Собирает Postgres-репозитории поверх пула (`pg` или `pg-mem` в тестах). */
export function createRepositories(db: Queryable): Repositories {
  return {
    authors: createAuthorRepository(db),
    books: createBookRepository(db),
    chapters: createChapterRepository(db),
    audioFiles: createAudioFileRepository(db),
    fragments: createFragmentRepository(db),
    dictationRuns: createDictationRunRepository(db),
    pendingDictations: createPendingDictationRepository(db),
    dictationTexts: createDictationTextRepository(db),
    dictationTextQueue: createDictationTextQueueRepository(db),
    edits: createEditRepository(db),
    contentOperations: createContentOperationRepository(db),
    recordingSessions: createRecordingSessionRepository(db),
    recordingChunks: createRecordingChunkRepository(db),
    recordingRetention: createRecordingRetentionRepository(db),
    retention: createRetentionRepository(db),
    apiRequests: createApiRequestRepository(db),
    apiRequestRetention: createApiRequestRetentionRepository(db),
    semanticEmbeddings: createSemanticEmbeddingRepository(db),
    semanticIndexQueue: createSemanticIndexQueueRepository(db),
  };
}
