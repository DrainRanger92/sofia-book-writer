# ADR-111: Правки «Стола» после приёмки 011 — живая расшифровка 4/20 с, touch-drag без потери прокрутки, `DeskSheet`, «Вернуть в листы» в переносе и fullscreen/safe-area

**Дата:** 23.12.2026. **Статус:** принято (спека 012, T-001…T-006; факты
`232`–`235`).

## Контекст

Владелец принял живой стенд «Стола» (спека 011, 36/36, `612cef5`) и нашёл пять
расхождений с макетом и ожиданиями: текст диктовки не идёт на лету (первый
чанк уходит только через 25 с/по «Готово»), на Android нет drag-and-drop
(нативный вертикальный пан забирает `pointercancel` при `touch-action:
manipulation`), в шторке действий главы есть лишний пункт «Вернуть в листы»,
три живые шторки используют legacy `components/BottomSheet` с кремовым фоном
вечером, а TMA открывается не на весь экран. Серверные контракты и миграции
менять нельзя; приёмка UI — только владелец.

## Решение

1. **Живая расшифровка (T-001).** В `web/src/media/segments.ts` введены
   пороги: первый чанк части — `FIRST_SEGMENT_DURATION_SEC = 4` (диапазон 3–5
   с), последующие — `SEGMENT_DURATION_SEC = 20` (15–25 с), helper
   `segmentDurationSecForChunk(chunkIndex)`; `clampSegmentDuration` и серверный
   диапазон 1…120 с сохранены. `RecordSheet.tsx` ротирует сегмент по
   `runtime.nextChunkIndex`, закрытый чанк сразу ставит в офлайн-очередь и
   отправляет, а успешный ответ обновляет `liveText` (`rec-live`) без ожидания
   паузы/«Готово»; пауза, «Готово», `visibilitychange`/`pagehide` закрывают и
   досылают остаток с фактической длительностью. Отдельного interim-потока и
   новой ручки нет; авто-разбиение части на 3600 с и правило 20 минут
   сохранены.
2. **Touch-drag без потери прокрутки (T-002, T-003).** В
   `web/src/lib/use-long-press.ts` добавлен отдельный touch-путь:
   `TOUCH_DRAG_HOLD_MS = 200` (в пределах 150–250 мс, ниже порога меню 520 мс),
   смещение >8 px до срабатывания удержания считается прокруткой (drag не
   стартует, `preventDefault` не вызывается); после удержания и >8 px
   запускается существующий `DeskDragProvider`. На время касания вешается
   non-passive `touchmove`; `preventDefault` вызывается только при активном
   touch-drag. `touchend`/`touchcancel`/`pointercancel`/потеря указателя/
   Escape/blur/скрытие вкладки/размонтирование очищают состояние и слушатели;
   путь мыши/десктопа, long-press 520 мс, контекстное меню, клавиатура и
   второй указатель сохранены. `touch-action: none` на прокручиваемых
   drag-источниках не добавляется (`manipulation` сохранён); `BookList.tsx` и
   `SheetsRibbon.tsx` используют touch-путь, доступные без drag альтернативы
   остаются. Тесты — `useDeskDragTouch.test.tsx` (728 строк, 12 `it`),
   `TouchDragSheets.test.tsx` (566) и `TouchDragChapters.test.tsx` (616) через
   общий `test/desk-touch-helpers.ts` (245).
3. **`DeskSheet` и стили живых шторок (T-005).** Добавлен презентационный
   `web/src/desk/DeskSheet.tsx` (191 строка) на классах `.desk-overlay` /
   `__panel` / `__header` / `__title` / `__close` / `__content` и токенах
   «Рукописи» (`--surface`, `--ink`, `--line`, `--scrim`, `--radius-sheet`
   24 px, `--font-size-sheet-title` 18 px), сохраняющий `role="dialog"`,
   `aria-modal`, `aria-labelledby`, focus-trap, начальный фокус/возврат,
   закрытие Escape/фоном/кнопкой, блокировку прокрутки фона и прокрутку
   содержимого. `ActionSheet.tsx`, `MoveBookSheet.tsx`, `DeskBooks.tsx`
   переведены с legacy `components/BottomSheet` (`.sheet__panel`,
   `.theme-menu`, `--menu-bg: var(--paper)`) на `DeskSheet`; поле формы
   `DeskBooks` — на `.desk-field__control`/`.desk-field__label`. Legacy-файлы
   `components/BottomSheet.tsx`/`components/ActionSheet.tsx` и их экспорты не
   удаляются до отдельной задачи `T-007` (бэклог 012); `tokens.test.ts`
   проверяет токены и `.desk-overlay__*` в обеих темах.
4. **«Вернуть в листы» перенесена (T-004).** В `ActionSheet.tsx` для главы
   оставлен состав §6.9 (название, «Сохранить», «Отправить в чат», «Выше»,
   «Ниже», «В книгу…», «Удалить»); кнопка/класс
   `desk-action-sheet__to-sheet` и логика возврата удалены. В
   `MoveBookSheet.tsx` внизу всегда отображается ghost-кнопка «Вернуть в
   листы» (пустой/непустой список, загрузка, ошибка; блокируется на время
   переноса), стиль `.desk-move-book__to-sheet`. Контракт прежний:
   `POST /api/chapters/:chapterId/to-sheet` с `{ removeChapter: true }` и
   `Idempotency-Key` (переиспользуется при повторе), офлайн-очередь
   `chapterToSheet`, обновление кэшей/ленты, тост «Глава вернулась в листы» с
   «Отменить» (6,5 с) и `POST /api/operations/:id/undo`, русские ошибки с
   повтором; тексты переноса в книгу не изменились. Экспорты констант
   `ACTION_SHEET_TO_SHEET_*` переведены на `MoveBookSheet`.
5. **Полный экран, safe-area и вертикальные свайпы (T-006).** Адаптер
   `web/src/telegram/adapter.ts` (без Telegram SDK) расширен безопасными
   обёртками `requestFullscreen`, `isVersionAtLeast`, `onEvent` для
   `fullscreenChanged`/`safeAreaChanged`/`contentSafeAreaChanged`,
   `disableVerticalSwipes`/`enableVerticalSwipes` для `window.Telegram.WebApp`
   и моста `__SOFIA_NATIVE__`. `App.tsx` после `ready()` вызывает
   `requestFullscreen()` при наличии метода и версии ≥ 8.0, иначе `expand()`;
   события обновляют React-состояние safe-area и CSS-переменные `--safe-top/
   right/bottom/left` на корне (санитизация 0…400, дедупликация подписок,
   отписка при размонтировании). `disableVerticalSwipes()` не вызывается при
   старте: `DeskDragContext.tsx` включает его только на время активного drag и
   гарантированно вызывает `enableVerticalSwipes()` при завершении/отмене/
   Escape/blur/скрытии/размонтировании/ошибке. Тесты — `adapter.test.ts`
   (+470/−2), `context.test.tsx` (+71/−1), `App.test.tsx` (+83/−2), новый
   `DeskDragSwipes.test.tsx` (219 строк).
6. **Границы и тесты.** Изменения только в `app/web/src/**` (18 продуктовых +
   22 тестовых файла, 6 новых) и тестовые фейки; сервер, API, миграции,
   `components/BottomSheet`/`ActionSheet` и защищённые пути не изменялись.
   Всего 41 файл / +5 406 / −596 (продукт +1 391/−291, тесты +4 009/−299),
   0 untracked (`git add -N` в T-002/T-003/T-005/T-006). Финальное дерево —
   1 946 passed / 14 skipped (161 файл), `lint`/`build` зелёные; ревью —
   статический `APPROVE` 0 замечаний без прогонов (факт `235`), живую
   приёмку (расшифровка 10–20 с, Android drag/скролл, скриншоты день/вечер,
   fullscreen) выполняет владелец.

## Последствия

- Пять находок приёмки 011 закрыты в UI без изменения серверных контрактов:
  живой текст появляется по готовности первого/последующих чанков, touch-drag
  работает на всех источниках при сохранённой прокрутке, глава возвращается в
  листы из шторки переноса, три живые шторки следуют токенам «Рукописи» в
  обеих темах, TMA открывается на весь экран с обновляемыми `--safe-*` и
  вертикальные свайпы отключаются только на время drag.
- `DeskSheet` — общая точка для новых нижних шторок «Стола»; legacy
  `components/BottomSheet`/`ActionSheet` остаются мёртвым кандидатом на
  удаление в `T-007` (бэклог 012, `pending`).
- Регрессии защищены 27 целевыми `vitest` и 8 полными `npm test`; пробелы
  прежних циклов (необработанный touch-путь, `preventDefault` до удержания,
  фон шторок, видимый лишний пункт, отсутствие fullscreen/safe-area) закрыты
  тестами на фейковых touch/pointer-событиях и заглушках адаптера.
- Долги остаются: `AGENTS.md`/`app/AGENTS.md` описывают удалённую оболочку
  (`REMOVED_LEGACY_PATHS` в `docs.test.ts`), `plan.md` 011 §2.10 без
  `operationUndo`, `AiEditOverlay.clearPreview()` без `reject` старого `editId`,
  `D-001`/`D-002` — черновики с вопросами; оценка цикла 70,82M без LEARN и
  промахи ярлыков `S`/`M` — факты `232`–`233`.
