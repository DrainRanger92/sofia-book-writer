/**
 * Не подтверждённые голосовые тексты и черновики в Postgres (`dictation_texts`).
 *
 * Владелец всегда передаётся первым аргументом: чужая запись не читается и не
 * изменяется. Условные `update ... where` — основа конкурентности: `queued ->
 * running` захватывает задачу форматирования ровно один раз, `confirmed_at is
 * null` — ровно один захват подтверждения, а финальные записи воркера идут
 * только по активной строке, поэтому поздний ответ LLM не перезаписывает
 * удалённый или подтверждённый текст. TTL/`expires_at` у таблицы нет.
 */
import { randomUUID } from "node:crypto";
import type {
  DictationFormatStatus,
  DictationText,
  DictationTextState,
  DictationTextVariant,
} from "../../domain/dictation-texts.js";
import {
  SEARCH_ORDER_BY,
  SEARCH_ORDER_DIRECTION,
  containsSearchQuery,
} from "../../domain/search.js";
import type {
  DictationTextQueueRepository,
  DictationTextRepository,
} from "../../ports/repositories.js";
import type { SqlExecutor } from "../../ports/transaction.js";
import { toDate, toInteger, type Queryable } from "../query.js";

type DictationTextRow = {
  id: string;
  owner_id: string;
  target_book_id: string | null;
  target_chapter_id: string | null;
  title: string | null;
  raw_text: string;
  formatted_text: string | null;
  state: string;
  format_status: string;
  format_attempts: number | string;
  format_requested_at: Date | string | null;
  format_started_at: Date | string | null;
  format_finished_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  confirmed_at: Date | string | null;
  confirmed_chapter_id: string | null;
  confirmed_variant: string | null;
  confirmed_added_words: number | string | null;
  deleted_at: Date | string | null;
};

const DICTATION_TEXT_COLUMNS =
  "id, owner_id, target_book_id, target_chapter_id, title, raw_text, formatted_text, " +
  "state, format_status, format_attempts, format_requested_at, format_started_at, " +
  "format_finished_at, created_at, updated_at, confirmed_at, confirmed_chapter_id, " +
  "confirmed_variant, confirmed_added_words, deleted_at";

const STATES: readonly DictationTextState[] = ["unconfirmed", "draft"];
const FORMAT_STATUSES: readonly DictationFormatStatus[] = [
  "idle",
  "queued",
  "running",
  "ready",
  "failed",
];
const VARIANTS: readonly DictationTextVariant[] = ["raw", "formatted"];

/**
 * SQL-условие видимости листа в активной ленте, поиске и семантической
 * индексации: лист не является незакрытой частью записи (`format_status =
 * 'idle'` и на него ссылаются `recording_chunks`). Незакрытая часть доступна
 * только через `GET /api/dictation/recordings/:id`. `ownerParam` — плейсхолдер
 * владельца в запросе (`$1`); `null` — системная выборка по всем владельцам
 * (`text_id` глобально уникален и ссылается на конкретный лист).
 * `pg-mem` не разбирает коррелированные подзапросы с алиасом, поэтому условие
 * строится через `not in` и владельца-параметр.
 */
export function visibleDictationTextSql(ownerParam: string | null = "$1"): string {
  const ownerFilter =
    ownerParam === null ? "" : ` and rc.owner_id = ${ownerParam}`;
  return `(format_status <> 'idle' or id not in (
    select rc.text_id from recording_chunks rc
    where rc.text_id is not null${ownerFilter}
  ))`;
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

function toNullableDate(value: Date | string | null): Date | null {
  return value === null ? null : toDate(value);
}

function toNullableInteger(value: number | string | null): number | null {
  return value === null ? null : toInteger(value);
}

function toDictationText(row: DictationTextRow): DictationText {
  return {
    id: row.id,
    ownerId: row.owner_id,
    targetBookId: row.target_book_id,
    targetChapterId: row.target_chapter_id,
    title: row.title,
    rawText: row.raw_text,
    formattedText: row.formatted_text,
    state: parseValue(row.state, STATES, "state"),
    formatStatus: parseValue(
      row.format_status,
      FORMAT_STATUSES,
      "format_status",
    ),
    formatAttempts: toInteger(row.format_attempts),
    formatRequestedAt: toNullableDate(row.format_requested_at),
    formatStartedAt: toNullableDate(row.format_started_at),
    formatFinishedAt: toNullableDate(row.format_finished_at),
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
    confirmedAt: toNullableDate(row.confirmed_at),
    confirmedChapterId: row.confirmed_chapter_id,
    confirmedVariant:
      row.confirmed_variant === null
        ? null
        : parseValue(row.confirmed_variant, VARIANTS, "confirmed_variant"),
    confirmedAddedWords: toNullableInteger(row.confirmed_added_words),
    deletedAt: toNullableDate(row.deleted_at),
  };
}

export function createDictationTextRepository(
  db: Queryable,
): DictationTextRepository {
  const executorOf = (executor?: SqlExecutor): SqlExecutor => executor ?? db;

  return {
    async create(ownerId, input, executor = db) {
      const now = input.createdAt ?? new Date();
      const result = await executor.query<DictationTextRow>(
        `insert into dictation_texts
           (id, owner_id, target_book_id, target_chapter_id, title, raw_text,
            formatted_text, state, format_status, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
         returning ${DICTATION_TEXT_COLUMNS}`,
        [
          randomUUID(),
          ownerId,
          input.targetBookId,
          input.targetChapterId,
          input.title ?? null,
          input.rawText,
          input.formattedText ?? null,
          input.state ?? "unconfirmed",
          input.formatStatus ?? "idle",
          now,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("текст диктовки не сохранён: пустой результат insert");
      }
      return toDictationText(row);
    },

    async listActive(ownerId) {
      const result = await db.query<DictationTextRow>(
        `select ${DICTATION_TEXT_COLUMNS}
         from dictation_texts
         where owner_id = $1 and deleted_at is null and confirmed_at is null
           and ${visibleDictationTextSql()}
         order by created_at desc, id desc`,
        [ownerId],
      );
      return result.rows.map((row) => toDictationText(row));
    },

    async findById(ownerId, textId, executor = db) {
      const result = await executor.query<DictationTextRow>(
        `select ${DICTATION_TEXT_COLUMNS}
         from dictation_texts
         where id = $1 and owner_id = $2`,
        [textId, ownerId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async renameTitle(ownerId, textId, title, updatedAt) {
      const result = await db.query<DictationTextRow>(
        `update dictation_texts
         set title = $3, updated_at = $4
         where id = $1 and owner_id = $2
           and deleted_at is null and confirmed_at is null
         returning ${DICTATION_TEXT_COLUMNS}`,
        [textId, ownerId, title, updatedAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async updateTextIfCurrent(
      ownerId,
      textId,
      variant,
      expectedText,
      expectedUpdatedAt,
      nextText,
      updatedAt,
    ) {
      // Владелец, активность и обе части CAS проверяются одним условным
      // update: если между чтением и записью текст или версия изменились,
      // строка не обновится и автор получит `409 sheet_changed`.
      const result =
        variant === "raw"
          ? await db.query<DictationTextRow>(
              `update dictation_texts
               set raw_text = $3, updated_at = $4
               where id = $1 and owner_id = $2
                 and deleted_at is null and confirmed_at is null
                 and updated_at = $6 and raw_text = $5
               returning ${DICTATION_TEXT_COLUMNS}`,
              [
                textId,
                ownerId,
                nextText,
                updatedAt,
                expectedText,
                expectedUpdatedAt,
              ],
            )
          : await db.query<DictationTextRow>(
              `update dictation_texts
               set formatted_text = $3, updated_at = $4
               where id = $1 and owner_id = $2
                 and deleted_at is null and confirmed_at is null
                 and format_status = 'ready'
                 and updated_at = $6 and formatted_text = $5
               returning ${DICTATION_TEXT_COLUMNS}`,
              [
                textId,
                ownerId,
                nextText,
                updatedAt,
                expectedText,
                expectedUpdatedAt,
              ],
            );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async updateRawText(ownerId, textId, rawText, updatedAt) {
      const result = await db.query<DictationTextRow>(
        `update dictation_texts
         set raw_text = $3, updated_at = $4
         where id = $1 and owner_id = $2
           and deleted_at is null and confirmed_at is null
         returning ${DICTATION_TEXT_COLUMNS}`,
        [textId, ownerId, rawText, updatedAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async isOpenRecordingPart(ownerId, textId, executor = db) {
      const result = await executorOf(executor).query<{ id: string }>(
        `select id
         from dictation_texts
         where id = $2 and owner_id = $1
           and deleted_at is null and confirmed_at is null
           and format_status = 'idle'
           and id in (
             select rc.text_id from recording_chunks rc
             where rc.owner_id = $1 and rc.text_id is not null
           )
         limit 1`,
        [ownerId, textId],
      );
      return result.rows.length > 0;
    },

    async searchActive(ownerId, query) {
      const pattern = `%${query.toLowerCase()}%`;
      const result = await db.query<DictationTextRow>(
        `select ${DICTATION_TEXT_COLUMNS}
         from dictation_texts
         where owner_id = $1
           and deleted_at is null and confirmed_at is null
           and (lower(coalesce(title, '')) like $2
             or lower(raw_text) like $2)
           and ${visibleDictationTextSql()}
         order by created_at desc, id desc`,
        [ownerId, pattern],
      );
      return result.rows.map((row) => toDictationText(row));
    },

    async searchActiveForSearch(ownerId, query, limit) {
      const pattern = `%${query.toLowerCase()}%`;
      // `like` в pg-mem не матчит многострочный текст, поэтому строки с `\n`
      // дополнительно попадают кандидатами через `not like '%'`; точное
      // вхождение без учёта регистра проверяется `containsSearchQuery`.
      const result = await db.query<DictationTextRow>(
        `select ${DICTATION_TEXT_COLUMNS}
         from dictation_texts
         where owner_id = $1
           and deleted_at is null and confirmed_at is null
           and ${visibleDictationTextSql()}
           and (lower(coalesce(title, '')) like $2
             or lower(raw_text) like $2
             or lower(coalesce(formatted_text, '')) like $2
             or raw_text not like '%'
             or coalesce(formatted_text, '') not like '%'
             or coalesce(title, '') not like '%')
         order by ${SEARCH_ORDER_BY} ${SEARCH_ORDER_DIRECTION}, id ${SEARCH_ORDER_DIRECTION}`,
        [ownerId, pattern],
      );
      return result.rows
        .map((row) => toDictationText(row))
        .filter(
          (text) =>
            containsSearchQuery(text.title ?? "", query) ||
            containsSearchQuery(text.rawText, query) ||
            containsSearchQuery(text.formattedText ?? "", query),
        )
        .slice(0, limit);
    },

    async markDraft(ownerId, textId, updatedAt) {
      const result = await db.query<DictationTextRow>(
        `update dictation_texts
         set state = 'draft', updated_at = $3
         where id = $1 and owner_id = $2
           and deleted_at is null and confirmed_at is null
         returning ${DICTATION_TEXT_COLUMNS}`,
        [textId, ownerId, updatedAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async requestFormat(ownerId, textId, requestedAt) {
      const updated = await db.query<DictationTextRow>(
        `update dictation_texts
         set format_status = 'queued',
             format_requested_at = $3,
             format_started_at = null,
             format_finished_at = null,
             updated_at = $3
         where id = $1 and owner_id = $2
           and deleted_at is null and confirmed_at is null
           and format_status in ('idle', 'failed', 'ready')
         returning ${DICTATION_TEXT_COLUMNS}`,
        [textId, ownerId, requestedAt],
      );
      const row = updated.rows[0];
      if (row !== undefined) {
        return toDictationText(row);
      }
      // Повтор для уже поставленной или выполняемой задачи не создаёт дубль.
      const current = await db.query<DictationTextRow>(
        `select ${DICTATION_TEXT_COLUMNS}
         from dictation_texts
         where id = $1 and owner_id = $2
           and deleted_at is null and confirmed_at is null
           and format_status in ('queued', 'running')`,
        [textId, ownerId],
      );
      const existing = current.rows[0];
      return existing === undefined ? null : toDictationText(existing);
    },

    async claimFormatTask(ownerId, textId, startedAt) {
      const result = await db.query<DictationTextRow>(
        `update dictation_texts
         set format_status = 'running',
             format_attempts = format_attempts + 1,
             format_started_at = $3,
             format_finished_at = null,
             updated_at = $3
         where id = $1 and owner_id = $2
           and deleted_at is null and confirmed_at is null
           and format_status = 'queued'
         returning ${DICTATION_TEXT_COLUMNS}`,
        [textId, ownerId, startedAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async finishFormatReady(ownerId, textId, formattedText, finishedAt) {
      const result = await db.query<DictationTextRow>(
        `update dictation_texts
         set formatted_text = $3,
             format_status = 'ready',
             format_finished_at = $4,
             updated_at = $4
         where id = $1 and owner_id = $2
           and deleted_at is null and confirmed_at is null
           and format_status = 'running'
         returning ${DICTATION_TEXT_COLUMNS}`,
        [textId, ownerId, formattedText, finishedAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async finishFormatFailed(ownerId, textId, finishedAt) {
      const result = await db.query<DictationTextRow>(
        `update dictation_texts
         set format_status = 'failed',
             format_finished_at = $3,
             updated_at = $3
         where id = $1 and owner_id = $2
           and deleted_at is null and confirmed_at is null
           and format_status = 'running'
         returning ${DICTATION_TEXT_COLUMNS}`,
        [textId, ownerId, finishedAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async requeueFormatTask(ownerId, textId, updatedAt) {
      const result = await db.query<DictationTextRow>(
        `update dictation_texts
         set format_status = 'queued',
             format_started_at = null,
             format_finished_at = null,
             updated_at = $3
         where id = $1 and owner_id = $2
           and deleted_at is null and confirmed_at is null
           and format_status = 'running'
         returning ${DICTATION_TEXT_COLUMNS}`,
        [textId, ownerId, updatedAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async claimConfirmation(ownerId, textId, claimedAt, executor) {
      const result = await executorOf(executor).query<DictationTextRow>(
        `update dictation_texts
         set confirmed_at = $3, updated_at = $3
         where id = $1 and owner_id = $2
           and deleted_at is null and confirmed_at is null
         returning ${DICTATION_TEXT_COLUMNS}`,
        [textId, ownerId, claimedAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async releaseConfirmation(ownerId, textId, claimedAt, releasedAt) {
      const result = await db.query<{ id: string }>(
        `update dictation_texts
         set confirmed_at = null, updated_at = $4
         where id = $1 and owner_id = $2
           and confirmed_at = $3
           and confirmed_chapter_id is null
           and deleted_at is null
         returning id`,
        [textId, ownerId, claimedAt, releasedAt],
      );
      return result.rows.length > 0;
    },

    async completeConfirmation(ownerId, textId, claimedAt, input, executor) {
      const result = await executorOf(executor).query<DictationTextRow>(
        `update dictation_texts
         set confirmed_at = $4,
             confirmed_chapter_id = $5,
             confirmed_variant = $6,
             confirmed_added_words = $7,
             raw_text = '',
             formatted_text = null,
             updated_at = $4
         where id = $1 and owner_id = $2
           and confirmed_at = $3
           and confirmed_chapter_id is null
           and deleted_at is null
         returning ${DICTATION_TEXT_COLUMNS}`,
        [
          textId,
          ownerId,
          claimedAt,
          input.confirmedAt,
          input.chapterId,
          input.variant,
          input.addedWords,
        ],
      );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async restoreConfirmation(ownerId, textId, expected, restore, updatedAt, executor = db) {
      // Условие собирается из всех полей снимка `after`: если лист изменили
      // после прикрепления (или удалили), ни одна строка не обновится и откат
      // получит `409 undo_conflict`. NULL-поля сравниваются через `is null`, а
      // не через `=`, чтобы совпадение было точным в обоих вариантах.
      const conditions: string[] = ["id = $1", "owner_id = $2"];
      const values: unknown[] = [textId, ownerId];
      const addValue = (value: unknown): string => {
        values.push(value);
        return `$${values.length}`;
      };
      const match = (
        column: string,
        value: Date | string | number | null,
      ): void => {
        if (value === null) {
          conditions.push(`${column} is null`);
        } else {
          conditions.push(`${column} = ${addValue(value)}`);
        }
      };
      match("updated_at", expected.updatedAt);
      match("raw_text", expected.rawText);
      match("formatted_text", expected.formattedText);
      match("state", expected.state);
      match("format_status", expected.formatStatus);
      match("format_attempts", expected.formatAttempts);
      match("format_requested_at", expected.formatRequestedAt);
      match("format_started_at", expected.formatStartedAt);
      match("format_finished_at", expected.formatFinishedAt);
      match("title", expected.title);
      match("target_book_id", expected.targetBookId);
      match("target_chapter_id", expected.targetChapterId);
      match("confirmed_at", expected.confirmedAt);
      match("confirmed_chapter_id", expected.confirmedChapterId);
      match("confirmed_variant", expected.confirmedVariant);
      match("confirmed_added_words", expected.confirmedAddedWords);
      match("created_at", expected.createdAt);
      match("deleted_at", expected.deletedAt);

      const result = await executor.query<DictationTextRow>(
        `update dictation_texts
         set target_book_id = $${values.length + 1},
             target_chapter_id = $${values.length + 2},
             title = $${values.length + 3},
             raw_text = $${values.length + 4},
             formatted_text = $${values.length + 5},
             state = $${values.length + 6},
             format_status = $${values.length + 7},
             format_attempts = $${values.length + 8},
             format_requested_at = $${values.length + 9},
             format_started_at = $${values.length + 10},
             format_finished_at = $${values.length + 11},
             created_at = $${values.length + 12},
             updated_at = $${values.length + 13},
             confirmed_at = $${values.length + 14},
             confirmed_chapter_id = $${values.length + 15},
             confirmed_variant = $${values.length + 16},
             confirmed_added_words = $${values.length + 17},
             deleted_at = $${values.length + 18}
         where ${conditions.join(" and ")}
         returning ${DICTATION_TEXT_COLUMNS}`,
        [
          ...values,
          restore.targetBookId,
          restore.targetChapterId,
          restore.title,
          restore.rawText,
          restore.formattedText,
          restore.state,
          restore.formatStatus,
          restore.formatAttempts,
          restore.formatRequestedAt,
          restore.formatStartedAt,
          restore.formatFinishedAt,
          restore.createdAt,
          updatedAt,
          restore.confirmedAt,
          restore.confirmedChapterId,
          restore.confirmedVariant,
          restore.confirmedAddedWords,
          restore.deletedAt,
        ],
      );
      const row = result.rows[0];
      return row === undefined ? null : toDictationText(row);
    },

    async deleteCreated(ownerId, textId, executor = db) {
      // Откат возврата главы листом убирает созданный операцией лист целиком;
      // вызывающий сервис до вызова сравнил строку со снимком `after`.
      const result = await executor.query<{ id: string }>(
        `delete from dictation_texts
         where id = $1 and owner_id = $2
         returning id`,
        [textId, ownerId],
      );
      return result.rows.length > 0;
    },

    async softDelete(ownerId, textId, deletedAt) {
      const updated = await db.query<{ id: string }>(
        `update dictation_texts
         set deleted_at = $3, raw_text = '', formatted_text = null,
             updated_at = $3
         where id = $1 and owner_id = $2
           and deleted_at is null and confirmed_at is null
         returning id`,
        [textId, ownerId, deletedAt],
      );
      if (updated.rows.length > 0) {
        return true;
      }
      // Повторное удаление своей записи безопасно; чужая/несуществующая — false.
      const alreadyDeleted = await db.query<{ id: string }>(
        `select id from dictation_texts
         where id = $1 and owner_id = $2 and deleted_at is not null`,
        [textId, ownerId],
      );
      return alreadyDeleted.rows.length > 0;
    },
  };
}

export function createDictationTextQueueRepository(
  db: Queryable,
): DictationTextQueueRepository {
  return {
    async listQueued(limit = 1) {
      const result = await db.query<DictationTextRow>(
        `select ${DICTATION_TEXT_COLUMNS}
         from dictation_texts
         where deleted_at is null and confirmed_at is null
           and format_status = 'queued'
         order by format_requested_at asc, created_at asc, id asc
         limit $1`,
        [limit],
      );
      return result.rows.map((row) => toDictationText(row));
    },

    async requeueRunning(now, staleBefore) {
      const result =
        staleBefore === undefined
          ? await db.query<{ id: string }>(
              `update dictation_texts
               set format_status = 'queued',
                   format_started_at = null,
                   format_finished_at = null,
                   updated_at = $1
               where deleted_at is null and confirmed_at is null
                 and format_status = 'running'
               returning id`,
              [now],
            )
          : await db.query<{ id: string }>(
              `update dictation_texts
               set format_status = 'queued',
                   format_started_at = null,
                   format_finished_at = null,
                   updated_at = $1
               where deleted_at is null and confirmed_at is null
                 and format_status = 'running'
                 and format_started_at <= $2
               returning id`,
              [now, staleBefore],
            );
      return result.rows.length;
    },
  };
}
