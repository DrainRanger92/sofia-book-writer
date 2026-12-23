# ADR-112: Удаление мёртвых legacy-шторок и guard-тест `legacy-sheets.test.ts`; сохранение общих CSS-правил и перенос тестов

**Дата:** 23.12.2026. **Статус:** принято (спека 012, T-007; факты `236`–`237`).

## Контекст

После T-005 (цикл 56) три живые шторки «Стола» переведены на общий
`desk/DeskSheet` и стили `.desk-overlay*`; legacy-компоненты
`web/src/components/ActionSheet.tsx` и `BottomSheet.tsx`, их экспорты из
`components/index.ts`, CSS-правила `.sheet*`/`.action-sheet*`/`.theme-menu`
и тест `components/ActionSheet.test.tsx` остались мёртвым кодом. Задача
T-007 требует проверить отсутствие рантайм-использований, удалить мёртвый
код/экспорты/только принадлежащие им CSS-правила и тесты, не меняя
поведение «Стола», и зафиксировать результат в тесте. При удалении есть
три риска: сломать общий каскад CSS (селекторы legacy-классов входят в
групповые правила живых классов), потерять живые проверки `useLongPress`
вместе с удаляемым тестом и вернуть легаси позже незамеченным.

## Решение

1. **Удалить мёртвую поверхность.** Файлы
   `web/src/components/ActionSheet.tsx` (187 строк),
   `BottomSheet.tsx` (199) и `ActionSheet.test.tsx` (647) удалены;
   экспорты `ActionSheet`/`BottomSheet` и их типов убраны из
   `components/index.ts`; обновлены устаревшие комментарии в
   `desk/DeskSheet.tsx`, `desk/DeskOverlayStack.tsx`, `desk/useReturnFocus.ts`.
   Сервер, API, маршруты и поведение «Стола» не менялись.
2. **Перенести живые тесты до удаления.** Проверки `useLongPress`
   (long-press 520 мс, контекстное меню, клавиатура, `LONG_PRESS_CLASS`
   в CSS) вынесены из удаляемого `components/ActionSheet.test.tsx` в
   `web/src/lib/use-long-press.test.tsx` (349 строк, 9 `it`) без потери
   утверждений; удалены только проверки удалённого компонента. Итог: 1 942
   passed / 14 skipped (−4 passed к 1 946 — удалённые проверки legacy).
3. **Удалять только собственные CSS-правила.** Из
   `styles/components.css` удалены `.sheet`, `.sheet__*`,
   `.action-sheet*`, `.draft-sheet .sheet__header`, standalone
   `.theme-menu`, `.sheet__panel:focus-visible` и их селекторы в
   `prefers-reduced-motion` (−238/+4). Сохранены общие/живые правила:
   `.long-press-target`, `.desk-overlay*`, `.desk-sheet*`,
   `@keyframes sheet-in`/`backdrop-in` и селектор
   `.theme-menu:not(.notebook-spine)` в общем правиле бумажного контекста
   (иначе меняется каскад `.theme-paper-input`/`lamp-shadow-card`).
   Контрактные тесты `components.test.tsx`, `DeskPrimitives.test.tsx`,
   `tokens.test.ts` переведены на живые `.desk-overlay__*` без ослабления
   проверок (+25/−170, +9/−9, +30/−34).
4. **Guard-тест против возврата.** Добавлен
   `web/src/components/legacy-sheets.test.ts` (205 строк, 4 `it`):
   проверяет отсутствие файлов/экспортов и типов legacy-шторок; сканирует
   все рантайм-файлы `web/src` (кроме `*.test.*`/`test/`) на прямые,
   barrel- и namespace-импорты/реэкспорты legacy-путей при сохранении
   живого `desk/ActionSheet`; проверяет удаление мёртвых CSS-классов и
   сохранность живых `.desk-overlay*`, `.long-press-target`,
   `.theme-menu:not(.notebook-spine)`, `@keyframes sheet-in`/`backdrop-in`;
   самопроверяется на синтетических нарушениях (guard не вакуумный).

## Последствия

- Итог T-007: **13 файлов `app/web/src` / +626 / −1 497** (продукт
   +8/−637, тесты +618/−860), 0 untracked (`git add -N` на оба новых
  теста), финал `lint`/`npm test` (1 942 passed / 14 skipped) / `build`
  зелёные; ревью — статический `APPROVE` 0 замечаний, `tsc` ×2 зелёный,
  0 прогонов тестов (`EACCES` в read-only; факт `236`).
- Легаси-шторки удалены насовсем; новые нижние шторки «Стола» делаются
  только через `desk/DeskSheet` и токены «Рукописи». Возврат
  `components/ActionSheet`/`BottomSheet` или мёртвых `.sheet*`-правил
  ломает `legacy-sheets.test.ts`; при будущем удалении UI-слоя повторить
  схему: grep импортов/barrel/namespace → перенос живых тестов → удаление
  только своих CSS-правил → guard-тест с самопроверкой.
- Цена решения/класс для планирования: **11–13M dev / 55–65 шагов +
  1,5–2,5M ревью / 30–35 шагов = цикл 13–16M**, ярлык `S` занижает
  (факт `237`). Остающиеся долги: `AGENTS.md`/`app/AGENTS.md` описывают
  удалённую оболочку, `plan.md` 011 §2.10 без `operationUndo`,
  `AiEditOverlay.clearPreview()` без `reject` старого `editId`,
  `D-001`/`D-002` — черновики с вопросами.
