# `not.toHaveClass("over", "ins-before", "ins-after")` в jest-dom — вакуумный ассерт; fallback хранилища нужно тестировать на оба случая

**Вакуумный мультиклассовый `not.toHaveClass`.** В цикле 59 (014 T-001)
разработчик заменил проверки «у элемента нет `over`/`ins-before`/`ins-after`»
на `expect(el).not.toHaveClass("over", "ins-before", "ins-after")` в 9 файлах
(`e2e-chapter-actions`, `e2e-toc`, `e2e-desk-actions`, `DeskScreen.test`,
`TouchDragChapters.test`, `DeskBookList.test`, `ChapterDropReorder.test`,
`useDeskDrag.test`, `chapter-drop-helpers.tsx`). В jest-dom `toHaveClass` с
несколькими аргументами требует наличия **всех** перечисленных классов, а
отрицание проходит, если отсутствует хотя бы один: при оставшемся `over` и
отсутствующем `ins-before` тест зелёный. То есть проверка «no-op подсветка
тела в своей книге» перестала ловить регресс. Нашло только ревью №2
(`640e4c24…`, 6,76M), фикс №2 (`659d96ee…`, 1,77M) разбил на отдельные
`not.toHaveClass("over")`, `not.toHaveClass("ins-before")`,
`not.toHaveClass("ins-after")` (для констант — аналогично).

**Правило.** Для отрицания набора классов — отдельный ассерт на каждый класс
(`for (const cls of [...]) expect(el).not.toHaveClass(cls)` или
`expect(el).toHaveClass("over")`-эквивалент в `not`), либо проверка
`classList.contains`. Проверять такие замены мутацией (добавить один класс —
тест должен упасть) и на ревью искать `not.toHaveClass(` с несколькими
аргументами в диффе.

**Fallback хранилища: «нет значения» ≠ «хранилище недоступно».** В T-004
критерий требует при отсутствии/невалидном `localStorage` возвращать
`daylight`, а fallback на `sessionStorage` — только при недоступном/брошенном
`localStorage`. Первая версия `readStoredLampMode()` при доступном, но пустом
`localStorage` читала `sessionStorage` и могла вернуть `evening` (нашло ревью
№1). Фикс №1 различил `undefined` (недоступно/исключение) и `null` (нет
ключа/невалидное значение), добавил тесты на оба случая, `DEFAULT_LAMP_MODE =
"daylight"` и очистку `localStorage` в `test/hygiene.ts`. В таких задачах
писать тесты на 4 состояния: валидное значение; отсутствие/невалидное значение
при доступном хранилище; исключение при чтении/записи; отсутствие
`localStorage`/`sessionStorage` (память провайдера).
