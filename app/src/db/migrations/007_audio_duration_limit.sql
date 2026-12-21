-- 007_audio_duration_limit.sql — длительность аудио до 3600 с (спека 011, T-003).
--
-- Аддитивная и идемпотентная миграция: расширяет CHECK `audio_files.duration_sec`
-- с 0…600 до 0…3600 и не переписывает существующие строки (старые записи
-- 0…600 с остаются валидными). Имя ограничения задано явно в `001_init.sql`, а
-- в уже применённой схеме Postgres у колоночного CHECK то же имя
-- `audio_files_duration_sec_check`; `drop constraint if exists` безопасен и на
-- существующей базе, и при повторном применении SQL.
alter table audio_files drop constraint if exists audio_files_duration_sec_check;
alter table audio_files add constraint audio_files_duration_sec_check
  check (duration_sec between 0 and 3600);
