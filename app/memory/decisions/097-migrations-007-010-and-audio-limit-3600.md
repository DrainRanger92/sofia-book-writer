# ADR-097: Миграции 007–010 и потолок части 3600 с — именованный CHECK в `001_init`, идемпотентный `drop/add constraint` и единые константы лимита

**Дата:** 21.12.2026. **Статус:** принято (спека 011, T-003).

## Контекст

Макет «Стол» требует записи без лимита 10 минут (чанки ~20–30 с, часть до
60 минут), обратимых операций прикрепления/возврата главы и семантического
слоя поиска. До T-003 сервер хранил только аудио до 600 с
(`audio_files.duration_sec between 0 and 600` в `001_init.sql`), лимит был
зашит в `src/domain/audio.ts`, `src/api/contracts.ts`,
`src/http/api/audio-upload.ts` и `src/services/intake.ts`, а таблиц для
сессий записи, операций и эмбеддингов не было. Нужно расширить схему и лимит
аддитивно, без потери существующих данных и с совместимостью с `pg-mem`,
на котором идут гейты.

## Решение

1. **Именованный CHECK и идемпотентное расширение.** В `001_init.sql`
   ограничение `duration_sec` названо явно (`constraint
   audio_files_duration_sec_check check (duration_sec between 0 and 600)`),
   чтобы имя совпадало на новой и уже применённой базе. Миграция
   `007_audio_duration_limit.sql` делает `alter table audio_files drop
   constraint if exists audio_files_duration_sec_check` и `add constraint` с
   тем же именем и диапазоном `0…3600`; данные не переписываются, повтор
   идемпотентен, `pg-mem` поддерживает обе операции.
2. **Аддитивные таблицы без изменения старых.** `008_recording.sql` создаёт
   `recording_sessions` и `recording_chunks` с уникальностью
   `(session_id, part_index, chunk_index)`, индексами и связью части с
   `dictation_texts`; `009_content_operations.sql` — `content_operations` со
   снимками `before`/`after`, `undone_at`, `expires_at` и индексами;
   `010_semantic_embeddings.sql` — `semantic_embeddings` с `owner_id`,
   `entity_type`, `entity_id`, `content_hash`, `vector jsonb`, `model`,
   `updated_at`, первичным ключом и индексом владельца. Все миграции — `if
   not exists`, без секретов.
3. **Единый лимит 3600 с/20 МБ на запрос.** `MAX_VOICE_DURATION_SEC = 3600`
   в `domain/audio.ts` и `MAX_AUDIO_UPLOAD_DURATION_SEC =
   MAX_VOICE_DURATION_SEC` в `api/contracts.ts`; `audioDurationHeaderSchema`
   допускает 1…3600, `AUDIO_DURATION_MESSAGE` не содержит «10 минут» и
   старого диапазона, `audio-upload.ts` и `intake.ts` согласованы,
   `TMA_AUDIO_MAX_BYTES = 20 000 000` не менялся. Старые запросы 1…600 с и
   существующие данные работают.
4. **Тесты миграций — с нуля и поверх схемы.** `migrations.test.ts`
   расширен, добавлены `migrations-sofia-desk.test.ts` (558 строк: с нуля,
   повтор, поверх `001…006` с сохранностью книг/глав/листов/аудио/фрагментов,
   уникальность, каскады, индексы, граница 3600/3601) и
   `audio-duration-contract.test.ts`; обновлены `audio-intake.test.ts`,
   `api-session.test.ts`, `api-dictation.test.ts`, `api-edits.test.ts`,
   `api-security.test.ts`.

## Последствия

- T-003 — **4,68M dev / 33 шага / 90 инструментов** (17 файлов: 4 новые
  миграции, 5 изменённых `src/`, 8 тестов), ревью №1 — 2 комментария про
  устаревшие «600 с» в `handlers/dictation.ts` и `services/dictation.ts`,
  исправлены в фикс-раунде (12,39M общий на цикл с T-001). Гейты: полный
  `SOFIA_TEST_BUILD=1 npm test` — 1 573 passed / 14 skipped, `lint`/`build`
  зелёные.
- Схема готова к T-004…T-034 (ручная правка, перенос главы, прикрепление и
  откат, чанковая запись, эмбеддинги), но серверных сервисов и маршрутов для
  них ещё нет — они в бэклоге спеки 011.
- UI и документация пока расходятся с сервером: `DictationScreen.tsx` и
  фикстура `web/src/test/session.ts` всё ещё держат 600 с, README/AGENTS/
  память описывают старую тему и лимит — закрывать в T-012/T-018 (факт `008`,
  `194`, `196`).
