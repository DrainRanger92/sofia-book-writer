# Цикл 51 (011 T-016: примитивы и иконки «Стола»): 7,56M без LEARN — dev 6,47M / 44 шага, ревью 1,09M / 16 шагов; 10 файлов / +1 242 строки

**Дата/сессии.** 21.12.2026, 21:45–22:00 +0700, база `70c7791` (после цикла 49,
T-015). Две сессии в `~/.dsh/sessions/--home-friend-sofia-book-writer--/`:
dev T-016 `8dee84ab…` (21:45–21:56) и ревью `4c481f96…` (21:56–22:00); LEARN —
текущая сессия `cf3dc888…` (в сумму не входит). ANALYZE/PLAN не запускались
(задача уже была в «Текущем инкременте» `specs/011/tasks.md`), фикс-раунда не
было — `APPROVE` с **0 замечаний** с первого раунда.

| Этап | Токены | Шаги | Инстр. | Время | Что сделано |
| --- | ---: | ---: | ---: | ---: | --- |
| dev T-016 `8dee84ab…` | **6,47M** | 44 | 64 | 11,2 мин | 2 `read`, 1 `glob`, **61 `bash`** (23 `grep`, 18 `sed`, 4 `cat >` на 7 файлов, 6 python-правок, 3 `git`; **0 `write`/`edit`**), 0 `web_fetch`; 10 файлов `app/web` (5 новых + `Icon.tsx` +93/−44, `Waveform.tsx` +22/−8, `components.test.tsx` +24/−3, `index.ts` +18, `components.css` +111), **+1 242/−55**; 6 команд гейтов / **2 красных состояния** (`vitest` ×2, по 2 failed), финал `SOFIA_TEST_BUILD=1 npm test` — 1 769 passed / 14 skipped (136 файлов passed / 5 skipped, 120,64 с), `lint` и `build` зелёные; 147k на шаг, контекст до 220k |
| ревью `4c481f96…` | **1,09M** | 16 | 40 | 3,8 мин | 31 `bash` (18 `grep`, 9 `sed`, 6 `git`), 9 `read`, 0 правок, 0 `web_fetch`; 2 попытки тестов — **0 прогонов** (`npm test` — `EACCES` на `node_modules/.vite-temp/...`; `vitest --configLoader runner` — 1 file failed / no tests), `npx tsc --noEmit` и `tsc -p web/tsconfig.json` зелёные; прочитал все 5 untracked; `APPROVE` 0 замечаний; 67,8k на шаг, контекст 105k |

**Итог цикла без LEARN — 7,56M / 60 шагов / 104 инструмента / 15,0 мин.**
Доли: dev **85,6%** (6,47M), ревью **14,4%** (1,09M). Токены включают
cache-read: dev input 0,16M / output 61k / cache 6,24M; ревью input 0,08M /
output 19k / cache 0,98M. Дифф приложения: 5 новых файлов (`Sheet.tsx` 22,
`ConfirmBar.tsx` 72, `ToastHost.tsx` 123, `OfflineBanner.tsx` 32 — продукт
249; `DeskPrimitives.test.tsx` 725 / 17 `it`) + правки `Icon.tsx` +93/−44,
`Waveform.tsx` +22/−8, `components.test.tsx` +24/−3, `index.ts` +18,
`components.css` +111 = **+1 242/−55** (тесты 749 строк, 60,3%); плюс
служебный `specs/011/tasks.md` +3/−3. Финальное дерево: 1 769 passed / 14
skipped (+17 тестов к 1 752 цикла 50), `lint` и `build` зелёные.
**`git add -N` снова не сделан:** в ревью ушёл diffstat `6 files / +271/−58`
(включая `tasks.md`), 5 untracked / 974 строки = **78,4% вставок приложения**
скрыты (факты `210`, `217`).

**Что именно сделано.** T-016 — переиспользуемые презентационные примитивы
«Стола» в `web/src/components/` без API, бизнес-логики, новых зависимостей и
серверных правок: `Sheet`/`Overlay` — тонкая обёртка над существующим
`BottomSheet` (радиус 24 px, `role="dialog"`, `aria-modal`,
`aria-labelledby`, закрытие ≥44×44, фон/Escape/кнопка, фокус-ловушка, возврат
фокуса, блокировка прокрутки, safe-area); `ConfirmBar` (`role="group"`,
сообщение + «Отмена»/подтверждение, `danger`, `pending` с `aria-busy`);
`ToastHost` (`TOAST_DURATION_MS=2200`, `TOAST_SERVICE_DURATION_MS=3200`,
`TOAST_ACTION_DURATION_MS=6500`, `resolveToastDuration`, `role="alert"`/
`status`, «Отменить», очистка таймеров при смене id/действии/размонтировании);
`OfflineBanner` (точный текст «Нет сети · всё сохраняется локально и отправится
позже», `role="status"`); `Waveform` (14 полос по умолчанию 1…16, пауза
`animation-play-state: paused`/`data-paused`, статика в reduced-motion);
`Icon` — уточнённые и новые инлайновые SVG макета (пламя, лупа, микрофон,
корзина, отправка, ручка, `drag_indicator`, книги/лист, `search_off`,
шевроны и др.), все `aria-hidden="true"`/`focusable="false"` без внешних URL.
CSS-правила `confirm-bar`/`offline-banner`/`toast-host`/`desk-*` на токенах
«Рукописи», `components.css` +111. Подробно — ADR-103.

**Уроки.**
1. Класс «примитивы и иконки» попал: dev 6,47M против вилки 6–7M / 35–40
   шагов (шаги 44 — +10–26%), ревью 1,09M против 1,3–1,8M (−16–39%), цикл
   7,56M в нижней границе 7,5–8,5M; `M`-медиана 5,63M дала 1,15×. При этом
   «Ожидаемого объёма» нет **70-ю задачу подряд** (0 из 35 в 011): класс
   назван только в памяти (`ui-kit`/`intake`), а в `tasks.md` нет ни `wc -l`,
   ни списка новых файлов, ни бюджета ревью (факт `216`).
2. `git add -N` не сделан в 51-й серии (21/27–32/36/39/49/50/51): 5 новых
   файлов / 974 строки / 78,4% вставок вне diffstat; ревью снова спаслось
   `git status --short` + `ls` + `read` всех 5 файлов. В отчёте dev есть имена
   компонентов, но нет пометки «новые файлы untracked» и полного diffstat
   (факт `217`).
3. Ревью без прогонов тестов (`EACCES` на `node_modules/.vite-temp` и
   `vitest --configLoader runner`) стоит **1,0–1,5M / 15–20 шагов** на
   ≤1,5k строк / 10 файлов: T-016 — 1,09M / 16 шагов / 40 инструментов при
   `APPROVE` 0 замечаний, T-014 — 1,14M / 18 шагов. Это не отменяет пол
   1,9–3,1M для диффов, где тесты реально идут или объём 3k+ строк (T-015 —
   3,36M). Поведение подтверждено только финальным полным прогоном dev
   (1 769 passed / 14 skipped).
4. Два красных состояния (`vitest` ×2, 4 failed assertions, ≈0,42M / 2 шага)
   — ошибки самих тестов, не продукта: `toHaveAttribute("data-paused",
   undefined)` в jest-dom требует **наличия** атрибута (нужно
   `not.toHaveAttribute`), а CSS-хелпер `rule(selector)` с regex
   `${selector}\s*\{` не матчит групповой селектор `.a, .b {…}`; повторный
   фикс ушёл в `app/web/...` при `workdir=app/` → `FileNotFoundError`, тот же
   красный прогон (факт `218`).
5. Правки только через bash: **0 `write`/`edit`**, 4 `cat >` (7 файлов, 4
   файла одной командой) + 6 python-heredoc, 0 провалов `old_string`, но 23
   `grep` и 18 `sed` на чтение (61 `bash` против 2 `read`/1 `glob`). Тест
   725 строк написан одним `cat >` — приемлемо, но метрика `write`/`edit`
   скрывает объём правок, а ревью не видит их в диффе без `git add -N`
   (скилы `edit-batching`, `review-scope`).

**Связано:** факты `208`–`218`, `013`, `017`, `201`–`207`; ADR-101, ADR-103;
скилы `ui-kit`, `css-contract-gates`, `review-scope`, `readonly-review`,
`edit-batching`, `cycle-cost-audit`, `spec-planning`, `intake`.
