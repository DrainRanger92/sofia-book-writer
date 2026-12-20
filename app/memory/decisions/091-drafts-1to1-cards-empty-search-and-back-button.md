# ADR-091: «Черновики» 1:1 — заголовок со счётчиком, карточки `lamp-shadow-card` с действиями, иконка пустого состояния и BackButton без видимой ссылки

- **Дата:** цикл 43 (T-008, спека 010-tma-prototype-parity, 20.12.2026)
- **Статус:** принято; развивает ADR-084 (структура TMA и экраны 009),
  ADR-087 (классы/токены макета и `lamp-*`/`theme-*`) и ADR-088 (состав покоя
  экрана 1:1), опирается на ADR-072 (`components/*` только презентационные) и
  ADR-090 (формат экрана-списка 1:1 и плюральные формы)
- **Связано:** `app/web/src/screens/DraftsScreen.tsx`,
  `app/web/src/components/States.tsx`, `app/web/src/styles/components.css`,
  `app/web/src/styles/tokens.test.ts`,
  `app/web/src/components/components.test.tsx`,
  `app/web/src/{screens/DraftsScreen.test.tsx,routes.test.tsx}`,
  `app/web/src/test/e2e-drafts.test.tsx`, `specs/010-tma-prototype-parity/tasks.md`
  (T-008), `app/web/src/screens/DraftSheet.tsx`, факты `184`–`185`

## Контекст

После циклов 39–42 приведены к макету «Yasnaya Polyana & Lamp» дизайн-слой,
примитивы, оболочка (ADR-087), экран «Глава» (ADR-088), шторка «Правка главы»
(ADR-089) и «Оглавление» (ADR-090). Экран «Черновики» `/drafts` оставался в
составе 009: видимый `Header` с подписью «Ваши записи» и ссылкой «Назад к
книгам», карточка со своей `background`/`box-shadow`/hover-тенью, отдельные
строки цели и времени, широкие secondary-кнопки действий и пустое состояние
поиска без иконки с кнопкой «Очистить». Владелец требует 1:1 по разметке,
подписям и стилям макета без изменения серверных контрактов и потери логики
009 (серверный поиск `GET /api/dictation/texts?q=…` с debounce ≤300 мс,
отмена устаревших ответов и пустой запрос без клиентской фильтрации, опрос
`queued`/`running`, «Записать» с целью карточки и вариантом
`formatted`/`raw`, открытие `DraftSheet` при отсутствии/удалённой цели,
ошибки с русскими сообщениями и повтором, `Idempotency-Key`, инвалидация
кэшей, Telegram BackButton, отсутствие `innerHTML`). Файлы: `DraftsScreen.tsx`
430 строк, `DraftsScreen.test.tsx` 1 017, `components.css` 3 688,
`tokens.test.ts` 2 481, `DraftSheet.tsx` 1 078; к обновлению 5 тестовых
файлов (факты `178`–`185`).

## Решение

1. **Заголовок со счётчиком без видимого `Header`.** В покое сверху —
   `h1.drafts__title` (Lora `headline-lg`, `theme-desk-ink`) и справа счётчик
   `drafts__count` (`tabular-nums`, `theme-desk-ink-2`) с прежним
   `draftsCountLabel` («N черновик/черновика/черновиков»); видимого `Header`,
   подписи «Ваши записи» и ссылки «Назад к книгам» нет, `Screen` сохраняет
   `labelledBy="drafts-title"`. `Header` удалён из разметки экрана, но
   остаётся в `components/Header.tsx` для других мест.
2. **Поиск — `SearchField` с иконкой `search`.** Плейсхолдер «Поиск по
   названию или тексту…», прежняя кнопка очистки и серверный поиск (debounce
   250 мс, `AbortSignal`, пустой/пробельный запрос возвращает весь список,
   ошибки с повтором) сохранены; клиентской фильтрации нет.
3. **Карточка `lamp-shadow-card` с бейджем, метой и двумя действиями.**
   Базовый класс `.drafts__card` задаёт только раскладку/радиус/переходы на
   токенах (`--card-shadow-border`, `--motion-state`), фон/тень приходят из
   `lamp-shadow-card`; hover-тень удалена. Бейдж статуса считает
   `draftCardStatus(state, formatStatus)`: `queued`/`running` —
   «В очереди · форматируется» (`active`), `ready` — «Готово: выберите
   вариант» (`success`), `failed`/`draft`/`unconfirmed` — прежние русские
   подписи 009 на `StatusBadge`. Название — `.drafts__card-title` (Lora
   `headline-md`, `truncate` с `min-width: 0`, `--untitled` курсивом и
   «Без названия» для `null`/пустого); мета одной строкой «Глава · время»
   (`draftMetaTarget` → название главы или `NO_TARGET_LABEL`, плюс
   `formatDraftMoment`), отдельных строк цели/времени нет; превью —
   `-webkit-line-clamp: 2` с `overflow: hidden` и `min-width: 0`. Действия:
   «Записать» — primary с иконкой `check` (`flex: 1 1 auto`), «Открыть» —
   secondary-пилюля (`flex: 0 0 auto`); прежние обработчики, `Idempotency-Key`,
   открытие шторки при удалённой цели и ошибки/повторы не менялись.
4. **Пустое состояние с иконкой.** `EmptyStateProps` получает опциональный
   презентационный проп `icon?: IconName`; `EmptyState` рендерит
   `<Icon name={icon} className="state__icon theme-desk-ink-2" />` с
   `aria-hidden` и `.state__icon` (размер `--font-size-display-lg-mobile`).
   Поиск без результатов показывает `icon="search_off"`, «Ничего не
   найдено» и «Попробуйте другое слово или очистите поиск.» (прежняя
   отдельная кнопка «Очистить» убрана — очистка остаётся кнопкой
   `SearchField`); пустое состояние без черновиков сохраняет текст 009 на
   токенах, загрузка/ошибка/повтор/`404` не изменены.
5. **Возврат — только Telegram BackButton.** Видимой ссылки возврата нет;
   `useDraftsBackTarget(PATHS.books)` регистрирует возврат в координаторе
   `useTmaLayout` (`registerScreenBack`/`setScreenBackVisible(true)`) или, вне
   `AppLayout`, напрямую в `TelegramContext` (`showBackButton`/`onBackButton`),
   снимая регистрацию при размонтировании. Возврат по-прежнему ведёт в
   «Оглавление» (`PATHS.books`), поведение сохранено в компонентных и
   e2e-тестах.
6. **CSS-слой, контракт и границы.** В `components.css` обновлены
   `.drafts*`-правила и добавлен `.state__icon`; старые `.drafts__subtitle`,
   `.drafts__target`, `.drafts__time`, `.drafts__details`, hover-тень и
   `.drafts__actions > .button` удалены, `tokens.test.ts` обновлён одним
   пакетом с CSS и проверяет новые живые селекторы, `min-width: 0`,
   `line-clamp: 2`, `truncate`-allowlist (`.drafts__card-title`) и 320–430 px.
   Изменения ограничены `web/src/screens/DraftsScreen.tsx`,
   `components/States.tsx`, `styles/*` и тестами; API, домен, сервер, новые
   файлы и защищённые пути не менялись. Всего 8 файлов (продукт 3:
   +218/−94, тесты 5: +390/−86) / +608/−180, 0 untracked.
   `SOFIA_TEST_BUILD=1 npm test` — 1 565 passed / 14 skipped, `npm run lint` и
   `npm run build` зелёные. UI и живой стенд принимает владелец вручную
   (ADR-047).

## Последствия

- «Черновики» соответствуют макету в обеих модах: заголовок со счётчиком,
  поиск с иконкой, карточки с бейджем/названием/метой/двумя действиями,
  пустое состояние с `search_off`; возврат доступен только через Telegram
  BackButton. Новые тесты и документация опираются на `drafts__title`,
  `drafts__count`, `drafts__card-title`/`--untitled`, `drafts__meta`,
  `state__icon`, `lamp-shadow-card`, подписи «В очереди · форматируется»,
  «Готово: выберите вариант», «Ничего не найдено», «Попробуйте другое слово
  или очистите поиск.», `draftCardStatus` и `draftsCountLabel`.
- **Переиспользуемая иконка пустого состояния.** `EmptyState.icon` —
  опциональный презентационный проп (`IconName`, `aria-hidden`,
  `.state__icon`), не ломающий существующие вызовы; будущие экраны 010
  (шторка черновика, «Диктовка», «Экспорт») используют его для иконок макета
  вместо локальной разметки внутри экрана.
- **Два долга дублирования (ревью `APPROVE` + 2, новых тем нет).**
  `useDraftsBackTarget` в `DraftsScreen.tsx` дословно повторяет эффект
  `HeaderWithBack` из `components/Header.tsx` — при следующей правке вынести
  общий хук возврата в `components/*` (или перевести остальные экраны на
  координатор и удалить локальные копии). Подписи статусов карточки
  (`CARD_STATUS_*`/`draftCardStatus`) дублируют подписи `DraftSheet.tsx` —
  при T-009 свести к одному источнику (например, в `lib`/общем модуле), иначе
  карточка и шторка разъедутся. Счётчик `011` — **320/72** (факт `184`).
- **Цена и объём.** 8 файлов / +608 за 20,84M dev / 88 шагов (46 шагов
  разведки = 8,56M, 41,1%; 56 `sed` + 25 `grep` против 13 `read`;
  40 `edit` без `write`/python) и 2,39M / 29 шагов ревью = **23,22M цикла без
  LEARN**. Ярлык `M` (медиана 5,63M) промахнулся в 3,7x, «Ожидаемого объёма»
  нет 49 задач подряд; класс «экран-список 1:1 внутри экрана ~500 и теста
  ~1 200 строк с 5 тестовыми файлами» — **20–21M + 2,3–2,6M = цикл
  22,5–24M** (факт `185`).
