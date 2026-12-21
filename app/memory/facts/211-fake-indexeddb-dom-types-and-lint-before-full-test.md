# Фейк IndexedDB и типы DOM: 1 красный целевой тест и 3 красных `lint` — 7 шагов / ≈1,29M (26% dev); `tsc` до полного прогона

**Что случилось (цикл 49, T-014).** Разработчик быстро написал продукт и
тесты (6 `write` + 5 `edit` + 6 python-правок на 7 файлах, 0 провалов
`old_string`), но отладка фейка браузерного API заняла 4 красных состояния
подряд (шаги 21–27 dev-сессии, сумма `usage.totalTokens` ≈ **1,29M из 4,96M =
26% dev**):

1. Первый целевой прогон `npx vitest run` новых файлов: 43 passed / **1
   failed** — `outbox-indexeddb.test.ts` «переживает пересоздание экземпляра
   на той же базе (эмуляция reload)» бросил `OutboxStorageUnavailableError`
   (фейковая `IDBDatabase` закрывалась/не переоткрывалась одинаково после
   `close()`).
2. `npm run lint` — красный: `FakeIDBFactory` не реализовывал
   `IDBFactory.cmp`/`deleteDatabase` и возвращал `Map<string, FakeDatabase>`
   вместо метода `databases(): Promise<IDBDatabaseInfo[]>`.
3. После правки `outbox.ts` (типизация `patch.blob`/payload через `unknown`)
   и `FakeIDBFactory` — ещё два красных `npm run lint` (то `databases`
   отсутствует, то конфликт имени поля `databases` с методом интерфейса).
4. Зелёный `lint` только на 4-й команде (шаг 27), затем полный
   `SOFIA_TEST_BUILD=1 npm test` — 1 722 passed / 14 skipped.

Итого dev: 11 команд гейтов / **4 красных** (1 целевой тест + 3 `lint`), 21
`bash` (6 python), 16 `read`; финал зелёный с первого полного прогона. В
ревью тесты не запускались (`EACCES`), поэтому именно зелёный `lint` и полный
прогон разработчика были единственным подтверждением.

**Урок.**
- Для фейка браузерного API (`IDBFactory`/`IDBDatabase`/`IDBObjectStore`/
  `IDBRequest`) выписывай **весь обязательный интерфейс** из типов DOM
  (`databases`, `cmp`, `deleteDatabase`, `transaction`, `openCursor` и т.п.)
  до первого прогона; проверяй, что класс удовлетворяет интерфейсу
  (`implements IDBFactory`/`satisfies`), а не только нужным тесту методам.
- Сразу после написания нового теста — `npx tsc -p web/tsconfig.json` (или
  `npm run lint`), и только потом целевой/full `npm test`: три красных `lint`
  подряд ловятся одной командой до тестов.
- Моделируй reopen/`close()`/`onversionchange` во фейке так же, как в тесте
  «переживает пересоздание экземпляра»; одна и та же база должна открываться
  повторно с теми же сторами.
- Точечные правки после красного прогона — `edit` с уникальным якорем, а не
  `python3 - <<'PY'` (5 из 6 python-правок цикла — фиксы после красных
  прогонов, шестая — подключение `ownerScope` в адаптере); при 1–3 строках
  `edit` дешевле и виден в метрике (скил `edit-batching`).

**Связано:** факты `015`, `150`, `153`, `159`, `207`, `208`; скилы
`edit-batching`, `test-determinism`, `code-gates`.
