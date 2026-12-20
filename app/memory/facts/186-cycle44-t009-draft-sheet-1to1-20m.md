# Цикл 44 (010 T-009): шторка «Просмотр черновика» 1:1 — dev 17,39M / 80 шагов + ревью 2,62M = 20,01M без LEARN; `APPROVE` без замечаний

**Дата/сессии.** 20.12.2026, 16:02–16:27 +0700, база `8765bba` (коммит цикла 42
— T-008), две сессии в `~/.dsh/sessions/--home-friend-sofia-book-writer--/`:
dev T-009 `12609494…` (16:02–16:21), ревью `a5ead81d…` (16:21–16:27); LEARN —
текущая сессия `d825ddc3…`. ANALYZE/PLAN не запускались (задача из бэклога),
фикса не было (`APPROVE` с первого раунда).

| Этап | Токены | Шаги | Инстр. | Время | Что сделано |
| --- | ---: | ---: | ---: | ---: | --- |
| dev T-009 `12609494…` (`M`) | **17,39M** | 80 | 112 | 18,9 мин | 11 отслеживаемых файлов `app/web/src/**` / +916/−385 (продукт 3: `DraftSheet.tsx` +283/−285 → 1 076 строк, `BottomSheet.tsx` +26/−4 → 195, `components.css` +155/−30 → 3 839; тесты 8: `DraftSheet.test.tsx` +362/−43 → 1 294, `components.test.tsx` +27 → 1 054, `tokens.test.ts` +21/−3 → 2 569, `drafts-fakes.ts` +20 → 630, `DraftsScreen.test.tsx` +1/−1, `e2e-deletion` +7/−8, `e2e-drafts-edge` +7/−4, `e2e-drafts-ui` +7/−7); **0 `write`/0 `edit` tool-calls и 17 python-heredoc** (все правки через `bash`), **19 `read` + 93 `bash`** (41 `sed`, 35 `grep`, 5 `cat`, 2 `git`), **41 шаг разведки до первой правки** (шаг 42, 16:10:22) = **6,62M (38,1% dev)**; контекст 7k → 308,5k, **217k на шаг**; ~9 команд гейтов, **2 красных состояния** (шаг 56: `DraftSheet.test.tsx` 7 failed / 12 passed; шаг 70: 6 файлов — `tokens.test.ts` 1 failed / 152 passed, «переносит длинные подписи и держит зоны нажатия ≥44 px на всех экранах»), затем 23/51/33 passed; финал `SOFIA_TEST_BUILD=1 npm test` — **1 570 passed / 14 skipped** (`PIPESTATUS:0 0`), `lint`/`build` зелёные; **все правки закончены до полного прогона** (последний python — шаг 72, полный `npm test` — шаг 76); 4 транспортных ретрая `ETIMEDOUT` |
| ревью `a5ead81d…` | **2,62M** | 26 | 53 | 6,2 мин | **51 `bash` + 1 `read` + 1 `glob`**, 0 правок, 0 `web_fetch`, 0 проб среды; `git status --short` + `git diff --stat 8765bba` первыми, diffstat полный (11 файлов / +916/−385, 0 untracked); `npm run lint` зелёный; 3 попытки `vitest` — `EACCES` (`node_modules/.vite-temp`, `/tmp/.../client`), **0 прогонов**; контекст 5,4k → 157k, 101k на шаг; **`APPROVE` без замечаний** |

**Итог цикла без LEARN — 20,01M / 106 шагов / 165 инструментов / 25,1 мин.**
Dev — 86,9% (17,39M), ревью — 13,1% (2,62M). ANALYZE/PLAN и фикса нет. Дифф —
11 файлов `app/web/src/**` (продукт 3 + тесты 8) / +916/−385, **0 untracked**
(`git add -N` не требовался; серия без untracked с цикла 40); плюс
`specs/010/tasks.md` +3/−3 (перенос `## Бэклог` и `статус: done` — оркестратор).
Цена — **19,0k на вставку** у dev (916 вставок при 1 301 изменённой строке;
файл продукта даже сократился на 2 строки, но переписан +283/−285) и **2,9k** у
ревью.

**Почему 17,39M при 916 вставках.** (1) **Антипаттерн `edit-batching`
вернулся**: 0 `write`/0 `edit` tool-calls и 17 python-heredoc — все правки
1 078-строчного экрана и 975-строчного теста шли через `bash`, вопреки
успешным циклам 40–41 (56 и 59 `edit`, 0 python). (2) **Разведка 41 шаг =
6,62M (38,1% dev)**: 93 `bash` (41 `sed`, 35 `grep`, 5 `cat`) против 19
`read`; читались `DraftSheet.tsx` 1 078, `DraftSheet.test.tsx` 975,
`components.css` 3 714, `tokens.test.ts` 2 551, `drafts-fakes.ts` 610,
`components.test.tsx` 1 027, `code.html` и `plan.md`. (3) **80 шагов × 217k**:
контекст 7k → 53k (шаг 2) → 113,8k (9) → 200,9k (30) → 250,1k (45) → 308,5k
(80); 17 python-правок — отдельные шаги с контекстом 239–298k. (4) **Перестройка
разметки задела 8 тестовых файлов**: 2 красных состояния (7 failed старого
теста шторки — новые бейджи/селектор/заголовок/сегменты; 1 failed
`tokens.test` про 44 px и перенос подписей) и обновление 3 e2e + `DraftsScreen.test`
+ `drafts-fakes`; `DraftSheet.test.tsx` вырос на +362/−43 (23 теста). (5) Гейты —
~9 команд, 2 красных; финальный полный `npm test` один прогон (не 3 — долг
протокола ADR-031).

**Что именно сделано (T-009, спека 010).** `BottomSheet` получил опциональный
`headerContent` (кастомная шапка `.sheet__header--custom` +
`.sheet__header-body`, скрытый `visually-hidden` `h2` с доступным именем
диалога, кнопка закрытия и вся фокус-ловушка/портальная логика сохранены).
Шторка «Просмотр черновика»: в шапке бейдж «Черновик» и
бейдж статуса (`STATUS_DRAFT`/`STATUS_UNCONFIRMED`/`STATUS_QUEUED`/
`STATUS_RUNNING`/`STATUS_READY`/`STATUS_FAILED`, `drafts__status` +
`theme-paper-btn`), один компактный `select` `aria-label="Целевая глава"`
(`optgroup` по книгам, все книги/главы из существующих API, включая любой
черновик и удалённую цель) и одна `<time>` с `formatDraftMoment`
(`.drafts__sheet-meta theme-paper-ink-2`); видимых «Целевая глава:»,
«Книга:», «Глава:» и второй `<time>` нет. Заголовок-название — `h2.drafts__sheet-title`
(курсив/«Без названия» при пустом) с кнопкой-иконкой `edit`
(`aria-label="Изменить название черновика"`), по нажатию — инлайн-поле
`Название черновика…` (`aria-label="Название черновика"`) и кнопка `check`;
сохранение по кнопке/Enter через прежний `PATCH` с валидацией 0…200, очисткой
в `null` и сохранением введённого при ошибке, отмена по Escape без закрытия
шторки. Сегменты «Исходный»/«Отформатированный» — `SegmentedTabs` в пилюле
`lamp-shadow-card` (`theme-active-badge` у активного), текст — карточка
`.drafts__text-card theme-paper-btn` + `.drafts__full-text theme-paper-ink`
(`theme-paper-btn`/`theme-paper-ink` без обрезки, с прокруткой). Футер:
«Удалить» (`delete`, `theme-status-danger`, `InlineConfirm` «Удалить?»/«Да»/
«Отмена») и «Записать в главу» (primary `record-lit` с `check`, flex-1).
Сохранены прежние контракты 009: выбор цели и `confirm` с `variant`/
`chapterId`, `appended`/`draft_saved`, `409 format_not_ready`/`chapter_busy`,
`503`/сеть с повтором и `Idempotency-Key`, форматирование/повтор для
`idle`/`failed`, состояния загрузки/ошибок с повтором, обновление кэшей;
старые классы `.drafts__sheet-target`/`.drafts__sheet-book`/`.drafts__rename`/
`.drafts__selects`/`.drafts__title-row` и `Header`-подобные подписи удалены;
`tokens.test.ts` (+21/−3) обновлён одним пакетом с CSS, `components.test.tsx`
(+27) проверяет `BottomSheet.headerContent`; изменения ограничены 3
продуктовыми и 8 тестовыми файлами, API/сервер/защищённые пути не тронуты.

**Долги и наблюдения.** Ревью `APPROVE` без замечаний, новых тем нет; два
долга цикла 43 остаются: `useDraftsBackTarget` в `DraftsScreen.tsx` дублирует
`HeaderWithBack` из `components/Header.tsx`, подписи статусов
`DraftsScreen.tsx` (`CARD_STATUS_READY`) и `DraftSheet.tsx` (`STATUS_READY`)
всё ещё продублированы. Полный `npm test` выполнен один раз после последней
правки (протокол 3 прогонов — долг). Счётчик `011` — **320/73** (`APPROVE`
без замечаний; факты `186`–`187`, ADR-092).
