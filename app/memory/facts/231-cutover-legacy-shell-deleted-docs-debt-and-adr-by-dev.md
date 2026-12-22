# Cutover «Стола»: 30 удалённых файлов старой оболочки, `REMOVED_LEGACY_PATHS` в `docs.test.ts`, дрейф `AGENTS.md`/`plan.md` §2.10 и ADR-109 от разработчика

**Что удалено и что осталось.** T-033 удалил 30 файлов старой оболочки и
экранов: `components/{AppLayout,TmaHeader,TmaLayoutContext,BindingDrawer,
LampToggle,InlineConfirm,Sheet,SearchField,EditSheet}.tsx` и их тесты
(`AppLayout.test`, `TmaHeader.test`, `BindingDrawer.test`, `LampToggle.test`),
`screens/{ChapterScreen,TocScreen,DictationScreen,DraftsScreen,ExportScreen,
DraftSheet}.tsx` с тестами, а также тестовые обвязки
`test/{dictation-render,drafts-render,edit-render}.tsx`. Остались тонкими
реэкспортами `DeskScreen`: `BooksScreen`, `ChaptersScreen`, `EditScreen`,
`EditPreviewScreen` (критерий T-033 «не ломают импорт»); `Header` отвязан от
`TmaLayoutContext`. Итог попытки 1: 115 файлов / +12 049 / −25 783, попытки 2:
15 файлов / +496 / −145; всего 116 файлов / +12 420 / −25 803, 0 untracked.

**Документационный долг зафиксирован явно, но не закрыт.**
- `AGENTS.md` в корне и `app/AGENTS.md` до сих пор описывают `AppLayout`,
  `TmaHeader`, `BindingDrawer`, `TmaLayoutContext` и удалённые экраны
  (например, раздел «Структура `web/`» перечисляет `components/EditSheet.tsx`,
  `screens/ChapterScreen.tsx` и т.д.).
- `app/test/docs.test.ts` ввёл `REMOVED_LEGACY_PATHS` (17 путей) с двумя
  проверками: удалённый путь обязан отсутствовать в дереве и **не может**
  упоминаться в `README.md` (только в `AGENTS`/ADR как история). Это
  осознанный компромисс границы задачи (T-034 разрешает `app/web/src/**`,
  `app/test/**`, технические разделы README), а не решение; ревью №2 попытки 1
  (замечание 2) потребовало зафиксировать долг явно, ревью попытки 2 —
  отдельно не возвращалось.
- `specs/011-sofia-desk/plan.md` §2.10 перечисляет допустимые виды записей
  офлайн-очереди без `operationUndo` (добавлен в `offline/outbox.ts` и
  `offline/operations.ts`), см. ADR-109; синхронизация плана — отдельная задача
  планирования (внесена в `D-002` открытым вопросом).

**ADR-109 написал агент-разработчик (фикс №2, 17:11).** По замечанию 4 ревью №2
(`1f6ca00f…`) разработчик `956fc5f3…` создал
`app/memory/decisions/109-offline-operation-undo-cutover-debt-and-action-fixes.md`
и строку ADR-109 в `MEMORY.md` — единственный известный случай записи памяти
вне LEARN-этапа. По правилам память (`app/memory/`, `app/skills/`) ведёт
аналитик на LEARN, а отклонения от плана фиксирует планировщик/ANALYZE в
`specs/`; практическое правило: если ревью требует зафиксировать отклонение —
это замечание к `specs/`-задаче (ANALYZE/PLAN) или к LEARN, а не к
исполнителю; разработчику оставлять только код/тесты/README-техразделы.

**Границы диффа: ANALYZE-правки `specs/` попадают в дифф цикла.** ANALYZE
попытки 2 (`2b9e83de…`) дописал вопросы в
`specs/inbox/D-002-zamecania-revu-cikla-54.md` (+7 строк) — ревью попытки 2
(`1072f4b6…`, замечание 3) нашло это как «изменение вне `app/` в диффе
исполнителя» и попросило подтвердить, что это служебная правка оркестратора.
Промпт ревьюеру стоит явно перечислять служебные `specs/`-правки цикла
(ANALYZE/PLAN и `tasks.md`), иначе они шумят в замечаниях.

**Черновики inbox.** `D-001` (замечания ревью цикла 53) и `D-002` (замечания
ревью цикла 54) остались `draft` с вопросами: у них нет самих замечаний и
источника отчёта, поэтому в задачи не оформлялись. `D-002` дополнен вопросом о
долгах (`AiEditOverlay.clearPreview()` без `reject` старого `editId`,
устаревшие `AGENTS.md`/`app/AGENTS.md` после cutover, синхронизация
`plan.md` §2.10 с `operationUndo`).
