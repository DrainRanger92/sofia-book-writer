/**
 * Журнал обратимых операций «Стола» (`content_operations`, спека 011, T-003).
 *
 * Владелец — `ownerId` первым аргументом каждого метода: чужая операция не
 * читается и не отменяется, ответ не отличается от несуществующей. Снимки
 * `before`/`after` хранятся как JSONB и читаются без доверия: сервис проверяет
 * их схему перед откатом. Секретов и текстов в логах нет.
 */
import { randomUUID } from "node:crypto";
import type {
  ContentOperation,
  ContentOperationKind,
  ContentOperationRepository,
} from "../../ports/repositories.js";
import type { SqlExecutor } from "../../ports/transaction.js";
import { toDate, type Queryable } from "../query.js";

type ContentOperationRow = {
  id: string;
  owner_id: string;
  kind: string;
  text_id: string | null;
  source_chapter_id: string | null;
  created_ids: unknown;
  before: unknown;
  after: unknown;
  created_at: Date | string;
  undone_at: Date | string | null;
  expires_at: Date | string;
};

const OPERATION_COLUMNS =
  "id, owner_id, kind, text_id, source_chapter_id, created_ids, before, after, " +
  "created_at, undone_at, expires_at";

const KINDS: readonly ContentOperationKind[] = ["attach", "chapter_to_sheet"];

function parseKind(value: string): ContentOperationKind {
  const kind = KINDS.find((candidate) => candidate === value);
  if (kind === undefined) {
    throw new Error("неизвестный вид операции в хранилище");
  }
  return kind;
}

/** `jsonb` приходит объектом из `pg`, но `pg-mem` может вернуть строку. */
function parseJson(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function parseCreatedIds(value: unknown): string[] {
  const parsed = parseJson(value);
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
    return [];
  }
  return parsed;
}

function toContentOperation(row: ContentOperationRow): ContentOperation {
  return {
    id: row.id,
    ownerId: row.owner_id,
    kind: parseKind(row.kind),
    textId: row.text_id,
    sourceChapterId: row.source_chapter_id,
    createdIds: parseCreatedIds(row.created_ids),
    before: parseJson(row.before),
    after: parseJson(row.after),
    createdAt: toDate(row.created_at),
    undoneAt: row.undone_at === null ? null : toDate(row.undone_at),
    expiresAt: toDate(row.expires_at),
  };
}

export function createContentOperationRepository(
  db: Queryable,
): ContentOperationRepository {
  const executorOf = (executor?: SqlExecutor): SqlExecutor => executor ?? db;

  return {
    async create(ownerId, input, executor) {
      const result = await executorOf(executor).query<ContentOperationRow>(
        `insert into content_operations
           (id, owner_id, kind, text_id, source_chapter_id, created_ids, before,
            after, created_at, expires_at)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9, $10)
         returning ${OPERATION_COLUMNS}`,
        [
          randomUUID(),
          ownerId,
          input.kind,
          input.textId,
          input.sourceChapterId,
          JSON.stringify(input.createdIds),
          JSON.stringify(input.before),
          JSON.stringify(input.after),
          input.createdAt,
          input.expiresAt,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("операция не сохранена: пустой результат insert");
      }
      return toContentOperation(row);
    },

    async findById(ownerId, operationId, executor) {
      const result = await executorOf(executor).query<ContentOperationRow>(
        `select ${OPERATION_COLUMNS}
         from content_operations
         where id = $1 and owner_id = $2`,
        [operationId, ownerId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toContentOperation(row);
    },

    async markUndone(ownerId, operationId, undoneAt, executor) {
      const result = await executor.query<ContentOperationRow>(
        `update content_operations
         set undone_at = $3
         where id = $1 and owner_id = $2 and undone_at is null
         returning ${OPERATION_COLUMNS}`,
        [operationId, ownerId, undoneAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toContentOperation(row);
    },
  };
}
