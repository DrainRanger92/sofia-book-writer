/**
 * Эмбеддинги владельца в Postgres (`semantic_embeddings`, specs/011-sofia-desk,
 * T-011).
 *
 * Таблица хранит только вектор (`jsonb`-массив чисел), `content_hash`, модель и
 * время обновления — текста рукописи здесь нет. Пользовательские методы
 * принимают `ownerId` первым аргументом: чужие векторы не читаются и не
 * меняются. Системные методы восстановления очереди возвращают только ссылки
 * (`ownerId`, тип, id) для сканирования при старте и текстов не читают.
 */
import type { SemanticEntityType } from "../../domain/search.js";
import { SEMANTIC_ENTITY_TYPES } from "../../domain/search.js";
import type {
  NewSemanticEmbedding,
  SemanticEmbedding,
  SemanticEmbeddingRepository,
  SemanticEntityRef,
  SemanticIndexQueueRepository,
} from "../../ports/repositories.js";
import { toDate, type Queryable } from "../query.js";
import { visibleDictationTextSql } from "./dictation-texts.js";

type EmbeddingRow = {
  owner_id: string;
  entity_type: string;
  entity_id: string;
  content_hash: string;
  vector: unknown;
  model: string;
  updated_at: Date | string;
};

type RefRow = {
  owner_id: string;
  id: string;
};

type EmbeddingRefRow = {
  owner_id: string;
  entity_type: string;
  entity_id: string;
};

const EMBEDDING_COLUMNS =
  "owner_id, entity_type, entity_id, content_hash, vector, model, updated_at";

function parseEntityType(value: string): SemanticEntityType | null {
  const found = SEMANTIC_ENTITY_TYPES.find((candidate) => candidate === value);
  return found ?? null;
}

/**
 * `jsonb` приходит массивом из `pg`, но `pg-mem` может вернуть строку JSON.
 * Повреждённый/пустой/нечисловой вектор не роняет поиск: запись просто не
 * участвует в семантической выдаче.
 */
function parseVector(value: unknown): number[] | null {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return null;
  }
  if (!parsed.every((item) => typeof item === "number" && Number.isFinite(item))) {
    return null;
  }
  return parsed as number[];
}

function toEmbedding(row: EmbeddingRow): SemanticEmbedding | null {
  const entityType = parseEntityType(row.entity_type);
  const vector = parseVector(row.vector);
  if (entityType === null || vector === null) {
    return null;
  }
  return {
    ownerId: row.owner_id,
    entityType,
    entityId: row.entity_id,
    contentHash: row.content_hash,
    vector,
    model: row.model,
    updatedAt: toDate(row.updated_at),
  };
}

export function createSemanticEmbeddingRepository(
  db: Queryable,
): SemanticEmbeddingRepository {
  return {
    async listByOwner(ownerId) {
      const result = await db.query<EmbeddingRow>(
        `select ${EMBEDDING_COLUMNS} from semantic_embeddings
         where owner_id = $1
         order by entity_type asc, entity_id asc`,
        [ownerId],
      );
      const embeddings: SemanticEmbedding[] = [];
      for (const row of result.rows) {
        const embedding = toEmbedding(row);
        if (embedding !== null) {
          embeddings.push(embedding);
        }
      }
      return embeddings;
    },

    async findById(ownerId, entityType, entityId) {
      const result = await db.query<EmbeddingRow>(
        `select ${EMBEDDING_COLUMNS} from semantic_embeddings
         where owner_id = $1 and entity_type = $2 and entity_id = $3`,
        [ownerId, entityType, entityId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toEmbedding(row);
    },

    async upsert(ownerId, entityType, entityId, input: NewSemanticEmbedding) {
      await db.query(
        `insert into semantic_embeddings
           (owner_id, entity_type, entity_id, content_hash, vector, model, updated_at)
         values ($1, $2, $3, $4, $5::jsonb, $6, $7)
         on conflict (owner_id, entity_type, entity_id) do update
         set content_hash = excluded.content_hash,
             vector = excluded.vector,
             model = excluded.model,
             updated_at = excluded.updated_at`,
        [
          ownerId,
          entityType,
          entityId,
          input.contentHash,
          JSON.stringify(input.vector),
          input.model,
          input.updatedAt,
        ],
      );
    },

    async delete(ownerId, entityType, entityId) {
      const result = await db.query<{ entity_id: string }>(
        `delete from semantic_embeddings
         where owner_id = $1 and entity_type = $2 and entity_id = $3
         returning entity_id`,
        [ownerId, entityType, entityId],
      );
      return result.rows.length > 0;
    },
  };
}

export function createSemanticIndexQueueRepository(
  db: Queryable,
): SemanticIndexQueueRepository {
  return {
    async listIndexableRefs() {
      const books = await db.query<RefRow>(
        "select owner_id, id from books order by owner_id asc, id asc",
      );
      const chapters = await db.query<RefRow>(
        `select b.owner_id as owner_id, c.id as id
         from chapters c join books b on b.id = c.book_id
         order by b.owner_id asc, c.id asc`,
      );
      const sheets = await db.query<RefRow>(
        `select owner_id, id from dictation_texts
         where deleted_at is null and confirmed_at is null
           and ${visibleDictationTextSql(null)}
         order by owner_id asc, id asc`,
      );
      const refs: SemanticEntityRef[] = [];
      for (const row of books.rows) {
        refs.push({
          ownerId: row.owner_id,
          entityType: "book",
          entityId: row.id,
        });
      }
      for (const row of chapters.rows) {
        refs.push({
          ownerId: row.owner_id,
          entityType: "chapter",
          entityId: row.id,
        });
      }
      for (const row of sheets.rows) {
        refs.push({
          ownerId: row.owner_id,
          entityType: "sheet",
          entityId: row.id,
        });
      }
      return refs;
    },

    async listEmbeddingRefs() {
      const result = await db.query<EmbeddingRefRow>(
        `select owner_id, entity_type, entity_id from semantic_embeddings
         order by owner_id asc, entity_type asc, entity_id asc`,
      );
      const refs: SemanticEntityRef[] = [];
      for (const row of result.rows) {
        const entityType = parseEntityType(row.entity_type);
        if (entityType === null) {
          continue;
        }
        refs.push({
          ownerId: row.owner_id,
          entityType,
          entityId: row.entity_id,
        });
      }
      return refs;
    },
  };
}
