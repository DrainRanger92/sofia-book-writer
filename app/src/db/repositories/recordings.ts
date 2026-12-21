/**
 * Сессии и чанки длинной записи (`recording_sessions`, `recording_chunks`,
 * specs/011-sofia-desk, T-012).
 *
 * Владелец — первый аргумент каждого метода: чужая сессия и чужой чанк не
 * читаются и не изменяются. Уникальность `(session_id, part_index,
 * chunk_index)` обеспечивает отсутствие дублей даже при параллельных загрузках:
 * `create` возвращает `null` на SQLSTATE `23505`, а сервис перечитывает
 * сохранённый чанк. Тексты и аудио в этом слое не логируются.
 */
import { randomUUID } from "node:crypto";
import type {
  NewRecordingChunk,
  NewRecordingSession,
  RecordingChunk,
  RecordingChunkRepository,
  RecordingChunkStatus,
  RecordingRetentionRepository,
  RecordingSession,
  RecordingSessionRepository,
  RecordingSessionStatus,
} from "../../ports/repositories.js";
import { toDate, toInteger, type Queryable } from "../query.js";

type RecordingSessionRow = {
  id: string;
  owner_id: string;
  status: string;
  title: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  finished_at: Date | string | null;
  expires_at: Date | string;
  deleted_at: Date | string | null;
};

type RecordingChunkRow = {
  id: string;
  session_id: string;
  owner_id: string;
  part_index: number | string;
  chunk_index: number | string;
  duration_sec: number | string;
  audio_file_id: string | null;
  text_id: string | null;
  status: string;
  transcript: string | null;
  error_code: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const SESSION_COLUMNS =
  "id, owner_id, status, title, created_at, updated_at, finished_at, expires_at, deleted_at";
const CHUNK_COLUMNS =
  "id, session_id, owner_id, part_index, chunk_index, duration_sec, audio_file_id, text_id, status, transcript, error_code, created_at, updated_at";

const SESSION_STATUSES: readonly RecordingSessionStatus[] = [
  "recording",
  "finished",
  "expired",
];
const CHUNK_STATUSES: readonly RecordingChunkStatus[] = [
  "uploaded",
  "recognized",
  "failed",
];

function toNullableDate(value: Date | string | null): Date | null {
  return value === null ? null : toDate(value);
}

function parseValue<T extends string>(
  value: string,
  allowed: readonly T[],
  field: string,
): T {
  const parsed = allowed.find((candidate) => candidate === value);
  if (parsed === undefined) {
    throw new Error(`неизвестное значение ${field} в хранилище`);
  }
  return parsed;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "23505"
  );
}

function toSession(row: RecordingSessionRow): RecordingSession {
  return {
    id: row.id,
    ownerId: row.owner_id,
    status: parseValue(row.status, SESSION_STATUSES, "status"),
    title: row.title,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
    finishedAt: toNullableDate(row.finished_at),
    expiresAt: toDate(row.expires_at),
    deletedAt: toNullableDate(row.deleted_at),
  };
}

function toChunk(row: RecordingChunkRow): RecordingChunk {
  return {
    id: row.id,
    sessionId: row.session_id,
    ownerId: row.owner_id,
    partIndex: toInteger(row.part_index),
    chunkIndex: toInteger(row.chunk_index),
    durationSec: toInteger(row.duration_sec),
    audioFileId: row.audio_file_id,
    textId: row.text_id,
    status: parseValue(row.status, CHUNK_STATUSES, "chunk status"),
    transcript: row.transcript,
    errorCode: row.error_code,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}

export function createRecordingSessionRepository(
  db: Queryable,
): RecordingSessionRepository {
  return {
    async create(ownerId: string, input: NewRecordingSession) {
      const result = await db.query<RecordingSessionRow>(
        `insert into recording_sessions
           (id, owner_id, status, title, created_at, updated_at, expires_at)
         values ($1, $2, 'recording', null, $3, $3, $4)
         returning ${SESSION_COLUMNS}`,
        [randomUUID(), ownerId, input.createdAt, input.expiresAt],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("сессия записи не сохранена: пустой результат insert");
      }
      return toSession(row);
    },

    async findById(ownerId: string, sessionId: string) {
      const result = await db.query<RecordingSessionRow>(
        `select ${SESSION_COLUMNS}
         from recording_sessions
         where id = $1 and owner_id = $2 and deleted_at is null`,
        [sessionId, ownerId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toSession(row);
    },

    async touch(ownerId, sessionId, updatedAt, expiresAt) {
      const result = await db.query<RecordingSessionRow>(
        `update recording_sessions
         set updated_at = $3, expires_at = $4
         where id = $1 and owner_id = $2 and deleted_at is null
         returning ${SESSION_COLUMNS}`,
        [sessionId, ownerId, updatedAt, expiresAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toSession(row);
    },

    async finish(ownerId, sessionId, finishedAt) {
      const updated = await db.query<RecordingSessionRow>(
        `update recording_sessions
         set status = 'finished', finished_at = $3, updated_at = $3
         where id = $1 and owner_id = $2 and deleted_at is null
           and status = 'recording'
         returning ${SESSION_COLUMNS}`,
        [sessionId, ownerId, finishedAt],
      );
      const row = updated.rows[0];
      if (row !== undefined) {
        return toSession(row);
      }
      // Повтор завершения идемпотентен: возвращаем уже завершённую строку.
      const existing = await db.query<RecordingSessionRow>(
        `select ${SESSION_COLUMNS}
         from recording_sessions
         where id = $1 and owner_id = $2 and deleted_at is null
           and status = 'finished'`,
        [sessionId, ownerId],
      );
      const finished = existing.rows[0];
      return finished === undefined ? null : toSession(finished);
    },

    async expire(ownerId, sessionId, expiredAt) {
      const updated = await db.query<RecordingSessionRow>(
        `update recording_sessions
         set status = 'expired', updated_at = $3
         where id = $1 and owner_id = $2 and deleted_at is null
           and status = 'recording' and expires_at <= $3
         returning ${SESSION_COLUMNS}`,
        [sessionId, ownerId, expiredAt],
      );
      const row = updated.rows[0];
      if (row !== undefined) {
        return toSession(row);
      }
      // Повторное обращение к уже истёкшей/завершённой сессии не меняет
      // статус и `expires_at`; чужая/удалённая — `null`.
      const existing = await db.query<RecordingSessionRow>(
        `select ${SESSION_COLUMNS}
         from recording_sessions
         where id = $1 and owner_id = $2 and deleted_at is null
           and status in ('expired', 'finished')`,
        [sessionId, ownerId],
      );
      const current = existing.rows[0];
      return current === undefined ? null : toSession(current);
    },
  };
}

export function createRecordingChunkRepository(
  db: Queryable,
): RecordingChunkRepository {
  return {
    async create(ownerId: string, input: NewRecordingChunk) {
      // Сессия проверяется до вставки: чужой owner_id не создаст чанк.
      const session = await db.query<{ id: string }>(
        `select id from recording_sessions
         where id = $1 and owner_id = $2 and deleted_at is null`,
        [input.sessionId, ownerId],
      );
      if (session.rows.length === 0) {
        return null;
      }
      const createdAt = input.createdAt ?? new Date();
      const updatedAt = input.updatedAt ?? createdAt;
      try {
        const result = await db.query<RecordingChunkRow>(
          `insert into recording_chunks
             (id, session_id, owner_id, part_index, chunk_index, duration_sec,
              audio_file_id, text_id, status, transcript, error_code,
              created_at, updated_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           returning ${CHUNK_COLUMNS}`,
          [
            randomUUID(),
            input.sessionId,
            ownerId,
            input.partIndex,
            input.chunkIndex,
            input.durationSec,
            input.audioFileId,
            input.textId,
            input.status ?? "uploaded",
            input.transcript ?? null,
            input.errorCode ?? null,
            createdAt,
            updatedAt,
          ],
        );
        const row = result.rows[0];
        return row === undefined ? null : toChunk(row);
      } catch (error) {
        if (isUniqueViolation(error)) {
          return null;
        }
        throw error;
      }
    },

    async find(ownerId, sessionId, partIndex, chunkIndex) {
      const result = await db.query<RecordingChunkRow>(
        `select ${CHUNK_COLUMNS}
         from recording_chunks
         where owner_id = $1 and session_id = $2
           and part_index = $3 and chunk_index = $4`,
        [ownerId, sessionId, partIndex, chunkIndex],
      );
      const row = result.rows[0];
      return row === undefined ? null : toChunk(row);
    },

    async listBySession(ownerId, sessionId) {
      const result = await db.query<RecordingChunkRow>(
        `select ${CHUNK_COLUMNS}
         from recording_chunks
         where owner_id = $1 and session_id = $2
         order by part_index asc, chunk_index asc, id asc`,
        [ownerId, sessionId],
      );
      return result.rows.map((row) => toChunk(row));
    },

    async listByPart(ownerId, sessionId, partIndex) {
      const result = await db.query<RecordingChunkRow>(
        `select ${CHUNK_COLUMNS}
         from recording_chunks
         where owner_id = $1 and session_id = $2 and part_index = $3
         order by chunk_index asc, id asc`,
        [ownerId, sessionId, partIndex],
      );
      return result.rows.map((row) => toChunk(row));
    },

    async updateResult(
      ownerId,
      chunkId,
      status,
      transcript,
      errorCode,
      updatedAt,
    ) {
      const result = await db.query<RecordingChunkRow>(
        `update recording_chunks
         set status = $3, transcript = $4, error_code = $5, updated_at = $6
         where id = $1 and owner_id = $2
         returning ${CHUNK_COLUMNS}`,
        [chunkId, ownerId, status, transcript, errorCode, updatedAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toChunk(row);
    },
  };
}

/**
 * Системная выборка/очистка истёкших сессий и их чанков (T-013). Листы в
 * `dictation_texts` не затрагиваются: финализация непустых частей идёт в
 * `RetentionService` через owner-scoped репозиторий текстов.
 */
export function createRecordingRetentionRepository(
  db: Queryable,
): RecordingRetentionRepository {
  return {
    async listExpiredSessions(now) {
      const result = await db.query<RecordingSessionRow>(
        `select ${SESSION_COLUMNS}
         from recording_sessions
         where deleted_at is null and expires_at <= $1
         order by expires_at asc`,
        [now],
      );
      return result.rows.map((row) => toSession(row));
    },

    async listChunksBySession(sessionId) {
      const result = await db.query<RecordingChunkRow>(
        `select ${CHUNK_COLUMNS}
         from recording_chunks
         where session_id = $1
         order by part_index asc, chunk_index asc, id asc`,
        [sessionId],
      );
      return result.rows.map((row) => toChunk(row));
    },

    async markExpired(sessionId, expiredAt) {
      const result = await db.query<{ id: string }>(
        `update recording_sessions
         set status = 'expired', updated_at = $2
         where id = $1 and deleted_at is null and status = 'recording'
         returning id`,
        [sessionId, expiredAt],
      );
      return result.rows.length > 0;
    },

    async deleteChunksBySession(sessionId) {
      const result = await db.query<{ id: string }>(
        `delete from recording_chunks
         where session_id = $1
         returning id`,
        [sessionId],
      );
      return result.rows.length;
    },

    async markDeleted(sessionId, deletedAt) {
      const result = await db.query<{ id: string }>(
        `update recording_sessions
         set deleted_at = $2
         where id = $1 and deleted_at is null
         returning id`,
        [sessionId, deletedAt],
      );
      return result.rows.length > 0;
    },
  };
}
