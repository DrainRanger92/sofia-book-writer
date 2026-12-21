# ADR-101: Локальная офлайн-очередь `OutboxStorage` — IndexedDB/память, лимиты, непрозрачный `ownerScope` и изоляция владельца

**Дата:** 21.12.2026. **Статус:** принято (спека 011, T-014).

## Контекст

Далее по «Столу» (T-015, T-032) нужна офлайн-очередь на клиенте: чанки
записи, текстовые заметки, ручные правки главы/листа, прикрепления,
превращение главы в лист и перенос главы в книгу должны переживать
перезагрузку и потерю сети, повторяться с прежним `Idempotency-Key` и не
смешивать данные разных владельцев. В T-014 нужно было дать только слой
хранения (без синхронизации и экранов): интерфейс `OutboxStorage`, адаптер
IndexedDB и in-memory fallback/тестовый адаптер, лимиты объёма, очистку после
отправки и изоляцию по владельцу, без новых зависимостей и без сохранения
секретов. В Telegram-адаптере не было непрозрачного идентификатора владельца,
пригодного для локального хранилища без сырых `telegram_id`/`initData`.

## Решение

1. **Контракт `OutboxStorage` (`web/src/offline/outbox.ts`).** Методы
   `add(record)`, `get(ownerScope, id)`, `list(ownerScope)`,
   `update(ownerScope, id, patch)`, `remove(ownerScope, id)`,
   `clear(ownerScope?)`, `clearExcept(ownerScope)`. Запись:
   `{ id (uuid), ownerScope, kind: "audioChunk"|"textNote"|"chapterTextEdit"|
   "sheetTextEdit"|"attach"|"chapterToSheet"|"moveChapter", payload,
   blob?, idempotencyKey, createdAt, attempts, nextAttemptAt, status:
   "pending"|"sending"|"conflict"|"failed", errorCode }`. Нормализация
   отбрасывает лишние поля и ключи из запрещённого списка (`initData`,
   токены/ключи/секреты/пароли, `queryId`/`authDate` — сравнение по
   нормализованному имени), `idempotencyKey` создаётся из `lib/uuid` при
   отсутствии; payload — только JSON-совместимый. Патч не меняет `id`,
   `ownerScope`, `kind`, `idempotencyKey`, `createdAt`.
2. **Два адаптера без зависимостей.** `IndexedDbOutboxStorage` — база
   `sofia-desk-outbox` (store `outbox`, версия 1), ключ `[ownerScope, id]`,
   поэтому владельцы не смешиваются даже в одном хранилище;
   `InMemoryOutboxStorage` — тестовый адаптер и fallback (общий backend можно
   передать для эмуляции перезагрузки).
3. **Лимиты и ошибки.** Доменные константы `OUTBOX_MAX_RECORDS = 200`,
   `OUTBOX_MAX_BYTES = 100 МБ` (вместе с блобами), переопределяемы в
   `OutboxLimits` для тестов. Переполнение — русская `OutboxLimitError`
   (`code: "outbox_full"`, «Очередь переполнена. Очистите отправленные записи
   и повторите.») с возможностью очистить отправленное и повторить; новые
   данные не теряются молча и не блокируют ввод. Нарушение схемы —
   `OutboxValidationError`; недоступное хранилище —
   `OutboxStorageUnavailableError`.
4. **Владелец — непрозрачный отпечаток (`telegram/adapter.ts`).**
   `TelegramContext.ownerScope?: string | null`; `computeOwnerScope(initData,
   botId?)` разбирает `initData` (`user.id`) и id/username бота (из WebApp,
   нативного моста, полей `bot_id`/`bot_username` или default
   `sofia-book-writer`) и возвращает `v1-<16 hex>` — FNV-1a 64 бита от
   префикса/бота/id. Сырые `user.id`, `initData`, токены в хранилище и логи не
   попадают; без `user.id` возвращается `null`. Отпечаток подставляется в
   контекст для WebApp, моста `__SOFIA_NATIVE__` и браузерной заглушки
   (`null`).
5. **Очередь и изоляция (`web/src/offline/outbox-queue.ts`).** `OutboxQueue`
   владеет `ownerScope`, лимитами и адаптерами: читает/пишет только записи
   своего владельца (служебный `memory-only` при `ownerScope=null`, только
   память); при смене владельца останавливает синхронизацию старого
   владельца и очищает его записи и в IndexedDB, и в памяти (подписки
   `onOwnerChange`/`onSyncStop`); при недоступной IndexedDB переходит на
   in-memory адаптер с предупреждением `OUTBOX_UNAVAILABLE_WARNING` и
   `retryStorage()`, а при восстановлении переносит записи в основное
   хранилище; `OutboxLimitError`/`OutboxValidationError` не считаются
   поводом для деградации хранилища. Синхронизация (T-015) использует
   сохранённый `idempotencyKey` и статусы записей.

## Последствия

- T-015 и T-032 строятся только поверх `OutboxStorage`/`OutboxQueue` (новые
  пути не обходят лимиты, очистку и `ownerScope`); при смене владельца
  синхронизация не отправляет чужие записи; `409` переводит запись в
  `conflict` и останавливает авто-повтор (см. T-015).
- В локальное хранилище и логи не должны попадать `initData`, токены, ключи,
  пароли, сырые Telegram id; `ownerScope` — единственный идентификатор
  владельца в записи.
- Новых переменных окружения, зависимостей, серверных маршрутов и правок
  экранов T-014 не добавил; защищённые пути не тронуты.
- Цена (факты `208`–`211`): dev 4,96M / 34 шага / 7 файлов `app/web` (6
  новых: `outbox.ts` 1 068, `outbox-queue.ts` 440, 4 теста 1 216 строк +
  адаптер +118 = +2 842), ревью 1,14M / 18 шагов с 0 прогонов тестов
  (`APPROVE` с 0 замечаний), цикл 6,11M без LEARN; `git add -N` снова не
  сделан — 96% вставок скрыты от diffstat; фейк `IDBFactory` дал 4 красных
  состояния (≈1,29M dev).

**Связано:** ADR-098, ADR-099, ADR-100; факты `208`–`211`; скилы
`review-scope`, `edit-batching`, `cycle-cost-audit`.
