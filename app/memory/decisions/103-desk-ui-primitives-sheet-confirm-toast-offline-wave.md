# ADR-103: Примитивы «Стола» — `Sheet`/`Overlay` поверх `BottomSheet`, `ConfirmBar`, `ToastHost`, `OfflineBanner`, `Waveform` на 14 полос и расширенный `Icon`

**Дата:** 21.12.2026. **Статус:** принято (спека 011, T-016).

## Контекст

Спека 011 «Стол» заменила визуальный язык на «Рукопись» (ADR-096) и дала
серверный/клиентский ввод-вывод (T-001…T-015, ADR-096…ADR-102), но UI-слой
T-017…T-034 ещё не начат. Для экранов и шторок «Стола» нужны переиспользуемые
презентационные примитивы из `design-system.md` §6: нижние шторки/оверлеи с
фокус-ловушкой, панель подтверждения, тост с действием и таймерами, офлайн-
плашка, волна записи из 14 полос и недостающие инлайновые SVG-иконки.
Существующий `BottomSheet` уже реализует диалог/фокус/скролл-лок, поэтому
дублировать эту механику нельзя; API и бизнес-логика в `components/*`
запрещены (`presentational-boundary`, ADR-072/ADR-075).

## Решение

1. **`Sheet`/`Overlay` (`web/src/components/Sheet.tsx`, 22 строки).** Тонкая
   обёртка над существующим `BottomSheet`: `SheetProps extends BottomSheetProps`,
   `Overlay` — синоним с тем же контрактом. Все гарантии наследуются от
   `BottomSheet`: радиус 24 px (`--radius-xl`), `role="dialog"`,
   `aria-modal="true"`, `aria-labelledby`, кнопка закрытия ≥44×44 px,
   закрытие фоном/Escape/кнопкой, фокус-ловушка, возврат фокуса, блокировка
   прокрутки фона и safe-area. Открытое состояние и контент передаёт экран.
2. **`ConfirmBar` (`ConfirmBar.tsx`, 72 строки).** Нижняя панель подтверждения
   (`role="group"` с `aria-label = message`): текст и две кнопки
   (`cancelLabel` по умолчанию «Отмена», `confirmLabel` — «Да»), `tone:
   "default" | "danger"` (окрашивает подтверждение и рамку), `pending`
   блокирует обе кнопки и ставит `aria-busy="true"` на подтверждение. Без
   таймеров и решений — их принимает экран.
3. **`ToastHost` (`ToastHost.tsx`, 123 строки).** Слот тоста «Стола» с
   константами `TOAST_DURATION_MS = 2200`, `TOAST_SERVICE_DURATION_MS = 3200`,
   `TOAST_ACTION_DURATION_MS = 6500` и чистой `resolveToastDuration(toast)`
   (явный `durationMs` → действие → служебный → обычный). Вход —
   `toast?: ToastMessage { id, text, tone?: "info"|"service"|"error",
   actionLabel?, onAction?, durationMs? }`: таймер перезапускается при смене
   `id`, очищается при действии и размонтировании; `tone="error"` даёт
   `role="alert"`/`aria-live="assertive"`, иначе `role="status"`/`polite`;
   кнопка действия по умолчанию подписана «Отменить», `onDismiss(id)`
   вызывается по таймеру или действию.
4. **`OfflineBanner` (`OfflineBanner.tsx`, 32 строки).** Дословная плашка
   макета §6.13: экспорт `OFFLINE_BANNER_TEXT = "Нет сети · всё сохраняется
   локально и отправится позже"`, `role="status"`, `aria-live="polite"`,
   проп `visible` (по умолчанию `true`) и `className`. Состояние сети передаёт
   экран/`OutboxSync`, компонент только presents.
5. **`Waveform` (`Waveform.tsx`, +22/−8).** По умолчанию 14 декоративных полос
   (`bars` 1…16), классы `waveform desk-wave desk-wave--recording` при
   `active`, `waveform--static` при `active=false`, `desk-wave--paused`
   (плюс `data-paused="true"` и `waveform--paused`) при `paused`; контейнер
   `aria-hidden="true"`. В `components.css` — высоты 14 `:nth-child`, анимация
   `wave var(--motion-wave) var(--ease-motion) infinite alternate`, пауза
   `animation-play-state: paused` для `.desk-wave--paused`/`.is-paused`/
   `[data-paused="true"]`, в `@media (prefers-reduced-motion: reduce)` —
   `animation: none` и `opacity: .85`.
6. **`Icon` (`Icon.tsx`, +93/−44).** Расширен и уточнён по SVG макета:
   добавлены/уточнены имена `flame`, `pencil`, `share`, `sheet`, `books`,
   `drag_handle`, `search_off`, `chevron_down/up/left/right`, `arrow_*`, `add`
   и др. при сохранении прежних имён; каждый `<svg>` — `viewBox="0 0 24 24"`,
   `aria-hidden="true"`, `focusable="false"`, только `path`/`circle` без
   `use`/`image`/`text`, без внешних URL/шрифтов.
7. **CSS и тесты.** Новые классы (`confirm-bar*`, `offline-banner`,
   `toast-host*`, `desk-toast*`, `desk-pill`, `desk-button*`) оформлены в
   `components.css` (+111) только токенами «Рукописи», `safe-area`,
   `text-wrap: pretty`, `overflow-wrap: anywhere`, зоны ≥44×44 px (чипы ≥36),
   `transition-base`; в reduced-motion отключены `.confirm-bar`,
   `.offline-banner`, `.desk-toast`, `.desk-wave__bar`. `index.ts` (+18)
   реэкспортирует новые компоненты/типы/константы. Новый
   `DeskPrimitives.test.tsx` (725 строк, 17 `it`) проверяет DOM-поведение
   (aria/фокус/таймеры/пауза/иконки) и CSS-контракт; `components.test.tsx`
   (+24/−3) обновлён под новые имена иконок без ослабления проверок.

## Последствия

- Экраны и шторки «Стола» T-017…T-034 используют `Sheet`/`Overlay`,
  `ConfirmBar`, `ToastHost`, `OfflineBanner`, `Waveform`, `Icon` без
  дублирования фокус-ловушки, таймеров и текстов; единый источник поведения —
  `components/` (+ `BottomSheet`), стилей — `components.css`/`tokens.css`.
- Тексты/длительности централизованы (`OFFLINE_BANNER_TEXT`,
  `TOAST_*_DURATION_MS`, `resolveToastDuration`), бизнес-логика и сеть
  остаются в `screens/*` и `api/*`; `components/*` не импортируют API,
  `innerHTML`/`dangerouslySetInnerHTML` и внешние ресурсы — это закреплено
  тестом границ.
- `BottomSheet` сохранён как есть (обратная совместимость); `Sheet`/`Overlay`
  — предпочтительные имена для новых экранов.
- Открытые долги: 5 новых файлов T-016 остались untracked без `git add -N`
  (факт `217`); 7 неблокирующих замечаний T-015 (`retryConflict` без таймера,
  перекрываемые заголовки, `switch` без `default`, дубли контрактов, мёртвый
  экспорт, лишний `Idempotency-Key`) остаются для T-032/следующей гигиены
  (факт `214`); в read-only ревью тесты не запускались (`EACCES`), поведение
  подтверждено финальным полным прогоном dev (1 769 passed / 14 skipped).
