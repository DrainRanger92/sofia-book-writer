---
name: offline-outbox
description: Клиентская офлайн-очередь «Стола» без новых зависимостей — OutboxStorage/OutboxQueue, движок OutboxSync, OfflineApi/операции, идемпотентные повторы и конфликты 409; паттерн повторился в T-014 и T-015, впереди T-032.
---

# Офлайн-очередь «Стола»: хранилище, очередь и синхронизация

## Когда применять

- Задача спеки 011 про клиентскую офлайн-очередь: T-014 (хранение), T-015
  (синхронизация), T-032 (подключение очереди к «Столу»), а также правки
  `web/src/offline/*` и `web/src/api/offline.ts`.
- Нужно отправлять записи очереди при возврате сети/по таймеру/вручную,
  повторять их с сохранённым `Idempotency-Key`, обрабатывать `409`/`404`, не
  смешивать владельцев, не добавляя зависимостей и не трогая сервер/экраны.
- Опора: факты `208`–`214`, ADR-101, ADR-102.

## Состав слоя

1. **Хранилище (`web/src/offline/outbox.ts`).** `OutboxStorage`:
   `add/get/list/update/remove/clear/clearExcept`; запись
   `{ id (uuid), ownerScope, kind, payload, blob?, idempotencyKey, createdAt,
   attempts, nextAttemptAt, status: pending|sending|conflict|failed, errorCode }`,
   7 видов (`audioChunk`, `textNote`, `chapterTextEdit`, `sheetTextEdit`,
   `attach`, `chapterToSheet`, `moveChapter`). Нормализация отбрасывает
   `initData`/токены/ключи/пароли и лишние поля; `idempotencyKey` создаётся из
   `lib/uuid`; лимиты `OUTBOX_MAX_RECORDS = 200`, `OUTBOX_MAX_BYTES = 100 МБ`,
   русская `OutboxLimitError` (`outbox_full`), `OutboxValidationError`,
   `OutboxStorageUnavailableError`. Адаптеры: `InMemoryOutboxStorage` (fallback
   и тесты) и `IndexedDbOutboxStorage` (база `sofia-desk-outbox`, store
   `outbox`, ключ `[ownerScope, id]`). `ownerScope` — непрозрачный FNV-64
   отпечаток из `telegram/adapter.ts` (`v1-<16 hex>`), без сырых id.
2. **Очередь (`outbox-queue.ts`).** `OutboxQueue` знает `ownerScope`, лимиты и
   адаптеры; пишет/читает только записи владельца; при смене владельца
   останавливает синхронизацию старого владельца и очищает его записи (в
   IndexedDB и памяти), `ownerScope=null` — только память, недоступная
   IndexedDB деградирует в память с предупреждением и `retryStorage()`,
   `OutboxLimitError`/`OutboxValidationError` — не повод для деградации.
3. **Операции (`operations.ts`).** Валидация payload каждого вида
   (`OutboxPayloadError`), `extractOutboxText` для конфликта,
   `sortOutboxRecordsForSend` (чанки по `partIndex → chunkIndex`, остальное
   FIFO), `createOfflineOutboxSender(api)` — `OutboxSender` поверх `OfflineApi`
   с сохранённым ключом записи.
4. **API (`web/src/api/offline.ts`).** `OfflineApi`: `note`,
   `editChapterText`, `editSheetText`, `attach`, `chapterToSheet`,
   `moveChapterToBook`, `moveChapter`, `uploadRecordingChunk`,
   `chapter`/`sheet` для актуальной версии CAS. Пути/методы/заголовки собраны
   здесь; `Idempotency-Key` обязателен на мутирующих вызовах; чанк —
   `X-Recording-Part`, `X-Chunk-Index`, `X-Chunk-Duration-Sec`. Типы из
   `@contracts` только `import type` (без `zod` в бандле). В `upload.ts` —
   аддитивная опция `headers` для заголовков чанка.
5. **Движок (`sync.ts`).** `OutboxSync`/`createOutboxSync`: слушает
   `online/offline`, ручной `sync()`, экспоненциальный таймер повтора
   `1 000…60 000 мс`; один активный проход (`ActiveRun`/`AbortController`),
   защита от параллельной отправки, отмена при смене владельца/`stop`/`dispose`;
   успех удаляет запись, вызывает `queryClient.invalidateQueries()` и шлёт
   событие `sent`; `409` и конфликтные `400`/`422` → `conflict` с сохранением
   payload/текста и остановкой авто-повтора, `retryConflict` (актуальная
   версия или переданный payload, тот же ключ), `copyConflictText` (буфер или
   fallback-ошибка без потери данных); `404` → `failed` без зацикливания;
   частичный успех сохраняет остальное с прежними ключами; события
   `online/offline/sent/conflict/failed/retry/error` без payload/blob/текста/
   ключа/секретов, только сводка записи и русское сообщение.

## Шаги

1. Сначала прочитай `outbox.ts`, `outbox-queue.ts` и `api/upload.ts`/`client.ts`
   (контракты не дублируй): новый код — отдельные модули `api/offline.ts`,
   `offline/operations.ts`, `offline/sync.ts`; экраны/сервер/защищённые пути не
   трогай.
2. Новый файл — `write` целиком; существующий — 1–4 `edit`. Сразу после
   `write` — `git add -N app/` в том же шаге (в T-014/T-015 забыли: 96–99%
   вставок скрыты, ревью читало вручную). В отчёте перечисли файлы и строки.
3. Запускай `npx tsc -p web/tsconfig.json --noEmit` (`npm run lint`) после
   каждого нового модуля/теста до `npm test`: дубль поля/неэкспортированный
   тип/несовместимый фейк ловятся одной командой. Затем целевой `vitest` и один
   `SOFIA_TEST_BUILD=1 npm test` после последней правки; отчёт — число
   `write`/`edit` + python-правок.
4. Тесты — только in-memory `OutboxStorage`/`OutboxQueue`, фейковый
   `OutboxSender`/`OfflineApi`, фейковые таймеры и `EventTarget` (без сети,
   токенов, React, реального IndexedDB). Покрой успех/инвалидацию, сеть/503/
   таймаут с тем же ключом, `409`/`400`/`422` → `conflict` + повторить +
   скопировать, `404` → `failed`, порядок чанков/частей и FIFO, частичный
   успех, смену владельца, параллельный запуск, недоступное хранилище,
   `online/offline`, отсутствие секретов/текста в событиях.
5. Для фейка браузерного API реализуй **весь обязательный интерфейс** DOM
   (`IDBFactory.databases/cmp/deleteDatabase`, reopen/`close` и т.п.), а не
   только методы теста; проверяй `implements`/`satisfies` до тестов.

## Красные флаги (замечания T-015)

- `upload.ts`: кастомные `headers` не должны перекрывать `Content-Type`,
  `Idempotency-Key`, `X-Telegram-Init-Data`, `X-Audio-Duration-Sec` — применяй
  их до стандартных или фильтруй зарезервированные имена.
- `operations.ts`: `switch (record.kind)` — только с исчерпывающим
  `default`/`assertNever`; иначе новый вид вернёт `undefined`, а `sendRecord`
  удалит запись как успешную (потеря данных).
- Дубли границ `1/96/120` и имён/текстов чанковых заголовков в
  `operations.ts`/`api/offline.ts` закрывай паритетным тестом, а не «на глаз»;
  не оставляй мёртвых экспортов (`OFFLINE_SENDER_KINDS`).
- `Idempotency-Key` шли только на маршруты из `IDEMPOTENT_ROUTES`/создающие и
  мутирующие ручки; `POST /api/chapters/:chapterId/move` в серверном списке нет
  — не закрепляй лишнее требование тестом без изменения сервера.
- `retryConflict` при активном проходе/более раннем `conflict` не должен
  оставлять запись без запланированного следующего повтора (таймер очищен, а
  ответ `{ ok: true, status: "queued" }`): после явного «Повторить» гарантируй
  попытку или следующий таймер.
- В тестах с фейковыми таймерами авто-досылка может завершиться внутри
  `advanceTimersByTimeAsync`: проверяй вызовы отправителя/записи/события, а не
  только `second.sent`; учитывай, что отправитель по умолчанию передаёт
  `AbortSignal` в опции вызова.

## Интеграция с записью «Стола» (T-020, T-021)

- **`record-uploads.ts`** (343 строки): `enqueueAudioChunk(queue, input)`
  кладёт завершённый сегмент в `OutboxQueue` как `kind: "audioChunk"` с
  новым `Idempotency-Key` **на сегмент** (ключ переиспользуется при сетевых
  повторах), `Blob` и payload `{ recordingId, partIndex, chunkIndex,
  durationSec (clamp 1…120), contentType? }`. `flushRecordingChunks`
  сортирует `partIndex → chunkIndex`, отправляет через переданные
  `uploadChunk`/`retryChunk`; при `transcription_failed` ставит
  `serverChunk: true` и идёт на `.../chunks/:chunk/retry` без повторной
  загрузки аудио; `summarizeQueuedRecordingChunks` возвращает число записей и
  максимальные `chunkIndex` по частям. Ошибка `queue.list/remove/update`
  возвращает русское сообщение, но не роняет экран.
- **Порядок сохранения:** сначала `enqueueAudioChunk` (очередь), затем
  `flushRecordingChunks`; ошибка сети/ASR оставляет Blob и запись для
  «Повторить», успех удаляет запись. `record-session.ts` в `sessionStorage`
  (`sofia.desk.recording`) хранит только `{ ownerScope, recordingId }`;
  текст, `initData` и токены не сохраняются, недоступное хранилище
  деградирует в память, смена владельца не восстанавливает чужую сессию.
- **Тесты:** `web/src/test/record-fakes.tsx` (671 строка) — фейковые
  `MediaRecorder`/`mediaDevices`/загрузчик/очередь/таймеры; проверяй
  сегментацию ~25 с, паузу/продолжение, восстановление через `GET`,
  повторы с тем же ключом, `retry` ASR, ошибки очереди, отсутствие текста/
  секретов. `write`/`edit` + `git add -N` на каждый новый файл — в цикле 52
  T-019…T-021 забыли, 13 untracked / 6 876 строк (~61% вставок) скрыты
  (факт `221`).
- **Наблюдение T-021:** 37 python-правок и 0 `write`/`edit` при 43 командах
  гейтов на `RecordSheet.tsx` (1 738 строк) — стоимость 37,70M; новые
  правила в огромной шторке выделяй в отдельную задачу или дроби файл/тесты.

## Бюджет

- **Хранилище/очередь (T-014):** 4,5–5,5M dev / 30–35 шагов + 1,0–1,5M ревью /
  15–20 шагов = цикл 5,5–7M; 1,6k строк продукта + 1,2k тестов.
- **Движок синхронизации (T-015):** **6–7M dev / 35–40 шагов + 3–3,5M ревью /
  30–35 шагов = цикл 9–10,5M**; 3,4k строк (1,960 продукта + 1,447 тестов,
  22–30 `it`). Без фикс-резерва при `APPROVE` и нетронутых серверных
  инвариантах; при `ISSUES` по семантике очереди — +4–6M фикса и +2–3M
  повторного ревью. Ревью статикой/без прогонов — не признак дешевизны:
  сверка контрактов и 3,4k строк дают 3–3,5M.
- В «Ожидаемый объём» — `wc -l` новых модулей и тестов, число `it`,
  `write`/`edit` vs python, список контрактов к сверке, полные `npm test` и пути
  отказа (`outbox_full`, недоступное хранилище, `409`/`404`, смена владельца,
  параллельный запуск).

## Связано

Факты `208`–`214`, `008`, `013`, `015`, `017`; ADR-101, ADR-102; скилы
`review-scope`, `readonly-review`, `edit-batching`, `cycle-cost-audit`,
`spec-planning`, `test-determinism`.
