# ADR-116: Режим лампы хранится в `localStorage` (`sofia.lamp.mode`), по умолчанию и при невалидном значении — `daylight`; `sessionStorage` — только fallback при недоступном `localStorage`

**Дата:** 23.12.2026. **Статус:** принято (цикл 59, спека 014 T-004; факты
`244`, `246`, `247`).

## Контекст

Раньше выбор темы «день/вечер» хранился только в `sessionStorage` и терялся
при каждом новом открытии TMA/WebView. Владелец попросил сохранять выбор между
сеансами устройства; без сервера и сетевых запросов. Критерий T-004 также
фиксировал: при отсутствии/невалидном значении возвращать `daylight`, а
fallback на другое хранилище/память — при недоступном хранилище.

## Решение

1. `app/web/src/theme/lamp.ts`: ключ `LAMP_STORAGE_KEY = "sofia.lamp.mode"`
   (`localStorage`), `DEFAULT_LAMP_MODE = "daylight"`, `LampMode =
   "evening" | "daylight"`. Чтение/запись обёрнуты в `try/catch`; недоступный
   геттер/брошенное исключение дают `undefined`, отсутствие или невалидное
   значение — `null`. `readStoredLampMode()` возвращает `null` для доступного
   `localStorage` без валидного значения **без** обращения к `sessionStorage`;
   fallback на `sessionStorage` используется только при `undefined`.
   `writeStoredLampMode()` пишет в `localStorage`, при недоступном — в
   `sessionStorage`; возвращает `true` только при успешной записи.
2. `app/web/src/theme/context.tsx`: состояние инициализируется
   `resolveLampMode()` (`daylight` по умолчанию), `useLayoutEffect` применяет
   `data-lamp` и `meta[name="theme-color"]` сразу при монтировании; запись —
   только при явном переключении; при недоступных хранилищах режим живёт в
   памяти провайдера. Сети и серверных запросов нет; Telegram `colorScheme` не
   участвует.
3. Гигиена `app/web/src/test/hygiene.ts` очищает `localStorage` между тестами
   наряду с `sessionStorage`/`data-lamp`/`theme-color`. Тесты
   (`theme/lamp.test.ts`, `theme/context.test.tsx`, `test/e2e-navigation.test.tsx`,
   `App.test.tsx`) покрывают оба состояния хранилища, исключения чтения/записи,
   новую вкладку/монтаж без `sessionStorage`, `aria-pressed` и отсутствие
   запросов.

## Последствия

- Выбор темы переживает новое открытие TMA/новую вкладку/новый WebView; при
  недоступном хранилище приложение не падает и работает в памяти.
- Дефолт стал `daylight` (в прежних описаниях/`AGENTS.md` встречался
  `evening`) — синхронизацию документации выполняет `sdlc`-задача T-006.
- Класс задачи «хранение локального состояния + гигиена/e2e» — 1,8–2,5M dev /
  22–25 шагов (факт `245`).
