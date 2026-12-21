-- 009_content_operations.sql — журнал обратимых операций «Стола» (спека 011, T-003).
--
-- Аддитивная и идемпотентная миграция: создаёт только новую таблицу и индексы.
-- `before`/`after` хранят снимки состояния для точного отката прикрепления листа
-- и возврата главы листом; `created_ids` — созданные операцией идентификаторы;
-- `undone_at` фиксирует откат, `expires_at` ограничивает срок отката (24 ч).
-- Секретов и данных окружения в файле нет.
create table if not exists content_operations (
  id uuid primary key,
  owner_id uuid not null references authors (id) on delete cascade,
  kind text not null check (kind in ('attach', 'chapter_to_sheet')),
  text_id uuid references dictation_texts (id) on delete set null,
  source_chapter_id uuid references chapters (id) on delete set null,
  created_ids jsonb not null default '[]'::jsonb,
  before jsonb not null,
  after jsonb not null,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  expires_at timestamptz not null
);
create index if not exists content_operations_owner_created_idx
  on content_operations (owner_id, created_at desc);
create index if not exists content_operations_owner_expires_idx
  on content_operations (owner_id, expires_at);
