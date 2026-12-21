import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  defaultMigrationsDir,
  loadMigrations,
  runMigrations,
} from "../src/db/migrator.js";
import { createTestDatabase, type TestDatabase } from "./helpers/pg-mem.js";

/** Миграции спеки 011 (T-003), проверяемые в этом файле. */
const DESK_MIGRATIONS = [
  "007_audio_duration_limit",
  "008_recording",
  "009_content_operations",
  "010_semantic_embeddings",
] as const;

/** Схема до спеки 011: 001…006, поверх которой применяются новые миграции. */
const PRE_DESK_VERSIONS = [
  "001_init",
  "002_dictation_download_ms",
  "003_api_requests",
  "004_chapter_positions",
  "005_dictation_texts",
  "006_dictation_texts_title",
] as const;

const ALL_VERSIONS = [...PRE_DESK_VERSIONS, ...DESK_MIGRATIONS];

const NEW_TABLES = [
  "recording_sessions",
  "recording_chunks",
  "content_operations",
  "semantic_embeddings",
] as const;

type Pool = TestDatabase["pool"];

async function insertAuthor(pool: Pool, telegramId: number): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "insert into authors (id, telegram_id, username) values ($1, $2, $3)",
    [id, telegramId, "author"],
  );
  return id;
}

async function insertBook(pool: Pool, ownerId: string, title = "Книга"): Promise<string> {
  const id = randomUUID();
  await pool.query("insert into books (id, owner_id, title) values ($1, $2, $3)", [
    id,
    ownerId,
    title,
  ]);
  return id;
}

async function insertChapter(
  pool: Pool,
  bookId: string,
  title = "Глава",
  position = 0,
  text = "Первый абзац.",
): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "insert into chapters (id, book_id, title, position, text) values ($1, $2, $3, $4, $5)",
    [id, bookId, title, position, text],
  );
  return id;
}

async function insertDictationText(
  pool: Pool,
  ownerId: string,
  rawText = "сырой текст",
): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "insert into dictation_texts (id, owner_id, raw_text) values ($1, $2, $3)",
    [id, ownerId, rawText],
  );
  return id;
}

async function insertAudio(
  pool: Pool,
  authorId: string,
  durationSec: number,
): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into audio_files (id, author_id, path, duration_sec, expires_at)
     values ($1, $2, $3, $4, now() + interval '24 hours')`,
    [id, authorId, `data/audio/${id}.ogg`, durationSec],
  );
  return id;
}

async function tableNames(pool: Pool): Promise<string[]> {
  const result = await pool.query<{ table_name: string }>(
    "select table_name from information_schema.tables where table_schema = 'public'",
  );
  return result.rows.map((row) => row.table_name);
}

describe("миграции спеки 011 (007…010)", () => {
  let database: TestDatabase | undefined;
  const tempDirs: string[] = [];

  beforeEach(() => {
    database = createTestDatabase();
  });

  afterEach(async () => {
    await database?.close();
    database = undefined;
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("применяются с нуля: расширяют CHECK до 3600 и создают новые таблицы", async () => {
    const pool = database!.pool;
    const result = await runMigrations(pool);

    expect(result.applied).toEqual(ALL_VERSIONS);
    expect(result.skipped).toEqual([]);
    expect(await tableNames(pool)).toEqual(
      expect.arrayContaining([...NEW_TABLES]),
    );

    const ownerId = await insertAuthor(pool, 910_001);
    // Старый диапазон и новое расширение 0…3600 проходят, 3601 и -1 — нет.
    for (const duration of [0, 600, 3600]) {
      await expect(insertAudio(pool, ownerId, duration), `duration ${duration}`).resolves.toEqual(
        expect.any(String),
      );
    }
    for (const duration of [-1, 3601]) {
      await expect(
        insertAudio(pool, ownerId, duration),
        `duration ${duration}`,
      ).rejects.toThrow();
    }
  });

  it("идемпотентны: повторный запуск и повтор SQL не дублируют и не теряют данные", async () => {
    const pool = database!.pool;
    await runMigrations(pool);
    const ownerId = await insertAuthor(pool, 910_002);
    const audioId = await insertAudio(pool, ownerId, 3600);
    const textId = await insertDictationText(pool, ownerId, "сохранённый текст");
    const sessionId = randomUUID();
    await pool.query(
      `insert into recording_sessions (id, owner_id, expires_at)
       values ($1, $2, now() + interval '24 hours')`,
      [sessionId, ownerId],
    );
    const chunkId = randomUUID();
    await pool.query(
      `insert into recording_chunks
         (id, session_id, owner_id, part_index, chunk_index, duration_sec, audio_file_id, text_id)
       values ($1, $2, $3, 1, 0, 25, $4, $5)`,
      [chunkId, sessionId, ownerId, audioId, textId],
    );
    const operationId = randomUUID();
    await pool.query(
      `insert into content_operations (id, owner_id, kind, text_id, before, after, expires_at)
       values ($1, $2, 'attach', $3, '{"state":"before"}'::jsonb, '{"state":"after"}'::jsonb,
               now() + interval '24 hours')`,
      [operationId, ownerId, textId],
    );
    await pool.query(
      `insert into semantic_embeddings (owner_id, entity_type, entity_id, content_hash, vector, model)
       values ($1, 'chapter', $2, 'hash', '[0.1,0.2]'::jsonb, 'model')`,
      [ownerId, randomUUID()],
    );

    const second = await runMigrations(pool);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual(ALL_VERSIONS);

    const migrations = await loadMigrations(defaultMigrationsDir());
    for (const version of DESK_MIGRATIONS) {
      const migration = migrations.find((entry) => entry.version === version);
      expect(migration, version).toBeDefined();
      await expect(pool.query(migration!.sql)).resolves.toBeDefined();
    }

    const audio = await pool.query<{ duration_sec: number }>(
      "select duration_sec from audio_files where id = $1",
      [audioId],
    );
    expect(audio.rows).toEqual([{ duration_sec: 3600 }]);
    const text = await pool.query<{ raw_text: string }>(
      "select raw_text from dictation_texts where id = $1",
      [textId],
    );
    expect(text.rows).toEqual([{ raw_text: "сохранённый текст" }]);
    const chunk = await pool.query<{ text_id: string | null; audio_file_id: string | null }>(
      "select text_id, audio_file_id from recording_chunks where id = $1",
      [chunkId],
    );
    expect(chunk.rows).toEqual([{ text_id: textId, audio_file_id: audioId }]);
    // Повтор SQL не ослабил CHECK: 3601 по-прежнему отклоняется.
    await expect(insertAudio(pool, ownerId, 3601)).rejects.toThrow();
  });

  it("007 применяется поверх схемы 001…006 и сохраняет книги, главы, листы и аудио", async () => {
    const pool = database!.pool;
    const preDir = await mkdtemp(join(tmpdir(), "sofia-pre-desk-"));
    tempDirs.push(preDir);
    for (const version of PRE_DESK_VERSIONS) {
      await copyFile(
        join(defaultMigrationsDir(), `${version}.sql`),
        join(preDir, `${version}.sql`),
      );
    }
    const pre = await runMigrations(pool, { migrationsDir: preDir });
    expect(pre.applied).toEqual([...PRE_DESK_VERSIONS]);

    const ownerId = await insertAuthor(pool, 910_003);
    const bookId = await insertBook(pool, ownerId, "Старая книга");
    const chapterId = await insertChapter(pool, bookId, "Старая глава", 0, "Старый текст.");
    const textId = await insertDictationText(pool, ownerId, "Старый лист");
    await pool.query("update dictation_texts set title = $2 where id = $1", [
      textId,
      "Название листа",
    ]);
    const audioId = await insertAudio(pool, ownerId, 600);
    await pool.query(
      "insert into fragments (id, chapter_id, source, text) values ($1, $2, 'voice', $3)",
      [randomUUID(), chapterId, "Старый фрагмент"],
    );

    const applied = await runMigrations(pool);
    expect(applied.applied).toEqual([...DESK_MIGRATIONS]);
    expect(applied.skipped).toEqual([...PRE_DESK_VERSIONS]);
    expect(await tableNames(pool)).toEqual(expect.arrayContaining([...NEW_TABLES]));

    const book = await pool.query<{ title: string }>(
      "select title from books where id = $1",
      [bookId],
    );
    expect(book.rows).toEqual([{ title: "Старая книга" }]);
    const chapter = await pool.query<{ title: string; text: string; position: number }>(
      "select title, text, position from chapters where id = $1",
      [chapterId],
    );
    expect(chapter.rows).toEqual([
      { title: "Старая глава", text: "Старый текст.", position: 0 },
    ]);
    const text = await pool.query<{ title: string | null; raw_text: string }>(
      "select title, raw_text from dictation_texts where id = $1",
      [textId],
    );
    expect(text.rows).toEqual([{ title: "Название листа", raw_text: "Старый лист" }]);
    const audio = await pool.query<{ duration_sec: number }>(
      "select duration_sec from audio_files where id = $1",
      [audioId],
    );
    expect(audio.rows).toEqual([{ duration_sec: 600 }]);
    const fragments = await pool.query<{ text: string }>(
      "select text from fragments where chapter_id = $1",
      [chapterId],
    );
    expect(fragments.rows).toEqual([{ text: "Старый фрагмент" }]);

    // После 007 старые 600 с и новые 3600 с допустимы, 3601 — нет.
    await expect(insertAudio(pool, ownerId, 3600)).resolves.toEqual(expect.any(String));
    await expect(insertAudio(pool, ownerId, 3601)).rejects.toThrow();
  });

  it("recording: уникальность (session_id, part_index, chunk_index), статусы, индексы и каскады", async () => {
    const pool = database!.pool;
    await runMigrations(pool);
    const ownerId = await insertAuthor(pool, 910_004);
    const sessionId = randomUUID();
    await pool.query(
      `insert into recording_sessions (id, owner_id, expires_at)
       values ($1, $2, now() + interval '24 hours')`,
      [sessionId, ownerId],
    );
    const textId = await insertDictationText(pool, ownerId);
    const audioId = await insertAudio(pool, ownerId, 25);
    const chunkId = randomUUID();
    await pool.query(
      `insert into recording_chunks
         (id, session_id, owner_id, part_index, chunk_index, duration_sec, audio_file_id, text_id)
       values ($1, $2, $3, 1, 0, 25, $4, $5)`,
      [chunkId, sessionId, ownerId, audioId, textId],
    );

    // Тот же (session_id, part_index, chunk_index) с другим id — дубль.
    await expect(
      pool.query(
        `insert into recording_chunks
           (id, session_id, owner_id, part_index, chunk_index, duration_sec)
         values ($1, $2, $3, 1, 0, 25)`,
        [randomUUID(), sessionId, ownerId],
      ),
    ).rejects.toThrow();
    // Другая часть/чанк той же сессии — независимая запись.
    await expect(
      pool.query(
        `insert into recording_chunks
           (id, session_id, owner_id, part_index, chunk_index, duration_sec)
         values ($1, $2, $3, 1, 1, 25)`,
        [randomUUID(), sessionId, ownerId],
      ),
    ).resolves.toBeDefined();

    for (const sql of [
      "insert into recording_sessions (id, owner_id, expires_at, status) values ($1, $2, now(), 'paused')",
      `insert into recording_chunks (id, session_id, owner_id, part_index, chunk_index, duration_sec)
       values ($1, $2, $3, 0, 0, 25)`,
      `insert into recording_chunks (id, session_id, owner_id, part_index, chunk_index, duration_sec)
       values ($1, $2, $3, 1, 2, 121)`,
      `insert into recording_chunks (id, session_id, owner_id, part_index, chunk_index, duration_sec, status)
       values ($1, $2, $3, 1, 3, 25, 'done')`,
    ]) {
      const params = sql.includes("recording_sessions")
        ? [randomUUID(), ownerId]
        : [randomUUID(), sessionId, ownerId];
      await expect(pool.query(sql, params)).rejects.toThrow();
    }

    const sessionsTable = database!.db.public.getTable("recording_sessions");
    expect(sessionsTable.listIndices().map((index) => index.name)).toEqual(
      expect.arrayContaining(["recording_sessions_owner_updated_idx"]),
    );
    const chunksTable = database!.db.public.getTable("recording_chunks");
    expect(chunksTable.listIndices()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "recording_chunks_session_part_chunk_uidx",
          expressions: ["session_id", "part_index", "chunk_index"],
          unique: true,
        }),
        expect.objectContaining({
          name: "recording_chunks_session_idx",
          expressions: ["session_id"],
          unique: false,
        }),
        expect.objectContaining({
          name: "recording_chunks_owner_idx",
          expressions: ["owner_id"],
          unique: false,
        }),
      ]),
    );

    // Связь части с листом и аудио сбрасывается в null, а не удаляет чанк.
    await pool.query("delete from dictation_texts where id = $1", [textId]);
    await pool.query("delete from audio_files where id = $1", [audioId]);
    const detached = await pool.query<{
      text_id: string | null;
      audio_file_id: string | null;
    }>("select text_id, audio_file_id from recording_chunks where id = $1", [chunkId]);
    expect(detached.rows).toEqual([{ text_id: null, audio_file_id: null }]);

    // Удаление сессии и автора уносит чанки и сессии каскадом.
    await pool.query("delete from recording_sessions where id = $1", [sessionId]);
    const chunksAfterSession = await pool.query<{ n: number }>(
      "select count(*)::int as n from recording_chunks where session_id = $1",
      [sessionId],
    );
    expect(chunksAfterSession.rows[0]?.n).toBe(0);

    const otherSession = randomUUID();
    await pool.query(
      "insert into recording_sessions (id, owner_id, expires_at) values ($1, $2, now())",
      [otherSession, ownerId],
    );
    await pool.query(
      `insert into recording_chunks
         (id, session_id, owner_id, part_index, chunk_index, duration_sec)
       values ($1, $2, $3, 1, 0, 25)`,
      [randomUUID(), otherSession, ownerId],
    );
    await pool.query("delete from authors where id = $1", [ownerId]);
    for (const table of ["recording_sessions", "recording_chunks"] as const) {
      const count = await pool.query<{ n: number }>(
        `select count(*)::int as n from ${table} where owner_id = $1`,
        [ownerId],
      );
      expect(count.rows[0]?.n, `каскад автора для ${table}`).toBe(0);
    }
  });

  it("content_operations: снимки before/after, undone_at, expires_at, индексы и каскады", async () => {
    const pool = database!.pool;
    await runMigrations(pool);
    const ownerId = await insertAuthor(pool, 910_005);
    const bookId = await insertBook(pool, ownerId);
    const chapterId = await insertChapter(pool, bookId);
    const textId = await insertDictationText(pool, ownerId);
    const operationId = randomUUID();
    await pool.query(
      `insert into content_operations
         (id, owner_id, kind, text_id, source_chapter_id, before, after, expires_at)
       values ($1, $2, 'chapter_to_sheet', $3, $4, $5::jsonb, $6::jsonb,
               now() + interval '24 hours')`,
      [
        operationId,
        ownerId,
        textId,
        chapterId,
        JSON.stringify({ chapter: { id: chapterId, text: "до" } }),
        JSON.stringify({ chapterDeleted: true, textId }),
      ],
    );
    const row = await pool.query<{
      created_ids: unknown;
      before: { chapter: { text: string } };
      after: { chapterDeleted: boolean };
      undone_at: Date | string | null;
    }>(
      `select created_ids, before, after, undone_at from content_operations where id = $1`,
      [operationId],
    );
    expect(row.rows[0]?.created_ids).toEqual([]);
    expect(row.rows[0]?.before).toEqual({ chapter: { id: chapterId, text: "до" } });
    expect(row.rows[0]?.after).toEqual({ chapterDeleted: true, textId });
    expect(row.rows[0]?.undone_at).toBeNull();

    for (const sql of [
      `insert into content_operations (id, owner_id, kind, before, after, expires_at)
       values ($1, $2, 'unknown', '{}', '{}', now())`,
      `insert into content_operations (id, owner_id, kind, before, expires_at)
       values ($1, $2, 'attach', '{}', now())`,
    ]) {
      await expect(pool.query(sql, [randomUUID(), ownerId])).rejects.toThrow();
    }

    expect(database!.db.public.getTable("content_operations").listIndices()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "content_operations_owner_created_idx",
          expressions: ["owner_id", "created_at"],
          unique: false,
        }),
        expect.objectContaining({
          name: "content_operations_owner_expires_idx",
          expressions: ["owner_id", "expires_at"],
          unique: false,
        }),
      ]),
    );

    // Ссылки на лист/главу сбрасываются в null, сама операция остаётся.
    await pool.query("delete from dictation_texts where id = $1", [textId]);
    await pool.query("delete from chapters where id = $1", [chapterId]);
    const kept = await pool.query<{
      text_id: string | null;
      source_chapter_id: string | null;
    }>(
      "select text_id, source_chapter_id from content_operations where id = $1",
      [operationId],
    );
    expect(kept.rows).toEqual([{ text_id: null, source_chapter_id: null }]);

    await pool.query("delete from authors where id = $1", [ownerId]);
    const remaining = await pool.query<{ n: number }>(
      "select count(*)::int as n from content_operations where owner_id = $1",
      [ownerId],
    );
    expect(remaining.rows[0]?.n).toBe(0);
  });

  it("semantic_embeddings: первичный ключ, индекс владельца, entity_type и каскад", async () => {
    const pool = database!.pool;
    await runMigrations(pool);
    const ownerId = await insertAuthor(pool, 910_006);
    const otherOwnerId = await insertAuthor(pool, 910_007);
    const entityId = randomUUID();
    await pool.query(
      `insert into semantic_embeddings
         (owner_id, entity_type, entity_id, content_hash, vector, model)
       values ($1, 'sheet', $2, 'hash-1', '[0.1, 0.2]'::jsonb, 'model-1')`,
      [ownerId, entityId],
    );

    // Повтор сущности у того же владельца — конфликт первичного ключа.
    await expect(
      pool.query(
        `insert into semantic_embeddings
           (owner_id, entity_type, entity_id, content_hash, vector, model)
         values ($1, 'sheet', $2, 'hash-2', '[0.3]'::jsonb, 'model-1')`,
        [ownerId, entityId],
      ),
    ).rejects.toThrow();
    // Тот же entity_id другого типа/владельца — независимая запись.
    await expect(
      pool.query(
        `insert into semantic_embeddings
           (owner_id, entity_type, entity_id, content_hash, vector, model)
         values ($1, 'chapter', $2, 'hash-3', '[0.4]'::jsonb, 'model-1')`,
        [ownerId, entityId],
      ),
    ).resolves.toBeDefined();
    await expect(
      pool.query(
        `insert into semantic_embeddings
           (owner_id, entity_type, entity_id, content_hash, vector, model)
         values ($1, 'sheet', $2, 'hash-4', '[0.5]'::jsonb, 'model-1')`,
        [otherOwnerId, entityId],
      ),
    ).resolves.toBeDefined();

    await expect(
      pool.query(
        `insert into semantic_embeddings
           (owner_id, entity_type, entity_id, content_hash, vector, model)
         values ($1, 'note', $2, 'hash', '[0.1]'::jsonb, 'model')`,
        [ownerId, randomUUID()],
      ),
    ).rejects.toThrow();
    await expect(
      pool.query(
        `insert into semantic_embeddings
           (owner_id, entity_type, entity_id, content_hash, vector, model)
         values ($1, 'book', $2, 'hash', null, 'model')`,
        [ownerId, randomUUID()],
      ),
    ).rejects.toThrow();

    expect(database!.db.public.getTable("semantic_embeddings").listIndices()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "semantic_embeddings_owner_idx",
          expressions: ["owner_id"],
          unique: false,
        }),
        expect.objectContaining({
          name: "semantic_embeddings_pkey",
          unique: true,
        }),
      ]),
    );

    await pool.query("delete from authors where id = $1", [ownerId]);
    const ownerRows = await pool.query<{ n: number }>(
      "select count(*)::int as n from semantic_embeddings where owner_id = $1",
      [ownerId],
    );
    expect(ownerRows.rows[0]?.n).toBe(0);
    const otherRows = await pool.query<{ n: number }>(
      "select count(*)::int as n from semantic_embeddings where owner_id = $1",
      [otherOwnerId],
    );
    expect(otherRows.rows[0]?.n).toBe(1);
  });
});
