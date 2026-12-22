# Цикл 54: два раунда `ISSUES` (7 + 3 замечания), фиксы 6,38M + 3,12M, 4 untracked / 2 248 строк пойманы ревью; в read-only ревью оба раза отчиталось о старом `/tmp/test.log` (116/1 563 вместо 159/2 089)

**Что случилось (цикл 54, T-027…T-031).** Пять задач одним батчем без
ANALYZE/PLAN; ревью №1 `4181f2e6…` — **`ISSUES`, 7 замечаний** (12,88M / 78
шагов / 110 инструментов); фикс №1 `f9625dcd…` (6,38M / 45 / 124, 2 `write` +
44 `edit`, 0 python); ревью №2 `b7b92bac…` — **`ISSUES`, 3 замечания** (9,88M
/ 64 / 95); фикс №2 `0842fd39…` (3,12M / 32 / 42, 1 `edit` + 6 python); после
фикса №2 третьего раунда не было. Итог по проверке — 32,26M / 219 шагов
(19,9% цикла 162,48M); `APPROVE`-вердикта в цикле нет, счётчик APPROVE-циклов
не вырос. Финальное дерево проверено фиксом №2: **159 файлов / 5 skipped,
2 089 passed / 14 skipped**; `npm run lint` зелёный.

**Промах учёта тестов в read-only ревью.** Оба ревьюера запускали
`SOFIA_TEST_BUILD=1 npm test … > /tmp/test.log 2>&1; echo EXIT:$?; tail -30
/tmp/test.log` (в фоне). В read-only песочнице редирект в `/tmp` падает
(`bash: /tmp/test.log: Permission denied`), тесты нового дерева не
запускаются, а `tail` печатает **старый `/tmp/test.log`** предыдущего цикла:
`Test Files 116 passed | 5 skipped (121), Tests 1563 passed | 14 skipped`.
Оба раунда приняли эти 1 563 теста за текущий зелёный результат (в отчётах
ревью №1/№2 и в промпте ревью №2 написано «116 файлов / 1563 теста»), хотя
после T-031 в дереве было 159 файлов / 2 083 теста, а после фикса №1 — 2 084.
При этом сами ревьюеры видели `EXIT:1` и «Permission denied» и списывали это
на странность редиректа. Урок: в read-only не полагаться на файл лога и
редирект в `/tmp`; запускать без записи в файл, смотреть код возврата
(`${PIPESTATUS[0]}`/`EXIT`) и список `Test Files/Tests` в живом выводе; если
гейт не запускался — писать «0 прогонов, статическая проверка» и сверять с
финальным прогоном разработчика/фикса. (В ревью №1 также `npm run build`
упал `EACCES` на `app/dist` — ограничение песочницы, не кода.)

**Ревью №1 — `ISSUES`, 7 замечаний (stat 41 файл / +11 706 против реальных 50
файлов `app/web` / +14 376).**
1. **Ghost-копия наследовала приглушение исходника (T-029, блокер по
   качеству):** `DeskDragContext.startDrag` добавляет исходнику класс
   `drag-src` и inline `opacity: 0.32` до `setDrag`, а `DragLayer` клонирует
   уже изменённый `source`; `sanitizeGhostClone` снимал только `id`/`data-*`/
   `tabindex`, не `drag-src`/`style`, поэтому `.drag-ghost` рендерился с
   ~0,27 вместо видимой копии. Тесты проверяли `opacity: 0.32` только у
   исходника, не у клона. Фикс: снимать `drag-src`/inline-`opacity` в
   `sanitizeGhostClone`, тесты в `useDeskDrag.test.tsx`/`DeskScreen.test.tsx`.
2. **Гонка `ActionSheet.handleMove` в фолбэке без кэша структуры (T-027):**
   внешний async после `ensureStructure()` передавал управление в
   `performMove(...)`, а собственный `finally` видел `movingRef.current === true`
   и сбрасывал его/`setMoving(null)`, разблокируя кнопки на время сетевого
   `move`; второй клик мог отправить параллельный запрос. Фикс: снимать guard
   только при неуспехе `ensureStructure`/до `performMove`, тест с отложенными
   запросами.
3. **Scope/процесс:** **4 untracked-файла T-030 / 2 248 строк** (15,6% вставок
   приложения) вне diffstat — `sheetDropActions.tsx` 349,
   `SheetDropAttach.test.tsx` 867, `SheetDropTrashSend.test.tsx` 386,
   `test/desk-drop-fakes.ts` 646 (T-030 — 0 команд `git add -N`, T-027/28/29/31
   сделали); ревьюер прочитал их через `git status`/`read`; перенос
   `## Бэклог` в `tasks.md` — оркестратор; `routes.tsx` (регистрация `/search`)
   формально вне списка путей критериев T-028, но нужен для глубокой ссылки.
   Фикс №1 перевёл все новые файлы в `git add -N`, итог 0 untracked.
4. **Мелкое качество:** неиспользуемые импорты/параметры (`BooksResponse`,
   `MoveChapterToBookResponse` в `chapterDropActions`, `x` в
   `targetFromElement`, `parsed` в `desk-actions-fakes`, плюс остатки цикла 53
   `onToast` в `ChapterOverlay`, `applyChapterUpdate` в `ManualChapterEdit`);
   дубли `ChapterDeleteConfirm`/`SheetDeleteConfirm` (~60 строк),
   `searchSheetTitle`/`SEARCH_SHEET_FALLBACK_TITLE` дублировали `sheetTitle`,
   `focusAvailableFallback` продублирован в `useReturnFocus`. Плюс T-027:
   `initialActionName` подставлял фолбэк «Новая запись» в редактируемое
   значение — «Сохранить» без правки превращало `title: null` в литерал.
   Фикс №1: общий `DropDeleteConfirm.tsx` 79, `focusFallback.ts` 45,
   `useReturnFocus.ts` 66, `SearchOverlay` на `sheetTitle`,
   `initialActionName = title ?? ""` с тестом на `{ title: null }`, чистка
   мёртвого.

**Ревью №2 — `ISSUES`, 3 замечания (после фикса №1 stat 51 файл / +14 059).**
1. **Приоритет зон корзины/«в чат» против `elementFromPoint` (T-029/T-030/
   T-031):** `resolveDropTarget` сначала брал `document.elementFromPoint(x,y)` и
   при попадании в `[data-drop]` сразу возвращал зону, но карточки корзины и
   «в чат» рендерятся в `.desk-drag-layer` с `pointer-events: none`, поэтому
   `elementFromPoint` их игнорирует; если под ними лента/строка книги/главы,
   бросок в корзину выбирал `drafts`/`chapter` (no-op/возврат вместо
   удаления), бросок в «в чат» — чужой сценарий. В jsdom `elementFromPoint`
   отсутствует, тесты проверяли только перебор прямоугольников. Фикс:
   приоритетно обходить геометрию всех `[data-drop]` внутри
   `[data-desk-drag-layer]`, затем обычный перебор/`elementFromPoint`; тесты
   браузерной ветки с моком `elementFromPoint`.
2. **Мультитач в `use-long-press` (T-029):** `activePointerIdRef` сохранялся,
   но оконные `pointermove`/`pointerup`/`pointercancel` не фильтровались по
   `pointerId`; второй палец мог стартовать/двигать/отменять drag первого или
   завершить его `pointerup`. Фикс: фильтровать все события (React и window)
   по активному `pointerId`, игнорировать `pointerdown` с другим `pointerId`,
   сохраняя синтетические события без `pointerId` (jsdom `0`); тесты второго
   указателя.
3. **Инвалидация кэша при неудачном откате частичного `move` (T-031) +
   отсутствие тестов на ветки выше:** в `chapterDropActions` при сбое
   обратного отката не инвалидировались `structure`/`session`/главы, кэш мог
   расходиться с сервером. Фикс №2: инвалидация и тест `ChapterDropReorder`
   на сбой отката с подтягиванием фактического порядка; `useDeskDrag.test`
   покрыл `elementFromPoint` и второй указатель.

**Уроки.**
- **Ревью read-only: не писать в `/tmp` и не доверять существующему логу.**
  `> /tmp/test.log` в read-only падает, `tail` показывает прошлый цикл; в
  отчёте явно писать «0 прогонов» или приводить живой вывод с `EXIT`, а не
  «1563 passed». Полный прогон делает dev/фикс; сверять количество файлов и
  тестов с финальным деревом (159 / 2 089).
- **Браузерные ветки drag-and-drop обязательны к тестам до ревью:**
  `elementFromPoint` (мок), `pointer-events: none` зоны, `cloneNode` копирует
  классы/стили (чистить `drag-src`/opacity), `pointerId` для второго пальца.
  Оба раунда нашли именно эти дефекты — 2 красных/фикса вместо одного прохода
  стоили 9,5M фиксов и повторного раунда 9,88M (скил `desk-drag-drop`).
- **`git add -N` — после каждой задачи, а не после первых трёх:** T-030
  забыла → 4 untracked / 2 248 строк; ревью спас `git status`, а не diffstat.
  Фикс №1 исправил; перед ревью сверять `git status --porcelain=v1
  --untracked-files=all`.
- **Дубли/мёртвый код ловятся `tsc --noUnusedLocals` и быстрым `grep`:**
  общие `DropDeleteConfirm`/`focusFallback`/`sheetTitle`/`actionCache`/
  `useDeskToast` выделять до второго потребителя; проверить список
  неиспользуемых импортов после `write`.
- **Два `ISSUES` подряд — нормальный исход большого UI-батча:** после
  фикса №2 вердикта нет; `APPROVE`-счётчик не растёт, `D-001` может остаться
  пустым/черновиком — замечания и фиксы фиксировать в факте и ADR, не
  надеяться на `D-00N`.
- **Долги после цикла 54:** `AiEditOverlay.clearPreview()` всё ещё не
  вызывает `reject` старого `editId` (цикл 53); `git add -N` вне цикла 54 не
  забывать; следующий вход — T-032 (офлайн-UI), T-033 (cutover `/` → «Стол»),
  T-034 (финальная сверка).

**Связано:** факты `208`, `222`–`226`; ADR-108; скилы `readonly-review`,
`review-scope`, `review-rounds`, `review-followup`, `test-gates`,
`desk-drag-drop`, `desk-shell`, `edit-batching`.
