# Цикл 61 (спека 015, T-001): «не изменил ни одного файла» на уже реализованной в WIP-коммитах задаче — повтор ADR-118; T-002 тоже готов, T-003 не начат

**Что случилось.** В цикле 61 (спека `specs/015-bot-legacy-commands`, задача
T-001 `/newbook` и `/mybooks` → `web_app` кнопки `startapp`) журнал записал
6 сбойных попыток, все на EXECUTE (`developer`): 2 — `TRANSPORT`/`ETIMEDOUT`
(04:12, 04:49 UTC), 3 — `TIMEOUT`/`CONNECT_TIMEOUT` (05:01, 05:26, 05:34 UTC) и
финальная 05:42 UTC (12:42 +0700): «T-001: агент завершился успешно, но не
изменил ни одного файла (возможно, исчерпан лимит провайдера)». Причина та же,
что в цикле 60 (факт `248`, ADR-118): частичная работа предыдущих попыток уже
сохранена WIP-коммитами, поэтому исполнителю нечего менять.

**Что уже в HEAD (WIP-коммиты после сбоев).**
- `edc3b61` (24.12 11:49 +0700): `specs/015-bot-legacy-commands/` (spec.md,
  plan.md, tasks.md — T-001/T-002/T-003, все `pending`) + полная реализация
  T-001 и T-002 (14 файлов, +1 097/−4): новые
  `app/src/adapters/telegram/startapp.ts` (`START_APP_VALUES`, `isStartApp`,
  `buildStartAppUrl`), тексты/подписи в `texts.ts` (`newBookText`,
  `myBooksText`, `NEW_BOOK_BUTTON`, `MY_BOOKS_BUTTON`), обработчики
  `/newbook`/`/mybooks` в `services/router.ts`, `BotCommand` +
  `setMyCommands` в `ports/messaging.ts` и `adapters/telegram/messaging.ts`,
  `BOT_COMMANDS`/`applyMyCommands` в `bot.ts`, фейк `test/helpers/messaging.ts`
  и тесты `router.test.ts`, `telegram-adapter.test.ts`,
  `telegram-messaging.test.ts`, `e2e-bot.test.tsx`.
- `bb03c5c` (12:26 +0700): дополнены тесты `app/test/router.test.ts`
  (+64/−1) — сохранение пути/query/хеша `TMA_PUBLIC_URL`, неизменность листов
  и правок.

**Сверка с критериями на момент ANALYZE (HEAD `bb03c5c`).** T-001 выполнен
полностью: `/newbook` и `/mybooks` (включая `@bot`, регистр, пробелы) отдают
текст без «Такой команды нет» и одну `web_app`-кнопку с
`startapp=newbook|mybooks`, без `TMA_PUBLIC_URL` — `TMA_NOT_CONFIGURED` без
кнопки, `ensureAuthor`/сервисы не вызываются, `parseCommand`, `/start`,
`/help`, неизвестные команды и старые callback не изменены; юнит-тесты
`buildStartAppUrl`/`isStartApp` покрывают белый список, замену прежнего
`startapp` и http(s)-базу. T-002 выполнен так же: `setMyCommands` только
`/start` («Показать приветствие») и `/help` («Помощь»), вызов при `start()`
независимо от `menuButtonUrl` и без ожидания перед polling, ошибка — warn с
маскированием токена через `describeError` и без повторов. Гейты:
`npm run lint` — зелёный; целевой `vitest` (`router`, `telegram-adapter`,
`telegram-messaging`) — 58 passed; `npm run build` — зелёный; полный
`npm test` — 2 011 passed / 1 failed (`web/src/desk/DeskOffline.test.tsx:416`,
`OFFLINE_BANNER_TEXT`), изолированный повтор файла — 11 passed (флейк вне
диффа T-001/T-002). T-003 не начат: в `app/web/src` нет чтения
`startapp`/`tgWebAppStartParam` (совпадение только в `e2e-bot.test.tsx` про
текст кнопки).

**Что сделал ANALYZE (без правок `specs/`).** В inbox готовых черновиков нет
(`specs/inbox/` — только `evidence/`, `load_drafts` пуст), `tasks.lint` — `[]`,
все задачи 015 имеют `размер` и критерии обычным списком. По ADR-118
`specs/` не трогались: правка ради непустого `changed_since` была бы
`ISSUES` ревью (факт `250`). Состояние зафиксировано фактом; вопрос
`verify-only` — к оркестратору/владельцу.

**Важно для следующего цикла.** Если EXECUTE дойдёт до T-001 или T-002 без
единой правки в рабочей копии, проверка `changed_since` снова вернёт пусто
(та же ловушка). T-003 (фронтенд TMA) в HEAD не реализован — после закрытия
T-001/T-002 сверкой он остаётся реальной работой инкремента.

**Замеченный долг (не задача, вне `specs/`).** Документация бота ещё не знает
новых команд и меню команд: `app/AGENTS.md` (дерево `src/` —
`services/router.ts` «тонкий bot-router: /start и /help», список
`adapters/telegram/` без `startapp.ts` и меню команд) и `app/README.md`
(раздел «Команды бота и вход в TMA»: нет `/newbook`/`/mybooks`, `startapp`,
`setMyCommands`). Кандидат в отдельную `S`-задачу синхронизации доков
(образец — `014/T-006`), если владелец/планировщик её захочет.

**Уроки.**
- Третий случай подряд (цикл 55 — флейк, цикл 60 — T-005, цикл 61 — T-001):
  после WIP-коммита «успешно, но 0 файлов» — признак готовой работы, а не
  исчерпания лимита; до фикса оркестратора (`verify-only`) ANALYZE фиксирует
  сверку фактом и не правит `specs/` (ADR-118).
- Полный `npm test` может мигнуть флейком `DeskOffline.test.tsx` —
  подтверждать изолированным повтором файла до выводов о регрессе
  (скил `test-determinism`).
