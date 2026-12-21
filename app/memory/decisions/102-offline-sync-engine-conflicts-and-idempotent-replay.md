# ADR-102: Движок синхронизации офлайн-очереди — `OutboxSync`, `OfflineApi`/операции, идемпотентные повторы, конфликты `409` и события для UI

**Дата:** 21.12.2026. **Статус:** принято (спека 011, T-015).

## Контекст

T-014 дал только слой хранения: `OutboxStorage` (IndexedDB `sofia-desk-outbox`
и in-memory), лимиты 200 записей/100 МБ, `ownerScope` и `OutboxQueue` с
изоляцией владельца, но не было отправки записей и обработки ответов сервера
(Adr-101). T-015 нужно было добавить движок: автоматическую досылку при
возврате сети/по таймеру/вручную, повтор с сохранённым `Idempotency-Key`,
порядок чанков и FIFO остальных записей, остановку на `409` без молчаливой
перезаписи, явные действия «Повторить»/«Скопировать текст», защиту от
параллельных проходов и смены владельца и события обновления для UI — без
новых зависимостей, экранов, серверных маршрутов и защищённых путей.

## Решение

1. **`OfflineApi` (`web/src/api/offline.ts`, 247 строк).** Тонкий слой путей,
   методов и заголовков поверх `ApiClient`/`AudioUploader`: `note`,
   `editChapterText`, `editSheetText`, `attach`, `chapterToSheet`,
   `moveChapterToBook`, `moveChapter`, `uploadRecordingChunk`, а также
   `chapter`/`sheet` для получения актуальной версии перед повтором CAS.
   Каждый создающий/мутирующий вызов получает сохранённый `idempotencyKey`;
   чанк уходит с `X-Recording-Part`, `X-Chunk-Index`, `X-Chunk-Duration-Sec`.
   Типы запросов/ответов берутся из `@contracts` только как `import type`
   (без `zod` в бандле). В `api/upload.ts` добавлена аддитивная опция
   `headers` для заголовков чанка (стандартные заголовки сохраняются).
2. **Операции (`web/src/offline/operations.ts`, 657 строк).** Для всех 7 видов
   записи (`audioChunk`, `textNote`, `chapterTextEdit`, `sheetTextEdit`,
   `attach`, `chapterToSheet`, `moveChapter`) — разбор и проверка payload
   (`OutboxPayloadError`, русские тексты), `extractOutboxText` для конфликта,
   `sortOutboxRecordsForSend` (чанки — по `partIndex → chunkIndex`, остальное
   FIFO) и `createOfflineOutboxSender(api)` — единый `OutboxSender` поверх
   `OfflineApi` с сохранённым ключом записи.
3. **Движок `OutboxSync` (`web/src/offline/sync.ts`, 1 056 строк).**
   `createOutboxSync({ queue, sender, queryClient, eventTarget, isOnline,
   clipboard, onEvent, retryBaseDelayMs, retryMaxDelayMs })`:
   - `start()` подписывается на `online`/`offline` и запускает досылку при
     возврате сети; ручной `sync()`; экспоненциальный таймер повтора
     `OUTBOX_RETRY_BASE_DELAY_MS = 1000` … `OUTBOX_RETRY_MAX_DELAY_MS = 60000`;
   - активный проход один (`ActiveRun`/`AbortController`); параллельные
     вызовы не отправляют запись дважды; `stop()`/`dispose()` и смена
     владельца отменяют проход и таймеры (через `registerSyncStop` очереди),
     чужие записи не отправляются;
   - `Idempotency-Key` каждой записи берётся из `record.idempotencyKey`: повтор
     после сети/`5xx`/таймаута не создаёт дублей листов/абзацев/глав/чанков;
   - успех: запись удаляется, вызывается `queryClient.invalidateQueries()`,
     наружу идёт событие `sent`; частичный успех удаляет отправленное и
     оставляет остальное с прежними ключами;
   - `409` и неразрешимые конфликтные `400`/`422`: запись переводится в
     `conflict` с сохранением payload/текста, авто-повтор останавливается;
     `retryConflict(id, { payload?, skipRefresh? })` получает актуальную версию
     (`chapter`/`sheet`) или использует переданный payload и повторяет с тем же
     ключом; `copyConflictText(id)` пишет текст в `OutboxClipboard` и при сбое
     возвращает ошибку без потери записи;
   - `404`/удалённая сущность → `failed` (`not_found`) без зацикливания,
     остальные записи продолжают отправляться;
   - события `online/offline/sent/conflict/failed/retry/error` содержат только
     сводку записи (`id`, `kind`, `status`, `attempts`, `errorCode`,
     `nextAttemptAt`) и русское сообщение — без payload, blob, текста, ключа и
     секретов; ошибки хранилища возвращаются как `OutboxActionOutcome`/событие
     без падения.
4. **Тесты и границы.** `offline/sync.test.ts` (1 200 строк, 22 `it`) и
   `api/offline.test.ts` (247 строк, 7 `it`) используют in-memory
   `OutboxStorage`/`OutboxQueue`, фейковый `OutboxSender`/`OfflineApi`,
   фейковые таймеры и `EventTarget` без сети, токенов и React; существующие
   тесты `upload.test.ts` только дополнены. Сервер, экраны и защищённые пути не
   тронуты; новых зависимостей и переменных окружения нет.

## Последствия

- T-032 и последующие экраны «Стола» используют только
  `OutboxStorage`/`OutboxQueue`/`OutboxSync`/`OfflineApi`; UI подписывается на
  события движка и вызывает `retryConflict`/`copyConflictText`, не собирая
  заголовки и URL вручную и не обходя лимиты/изоляцию владельца.
- Открытые неблокирующие замечания T-015 (факт `214`): `retryConflict` должен
  гарантировать следующий повтор при активном проходе/предыдущем `conflict`;
  `headers` в `upload.ts` не должны перекрывать стандартные заголовки; нужен
  исчерпывающий `switch` по `OutboxKind` (иначе новый вид будет удалён как
  успешный); дубли контрактных границ/заголовков требуют паритетного теста;
  мёртвый экспорт `OFFLINE_SENDER_KINDS` и лишний `Idempotency-Key` на `move`
  (маршрута нет в `IDEMPOTENT_ROUTES`) — устранить в следующей задаче по
  очереди/гигиене.
- Цена (факты `212`–`213`): dev 6,42M / 37 шагов / 7 файлов / +3 444 строки,
  ревью 3,36M / 34 шага (`APPROVE` + 7, 0 прогонов тестов из-за `EACCES`),
  цикл 9,78M без LEARN; `git add -N` снова не сделан — 5 untracked / 3 407
  строк (98,9% вставок) скрыты из diffstat. Класс «клиентский движок
  синхронизации» — 6–7M dev + 3–3,5M ревью = цикл 9–10,5M.

**Связано:** ADR-098, ADR-099, ADR-100, ADR-101; факты `208`–`214`, `008`;
скилы `offline-outbox`, `review-scope`, `readonly-review`, `edit-batching`,
`cycle-cost-audit`, `spec-planning`.
