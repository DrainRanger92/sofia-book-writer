# Цикл 57 (012 T-007): ревизия мёртвых legacy-шторок — 14,93M без LEARN; dev 12,78M / 58 шагов, ревью 2,15M / 33 шага; 13 файлов / +626/−1 497

**Нумерация.** Как в фактах `225`–`235` (нумерация памяти); в коммите/CHANGELOG
оркестратора этот цикл — «цикл 56» (`state.cycles` 55 → 56), сдвиг на 1.

**Дата/сессии.** 23.12.2026, 11:34:26–11:54:39 +0700, база `5cebb9a`
(`T-007` уже перенесён оркестратором из бэклога 012 в текущий инкремент).
Две сессии в `~/.dsh/sessions/--home-friend-sofia-book-writer--/`: dev
`b4d49a78…` (11:34:37–11:49:26) и ревью `9d6c0604…` (11:49:28–11:54:39);
LEARN — текущая сессия `245c589e…` (в сумму не входит). ANALYZE/PLAN не
запускались (0M), фикс-раундов не было: одно ревью `APPROVE` 0 замечаний.
Задача T-007 — `app`, ярлык `S`, последний пункт бэклога 012; «Ожидаемый
объём» в ней отсутствует — **96-я задача подряд** (0 из 7 задач 012).
Статус `done` и перенос headings в `specs/012/tasks.md` (+3/−3) выставил
оркестратор.

| Этап | Сессия | Токены | Шаги | Инстр. | Время | Ток./шаг | Что сделано |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| dev T-007 `S` | `b4d49a78…` | **12,78M** | 58 | 148 | 14,8 мин | 220k | Удалены `components/ActionSheet.tsx` (187), `BottomSheet.tsx` (199), `ActionSheet.test.tsx` (647), экспорты из `components/index.ts`; вычищены `.sheet*`/`.action-sheet*`/`.theme-menu`/`.draft-sheet` из `components.css` (−238/+4); тесты `useLongPress` перенесены в `lib/use-long-press.test.tsx` (349), добавлен `components/legacy-sheets.test.ts` (205) со сканом рантайм-файлов, barrel/namespace-импортов, CSS и самопроверками; обновлены `components.test.tsx` (+25/−170), `DeskPrimitives.test.tsx` (+9/−9), `tokens.test.ts` (+30/−34), комментарии в `DeskSheet.tsx`/`DeskOverlayStack.tsx`/`useReturnFocus.ts`; 68 `bash`, 38 `read`, 29 `edit`, 6 `grep`, 3 `todo_write`, 2 `glob`, 2 `write`, **0 python**; `git add -N` на 2 новых теста; финал 1 942 passed / 14 skipped |
| ревью | `9d6c0604…` | **2,15M** | 33 | 56 | 5,2 мин | 65k | 56 `bash` (0 `read`-инструмента; `git diff`/`sed`/`grep`/`cat`), `npx tsc -p web/tsconfig.json --noEmit` и `npx tsc --noEmit` зелёные; `npm test` — `EACCES` на `node_modules/.vite-temp`, целевой `vitest --configLoader runner` — `EACCES` на `/tmp/...`, **0 прогонов тестов**; **`APPROVE` 0 замечаний** |
| **Итого без LEARN** | 2 сессии | **14,93M** | **91** | **204** | **20,0 мин** | **164k** | dev 12,78M (85,6%) + ревью 2,15M (14,4%); 0 ANALYZE/PLAN/фиксов |

**Дифф.** `5cebb9a` → рабочее дерево: **13 файлов `app/web/src` / +626 /
−1 497** + служебный `specs/012/tasks.md` +3/−3. Продукт (7 файлов,
**+8/−637**): удалены `components/ActionSheet.tsx` −187 и
`components/BottomSheet.tsx` −199, `components/index.ts` −8,
`styles/components.css` +4/−238, три комментария +4/−5. Тесты (6 файлов,
**+618/−860**): удалён `ActionSheet.test.tsx` −647, новые
`components/legacy-sheets.test.ts` 205 и `lib/use-long-press.test.tsx` 349
(итого 554 новых строки), изменены `components.test.tsx` +25/−170,
`DeskPrimitives.test.tsx` +9/−9, `styles/tokens.test.ts` +30/−34. Новых
продуктовых файлов нет; **0 untracked** (`git add -N` в T-007 на оба новых
теста, полный diffstat у ревью).

**Гейты.** 3 целевых `vitest` (первый красный: `use-long-press.test.ts` с
JSX не парсится esbuild → `mv` в `.tsx`, затем 114 passed; следующий прогон
6 файлов — 157 passed), 2 полных `SOFIA_TEST_BUILD=1 npm test` (по ~136 с;
финал **1 942 passed / 14 skipped**, 162 passed + 5 skipped файлов из 167),
2 `npm run lint` (зелёные), 2 `npm run build`, 1 дополнительный
`tsc -p web/tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters`
(красный, exit 2: 7 ошибок TS6133 в **нетронутых** `e2e-*.test.tsx`, к
задаче не относятся и не чинились). Последняя правка — комментарий в
`DeskSheet.tsx` (шаг 58) — сделана **до** финального прогона
`lint && npm test && build` (зелёный), протокол трёх полных прогонов
ADR-031 не соблюдён (2 прогона). VERIFY/цикл дошли до LEARN без сбоя и
фикс-раундов; приёмка UI/живого стенда не требуется (поведение не менялось).

**Уроки.**
1. **Удаление мёртвого UI-слоя — не дешёвая `S`:** 12,78M dev / 58 шагов
   при отрицательном продуктовом диффе (+8/−637). Цена — разведка (90
   вызовов инструментов до первой правки: 38 `read`, большие
   `components.css` 7 006 строк, `tokens.test.ts` 3 637 строк,
   `components.test.tsx` 863), перенос 9 тестов `useLongPress` из
   удаляемого файла, обновление 3 тестовых файлов и guard-тест 205 строк;
   подробнее — факт `237`.
2. **Guard-тест против возврата легаси работает:** `legacy-sheets.test.ts`
   проверяет отсутствие файлов/экспортов/импортов (включая barrel и
   namespace-алиасы), сканирует все рантайм-файлы `web/src` (исключая
   `*.test.*`/`test/`), проверяет CSS на мёртвые классы и сохранность живых
   `.desk-overlay*`/`.long-press-target`/`@keyframes sheet-in`/`backdrop-in`,
   а также самопроверяется на синтетических нарушениях.
3. **Общие CSS-правила важнее «вычистить всё»:** в общем правиле бумажного
   контекста сохранён селектор `.theme-menu:not(.notebook-spine)`, чтобы не
   менять каскад живых `.theme-paper-input`/`lamp-shadow-card`; сохранены
   `@keyframes sheet-in`/`backdrop-in` и `.long-press-target` — удалять
   только правила, принадлежащие legacy-шторкам. `tokens.test.ts` переведён
   на живые `.desk-overlay__*` без ослабления проверок (−34/+30).
4. **Тесты не удалены, а перенесены:** `ActionSheet.test.tsx` (647 строк)
   удалён вместе с компонентом, но 9 тестов `useLongPress` перенесены в
   `lib/use-long-press.test.tsx`; счёт тестов снизился с 1 946 до 1 942
   passed (−4) — это удалённые проверки удалённого компонента, а не
   ослабление живых.
5. **Ловушки гейтов:** новый тест с JSX должен иметь расширение
   `.test.tsx` (`.test.ts` даёт красный целевой `vitest` от esbuild);
   `tsc --noUnusedLocals` по всему `web` падает на 7 чужих неиспользуемых
   переменных в e2e — не добавлять его как обязательный гейт в задачу
   очистки, а проверять `npm run lint` (штатные tsconfig) и точечно.
6. **Ревью после цикла 56 исправилось:** путь `app/node_modules` найден,
   оба `tsc --noEmit` зелёные, но тесты в read-only снова не запускаются
   (`node_modules/.vite-temp` и `/tmp` — `EACCES`); `APPROVE` 0 замечаний —
   статический (факт `235`), доказательство зелёного дерева — финальные
   `lint`/`npm test`/`build` разработчика и VERIFY. Цена ревью удаляющего
   диффа 13 файлов / +626/−1 497 — 2,15M / 33 шага / 56 `bash` (0
   `read`-инструментов).
7. **`git add -N` снова сработал:** оба новых теста видны в diffstat, 0
   untracked; правило «`git add -N` в том же шаге, что `write`» держать.
8. **Долги:** `AGENTS.md`/`app/AGENTS.md` всё ещё описывают удалённую
   оболочку, `plan.md` 011 §2.10 без `operationUndo`,
   `AiEditOverlay.clearPreview()` без `reject` старого `editId`;
   `D-001`/`D-002` — черновики с вопросами; бэклог 012 пуст, спека 012
   закрыта 7/7 (факты `231`–`237`, ADR-112).
