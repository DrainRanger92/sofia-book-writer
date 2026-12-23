# ADR-117: Drag за ручку `⋮⋮` главы — цель `chapter` по строке, ghost всей строки, без зон «в чат»/«удалить»; тело главы в своей книге — no-op без подсветки

**Дата:** 23.12.2026. **Статус:** принято (цикл 59, спека 014 T-001; факты
`244`, `245`).

## Контекст

Аудит `specs/inbox/evidence/2026-12-23-desk-drag-audit/findings.md` и приёмка
стенда после 013 выявили три бага drag-механики глав: ручка `⋮⋮` в отдельной
колонке (x≈38–82) не находила цель `chapter` (тело правее, x≈86–304), поэтому
перестановка не срабатывала; при drag за ручку `DragLayer` показывал зоны
«в чат»/«удалить», а ghost был плиткой ручки; drag тела главы над своей книгой
подсвечивал no-op цель `over`. Раньше (цикл 58, ADR-108) действовало правило
зоны `DragLayer` перехватывают бросок до `elementFromPoint`.

## Решение

1. **Геометрия ручки.** В `app/web/src/desk/drag/dragGeometry.ts` строка главы
   помечается `DESK_CHAPTER_ROW_ATTR = "data-chapter-row"` (`BookList.tsx`);
   `chapterRowBodyForHandle(handle)` находит тело `[data-drop="chapter"]
   [data-id]` той же строки. При `resolveDropTarget({ handle: true })` колонка
   ручки/строка (`[data-drag-handle="chapter"]`, `[data-chapter-row]`) даёт
   цель `chapter` её тела (проверки своей книги, «не на себя» и выбор
   `ins-before`/`ins-after` по вертикали сохранены); также поддержан
   `document.elementFromPoint` над ручкой/строкой. Успешный reorder идёт
   прежним `planChapterReorder`/`POST /api/chapters/:chapterId/move`.
2. **Ghost и зоны.** `DeskDragContext` сохраняет `ghostSource` (для ручки —
   тело строки главы, иначе — источник) и строит ghost из всей строки;
   `DragLayer` при `drag.handle === true` не рендерит зоны `send`/`trash`
   (`showZones = drag.handle !== true`) и не показывает подсветку зон. Для
   тела главы, листа и книги зоны и их вид не меняются.
3. **Отмены ручки.** Бросок ручки в корзину, «В чат», на книгу/новую книгу/
   облачко, ленту «Листы» или на главу другой книги отменяется без `onDrop`,
   подтверждений и ошибок; зона `DragLayer` (`trash`/`send`) при любом
   `kind`/`handle` перехватывает бросок (правило цикла 58, факт `241`).
4. **No-op тела в своей книге.** В `targetFromElement` для `zone === "chapter"`
   и `kind === "chapter"` цель `chapter` своей книги/своей строки возвращает
   `null`: перенос тела в другую книгу, на листы, в «Чат» и корзину с
   подтверждением сохранён; no-op не получает `over`/`ins-*`.
5. **Тесты.** `useDeskDrag.test.tsx` (раздельные rect ручки и тела, движение
   по колонке ручки, ghost-строка без иконки ручки, отсутствие зон, мок
   `elementFromPoint`), `TouchDragChapters`, `ChapterDropReorder`,
   `ChapterDropSheetTrash`, `DeskBookList`, `DeskScreen`, e2e/хелперы; после
   ревью №2 — раздельные строгие `not.toHaveClass("over")`/`ins-before`/
   `ins-after` (факт `247`).

## Последствия

- Ручка `⋮⋮` остаётся только у глав и меняет порядок только в своей книге;
  у книг/листов ручек нет, действия тела/листа/книги не изменились.
- Цена T-001 — 8,05M dev / 46 шагов (класс «точечный багфикс drag за ручку»
  7–9M); ревью батча — 6,8–7,4M/раунд, при двух `ISSUES` резерв 15–17M.
- Долги спеки 014: T-005 (один поток микрофона) и T-006 (`sdlc`-синхронизация
  `specs/011`/`design-system`/`app/AGENTS.md` с ADR-114/109/cutover).
