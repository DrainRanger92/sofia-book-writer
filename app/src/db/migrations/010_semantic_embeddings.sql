-- 010_semantic_embeddings.sql — семантические эмбеддинги владельца (спека 011, T-003).
--
-- Аддитивная и идемпотентная миграция: создаёт только новую таблицу и индекс.
-- Хранятся вектор (`jsonb`-массив чисел), хэш содержимого и модель; текст
-- рукописи в таблице не хранится и в логи не попадает. Первичный ключ
-- `(owner_id, entity_type, entity_id)` даёт один вектор на сущность владельца,
-- индекс по `owner_id` — выборку только его данных. Секретов нет.
create table if not exists semantic_embeddings (
  owner_id uuid not null references authors (id) on delete cascade,
  entity_type text not null check (entity_type in ('sheet', 'chapter', 'book')),
  entity_id uuid not null,
  content_hash text not null,
  vector jsonb not null,
  model text not null,
  updated_at timestamptz not null default now(),
  primary key (owner_id, entity_type, entity_id)
);
create index if not exists semantic_embeddings_owner_idx
  on semantic_embeddings (owner_id);
