# ADR-110: Cutover «Стола» на `/` — единый layout-маршрут, guard UUID, офлайн-провайдер над телом экрана и удаление старой оболочки

**Дата:** 22.12.2026. **Статус:** принято (спека 011, T-032…T-034; факты `228`–`231`).

## Контекст

До cutover «Стол» жил на `/desk`, а `/` открывал старую «Главу»; рядом
работали `AppLayout`, `TmaHeader`, `BindingDrawer`, `TmaLayoutContext` и
отдельные экраны (`ChapterScreen`, `TocScreen`, `DictationScreen`,
`DraftsScreen`, `ExportScreen`, `DraftSheet`, `EditSheet`) со своими
маршрутами `/books*`, `/toc`, `/drafts`, `/dictation`, `/export`, `/search`.
T-033 требовалось: сделать `/` «Столом», сохранить совместимость старых
глубоких ссылок точной схемой редиректов (`plan.md` §2.4), синхронизировать
BackButton/историю со стеком оверлеев и удалить оболочку/экраны после переноса
сценариев. Одновременно T-032 подключал офлайн-очередь (`OutboxStorage`/
`OutboxSync`) ко всем действиям экрана, T-034 — финальная сверка и e2e.

Проблемы, которые определили решения:

- Переход между состояниями «Стола» через разные маршруты-компоненты
  размонтировал `DeskScreen` и терял стек оверлеев, фокус, открытые зоны и
  тосты.
- React Router матчит статические сегменты регистронезависимо и с хвостовым
  `/`, а guard невалидного UUID проверял `pathname` точным регистрозависимым
  regex — часть путей проходила к запросам (нашло ревью попытки 2).
- `useAttachFlow`/drop-действия вызывались в `DeskScreenImpl` снаружи
  `DeskOfflineProvider`, поэтому drag-прикрепление уходило мимо очереди
  (нашло ревью №1 попытки 1).
- Возврат в свёрнутое TMA/вкладку не досылал отложенную очередь до истечения
  экспоненциального таймера.
- Документация (`AGENTS.md`, `app/AGENTS.md`) описывала удаляемые модули, а
  граница задачи не разрешала её править.

## Решение

1. **Все канонические состояния «Стола» — дети одного layout-маршрута без
   пути** (`routes.tsx`: `DeskLayout` + `DeskScreen`, дочерние `path` для `/`,
   `/toc`, `/drafts`, `/dictation`, `/export`, `/search`, `/chapters/:chapterId`,
   `/chapters/:chapterId/text`, `/chapters/:chapterId/edit`, `/edits/:editId`,
   `/sheets/:textId`, `/sheets/:textId/edit`). Переход между состояниями не
   размонтирует `DeskScreen` — стек оверлеев (`DeskOverlayStack`), фокус, зоны
   и тосты сохраняются; URL синхронизируется со стеком (`syncRouteStack`) без
   петель и лишних записей истории.
2. **Guard невалидного UUID — в layout до рендера «Стола» и запросов.**
   Общий `matchDeskUuidPath` (`desk/routeState.ts`) нормализует хвостовые `/` и
   матчит статические сегменты регистронезависимо (как React Router), сохраняя
   регистр id; `hasInvalidDeskUuidPath` отсекает невалидные id, неизвестный
   путь ведёт на `/`. Тот же разбор использует `parseDeskRoute`, поэтому guard и
   состояние не расходятся.
3. **Редиректы совместимости из `plan.md` §2.4:** `/books`, `/books/:bookId`,
   `/books/:bookId/chapters`, `/chapters` → `/toc`; `/chapters/:chapterId/dictate`
   → `/dictation`; `/edits`, `/desk` и `*` → `/`; `BackButton`/Escape/фон/«✕»/
   «‹» закрывают только верхний слой и при пустом стеке не перехватываются.
4. **`DeskOfflineProvider` оборачивает тело `DeskScreen`, а не экран целиком:**
   `useAttachFlow`, drop-действия, `ManualChapterEdit`/`ManualSheetEdit`,
   `RecordSheet`, `ActionSheet`/`MoveBookSheet` внутри получают реальный
   контроллер очереди (`OutboxQueue` + `OutboxSync`); очередь досылается по
   `online`, таймеру и `visibilitychange` (возврат вкладки/TMA, `sync({force:
   true})`), конфликтные записи ждут явного «Повторить» (`OutboxConflictBar`:
   «Повторить» с тем же `Idempotency-Key` по актуальной версии, «Скопировать
   текст», удаление только через подтверждение). Новый вид записи
   `operationUndo` — ADR-109.
5. **Старая оболочка удалена после переноса сценариев:** 30 файлов
   (`AppLayout`, `TmaHeader`, `TmaLayoutContext`, `BindingDrawer`, `LampToggle`,
   `InlineConfirm`, `Sheet`, `SearchField`, `EditSheet.tsx`,
   `screens/{Chapter,Toc,Dictation,Drafts,Export}Screen`, `DraftSheet` и их
   тесты/обвязки `test/{dictation-render,drafts-render,edit-render}.tsx`);
   `BooksScreen`/`ChaptersScreen`/`EditScreen`/`EditPreviewScreen` оставлены
   тонкими реэкспортами `DeskScreen`; `Header` отвязан от `TmaLayoutContext`.
6. **Документационный долг — явный, не скрытый:** `app/test/docs.test.ts`
   держит `REMOVED_LEGACY_PATHS` (17 путей) с проверками «удалённого пути нет в
   дереве» и «он не упоминается в `README.md`»; `AGENTS.md`/`app/AGENTS.md`
   обновляются отдельной задачей (долг зафиксирован в факте `231` и `D-002`).
7. **Отклонение `operationUndo` от `plan.md` §2.10** зафиксировано в ADR-109;
   синхронизация плана — задача планирования.

## Последствия

- Один экран и один стек оверлеев на все состояния; переходы, глубокие ссылки и
  BackButton не теряют состояние «Стола»; редиректы и guard покрыты
  `routes.test.tsx`/`routeState`-тестами (включая `/`-хвост и регистр).
- Офлайн-очередь покрывает все мутации «Стола» (чанки, заметки, ручные правки
  главы/абзаца/листа, прикрепление/отмена, перенос/перестановка/возврат
  листом) — с `ownerScope`, `Idempotency-Key` и деградацией в память.
- В дереве нет мёртвой оболочки; `ui-gates.test.tsx`/`tokens.test.ts`
  проверяют 15 зон/оверлеев и их классы, `SOFIA_TEST_BUILD=1 npm test` — 1 892
  passed / 14 skipped.
- Долги: `AGENTS.md`/`app/AGENTS.md` описывают удалённые модули;
  `REMOVED_LEGACY_PATHS` — исключение в docs-гейте; `plan.md` §2.10 без
  `operationUndo`; переписанные e2e требуют серийных прогонов — гонка
  `e2e-main` всплыла на VERIFY и стоила повтора цикла (факт `230`).
