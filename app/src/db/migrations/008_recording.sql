-- 008_recording.sql — сессии и чанки длинной записи (спека 011, T-003).
--
-- Аддитивная и идемпотентная миграция: создаёт только новые таблицы и индексы,
-- существующие таблицы и данные не меняет. Аудио чанка живёт в `audio_files` с
-- TTL, связь части-листа с чанком — nullable `text_id` (лист создаётся в
-- `dictation_texts` и переживает очистку сессии). Секретов и данных окружения
-- в файле нет.
create table if not exists recording_sessions (
  id uuid primary key,
  owner_id uuid not null references authors (id) on delete cascade,
  status text not null default 'recording'
    check (status in ('recording', 'finished', 'expired')),
  title text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz,
  expires_at timestamptz not null,
  deleted_at timestamptz
);
create index if not exists recording_sessions_owner_updated_idx
  on recording_sessions (owner_id, updated_at desc);

create table if not exists recording_chunks (
  id uuid primary key,
  session_id uuid not null references recording_sessions (id) on delete cascade,
  owner_id uuid not null references authors (id) on delete cascade,
  part_index int not null check (part_index between 1 and 96),
  chunk_index int not null check (chunk_index >= 0),
  duration_sec int not null check (duration_sec between 1 and 120),
  audio_file_id uuid references audio_files (id) on delete set null,
  text_id uuid references dictation_texts (id) on delete set null,
  status text not null default 'uploaded'
    check (status in ('uploaded', 'recognized', 'failed')),
  transcript text,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists recording_chunks_session_part_chunk_uidx
  on recording_chunks (session_id, part_index, chunk_index);
create index if not exists recording_chunks_session_idx
  on recording_chunks (session_id);
create index if not exists recording_chunks_owner_idx
  on recording_chunks (owner_id);
