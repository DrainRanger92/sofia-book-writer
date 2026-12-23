---
name: desk-shell
description: Каркас «Стола» и его оверлеи — DeskScreen в переходном /desk, DeskOverlayStack (история/BackButton/фокус), кэши книг/листов и интеграция шторок до cutover T-033; паттерн повторился в T-017, T-036, T-018, T-019, T-020, T-021 и нужен T-022…T-034.
---

# Каркас «Стола»: оверлеи, кэши и шторки до cutover

## Когда применять

- Задачи спеки 011, добавляющие экран/зону/оверлей/шторку «Стола»:
  `DeskScreen`, `DeskOverlayStack`, `BookCloud`/`BookList`/`DeskBooks`,
  `SheetsRibbon`, `RecordSheet`, будущие `SearchOverlay`, `SheetOverlay`,
  `ChapterOverlay`, `ActionSheet`, `ExportSheet` (T-022…T-034).
- Нужно открыть/закрыть шторку поверх «Стола», синхронизировать её с
  историей/Telegram BackButton, обновить кэши `bookCache`/`sheetCache` или
  встроить свою шторку в общий стек.
- До cutover T-033 `/` и старые экраны (`TocScreen`, `DraftsScreen`,
  `ChapterScreen`, `ExportScreen`, `EditSheet`) не трогаются; `/desk` —
  переходный маршрут.

## Состав слоя (T-017, T-036, T-018, T-019, T-020, T-021)

1. **`web/src/desk/DeskScreen.tsx`** — постоянные зоны: облачко книги,
   подпись «книги и главы ▾», лупа и лампа 46×46 (лампа левее), лента
   «Листы» с кнопкой/шевроном, микрофон 86×86, `#midhint`, слоты
   `#offlineBar`/`#toast`/`#confirm`; flex-раскладка с нижней зоной у
   safe-area; при открытых книгах/`dragging` лупа/лампа скрываются
   (`data-dragging`/`.desk-screen--dragging`). Лампа — `useLampMode` (без
   сервера); системной строки статуса макета нет; `innerHTML` нет.
2. **`DeskOverlayStack.tsx`** — контекст/хуки `useDeskOverlays`/
   `useDeskOverlayStack`; `DeskOverlays`: `stack`, `top`, `open`, `replace`,
   `closeTop`, `closeAll`, `isOpen`; запись слоя: `id`, `title`,
   `closeKind: "close" | "back" | "both"`, `depth`, внутренние
   `trigger`/`fallback`. Глубина — `history.state[DESK_OVERLAY_HISTORY_KEY]`
   (`sofiaDeskOverlayDepth`), без затирания полей роутера: `open` —
   `pushState`, `replace` — `replaceState` без новой записи, `closeTop`/
   `closeAll` — `back`/`go` только в пределах глубины; `popstate`
   синхронизирует стек; Telegram BackButton перехватывается только при
   непустом стеке. Диалог: `role="dialog"`, `aria-modal`, `aria-labelledby`,
   `aria-hidden` фона, фокус-ловушка с фильтром `[hidden]`/`aria-hidden`,
   возврат фокуса на триггер → `fallbackFocus` → первый доступный элемент
   `main`/заголовок; Escape/фон/«✕»/«‹» закрывают только верхний слой.
3. **Книги/главы:** `BookCloud.tsx` (87) и `BookList.tsx` (338) —
   презентационные; `DeskBooks.tsx` (948) — контейнер с существующими
   `BooksApi`/`ChaptersApi`, валидацией 1…200, `Idempotency-Key`, русскими
   ошибками, подтверждением удаления и `ActionSheet`; `useLongPress` 520 ms /
   8 px, контекстное меню/правая кнопка/Shift+F10/клавиатура открывают ту же
   шторку, короткий тап сохраняет основное действие. `bookCache.ts` (285) —
   единая точка обновления ключей `session`/`books`/`structure`/`chapter`
   (`applyStructure`, `applyBookSelection`, `applyCreatedBook`,
   `applyRenamedBook`, `refreshAfterBookDelete`, `refreshAfterChapterDelete`,
   `removeChapterCache`); пока дублирует логику старых экранов до T-033.
4. **Листы:** `SheetsRibbon.tsx` (429) читает `GET /api/dictation/texts`
   через ключ `["dictation-texts", ""]`, группирует даты локально
   («Сегодня»/«Вчера»/дата), показывает статусы/время, опрашивает с
   `refetchInterval` 1 с только при `queued`/`running`, повторяет
   `POST /api/dictation/texts/:id/format` новым `Idempotency-Key` с блокировкой
   кнопки и `sheetCache` (`putFinishedSheets`, `applySheetUpdate`,
   `invalidateSheets`, `finishedSheetListItem`), открывает оверлей листа
   через `useDeskOverlays`. Серверная фильтрация/валидация не дублируется.
5. **Запись:** `RecordSheet.tsx` (1 738) — вкладки «Голос»/«Текст»;
   `media/segments.ts` (333) — один `getUserMedia`/поток, перезапуск
   `MediaRecorder` на сегменты ~25 с (1…120 с), `SegmentRecorder`;
   `api/recordings.ts` (191) — записи/чанки/retry/part-finish/finish/notes с
   `Idempotency-Key` и заголовками `X-Recording-Part`/`X-Chunk-Index`/
   `X-Chunk-Duration-Sec`; `record-uploads.ts` (343) — чанк сначала в
   `OutboxQueue` (`audioChunk`), `flushRecordingChunks` с порядком
   `part→chunk`, повтором того же ключа и `serverChunk` для retry ASR;
   `record-session.ts` (116) — `sessionStorage` `sofia.desk.recording` только
   `{ownerScope, recordingId}` (без текста/`initData`); правила 20 минут/3600 с,
   тосты «Готово», ошибка микрофона с «Повторить», восстановление через
   `GET /api/dictation/recordings/:id`.

## Оверлеи T-022…T-026 (цикл 53)

- **Лист:** `SheetOverlay.tsx` (423) — шапка/название/удаление, подзаголовок
  `дата · время`, сегмент «Отформатировал»/«Как сказал», failed-плашка с
  «Повторить», действия «Прикрепить…»/«Править текст»/«Отправить в чат»;
  `ManualSheetEdit.tsx` (533) — `PATCH /api/dictation/texts/:textId/text` с
  `variant`/`expectedText`/`expectedUpdatedAt`, пустой текст запрещён,
  подтверждение несохранённого выхода, `409 sheet_changed` с повтором/
  копированием без потери ввода; `sheetFormat.ts` (84) — чистые правила
  варианта/подзаголовка.
- **Прикрепление:** `AttachPicker.tsx` (350) + `attachFlow.ts` (133) +
  `attachCache.ts` (183) + `api/attachments.ts` (81): `POST /api/attachments`
  с `Idempotency-Key`, тост 6,5 с с «Отменить» → `POST
  /api/operations/:operationId/undo`, обновление `books`/`structure`/`session`/
  листов/поиска; ошибки `409 undo_conflict`/сеть не теряют текст и не дублируют
  абзацы при повторе.
- **Глава/правка:** `ChapterOverlay.tsx` (340) — абзацы `<p>` с тапом/Enter/
  Space, пустое состояние, «Править текст»/«ИИ-правка», префиксы id
  `chapter:`/`ai-edit:`/`export:`; `ManualChapterEdit.tsx` (611) — `PATCH
  /api/chapters/:chapterId/text` (`scope: chapter|paragraph`), пустой абзац
  удаляется, `409 chapter_changed` с повтором/копированием; `chapterCache.ts`
  (158) — `applyChapterUpdate`/`applyChapterEditSuccess`/
  `applyAiEditedChapter` для `chapter`/`structure`/`session`/`search`.
- **ИИ-правка/экспорт:** `AiEditOverlay.tsx` (1 109) — сегмент «Голосом»/
  «Текстом», карточки «До»/«После», `apply`/`reject`, тост «Глава поправлена ·
  Отменить» 6,5 с → `POST /api/edits/undo`; `ExportSheet.tsx` (888) — книга/
  глава/лист, Markdown/DOCX, «Будет отправлен: <имя файла>` по
  `lib/export-filename.ts`, `POST /api/export` с `Idempotency-Key`,
  `empty-book`/ошибки/повтор.
- **Общие долги (замечания `APPROVE`, факт `224`):** вынести общий
  helper/hook сохранения/конфликта/повтора/копирования из
  `ManualSheetEdit`/`ManualChapterEdit` (~300 строк дубля); удалить
  неиспользуемые `onToast`/`applyChapterUpdate`/импорты в 4 тестах
  (`tsc --noUnusedLocals`); в `AiEditOverlay` при смене инструкции/новом вводе
  вызывать `reject` старого `editId`, а не только локальный `clearPreview()`.
- **`git add -N` снова не сделан:** 7 untracked / 5 259 строк (~36% вставок)
  скрыты, серия циклов 21/27–32/36/39/49–53 — `git add -N app/web/src` в шаге
  `write`/`cat >`; ревью 35 файлов / +14,7k строк без прогонов — 20–22M /
  90–100 шагов (цикл 53: 21,58M / 91 шаг).

## Шаги

1. **Сначала прочитай** `specs/011-sofia-desk/plan.md` §2.3/§2.5 и
   `design-system.md` §2/§6, затем — только нужные файлы `web/src/desk/*` и
   `web/src/api/query.ts`; не переписывай старые экраны и `routes.tsx` шире
   `/desk` до T-033.
2. **Новый оверлей** добавляй в `DeskOverlayStack` (`open(id, { title,
   closeKind, returnFocus, fallbackFocus })`), а не создавай свой
   dialog/историю; шторку рисуй через `Sheet`/`Overlay` или существующий
   `BottomSheet` (ADR-103), презентационные части — в `components/*`, контейнер
   с API — в `desk/*`. Закрытие — `closeTop`/`closeAll`, замена — `replace`.
3. **Кэши** меняй только через `bookCache`/`sheetCache`/`queryKeys`: после
   мутации обновляй `session`/`books`/`structure`/`chapter` или
   `["dictation-texts"]` и инвалидируй по префиксу; не дублируй серверные
   правила; проверяй, что старый экран видит те же данные.
4. **Запись/офлайн:** сегмент — `SegmentRecorder`, затем `enqueueAudioChunk`
   и `flushRecordingChunks`; ключ идемпотентности создаётся один раз на
   сегмент/логическую попытку; ошибка сети/ASR не теряет Blob; `serverChunk`
   ведёт на `retry`, а не на повторную загрузку; `record-session` не хранит
   текст; `visibilitychange`/`pagehide` пытаются дослать сегмент.
5. **Доступность/движение:** `role="dialog"`, `aria-modal`, `aria-labelledby`,
   `aria-hidden` фона, focus-trap/возврат фокуса, тач-цели ≥44 px, 320–430 px
   без горизонтальной прокрутки, safe-area, `prefers-reduced-motion`
   (статичная волна), только токены «Рукописи», без внешних URL/шрифтов/
   `innerHTML`/`dangerouslySetInnerHTML`; `initData`/`ownerId`/текст не в
   DOM/консоли/логах.
6. **Тесты:** фейковые API/QueryClient, фейковые таймеры, фейковые
   `MediaRecorder`/микрофон/офлайн-хранилище (`web/src/test/record-fakes.tsx`),
   проверяй поведение (открытие/закрытие/замену/`closeAll`, историю/попап/
   BackButton, фокус/aria, статусы/повтор/опрос, сегменты/очередь/восстановление,
   ошибки/409/503/сеть, отсутствие утечек и `innerHTML`). Тесты >800 строк —
   дроби; `DeskBookList.test.tsx` 1 796 и `RecordSheet.tsx` 1 738 — уже за
   порогом, новые правки в них оценивай как крупный класс.
7. **`git add -N` после КАЖДОЙ задачи/нового файла** в том же шаге, что
   `write`/`cat >`: T-018 добавила свои 5 файлов, T-019/T-020/T-021 забыли —
   13 untracked / 6 876 строк (~61% вставок) скрылись из diffstat (факт `221`).
   Перед отчётом сверь `git status --porcelain=v1 --untracked-files=all` с
   `git diff --stat` и перечисли файлы/строки/гейты.

## Красные флаги (из цикла 52)

- **Два больших файла в одной шторке:** `RecordSheet.tsx` 1 738 + тесты
  901/786 — T-020 43,33M, T-021 37,70M; не добавляй третью порцию правил в
  тот же файл без дроби или явного «Ожидаемого объёма».
- **Шторка, обновляющая кэш только инвалидацией:** после `finish`/`format`
  клади ответ в кэш (`sheetCache`) до `invalidateQueries`, иначе карточка
  мигает; при этом не логируй тексты.
- **`history.state` без маркера:** не заменяй состояние роутера целиком —
  копируй `history.state` и правь только `sofiaDeskOverlayDepth`; `closeAll`
  должен возвращать фокус на триггер нижнего слоя.
- **Повторная задача на WIP-коммите:** если после сбоя код уже в дереве,
  сначала ANALYZE-разбор границ (T-017 → T-017 + T-036), иначе dev не меняет
  файлы и цикл падает впустую (потеряно 15,75M — факт `219`).
- **`innerHTML`/демо-ссылки/старые лимиты:** в «Столе» не должно быть
  «демо: 7-я минута», «До 10 минут», автостопа 600 с в новом UI; старые
  константы `recorder.ts` — только deprecated до T-033 (факт `221`).

## Бюджет

- **Каркас** (`DeskScreen`): 6–7M dev / 40–45 шагов; **стек оверлеев**
  (`DeskOverlayStack`): 2,5–3,5M / 20–25 шагов (T-017 6,26M, T-036 2,58M).
- **Список книг/глав 1:1 с CRUD:** 19–21M dev / 75–85 шагов (T-018 19,30M);
  **лента «Листы»:** 12–14M / 65–75 шагов (T-019 13,02M).
- **Шторка записи с сегментами/офлайн-очередью:** 40–45M dev / 120–130 шагов
  (T-020 43,33M); **доработка правил поверх >1 500-строчной шторки:** 35–40M
  (T-021 37,70M) — дробить на медиа/API/очередь и UI/правила.
- **Ревью большого UI-батча** (25 файлов / 11k строк, untracked, 0 прогонов
  из-за `EACCES`): 16–18M / 85–90 шагов (цикл 52 — 16,97M / 86); при `ISSUES`
  + 8–12M фикс и 10–12M повторное ревью; один фикс-раунд — только по
  блокерам. **Цикл 53:** 35 файлов (19 новых, 7 untracked) / +14 706, 5
  оверлеев одним раундом — **21,58M / 91 шаг / 163 инструмента**, 0 успешных
  прогонов (`lint` зелёный), `APPROVE` + 4; бюджет 20–22M / 90–100 шагов.
- **Оверлеи цикла 53 (dev, без ANALYZE/PLAN/фикса):** лист + ручная правка
  (`SheetOverlay`/`ManualSheetEdit`/`sheetFormat`) — 25–31M / 95–105 шагов
  (T-022 29,73M); прикрепление с undo (`AttachPicker`/`attachFlow`/
  `attachCache`) — 16–19M / 65–75 шагов (T-023 17,10M); глава + ручная правка
  (`ChapterOverlay`/`ManualChapterEdit`/`chapterCache`) — 20–23M / 75–85 шагов
  (T-024 22,76M); ИИ-правка (`AiEditOverlay`) — 15–18M / 60–70 шагов
  (T-025 16,03M, ярлык `S`); шторка экспорта (`ExportSheet`) — 27–32M /
  95–105 шагов (T-026 30,64M); «Ожидаемого объёма» нет 81 задачу подряд
  (факты `222`–`224`).

## Механика T-027…T-031 (цикл 54)

- **Шторка действий:** `ActionSheet.tsx` (852) — название/«Сохранить»,
  «Отправить в чат», для главы «Выше»/«Ниже»/«В книгу…»/«Вернуть в листы»
  (доступная без drag альтернатива), danger-ghost «Удалить» с одним
  подтверждением; `MoveBookSheet.tsx` (267) — список других книг,
  `move-to-book` с `Idempotency-Key`; `actionCache.ts` (365) — обновление
  `books`/`structure`/`session`/`chapter`/ленты/поиска после переноса,
  возврата листом (`to-sheet` → тост «Отменить» 6,5 с → `undo`) и отката.
- **Поиск:** `SearchOverlay.tsx` (369) + `api/search.ts` (37, `GET /api/search?q=`,
  `["search", q]`): чипы ≥36 px, debounce 250 мс + отмена
  `AbortSignal`, группы «Листы/Главы/Книги» в порядке сервера без клиентской
  фильтрации, тег «по смыслу» только при `semantic: true`, пусто/ошибка/повтор
  с сохранением запроса, глубокая ссылка `/search?q=`, открытие книги на
  «Столе».
- **Drag-and-drop:** `drag/*` — чистый `dragGeometry.ts` (8 px/520 ms, ghost
  −46 px, 7 зон, `ins-before/after`, автопрокрутка), `DeskDragContext`/
  `DragLayer` (портальный ghost без `drag-src`/inline-`opacity`, корзина
  `right:104px`, «в чат»), `useDeskDrag`; `use-long-press.ts` расширен и
  фильтрует события по `pointerId`; `sheetDropActions.tsx` (349) и
  `chapterDropActions.tsx` (638) с общим `onDrop` в `DeskScreen`, синхронными
  guard-ами, `Idempotency-Key`, `undo`/подтверждением, обновлением кэшей
  (включая инвалидацию при сбое отката `move`); общие `DropDeleteConfirm.tsx`
  (79), `focusFallback.ts` (45), `useReturnFocus.ts` (66),
  `useDeskToast.tsx` (49). Правила механики — скил `desk-drag-drop`.
- **Границы:** сервер не менялся; старые экраны и `/` работают до T-033.
  Впереди T-032 (офлайн-UI/очередь), T-033 (cutover `/` → «Стол» + удаление
  старой оболочки), T-034 (финальная сверка). Долги: `AiEditOverlay.clearPreview()`
  без `reject` старого `editId` (цикл 53), `git add -N` в
  одном шаге с новым файлом.
- **Бюджет (цикл 54):** шторка действий/перенос/возврат 40–46M dev / 115–130
  шагов (T-027 43,55M); поиск 28–32M / 105–115 (T-028 30,04M); drag-механика
  14–16M / 70–80 (T-029 14,29M); drop-действия листа 24–28M / 90–100 (T-030
  25,56M); drop-действия главы 16–18M / 70–80 (T-031 16,78M, ярлык `S`);
  ревью батча 50 файлов / 29 новых / 14k строк — 13–15M / 80–90 шагов за
  раунд + фикс 6–8M, при втором `ISSUES` ещё 10–12M + 3–4M (факты `225`–`227`,
  ADR-108).

## `DeskSheet` и живые шторки (цикл 56, 012 T-004/T-005; факты `232`–`233`, ADR-111)

- Для нижних шторок «Стола» есть общий презентационный
  `web/src/desk/DeskSheet.tsx` (191 строка): `.desk-overlay` / `__panel` /
  `__header` / `__title` / `__close` / `__content` на токенах «Рукописи»
  (`--surface` `#FBF6EA`/`#221B15`, `--ink`, `--line`, `--scrim`,
  `--radius-sheet` 24 px, `--font-size-sheet-title` 18 px), `role="dialog"`,
  `aria-modal`, `aria-labelledby`, focus-trap, `initialFocusRef`, возврат
  фокуса, Escape/фон/кнопка, скролл-лок и safe-area. Три живые шторки —
  `desk/ActionSheet.tsx`, `desk/MoveBookSheet.tsx`, `desk/DeskBooks.tsx` —
  переведены с legacy `components/BottomSheet` (`.sheet__panel`,
  `.theme-menu`, `--menu-bg: var(--paper)`) на `DeskSheet`; поле формы
  `DeskBooks` — `.desk-field__control`/`.desk-field__label`. Legacy-файлы
  `components/BottomSheet.tsx`/`components/ActionSheet.tsx` удалены в T-007
  (факт `236`, ADR-112): вместе с `ActionSheet.test.tsx`, экспортами
  `components/index.ts` и только собственными CSS-правилами `.sheet*`/
  `.action-sheet*`/standalone `.theme-menu` (−238/+4); сохранены общие
  `.theme-menu:not(.notebook-spine)`, `.long-press-target`, `@keyframes
  sheet-in`/`backdrop-in`, `.desk-overlay*`; `useLongPress`-тесты перенесены
  в `lib/use-long-press.test.tsx` (349), guard-тест
  `components/legacy-sheets.test.ts` (205) сканирует рантайм/barrel/namespace
  и проверяет CSS — не возвращать legacy-компоненты и стили.
- Состав шторки действий главы — §6.9: название, «Сохранить», «Отправить в
  чат», ряд «Выше»/«Ниже»/«В книгу…», внизу «Удалить»; «Вернуть в листы» из
  неё убрана и живёт ghost-кнопкой `.desk-move-book__to-sheet` внизу
  `MoveBookSheet` (всегда, включая пустой список/загрузку/ошибку; блокируется
  на время переноса/отправки). Контракт прежний:
  `POST /api/chapters/:chapterId/to-sheet` с `{ removeChapter: true }` и
  `Idempotency-Key`, офлайн-очередь `chapterToSheet`, обновление кэшей, тост
  «Глава вернулась в листы» + «Отменить» 6,5 с → `/api/operations/:id/undo`,
  русские ошибки и повтор тем же ключом; экспорты `ACTION_SHEET_TO_SHEET_*`
  из `MoveBookSheet`. Перенос/переименование действия обновляет 8–11
  тестовых файлов/e2e (`ActionSheet`, `MoveBookSheet`, `DeskBookList`,
  `DeskOfflineActions`, `ChapterDropSheetTrash`, `e2e-*`, `ui-gates`,
  `tokens.test`) — включать их в «Ожидаемый объём».
- Цена: `DeskSheet` + перевод 3 шторок + tokens-тест — **10–12M dev / 50–60
  шагов** (T-005 10,90M: 30 `edit` + 1 `write` в 9 файлах, `tokens.test`
  +132/−1); перенос действия — **9–11M / 55–65 шагов** (T-004 10,47M: 0
  `edit`/`write` + 12 python, `MoveBookSheet.test` +492/−8; ярлык `S` мимо);
  в `tokens.test.ts` проверять `--surface`/`--ink`/`--line`/`--scrim`/
  `--radius-sheet`/`--font-size-sheet-title` и `.desk-overlay__*` в обеих
  темах. После T-006 адаптер TMA отдаёт `--safe-*` по событиям — шторки не
  перекрывают системные области.

## Связано

Факты `208`–`227`, `232`–`237`, ADR-101…ADR-108, ADR-111, ADR-112; скилы
`desk-drag-drop`, `offline-outbox`, `mockup-parity`, `tma-screen`,
`presentational-boundary`, `css-contract-gates`, `review-scope`,
`readonly-review`, `spec-planning`, `edit-batching`, `intake`.

## Цикл 58 (013): без шторок действий, карандаш и общий `InlineRename`

- **Удалены шторки действий и переноса главы:** `desk/ActionSheet.tsx` (766),
  `desk/MoveBookSheet.tsx` (467) и их тесты (1 454 + 1 177) удалены из живого
  UI вместе с экспортами `desk/index.ts`, состояниями `DeskScreen`
  (`actionTarget`, `onOpenBookActions`/`onOpenChapterActions`/`onOpenActions`),
  рендером и меню-триггерами. Тексты «Название и действия», «Перенести главу в
  книгу», «Вернуть в листы», кнопка «Сохранить» больше не показываются; все
  действия — drag-путями (см. `desk-drag-drop`), короткий тап/клик/Enter/Space
  — основное действие.
- **Общий `desk/InlineRename.tsx` (344):** autoFocus/выделение, сохранение по
  `blur`/`Enter`/`compositionend`, отмена `Escape`, защита повторной отправки
  во время запроса, `role="alert"` с русским текстом ошибки и сохранением
  ввода для повтора, возврат фокуса после успеха. Карандаш — отдельная
  `type="button"` ≥44×44 вне кнопки-триггера/строки-драг-источника
  (`aria-label` «Переименовать …»): `BookCloud` (книга), `BookList` (глава
  раскрытой книги), `SheetsRibbon` (карточка листа); в шапку открытого
  оверлея карандаш не добавляется.
- **Сохранение:** `PATCH /api/books/:bookId`, `PATCH /api/chapters/:chapterId`,
  `PATCH /api/dictation/texts/:textId` (`{ title: string | null }`), `trim`,
  пустое/пробельное у листа → `null`, у книги/главы пустое не сохраняется,
  неизменённое не отправляется; обновление кэшей `books`/`structure`/
  `chapter`/`session`/`dictation-texts`; ошибка/`409`/`503` не теряет ввод.
- **Фолбэк названия листа (ADR-114):** `DESK_SHEET_FALLBACK_TITLE = "Без
  названия"` для пустого `title` в ленте, `SheetOverlay` и слотах `DeskScreen`;
  заголовок шторки новой записи `RECORD_SHEET_TITLE`/`DESK_RECORD_TITLE =
  "Новая запись"` не менялся. В тестах обновлено 12+ файлов, включая e2e
  (T-005 + фикс №2).
- **Полный экран TMA (T-006):** `telegram/adapter.ts` отдаёт
  `top/right/left = safeArea + contentSafeAreaInset`, `bottom = safeArea.bottom`
  (санитизация, clamp 400, fallback 0, одинаково для WebApp и моста
  `__SOFIA_NATIVE__`), читает `viewportStableHeight`; `telegram/context.tsx`
  применяет `--safe-*` и `--viewport-stable-height` на старте и по событиям
  `safeAreaChanged`/`contentSafeAreaChanged`/`fullscreenChanged`/
  `viewportChanged`/`resize` с отписками; CSS использует
  `min-height: var(--viewport-stable-height, 100dvh)`.
- **Цена 013:** T-004 11,20M/56 (книга+глава), T-005 5,76M/40 (лист на том же
  `InlineRename`), T-006 10,11M/56; общий `InlineRename` окупается вторым
  экраном (факт `239`). E2E-сценарии переименования через настоящий `PATCH`
  обязательны для каждой сущности (факт `243`).
