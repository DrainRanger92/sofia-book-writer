# Приложение Sofia-book-writer

Стек зафиксирован в `specs/002-mvp/plan.md` (§2–§3). После cutover T-033
(спека 011) и исправлений спек 012–014 в приложении один экран — «Стол»
(`web/src/desk/DeskScreen.tsx`, маршрут `/`), а все остальные состояния —
его зоны, оверлеи и нижние шторки. Прежние отдельные экраны и оболочка
(`AppLayout`, `TmaHeader`, `BindingDrawer`, `TmaLayoutContext`, `LampToggle`,
старые экраны «Глава»/«Оглавление»/«Диктовка»/«Черновики»/«Экспорт»/«Правка»,
`BottomSheet`/`ActionSheet` и шторки `EditSheet`/`DraftSheet`) удалены на
cutover T-033 или упрощении спеки 013; их имена остаются только историей.
Оставлены тонкие реэкспорты `BooksScreen.tsx`, `ChaptersScreen.tsx`,
`EditScreen.tsx`, `EditPreviewScreen.tsx` (все экспортируют `DeskScreen`) для
совместимости импортов.

Текущее состояние:

- **Один экран «Стол»** (`/`): постоянные зоны (`BookCloud`, `BookList`,
  `DeskBooks`, лента `SheetsRibbon`, лупа/лампа, микрофон, подсказка
  `#midhint`, слоты офлайн-плашки/тоста/подтверждения) и стек оверлеев
  `DeskOverlayStack` с нижними шторками `DeskSheet`, `RecordSheet`,
  `SheetOverlay`, `ChapterOverlay`, `ManualSheetEdit`, `ManualChapterEdit`,
  `AiEditOverlay`, `AttachPicker`, `ExportSheet`, `SearchOverlay` и панелью
  `OutboxConflictBar`. Маршруты и редиректы — `web/src/paths.ts` и
  `web/src/routes.tsx`, разбор состояния — `web/src/desk/routeState.ts`.
- **Книги, главы и листы:** создание книга/глава — формы `DeskBooks` с
  валидацией 1…200 и `Idempotency-Key`; переименование — общий
  `web/src/desk/InlineRename.tsx` (карандаш, автофокус/выделение, сохранение
  по `blur`/`Enter`/`compositionend`, отмена `Escape`, ошибка `role="alert"`
  сохраняет ввод, возврат фокуса); для листа пустое/пробельное значение
  отправляется как `{ title: null }`. Удаление — только через подтверждение
  `Удалить «…»?` / `Удалить лист «…»?` с «Отмена»/«Удалить», без undo.
  Действия без drag доступны с клавиатуры/кнопок (WCAG 2.5.7).
- **Фолбэк названия листа (ADR-114):** `DESK_SHEET_FALLBACK_TITLE = "Без
  названия"` (`web/src/desk/SheetsRibbon.tsx`, `sheetTitle`) показывается для
  пустого/пробельного `title` в карточке листа, `SheetOverlay`, ленте и слотах
  `DeskScreen`, включая часть записи без заголовка. «Новая запись» —
  только заголовок шторки новой записи (`RECORD_SHEET_TITLE` в
  `web/src/desk/RecordSheet.tsx` и `DESK_RECORD_TITLE` в `DeskScreen`), а не
  фолбэк названия существующего листа.
- **Шторка записи `RecordSheet`:** вкладки «Голос»/«Текст», подсказка
  «Нажмите «Начать запись» — текст появится здесь по ходу речи.», кнопки
  «Начать запись», «Пауза»/«Продолжить», «Готово», placeholder
  «Напишите, что нужно запомнить…»; самостоятельные сегменты `MediaRecorder` ~25 с (первый
  3–5 с) на одном потоке, живая расшифровка по мере ответов ASR, пауза/
  продолжение, «Готово», напоминание после 20 минут и авто-часть на 3600 с с
  заголовком «Запись · часть N» и тостом, «Текст» → `POST
  /api/dictation/notes` без LLM/ASR; сессия восстанавливается через
  `GET /api/dictation/recordings/:id`, локально в `sessionStorage`
  (`sofia.desk.recording`) хранятся только `ownerScope` и `recordingId`.
  Экран «Стол»/«Диктовка» (`RecordSheet` в `DeskScreen`) всегда запрашивает
  `GET /api/session` для активной главы и шапки, в том числе при недоступном
  микрофоне, и не показывает ссылку на бота.
- **Общий поток микрофона** (`web/src/media/**`,
  `microphoneSession.ts`/`microphoneContext.tsx`): один `getUserMedia` на
  сеанс TMA, общий для `createSegmentRecorder` (`RecordSheet`) и
  `createVoiceRecorder` (`AiEditOverlay`); завершение/пауза/отмена отдельной
  записи не останавливает дорожки, поток освобождается при уходе из TMA
  (`pagehide`/размонтирование корня), повторный запрос — только после
  `track.onended`/ошибки потока или явного «Повторить».
- **Офлайн-очередь «Стола»** (`web/src/offline/**`, `web/src/desk/offline.tsx`,
  `record-uploads.ts`, `OutboxConflictBar.tsx`): `OutboxStorage` (IndexedDB
  `sofia-desk-outbox`, in-memory fallback), лимиты 200 записей/100 МБ,
  `ownerScope`, `Idempotency-Key`, автодосылка FIFO, конфликт `409` с
  «Повторить»/«Скопировать текст», смена владельца останавливает старую
  очередь и очищает чужие записи. Виды записей: `audioChunk`, `textNote`,
  `chapterTextEdit`, `sheetTextEdit`, `attach`, `chapterToSheet`,
  `moveChapter`, `operationUndo` (payload `{ operationId }` → существующий
  `POST /api/operations/:operationId/undo` с сохранённым `Idempotency-Key`;
  ADR-109).
- **Тема «Рукопись»:** `web/src/styles/tokens.css` под `data-lamp` на `<html>`:
  день «Бумага» (`daylight`, по умолчанию) и вечер «Свеча» (`evening`),
  локальные woff2 (`web/public/fonts/`, OFL, `@font-face` с `/fonts/...`) и
  системные fallback-стеки без внешних URL; выбор хранится на устройстве в
  `localStorage` (`sofia.lamp.mode`) с безопасным fallback на `sessionStorage`
  и память при недоступном хранилище; Telegram `colorScheme`/`themeParams`
  моду не задают.
- **Серверные расширения спек 009/011:** ручная правка главы/абзаца и листа с
  CAS/`409`, прикрепление/возврат главы/перенос в книгу с обратимыми
  операциями `POST /api/operations/:operationId/undo`, чанковая запись и
  текстовые заметки, экспорт листа, гибридный поиск `/api/search` с
  опциональным семантическим слоем эмбеддингов и деградацией до прямого
  поиска, поиск/переименование/`title` листов, переименование книги.

## Правила и границы

- **UI:** React 19 + Vite + React Router + TanStack Query в `web/`; тот же
  `web/dist` раздаёт сервер из `TMA_STATIC_DIR`, отдельного UI-процесса в
  production нет. `web/` собирается `npm run build:web`/`npm run build`,
  локальная разработка UI — `npm run dev:web` с proxy `/api`.
- **Telegram — одна точка.** `web/src/telegram/adapter.ts` — единственный файл,
  который читает `window.Telegram.WebApp`; экраны, компоненты и API-клиент
  получают `initData`, тему, safe-area и back-кнопку только через
  `TelegramContext`. Мост `window.__SOFIA_NATIVE__` приоритетнее WebApp и
  используется будущей оболочкой Android/iOS; npm-пакет Telegram SDK в
  исходники не импортируется, официальный скрипт подключён одним тегом в
  `web/index.html` (клиенты без автоинъекции `window.Telegram.WebApp`). Адаптер запрашивает полноэкранный режим
  (`requestFullscreen` с fallback `expand()`), отдаёт `safeArea`/`contentSafeArea`
  и `viewportStableHeight`; `TelegramProvider` применяет `--safe-*` и
  `--viewport-stable-height`, подписан на `fullscreenChanged`/
  `safeAreaChanged`/`contentSafeAreaChanged`/`viewportChanged`/`resize` и не
  задаёт `data-theme`/`data-lamp`.
- **API-контракты — один источник.** Запросы и ответы описаны `zod`-схемами в
  `src/api/contracts.ts`; HTTP-слой отдаёт DTO из `src/http/api/dto.ts` без
  `ownerId` и служебных полей, владелец — только из проверенного `initData`.
  UI берёт типы из `@contracts`, а не дублирует их.
- **Домен не знает HTTP и React.** `src/domain/`, `src/services/` и
  `src/ports/` не импортируют `http/`, `web/`, React, grammY и Telegram WebApp;
  HTTP-слой только аутентифицирует, валидирует и вызывает сервис, адаптеры
  (Telegram, Gemini/Groq, opencode-go, эмбеддинги, файлы) стоят на границе за
  портами. Бот и TMA используют одни и те же сервисы.
- **Тесты без сети.** `npm test` (`SOFIA_TEST_BUILD=1 vitest run`) не ходит во
  внешнюю сеть, не читает `.env`, не требует токенов и живого Postgres:
  внешние вызовы — фейки за портами, SQL — `pg-mem`, UI — jsdom + Testing
  Library, сборка сканируется на секреты и Telegram SDK. Opt-in live-тесты
  включаются только `TEST_DATABASE_URL`; `npm run lint` проверяет оба
  `tsconfig`, `npm run build` собирает backend и UI.
- **Eval плана правки — не гейт.** Запускается по запросу через
  `npm run eval:edit-plan` и не входит в `npm test`, `npm run lint`,
  `npm run build` и гейты оркестратора (подробности —
  `scripts/eval/edit-plan/README.md`). Домен `src/domain/edit-plan.ts` —
  источник истины и под eval не меняется; правила схемы, области и применения
  операций не дублируются.
- **Провайдеры по умолчанию.** ASR — Groq (`ASR_PROVIDER` пуст или `groq`), без
  резерва Gemini; LLM — opencode-go (`LLM_PROVIDER` пуст или `opencode-go`),
  модель `OPENCODE_GO_MODEL` (пусто = `deepseek-v4.1-flash`), необязательная
  `OPENCODE_GO_SESSION` (заголовок `x-opencode-session`). Gemini-адаптер остаётся
  в коде, но по умолчанию не создаётся и не вызывается; `GEMINI_API_KEY` для
  работы по умолчанию не нужен; `ASR_PROVIDER=gemini`/`LLM_PROVIDER=gemini` —
  только явный совместимый выбор. `OPENCODE_GO_API_KEY` — ключ подписки
  агентов: только локальный env (`app/.env` или `deploy/phone/.env`) с правами
  `0600`, не в репозитории, `deploy/.env.example`, логах и клиентском бандле.
  Эмбеддинги — опциональные `EMBEDDINGS_PROVIDER`/`EMBEDDINGS_BASE_URL`/
  `EMBEDDINGS_API_KEY`/`EMBEDDINGS_MODEL`/`EMBEDDINGS_TIMEOUT_MS`; при
  `disabled`/ошибке поиск деградирует до прямого.
- **Стенд на Linux-телефоне.** Входная точка — `deploy/phone/stand.sh`
  (`install`/`start`/`stop`/`restart`/`update`/`status`/`logs`/`health`/
  `tunnel`/`tunnel-stop`), runbook и ручной чек-лист — `deploy/phone/README.md`.
  Нативные Node.js 22+, Postgres 16+ (`initdb`/`pg_ctl`/`psql`) и `cloudflared`
  под пользователем телефона: без Docker, контейнеров и локального Whisper;
  прод-артефакты `deploy/Dockerfile`, `deploy/docker-compose.yml`,
  `deploy/Caddyfile` стендом не используются. Env стенда —
  `deploy/phone/.env` (`0600`, в `.gitignore`), шаблон — `deploy/phone/.env.example`
  только с пустыми значениями; секреты, `initData` и текст рукописей не
  печатаются в выводе и логах. `cloudflared` quick tunnel обновляет
  `TMA_PUBLIC_URL` и меню-кнопку (`setChatMenuButton`), URL меняется при каждом
  запуске — TMA открывается заново из бота, старые вкладки получают
  `403 forbidden_origin`. VPN для Groq (в России без VPN `403`) настраивается на
  телефоне вне кода и скриптов; VPS + WireGuard/Caddy — позже, на проде. Живой
  прогон на телефоне выполняет вручную владелец (человек), отдельной
  задачи-приёмки с evidence нет.
- **Структура «Стола» и маршруты после cutover.** `DeskScreen` — единственный
  экран; постоянные зоны и оверлеи перечислены выше. `DeskOverlayStack`
  хранит стек слоёв, синхронизируется с историей (`history.state` маркер
  `sofiaDeskOverlayDepth`, без замены полей роутера) и единственным Telegram
  BackButton: BackButton/Escape/фон/«✕»/«‹» закрывают только верхний слой,
  пустой стек BackButton не перехватывает; `role="dialog"`, `aria-modal`,
  `aria-labelledby`, `aria-hidden` фона, фокус-ловушка, возврат фокуса на
  триггер/`fallbackFocus`, `beforeClose` для несохранённых правок. Общая
  нижняя шторка — `DeskSheet` (`.desk-overlay*`, токены «Рукописи»:
  `--surface`, `--ink`, `--line`, `--scrim`, `--radius-sheet`,
  `--font-size-sheet-title`), портал, Escape/фон/кнопка, блокировка прокрутки,
  initial focus. Маршруты (`web/src/paths.ts`, `web/src/routes.tsx`):
  - `/` — «Стол»; `/toc` — список книг и глав; `/drafts` — раскрытая лента
    «Листы»; `/dictation` — `RecordSheet`; `/export?bookId=&chapterId=&sheetId=`
    — `ExportSheet`; `/search?q=` — `SearchOverlay`;
  - `/chapters/:chapterId` — оверлей главы; `/chapters/:chapterId/text?paragraph=N`
    — ручная правка; `/chapters/:chapterId/edit?paragraph=N` — ИИ-правка;
    `/edits/:editId` — предпросмотр/возобновление ИИ-правки; `/sheets/:textId` и
    `/sheets/:textId/edit` — лист и ручная правка листа;
  - `/books`, `/books/:bookId`, `/books/:bookId/chapters`, `/chapters` →
    `/toc`; `/chapters/:chapterId/dictate` → `/dictation`;
    `/edits`, `/desk` и `*` → `/`; невалидный UUID в пути отсекается guard-ом
    до запросов и ведёт на `/`; чужие/отсутствующие сущности показывают
    «Не найдено.» в оверлее с возвратом на «Стол». `PATHS`/`LEGACY_PATHS`/
    `FALLBACK_PATH` и `exportFromChapter`/`exportFromSheet`/`searchPath`
    экспортируются из `web/src/paths.ts`.
- **Формы и действия «Стола».** `DeskBooks` создаёт книгу и главу с прежней
  валидацией 1…200, русскими ошибками и `Idempotency-Key`; `InlineRename`
  переименовывает книгу/главу/лист через `PATCH /api/books/:bookId`,
  `PATCH /api/chapters/:chapterId` и `PATCH /api/dictation/texts/:textId`
  (`{ title: string | null }`), обновляя `books`/`structure`/`chapter`/
  `session`/`dictation-texts`. Книги/главы/листы перетаскиваются
  (`web/src/desk/drag/*`: порог 8 px, долгое нажатие 520 мс, ghost −46 px,
  зоны `chapter`/`book`/`drafts`/`trash`/`send`/`cloud`/`newbook`,
  `ins-before`/`ins-after`, автопрокрутка, ручка главы `⋮⋮` — только порядок
  в своей книге, без зон); `sheetDropActions`, `chapterDropActions`,
  `bookDropActions` вызывают те же API (`attachments`, `move`,
  `move-to-book`, `to-sheet`, `export`, `DELETE`) с синхронными guard-ами,
  `Idempotency-Key` и обновлением кэшей `bookCache`/`sheetCache`/
  `chapterCache`/`attachCache`/`actionCache`. Удаление — только после
  подтверждения `Удалить «…»?`/`Удалить лист «…»?` с «Отмена»/«Удалить», без
  undo; прикрепление и возврат главы листом дают тост с «Отменить» (6,5 с) →
  `POST /api/operations/:operationId/undo`.
- **Визуальная система «Рукопись», тема и движение.** Палитры «Бумага»
  (`:root`/`[data-lamp="daylight"]`, по умолчанию) и «Свеча»
  (`[data-lamp="evening"]`) живут в `web/src/styles/tokens.css` под атрибутом
  `data-lamp` на `<html>`; селекторы `[data-theme]` удалены. Шрифты — локальные
  woff2 Old Standard TT / PT Serif / Manrope в `web/public/fonts/` (OFL) с
  `@font-face` (`/fonts/...`, `font-display: swap`) и системными
  fallback-стеками; внешних URL, Google Fonts, CDN, `@import` и иконочных
  шрифтов нет (иконки — инлайновые SVG `Icon`). Токены/формы §5: радиусы,
  тач-цели 44–54/46/48 px, `:focus-visible` 2 px `--focus-ring`,
  `--transition-base` ≤250 ms, `--motion-state`/`--motion-surface`/
  `--motion-page-*`/`--motion-book-rise`/`--motion-wave`, волна 14 полос,
  mobile-first 320–430 px без горизонтальной прокрутки, safe-area.
  `@media (prefers-reduced-motion: reduce)` в `global.css` и `components.css`
  отключает движение/переходы/трансформации, сохраняя статичную волну и
  индикатор загрузки. Режим лампы — `web/src/theme/lamp.ts`
  (`LampMode = "evening" | "daylight"`, `DEFAULT_LAMP_MODE = "daylight"`,
  `LAMP_STORAGE_KEY = "sofia.lamp.mode"`, `LAMP_ATTRIBUTE = "data-lamp"`,
  `resolveLampMode`, `readStoredLampMode`/`writeStoredLampMode` с `try/catch`,
  `applyLampMode` с `meta[name="theme-color"]`), `LampProvider`/`useLampMode` в
  `web/src/theme/context.tsx`: выбор сохраняется в `localStorage` и переживает
  новое открытие TMA/вкладку/WebView; при недоступном или брошенном
  `localStorage` — безопасный fallback в `sessionStorage`, затем в памяти
  провайдера, без падений и без сети; запросов к серверу за темой нет.
  Telegram `colorScheme`/`themeParams` режим не задают. Контрасты, токены,
  шрифты, каскад и `prefers-reduced-motion` проверяет
  `web/src/styles/tokens.test.ts`; `hygiene` очищает `data-lamp`,
  `localStorage`/`sessionStorage` и `theme-color`.
- **Серверная валидация, название и поиск черновиков (спека 009).** Название
  черновика — nullable `dictation_texts.title` (аддитивная миграция
  `006_dictation_texts_title.sql`, `add column if not exists title text`), в
  домене `DICTATION_TITLE_MAX_LENGTH = 200`, `normalizeDictationTitle`
  (`null`/пустая/пробельная строка → `null`, иначе `trim` 0…200 code points,
  длиннее — `DictationTitleTooLongError`); «Без названия» — только UI-фолбэк
  (ADR-114). `GET /api/dictation/texts?q=…` читает `q` через `zod` (пустой →
  весь список, >200 → русская `400`) и ищет только среди активных записей
  владельца `lower(coalesce(title,'')) like $2 or lower(raw_text) like $2` (без
  `strpos`/`ESCAPE`, совместимо с `pg-mem`); поиск не меняет статусы и не
  удаляет записи. `PATCH /api/dictation/texts/:textId` (`{ title: string |
  null }`) идемпотентен и без `Idempotency-Key` (`IDEMPOTENT_ROUTES` не
  менялся), `400 validation_error`/`400 title_too_long` с русским текстом,
  одинаковый `404 not_found` для чужих/несуществующих/удалённых/подтверждённых
  и невалидных id, `503 tma_unavailable`; DTO списка и деталей содержат
  `title`. `PATCH /api/books/:bookId` переименовывает книгу через
  `BookService.renameBook`/`BookRepository.updateTitle` с общей валидацией
  1…200, `200 { book }`, `400`/`404`/`503` и без изменения глав, активных
  сущностей и черновиков. UI (`InlineRename`, `DeskBooks`, `SheetsRibbon`)
  вызывает API, не дублирует серверную валидацию/поиск и сохраняет введённый
  текст при ошибке. В логах нет названий и текстов.
- **Область правки абзаца (спека 009).** Абзацы нумеруются с 0 по
  `splitParagraphs`. `POST /api/edits/text` принимает `{ instruction,
  paragraphIndex? }`, `POST /api/edits/audio` — заголовок
  `X-Edit-Paragraph-Index` (проверяется до чтения тела/интейка); невалидный
  индекс — `400 validation_error` с `EDIT_PARAGRAPH_INDEX_MESSAGE`. В
  `ports/llm.ts` `PlanEditInput.paragraphIndex?`; `planEditUserPrompt` при
  заданной области разрешает только `shorten_paragraph` и `replace_text`
  внутри абзаца `[N]`, запрещая `move_block`, `delete_last`, другие абзацы и
  замену вне/с изменением числа абзацев; `domain/edit-plan.ts`
  `validateEditParagraphScope`/`buildEditPlan` дают
  `EditPlanApplicationError("scope-violation")`. `EditService` проверяет индекс
  до LLM (нет абзаца/пустая глава → `400 invalid_paragraph` без правки и LLM)
  и повторно область после схемы (нарушение → `422 scope_violation`, план не
  сохранён, глава не изменена, ключ освобождён). Адаптеры передают индекс в
  промпт/`buildEditPlan`; в логах только индекс, длины и статусы. Без
  `paragraphIndex` поведение свободной правки прежнее; CAS/`409 edit_stale`,
  `edit_already_decided`, `no_active_chapter`, `chapter_busy` и
  `Idempotency-Key` сохраняются. Веб-клиенты (`api/edits.ts`, `api/upload.ts`)
  шлют область только при задании; `AiEditOverlay`/`ManualChapterEdit`
  передают `?paragraph=N` и показывают «Правка абзаца N».
- **Документация — инструкция.** `README.md` позволяет пройти сценарии без
  чтения кода; `test/docs.test.ts` проверяет ключи env, скрипты `package.json`,
  существование путей актуальной документации, маршруты и разделы-контракты, а
  не точные формулировки. Секреты — только в env/`.env` (локально), в коде,
  тестах, фикстурах, доках и логах их нет. Живой пилот US-1…US-7 на
  Android/iOS — ручной чек-лист владельца (заморожен SHA-256 в гейте), а не
  автотест.

## Стек

| Слой | Выбор |
| --- | --- |
| Runtime | Node.js 22 LTS, ESM (`"type": "module"`, `engines.node >= 22`) |
| Язык | TypeScript 5.x, `strict: true`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax` |
| Telegram | `grammY` 1.x, long polling (T-004); адаптер — `src/adapters/telegram/` |
| Хранилище | Postgres 16+, `pg` (node-postgres), SQL-миграции в `src/db/migrations` |
| Валидация | `zod` — env и JSON-планы правок |
| Тесты | Vitest: проекты `node` (`test/`), `web` (`web/src/**/*.test.ts(x)`, jsdom + Testing Library) и `build` (`test/web-build.test.ts`), без сети, токенов, `.env` и живого Postgres |
| Dev | `tsx` — запуск TS без сборки; `npm run build` → `dist/` и `web/dist`; `npm run dev:web` — Vite с proxy `/api` |
| Линт | `tsc --noEmit` для сервера и `tsc -p web/tsconfig.json` для UI; отдельного eslint нет |
| UI | `web/`: React 19, Vite, React Router, TanStack Query, CSS-переменные без UI-кита |
| Telegram в UI | один адаптер `web/src/telegram/adapter.ts` + мост `window.__SOFIA_NATIVE__`; SDK-пакет не импортируется, его официальный скрипт — один тег в `web/index.html` |

Зависимости фиксируются в `package-lock.json` (`npm ci` в чистой среде).
Нативные модули не используются.

## Структура `src/`

```
src/
  index.ts            # composition root: .env, конфиг, миграции, HTTP-сервер, бот,
                      # DictationTextService, FormattingQueue, RecordingService,
                      # AttachmentService, SemanticIndexQueue, retention
  config.ts           # env → типизированный Config через zod, без вывода секретов
  env-file.ts         # чтение app/.env, если файл есть
  logging.ts          # структурные JSON-логи без секретов; describeError маскирует URL
  shutdown.ts         # закрытие HTTP-сервера, пула и long polling по сигналу
  http/server.ts      # общий сервер: /health, /ready, /api/*, статика, access-лог
  http/health.ts      # GET /health → 200 {"status":"ok",...,"db":"ok|unknown"}
  http/static.ts      # TMA_STATIC_DIR, SPA-fallback, кэш и заголовки безопасности;
                      # путь разрешается realpath — symlink за каталог даёт 404
  http/security.ts    # CSP, nosniff, no-referrer, Permissions-Policy
  http/respond.ts     # JSON/text ответы HTTP-слоя
  http/api/router.ts  # method+path → handler, Origin, initData, JSON-ошибки;
                      # неожиданный сбой — в лог (code/status/describeError)
  http/api/auth.ts    # HMAC-SHA256 initData (WebAppData → токен бота) и Origin
  http/api/body.ts    # JSON/raw-аудио: лимиты байт, таймауты чтения 90 с / 180 с;
                      # readAudioBody пишет .part-файл и удаляет его до ответа
  http/api/errors.ts  # ApiError, русский конверт ошибки, доменные → HTTP
  http/api/validation.ts # zod-схема → 400 validation_error с русским текстом
  http/api/idempotency.ts # IDEMPOTENT_ROUTES, Idempotency-Key: обязательность,
                      # replay, busy, 409
  http/api/audio-upload.ts # заголовки и тело аудио WebView (MIME, 1…3600 с, лимит)
  http/api/handlers/session.ts # GET /api/session: публичные данные автора
  http/api/handlers/books.ts   # GET/POST /api/books, PATCH /api/books/:bookId
                      # (renameBook, 200 {book}, 400/404/503), POST .../activate и
                      # DELETE /api/books/:bookId (204, без Idempotency-Key)
  http/api/handlers/chapters.ts # структура, создание, переименование, move/activate,
                      # DELETE /api/chapters/:chapterId (204, перенумерация),
                      # PATCH /api/chapters/:chapterId/text, move-to-book, to-sheet,
                      # полный текст главы (T-005)
  http/api/handlers/dictation.ts # голос (только ASR → dictation_texts), текст
                      # диктовки, pending: состояние и однократное применение
  http/api/handlers/dictation-texts.ts # /api/dictation/texts: список с поиском ?q=,
                      # детали с title, PATCH :textId (title 0…200, title_too_long,
                      # 404), PATCH :textId/text (CAS sheet_changed), format/draft/
                      # confirm/DELETE (007/T-004, 009/T-002)
  http/api/handlers/recordings.ts # POST /api/dictation/recordings, GET :id,
                      # chunks/retry, parts/:part/finish, finish, notes (011/T-012)
  http/api/handlers/attachments.ts # POST /api/attachments и
                      # POST /api/operations/:operationId/undo (011/T-007)
  http/api/handlers/search.ts # GET /api/search?q=: прямой и семантический поиск
  http/api/handlers/edits.ts # правки: предпросмотр с paragraphIndex/
                      # X-Edit-Paragraph-Index (400 invalid_paragraph, 422 scope_violation),
                      # apply/reject/undo с блокировкой главы и CAS
  http/api/handlers/export.ts # POST /api/export: ExportService → файл в чат автора
  http/api/dto.ts     # Book/Chapter/DictationText/Recording → DTO контрактов
                      # (включая title/updatedAt), без ownerId и служебных полей
  api/contracts.ts    # zod-схемы и типы книг (renameBookRequestSchema/
                      # renameBookResponseSchema), глав (apiChapterTextSchema,
                      # chapterTextResponseSchema, chapterTitleRequestSchema,
                      # chapterStructureSchema, editInstructionRequestSchema),
                      # диктовки и текстов/черновиков (dictationAudioResponseSchema,
                      # dictationTextsListResponseSchema, dictationTextDetailSchema,
                      # dictationTextFormatResponseSchema, dictationTextDraftResponseSchema,
                      # dictationTextConfirmRequestSchema, dictationTextConfirmResponseSchema,
                      # dictationTextTitleRequestSchema, dictationTextsListQuerySchema,
                      # title/title_too_long, dictationTextEditRequestSchema),
                      # записей/чанков/заметок, прикреплений/операций,
                      # поиска, правок (editPreviewResponseSchema,
                      # editApplyResponseSchema, editRejectResponseSchema,
                      # editUndoResponseSchema, paragraphIndex) и экспорта
                      # (exportRequestSchema, exportResponseSchema)
  db/pool.ts          # пул pg, TLS по DATABASE_SSL, closePool
  db/readiness.ts     # /ready: пул + schema_migrations
  db/migrator.ts      # идемпотентный раннер SQL-миграций
  db/migrations/*.sql # схема: один файл = одна версия (003 api_requests,
                      # 004 позиции глав, 005_dictation_texts.sql, 006_dictation_texts_title.sql,
                      # 007_audio_duration_limit.sql (CHECK 0…3600), 008_recording.sql,
                      # 009_content_operations.sql, 010_semantic_embeddings.sql)
  db/query.ts         # Queryable: общий контракт pg.Pool и pg-mem, мапперы строк
  db/transaction.ts   # createTransactionRunner: begin/commit/rollback на соединении
  db/repositories/    # Postgres-репозитории: authors, books (+ updateTitle/deleteBook),
                      # chapters, audio-files (+ retention), dictation, edits,
                      # pending-dictations, dictation-texts (title/searchActive),
                      # recordings, content-operations, semantic-embeddings,
                      # api-requests, index
  domain/types.ts     # Author, Book, Chapter, Edit, Recording, IncomingEvent, структура и пустые состояния
  domain/errors.ts    # NotFoundError, ValidationError, ChapterBusyError, TranscriptionError,
                      # PlanningError, ExportDeliveryError без чужих данных
  domain/export.ts    # EXPORT_FORMATS/EXPORT_SCOPES, ExportResult/ExportSummary,
                      # summarizeExport и текст пустой книги
  domain/search.ts    # лимиты/порог/порядок поиска, нормализация и хэш эмбеддинга,
                      # косинусная близость, сниппеты
  domain/edit-plan.ts # строгая схема EditPlan (zod) и нормализация только
                      # однозначной обёртки {"<тип>":{…}} до safeParse, применение
                      # операций, baseHash, validateEditParagraphScope,
                      # scope-violation
  domain/edit-preview.ts # предпросмотр правки: детерминированный затронутый абзац
  domain/idempotency.ts# ключ UUID, TTL 24 ч, зависание 120 с, санитайзер ответа
  domain/dictation.ts # склейка фрагментов, статусы прогонов (включая recognized),
                      # pending, TTL, downloadMs, склейка чанков
  domain/dictation-texts.ts # DictationText (title: string | null), state unconfirmed/draft,
                      # formatStatus idle/queued/running/ready/failed, переходы,
                      # DRAFT_SAVED_MESSAGE, нормализация title 0…200
                      # (DICTATION_TITLE_MAX_LENGTH, normalizeDictationTitle,
                      # DictationTitleTooLongError) и поискового запроса
  domain/title.ts     # нормализация названий книг и глав (1…200 символов)
  domain/word-count.ts# объём главы в словах, итог по книге
  domain/audio.ts     # MAX_VOICE_DURATION_SEC 3600, chunk 1…120 с, TTL 24 ч
  metrics/latency.ts  # p50/p95 по dictation_runs и фикстуре, цель 60 с
  ports/repositories.ts # контракты репозиториев: ownerId первым аргументом,
                        # api_requests, content_operations, recordings,
                        # semantic_embeddings (+ системная очистка по expires_at)
  ports/transaction.ts # SqlExecutor и TransactionRunner: одна транзакция операции
  ports/messaging.ts  # MessagingPort: сообщение, callback, файл, меню-кнопка
  ports/audio.ts      # AudioStoragePort: сохранить/удалить исходное аудио
  ports/asr.ts        # AsrPort: аудио + MIME → текст расшифровки; ASR_LANGUAGE
  ports/llm.ts        # LlmPort: formatTranscript и planEdit → EditPlan; PlanEditInput
                      # с необязательным paragraphIndex; переэкспорт типов
  ports/embeddings.ts # EmbeddingPort, EmbeddingError и машинные причины сбоя
  ports/export.ts     # ExportStoragePort: временный файл экспорта
  services/authors.ts # ensureAuthor по telegram_id, обновление профиля
  services/books.ts   # создание/список/переключение/удаление/переименование книг
  services/chapters.ts# главы, перестановка, активная глава, структура с объёмом,
                      # контекст экрана «Глава» (getChapterContext), appendToChapter
  services/sheet-append.ts # общее дописывание абзацев листа в главу
  services/audio.ts   # доступность аудио по TTL для ASR
  services/retention.ts # часовая очистка аудио/api_requests/записей по TTL;
                      # dictation_texts и pending_dictations не трогает
  services/intake.ts  # вход загрузки TMA и текста: лимиты, MIME, запись, TTL
  services/dictation.ts # голос TMA — только ASR → dictation_texts; текстовая
                      # диктовка → LLM → активная глава/pending, метрики
  services/dictation-texts.ts # список/поиск/переименование (rename, title 0…200,
                      # null)/детали/черновик/format/confirm/remove, владелец первым
                      # аргументом, подтверждение через CAS
  services/formatting-queue.ts # фоновая очередь: queued → running → ready/failed,
                      # LLM formatTranscript, аренда и рестарт
  services/recordings.ts # сессии/чанки записи, ASR, склейка части, finish,
                      # лимит 3600 с, текстовые заметки
  services/attachments.ts # POST /api/attachments и CAS-откат операций
  services/search.ts  # прямой и гибридный поиск по листам/главам/книгам, деградация
  services/semantic-index.ts # фоновая индексация эмбеддингов без блокировки записи
  services/semantic-search.ts # косинусный поиск по эмбеддингам владельца
  services/edits.ts   # правки: инструкция с проверкой области абзаца, TTL режима,
                      # план, подтверждение, отказ, undo — общий для HTTP API
  services/export.ts  # экспорт книги/главы/листа в Markdown/DOCX
  services/idempotency.ts # резервирование ключа, повтор, busy, освобождение
  services/session.ts # TMA-сессия: ensureAuthor + активные книга/глава
  services/router.ts  # тонкий bot-router: /start и /help, подсказки на старые
                      # callback/текст; голосовые — немедленный no-op (ADR-055)
  startup.ts          # planStartup: bot (токен + DATABASE_URL) или health-only
  adapters/audio/store.ts # AUDIO_DIR, имена UUID, файлы 0600, каталог 0700
  adapters/export/    # common.ts, markdown.ts, docx.ts, renderers.ts, store.ts —
                      # рендер и временные файлы экспорта 0600
  adapters/asr.ts     # ASR: Gemini + повтор + fallback Groq
  adapters/asr-http.ts # ASR-исходы попытки поверх общих HTTP-хелперов
  adapters/http.ts    # общие fetch с таймаутом, классификация 429/5xx, JSON
  adapters/llm.ts     # LLM: провайдер по умолчанию opencode-go, Gemini явно,
                      # paragraphIndex, повтор по бюджету p95
  adapters/llm-prompts.ts # PLAN_EDIT_SYSTEM_PROMPT (type, плоские операции),
                      # planEditUserPrompt (область абзаца),
                      # FORMAT_TRANSCRIPT_SYSTEM_PROMPT и EDIT_PLAN_RESPONSE_SCHEMA
  adapters/embeddings.ts # OpenAI-совместимый POST /embeddings, ключ в заголовке
  adapters/opencode/llm.ts # opencode-go chat/completions: formatTranscript/planEdit
  adapters/gemini/asr.ts, llm.ts, prompts.ts # Gemini адаптеры и промпты
  adapters/groq/asr.ts # Groq whisper-large-v3-turbo
  adapters/telegram/bot.ts, update.ts, messaging.ts (createTelegramMessagingPort,
                      # web_app-кнопки, меню-кнопка, sendDocument), texts.ts
scripts/
  migrate.ts          # npm run migrate
  latency.ts          # npm run latency: p50/p95 по dictation_runs или фикстуре
  copy-migrations.mjs # копирует SQL в dist при сборке
```

Тесты сервера — `test/*.test.ts`: `test/api-books.test.ts`,
`test/api-chapters.test.ts`, `test/api-chapter-text.test.ts`,
`test/api-dictation.test.ts`, `test/api-edits.test.ts`,
`test/api-edit-decisions.test.ts`, `test/api-dictation-texts.test.ts`,
`test/api-export.test.ts`, `test/api-search.test.ts`,
`test/api-semantic-search.test.ts`, `test/api-recordings.test.ts`,
`test/api-attachments.test.ts`, `test/api-chapter-move-to-book.test.ts`,
`test/api-chapter-to-sheet.test.ts`, `test/api-chapter-text-edit.test.ts`,
`test/api-dictation-text-edit.test.ts`, `test/formatting-queue.test.ts`,
`test/formatting-queue-restart.test.ts`, `test/embeddings-adapter.test.ts`,
`test/semantic-index.test.ts`, `test/migrations-sofia-desk.test.ts`,
`test/owner-isolation.test.ts`, `test/api-isolation-matrix.test.ts`,
`test/repository-ports.test.ts`, `test/schema-isolation.test.ts`,
`test/docs.test.ts`, `test/web-build.test.ts`, `test/config.test.ts`,
`test/edit-transaction-live.test.ts` (opt-in на `TEST_DATABASE_URL`) и др.
`test/helpers/*` — фейки портов, `initData`, loopback-сервер и `pg-mem`.

## Структура `web/`

```
web/
  index.html            # lang="ru", viewport-fit=cover, один тег официального Telegram SDK
  vite.config.ts        # root web, outDir dist, alias @contracts, proxy /api
  tsconfig.json         # strict + jsx react-jsx + DOM; проверяется `npm run lint`
  public/fonts/         # локальные woff2 Old Standard TT / PT Serif / Manrope и OFL
  src/
    main.tsx            # createRoot + стили tokens/global/components
    App.tsx             # адаптер/API-клиент, QueryClient, LampProvider,
                        # TelegramProvider, MicrophoneSessionProvider, RouterProvider,
                        # без initData/401 → «Откройте из бота» без запросов;
                        # ready/requestFullscreen, attached lifecycle микрофона
    paths.ts            # PATHS (home `/`, toc, drafts, dictation, export, search,
                        # chapter, chapterText/textParagraph, sheet, sheetEdit,
                        # edit/editParagraph, editPreview), LEGACY_PATHS,
                        # FALLBACK_PATH `/`, exportFromChapter/exportFromSheet/searchPath
    routes.tsx          # DeskLayout/DeskScreen на все канонические пути, guard
                        # невалидного UUID, редиректы /books*, /chapters/:id/dictate,
                        # /edits, /desk и *; старые отдельные экраны не маршрутизируются
    telegram/adapter.ts # единственное чтение window.Telegram.WebApp и мост
                        # __SOFIA_NATIVE__; initData, ownerScope, safeArea,
                        # viewportStableHeight, fullscreen, BackButton, события
    telegram/context.tsx# TelegramProvider/useTelegram; --safe-*/--viewport-stable-height;
                        # тему/data-theme/data-lamp не пишет
    theme/lamp.ts       # LampMode evening/daylight, DEFAULT_LAMP_MODE daylight,
                        # LAMP_STORAGE_KEY sofia.lamp.mode, data-lamp, localStorage
                        # с try/catch, fallback sessionStorage/память, theme-color
    theme/context.tsx   # LampProvider/useLampMode: resolveLampMode при монтировании,
                        # явная запись выбора, отсутствие сети
    media/microphoneSession.ts # общий на сеанс поток: ленивый один getUserMedia,
                        # переиспользование, сброс после track.onended/error,
                        # release при pagehide/размонтировании корня
    media/microphoneContext.tsx # MicrophoneSessionProvider/useMicrophoneSession
    media/recorder.ts   # MediaRecorder-порт: MIME по поддержке, 32 кбит/с, моно,
                        # без жёсткого автостопа 600 с; RecordingError
    media/segments.ts   # SegmentRecorder: первый сегмент 3–5 с (4 с), далее
                        # 15–25 с (20 с), допустимый чанк 1…120 с, тот же поток
    offline/outbox.ts   # OutboxStorage, IndexedDB sofia-desk-outbox + InMemory,
                        # OUTBOX_KINDS (audioChunk, textNote, chapterTextEdit,
                        # sheetTextEdit, attach, chapterToSheet, moveChapter,
                        # operationUndo), лимиты 200/100 МБ, ownerScope
    offline/outbox-queue.ts # OutboxQueue: владелец, смена владельца, fallback в память
    offline/operations.ts # разбор payload, порядок отправки, отправка всех видов,
                        # operationUndo → POST /api/operations/:operationId/undo
    offline/sync.ts     # OutboxSync: online/offline, экспоненциальный повтор, FIFO,
                        # конфликт 409/повтор/копирование, инвалидация кэшей
    api/client.ts       # X-Telegram-Init-Data, таймаут, ApiError, onUnauthorized
    api/context.tsx     # провайдеры ApiClient/Books/Chapters/Dictation/
                        # DictationTexts/Session/Edits/Export/Recordings/Search/Attachments
    api/query.ts        # queryKeys (session, books, structure, chapter, pending, edit),
                        # createAppQueryClient, сброс/повтор
    api/books.ts, chapters.ts, dictation.ts, dictation-texts.ts, edits.ts,
    api/export.ts, session.ts, upload.ts # контракты клиента: PATCH/DELETE книги и
                        # главы, тексты/черновики, правки, экспорт, XHR аудио,
                        # X-Edit-Paragraph-Index
    api/recordings.ts   # /api/dictation/recordings*, notes с Idempotency-Key
    api/attachments.ts  # POST /api/attachments и POST /api/operations/:id/undo
    api/search.ts       # GET /api/search?q=, ключ ["search", q]
    api/offline.ts      # пути/вызовы очереди: text, edits, attach, to-sheet,
                        # move-to-book, notes, retry/finish, undo
    components/         # презентационные: Badge/StatusBadge, Button, Card,
                        # ConfirmBar, Field, Header, Icon (SVG), OfflineBanner,
                        # Screen, States (EmptyState/ErrorState/Loading), Tabs/
                        # SegmentedTabs, Toast/ToastHost, Waveform (14 полос);
                        # без API, innerHTML и dangerouslySetInnerHTML
    desk/DeskScreen.tsx # единственный экран: постоянные зоны, подсказки, лупа/лампа,
                        # кнопка «Листы», микрофон, оверлеи, тосты, подтверждения
    desk/DeskOverlayStack.tsx # стек оверлеев: история sofiaDeskOverlayDepth,
                        # BackButton, top/closeTop/closeAll/replace/syncRouteStack,
                        # beforeClose/setHeaderAction/setTitle, focus-trap/aria
    desk/DeskSheet.tsx  # общая нижняя шторка .desk-overlay* (портал, фокус, Escape)
    desk/BookCloud.tsx, BookList.tsx, DeskBooks.tsx # облачко, список книг/глав,
                        # формы создания, long-press/контекстное меню, CRUD
    desk/InlineRename.tsx # общий инлайн-переименователь (книга/глава/лист)
    desk/SheetsRibbon.tsx # лента «Листы», группы дат, статусы, опрос, повтор,
                        # DESK_SHEET_FALLBACK_TITLE «Без названия»
    desk/SheetOverlay.tsx, ManualSheetEdit.tsx # лист, «Как сказал/Отформатировал»,
                        # правка листа CAS/409, удаление с подтверждением
    desk/ChapterOverlay.tsx, ManualChapterEdit.tsx # глава, абзацы, ручная правка, CAS
    desk/AiEditOverlay.tsx # ИИ-правка «Голосом/Текстом», До/После, apply/reject/undo
    desk/AttachPicker.tsx, attachFlow.ts, attachCache.ts # «Куда прикрепить лист?»,
                        # POST /api/attachments, тост-отмена через undo
    desk/ExportSheet.tsx # «Отправить в чат»: книга/глава/лист, Markdown/DOCX
    desk/SearchOverlay.tsx # поиск: чипы, группы, тег «по смыслу», деградация
    desk/RecordSheet.tsx # шторка записи «Новая запись»: голос/текст, сегменты,
                        # живая расшифровка, пауза/Готово, 20/60 минут, восстановление
    desk/record-uploads.ts # очередь сегментов (audioChunk), порядок part→chunk,
                        # retry ASR, серверный chunk
    desk/record-session.ts # sessionStorage sofia.desk.recording {ownerScope, recordingId}
    desk/offline.tsx    # DeskOfflineProvider/useDeskOffline: плашка, тосты, run,
                        # конфликты, смена владельца, retryStorage
    desk/OutboxConflictBar.tsx # конфликт очереди: Повторить/Скопировать/Убрать
    desk/DropDeleteConfirm.tsx, useDeskToast.tsx, useReturnFocus.ts,
    desk/focusFallback.ts # подтверждение удаления, тост, возврат/fallback фокуса
    desk/routeState.ts  # parseDeskRoute, guard UUID, paragraphIndex, ?q=, export query
    desk/sheetFormat.ts # подзаголовки/варианты листа
    desk/bookCache.ts, sheetCache.ts, chapterCache.ts, attachCache.ts,
    desk/actionCache.ts # кэши TanStack Query после мутаций
    desk/sheetDropActions.tsx, chapterDropActions.tsx, bookDropActions.tsx
                        # drop-действия: лист, глава, книга; подтверждения и undo
    desk/drag/          # dragGeometry.ts (8 px, 520 мс, ghost −46 px, зоны,
                        # ручка ⋮⋮), DeskDragContext.tsx, DragLayer.tsx, useDeskDrag.ts,
                        # types.ts, index.ts
    desk/index.ts       # публичные экспорты desk-модулей
    screens/            # OpenFromBotScreen.tsx; BooksScreen.tsx/ChaptersScreen.tsx/
                        # EditScreen.tsx/EditPreviewScreen.tsx — тонкие реэкспорты DeskScreen
    styles/tokens.css   # «Рукопись»: Бумага daylight (по умолчанию) и Свеча evening под
                        # data-lamp, локальные @font-face, токены, --focus-ring,
                        # --transition-base, --motion-*, safe-area, 44px
    styles/global.css   # типографика, фон, :focus-visible, prefers-reduced-motion
    styles/components.css # компоненты, .desk-overlay*, шторки, все зоны/оверлеи,
                        # keyframes, reduced-motion, pre-wrap без обрезки
    styles/tokens.test.ts # контракты: обе палитры data-lamp, контраст WCAG,
                        # шрифты/локальность, safe-area, 44px, reduced-motion, каскад
    lib/books-cache.ts, edit-chapter.ts, errors.ts, export-filename.ts,
    lib/paragraphs.ts, use-long-press.ts, uuid.ts, validation.ts, words.ts
                        # кэш активной книги, подсказка возврата, ошибки, имя файла,
                        # абзацы, long-press, UUID, валидация, объём слов
    test/setup.ts       # jsdom, jest-dom, cleanup, гигиена
    test/hygiene.ts     # обёртки таймеров/XHR/MediaRecorder/fetch, сброс QueryClient,
                        # data-lamp, localStorage/sessionStorage, theme-color,
                        # фейковые часы, провал на console.error
    test/hygiene.test.ts # проверка самой гигиены
    test/fakes.ts, session.ts, dictation-fakes.ts, drafts-fakes.ts,
    test/edit-fakes.ts, record-fakes.tsx, search-fakes.ts, desk-actions-fakes.ts,
    test/desk-drop-fakes.ts, desk-touch-helpers.ts, chapter-fakes.ts,
    test/chapter-drop-helpers.tsx # фейки API/Telegram/микрофона для компонентных тестов
    test/ui-gates.test.tsx # зоны/оверлеи, состояния, отсутствие initData/ownerId
                        # в DOM/консоли, состав макета, запреты innerHTML/терминов
    test/e2e-harness.tsx, e2e-helpers.ts # in-process e2e: живой HTTP-сервер на pg-mem,
                        # loopback fetch с Origin, фейковые ASR/LLM/Telegram,
                        # MemoryRouter на боевых маршрутах DeskScreen
    test/e2e-main.test.tsx, e2e-dictation.test.tsx, e2e-edits.test.tsx,
    test/e2e-isolation.test.tsx, e2e-bot.test.tsx, e2e-drafts.test.tsx,
    test/e2e-drafts-edge.test.tsx, e2e-drafts-ui.test.tsx, e2e-navigation.test.tsx,
    test/e2e-toc.test.tsx, e2e-deletion.test.tsx, e2e-chapter-actions.test.tsx,
    test/e2e-desk-actions.test.tsx, e2e-drag.test.tsx, e2e-manual-edits.test.tsx,
    test/e2e-offline.test.tsx, e2e-record-chunks.test.tsx, e2e-search.test.tsx
```

Ключевые модули: `web/src/api/dictation-texts.ts`,
`web/src/desk/DeskScreen.tsx`, `web/src/desk/DeskOverlayStack.tsx`,
`web/src/desk/DeskSheet.tsx`, `web/src/desk/InlineRename.tsx`,
`web/src/desk/RecordSheet.tsx`, `web/src/desk/AiEditOverlay.tsx`,
`web/src/media/microphoneSession.ts`, `web/src/media/microphoneContext.tsx`,
`web/src/offline/outbox.ts`, `web/src/offline/operations.ts`,
`web/src/theme/lamp.ts`; все пути перечислены в дереве выше и существуют.

Компонентные тесты лежат рядом с модулями (`desk/*.test.tsx`,
`media/*.test.ts`, `theme/*.test.ts(x)`, `offline/*.test.ts`,
`api/*.test.ts`, `lib/*.test.ts`, `styles/tokens.test.ts`,
`telegram/*.test.ts(x)`, `screens/*.test.tsx`, `App.test.tsx`,
`routes.test.tsx`). Сквозные e2e — `web/src/test/e2e-*.test.tsx` (включая
`web/src/test/e2e-drafts.test.tsx` и `web/src/test/ui-gates.test.tsx`) и
серверные `test/e2e.test.ts`/`test/e2e-sofia-desk.test.ts`; внешние вызовы в
них фейковые, SQL на `pg-mem`, секреты и тексты рукописей не логируются.

Экраны и компоненты получают Telegram-данные только через `TelegramContext`,
не импортируют Telegram SDK и не используют `innerHTML`/
`dangerouslySetInnerHTML`; тексты интерфейса на русском. `web/dist/` собирается
`vite build`, указан в `web/.gitignore`/`app/.gitignore`, раздаётся сервером из
`TMA_STATIC_DIR` (по умолчанию `./web/dist`). Тесты UI — `web/src/**/*.test.ts(x)`
(проект `web` в `vitest.config.ts`), исходники и границы адаптера —
`test/web-build.test.ts` (имена и характерные значения секретов, импорты
Telegram SDK и `initData`; тег официального SDK в `web/index.html` — ровно один), а настоящий `vite build` со сканом бандла входит в
`npm test` (`SOFIA_TEST_BUILD=1`); `npm run test:build` запускает только этот
гейт. `npm run build` собирает backend и UI, `npm run lint` проверяет оба
`tsconfig`, `npm run build:web`/`npm run dev:web` работают только с UI.

### Исторические описания экранов (спеки 003/007/008)

Прежние отдельные экраны «Книги», «Главы», «Глава», «Диктовка», «Черновики»,
«Правка главы», «Предпросмотр правки», «Экспорт» и оболочка с меню-переплётом
удалены на cutover T-033; их описания из спек 003/007/008 не описывают
текущее поведение. Актуальная структура — правила выше, `README.md` и
`specs/011-sofia-desk/`. Прежние тестовые обвязки `dictation-render`,
`drafts-render`, `edit-render` заменены общими фейками и `e2e-harness`.

## Команды

```sh
npm ci                 # установка по package-lock.json (сервер и UI)
cp .env.example .env   # локальный .env из шаблона; значения заполняются локально
npm run dev            # tsx src/index.ts; HTTP-сервер на HOST:APP_PORT → PORT → 3000
npm run dev:web        # Vite UI на 127.0.0.1:5173 с proxy /api → 127.0.0.1:3000
npm run build          # build:backend (tsc + SQL в dist/) + build:web (vite build → web/dist)
npm run build:web      # только UI: vite build web
npm start              # node dist/index.js (после build)
npm test               # SOFIA_TEST_BUILD=1 vitest run: проекты node, web и build,
                       # скан бандла; без сети, токенов и .env
npm run test:build     # только гейт сборки: vite build во временный каталог + скан
npm run lint           # tsc --noEmit + tsc -p web/tsconfig.json
npm run migrate        # применить миграции (нужен DATABASE_URL)
npm run latency        # p50/p95 по dictation_runs или --fixture <json>, цель 60 с
```

- `npm run dev` без `TELEGRAM_BOT_TOKEN` и `DATABASE_URL` работает в режиме
  health-only: `GET /health` 200, `/ready` 503, `/api` 503 `tma_unavailable`.
  Long polling запускается, только когда заданы и токен бота, и база;
  миграции применяются до HTTP-сервера. Бот (T-017 спеки 003, T-007 спеки 007) —
  только вход в TMA: `/start` даёт inline-кнопку `web_app` «Открыть TMA» с
  `TMA_PUBLIC_URL` и меню-кнопку (`setChatMenuButton`), `/help` и старые
  команды/callback дают подсказку, голосовые обновления — немедленный no-op
  без ответа и без вызовов ASR/LLM/сервисов (ADR-029, ADR-055). Бот игнорирует голосовые сообщения; голосовая диктовка живёт только в TMA.
- TMA-сервер: `/health` и `/ready` (`db: "ok"` после применённых миграций),
  проверка `initData` (`HMAC-SHA256`, `timingSafeEqual`, `auth_date`,
  `X-Telegram-Init-Data`) и `Origin` на каждом запросе, `401`/`403`/`503
  tma_unavailable`, JSON API под `/api`, статика с SPA-fallback и заголовками
  безопасности; тела JSON ≤ 64 КиБ, аудио ≤ 20 МБ, таймауты чтения 90/180 с;
  в access-логах нет `initData`, текстов, названий и ключей.
- Идемпотентность: `IDEMPOTENT_ROUTES` перечисляет создающие/изменяющие
  маршруты (книги, главы, правки, прикрепления, undo, запись/чанки/заметки,
  тексты/черновики, правки ИИ, экспорт); `Idempotency-Key` обязателен, повтор
  возвращает сохранённый ответ, параллельный дубль — `409 busy`, таблица
  `api_requests` с TTL 24 ч и очисткой retention. `DELETE /api/books/:bookId` и
  `DELETE /api/chapters/:chapterId` идут без `Idempotency-Key`, отвечают `204`,
  каскадно/перенумеровывают `0…N-1` и сохраняют черновики.
- Внешние провайдеры по умолчанию: Groq ASR и opencode-go LLM; Gemini —
  явный `ASR_PROVIDER=gemini`/`LLM_PROVIDER=gemini`, `GEMINI_API_KEY` не нужен
  по умолчанию. Эмбеддинги опциональны (`EMBEDDINGS_*`), при отключении/сбое
  поиск деградирует до прямого.
- Миграции `007_audio_duration_limit.sql` (`duration_sec` 0…3600),
  `008_recording.sql` (сессии/чанки записи), `009_content_operations.sql`
  (обратимые операции, TTL 24 ч), `010_semantic_embeddings.sql` (векторы без
  текста) аддитивны и совместимы с `pg-mem`; retention чистит аудио,
  `api_requests`, истёкшие сессии, но не удаляет листы/книги/главы.

## Документация

- `README.md` — единственная инструкция запуска: требования (Node.js 22,
  Postgres 16), `npm ci`, `cp .env.example .env`, `npm run migrate`,
  `npm run dev`, `npm test`, `npm run lint`, long polling/health-only, env,
  TTL аудио 24 ч, лимиты части 3600 с, чанки 1…120 с, экспорт Markdown/DOCX,
  очистка временных файлов, troubleshooting, TMA-туннель (cloudflared/ngrok),
  портируемость (`TelegramContext`, `window.__SOFIA_NATIVE__`), пилотный
  чек-лист US-1…US-7 с чекбоксами и ручная проверка DOCX в LibreOffice Writer.
  Ручной чек-лист владельца заморожен SHA-256 (`OWNER_CHECKLIST_SHA256` в
  `test/docs.test.ts`) и при задачах разработки не меняется.
- `deploy/README.md` — DNS, BotFather, HTTPS, Compose, `/health`/`/ready`,
  логи, бэкап, обновление и откат TMA → бот. `deploy/phone/README.md` — стенд
  на Linux-телефоне без контейнеров: Node.js 22+, Postgres 16+ нативно,
  `cloudflared`, env `0600` (`deploy/phone/.env`), операции `stand.sh`, quick
  tunnel и меню-кнопка, VPN для Groq вне кода, troubleshooting и ручной
  чек-лист. Шаблон env — `deploy/phone/.env.example`; `app/.env.example`
  остаётся полным шаблоном переменных `src/config.ts`.
- `specs/002-mvp/plan.md` — архитектура и стек (§2–§3), схема/изоляция (§4),
  конфигурация (§6), лимиты и p95 (§7), гейты (§8). `specs/003-tma/plan.md`,
  `007-dictation-drafts/plan.md`, `008-ui-fixes-and-polish/plan.md`,
  `009-tma-prototype-redesign/plan.md`, `011-sofia-desk/plan.md`,
  `012-sofia-desk-fixes/`, `013-sofia-desk-simplify/`,
  `014-desk-drag-and-session-fixes/` фиксируют контракты и решения; ADR —
  `memory/decisions/`, индекс — `memory/MEMORY.md`. Ключевые принятые ADR
  текущего состояния: ADR-082…ADR-084 (поиск/название/область правки/тема),
  ADR-101…ADR-108 (офлайн-очередь, «Стол», оверлеи, drag), ADR-109
  (`operationUndo` и cutover-долг), ADR-110 (один layout и UUID guard),
  ADR-111/112 (DeskSheet и удаление legacy-шторок), ADR-114 (фолбэк «Без
  названия»), ADR-116 (хранение лампы на устройстве), ADR-117 (drag за ручку).
- `.env.example` содержит все переменные `src/config.ts` с пустыми
  значениями; полноту проверяет `test/config.test.ts`. Секретов, токенов,
  строк подключения и текстов рукописей в документации, шаблонах, логах и
  коммитах нет.
- `test/docs.test.ts` проверяет скрипты, пути актуальной документации,
  env-ключи, маршруты, контракты и разделы-контракты, а не прозу: команды
  запуска, long polling/health-only, TTL/лимиты, `no-store`/SPA-fallback,
  troubleshooting, чекбоксы пилота, DOCX в LibreOffice Writer, новые маршруты
  `/api/dictation/texts*`, `/api/dictation/recordings*`,
  `/api/attachments`, `/api/operations/:operationId/undo`, `/api/search`,
  `DELETE`-маршруты, `PATCH /api/books/:bookId`,
  `PATCH /api/dictation/texts/:textId`, правку абзаца (`paragraphIndex`/
  `X-Edit-Paragraph-Index`, `400 invalid_paragraph`, `422 scope_violation`),
  правило обёртки плана (`PLAN_EDIT_SYSTEM_PROMPT`, `parseModelEditPlan`,
  `type`), темы «Бумага»/«Свеча»/`data-lamp`, маршруты и оверлеи «Стола»,
  ADR-029/ADR-057 и неизменность чек-листа владельца.
- При изменении команд, env, лимитов или контрактов обновляйте
  `README.md`/`AGENTS.md` и `test/docs.test.ts` в той же задаче: `npm test`
  должен падать, если документация разошлась с кодом.

## Правила

- Секреты и ключи — только через env / локальный `.env`; в код, тесты, фикстуры,
  логи и коммиты не попадают. `src/config.ts` — единственная точка чтения env;
  ошибки конфига не печатают значения.
- Внешние вызовы (Telegram, LLM/ASR, эмбеддинги, хранилище) держать за
  адаптерами и мокать в тестах: гейты цикла и `npm test` работают без сети и
  токенов. Домен не импортирует `http/`, `web/`, React, grammY и Telegram
  WebApp; HTTP-слой не содержит бизнес-логики, grammY — только в
  `adapters/telegram/`.
- Тесты лежат в `test/` (`*.test.ts`) и `web/src/**/*.test.ts(x)`; каждый
  закрывает серверы, пулы, таймеры и временные каталоги. SQL — `pg-mem`,
  внешние порты — фейки, live-тесты — opt-in `TEST_DATABASE_URL`. Гигиена
  `web/src/test/setup.ts`/`hygiene.ts` падает на оставшихся таймерах/XHR/
  `console.error` и сбрасывает `data-lamp`, `localStorage`/`sessionStorage`,
  `theme-color` и QueryClient; `web/src/test/hygiene.test.ts` проверяет её.
- Изоляция по владельцу: методы репозиториев принимают `ownerId` первым
  аргументом; чужой/несуществующий объект даёт одинаковый `404 not_found` в
  HTTP и `null`/`false` в репозитории; DTO не содержат `ownerId`; в логах нет
  текстов, названий, `initData`, ключей и аудио. Это проверяют
  `test/owner-isolation.test.ts`, `test/api-isolation-matrix.test.ts`,
  `test/schema-isolation.test.ts` и `test/repository-ports.test.ts`.
- Активные книга/глава живут в `author_settings.active_book_id` и
  `book_settings.active_chapter_id`, а не в памяти процесса; выбор переживает
  рестарт, `on delete set null` сбрасывает его при удалении. Объём слов —
  `domain/word-count.ts`; `getChapterContext` отдаёт полный текст главы без
  обрезки и `activeChapterId` книги.
- API книг/глав/текста: `/api/books`, `/api/books/:bookId/chapters`,
  `/api/chapters/:chapterId`, `/api/chapters/:chapterId/move`,
  `/api/chapters/:chapterId/activate`, `activeBookId`, `activeChapterId`,
  `totalWords`, `wordCount`, `400 validation_error`, `404 not_found`,
  `book_settings`, `author_settings`; DTO и схемы — `apiChapterTextSchema`,
  `chapterTextResponseSchema`, `chapterTitleRequestSchema`,
  `chapterStructureSchema`. Обработчики — `handlers/books.ts`,
  `handlers/chapters.ts`, `handlers/dictation-texts.ts`,
  `handlers/export.ts`, `handlers/attachments.ts`, `handlers/recordings.ts`,
  `handlers/search.ts`.
- Голос TMA (`POST /api/dictation/audio`) — только ASR → `dictation_texts`
  (`unconfirmed`/`draft`, `formatStatus` `idle/queued/running/ready/failed`);
  `dictation_texts` бессрочно, `pending_dictations` (TTL 60 мин) остаётся только
  для текстовой диктовки. `FormattingQueue` (`services/formatting-queue.ts`)
  форматирует в процессе; подтверждение `raw`/`formatted` идёт через CAS
  `appendToChapter`; удалённая/отсутствующая цель → `draft_saved`;
  `format_not_ready`/`chapter_busy` → `409`. Поток `/api/dictation/texts*`
  сохраняет `POST /api/dictation/texts/:textId/format`,
  `POST /api/dictation/texts/:textId/draft`,
  `POST /api/dictation/texts/:textId/confirm`,
  `DELETE /api/dictation/texts/:textId`, статусы `appended`/`draft_saved`,
  `empty_result`, `unconfirmed`/`draft`, схемы `dictationAudioResponseSchema`,
  `dictationTextsListResponseSchema`, `dictationTextDetailResponseSchema`,
  `dictationTextFormatResponseSchema`, `dictationTextDraftResponseSchema`,
  `dictationTextConfirmRequestSchema`, `dictationTextConfirmResponseSchema`,
  миграцию `005_dictation_texts.sql` и ADR-055.
- Правки ИИ: `POST /api/edits/text|audio`, `GET /api/edits/:editId`,
  `POST /api/edits/:editId/apply`, `POST /api/edits/:editId/reject`,
  `POST /api/edits/undo`, `GET /api/edits/pending`/`/api/dictation/pending`;
  ошибки `asr_failed`, `llm_failed`, `edit_stale`, `edit_already_decided`,
  `chapter_changed`, `nothing_to_undo`, `no_active_chapter`, `409 busy`,
  `restoredWords`; схемы `editPreviewResponseSchema`, `editApplyResponseSchema`,
  `editRejectResponseSchema`, `editUndoResponseSchema`,
  `editInstructionRequestSchema`. `PLAN_EDIT_SYSTEM_PROMPT` требует плоскую
  операцию с обязательным `type` (`shorten_paragraph`, `move_block`,
  `delete_last`, `replace_text`), `parseModelEditPlan`/`modelEditPlanSchema`
  разбирают только однозначную обёртку `{"<тип>": {…}}`, строгая схема —
  `domain/edit-plan.ts`; `domain/edit-preview.ts` считает фрагмент.
  `planEditUserPrompt` и `validateEditParagraphScope` ограничивают область
  абзаца; Аи-правка активирует книгу и главу до запроса.
- Экспорт: `POST /api/export` (`exportRequestSchema`/`exportResponseSchema`,
  `Idempotency-Key`, цели book/chapter/sheet, Markdown/DOCX, `empty-book`,
  `export_failed`, `409 busy`/`404 not_found`), `handlers/export.ts`,
  `test/api-export.test.ts`; файл уходит в личный чат через
  `MessagingPort` (`createTelegramMessagingPort`), байты не возвращаются в UI.
- Ручные правки и обратимые операции: `deleteBook`/`deleteChapter`
  (`DELETE /api/books/:bookId` и `DELETE /api/chapters/:chapterId`, `204`, без
  `Idempotency-Key`), `PATCH /api/chapters/:chapterId/text`
  и `PATCH /api/dictation/texts/:textId/text` с `expectedText`/
  `expectedUpdatedAt`, `Idempotency-Key`, `409 chapter_changed`/
  `sheet_changed`, пустой абзац удаляется, пустой лист запрещён; `POST
  /api/chapters/:chapterId/move-to-book`, `POST /api/chapters/:chapterId/to-sheet`,
  `POST /api/attachments`, `POST /api/operations/:operationId/undo` —
  идемпотентные операции со снимками `before/after` в `content_operations`
  (TTL 24 ч), `409 undo_conflict`/`undo_expired`/`already_undone`, каскадная
  перенумерация `0…N-1`, сохранность черновиков; `POST /api/dictation/recordings`,
  `GET /api/dictation/recordings/:id`, `.../chunks`, `.../retry`,
  `.../parts/:part/finish` (1…3600 с, `400 part_too_long`),
  `.../finish`, `POST /api/dictation/notes`.
- Чанковая запись: `X-Recording-Part`, `X-Chunk-Index`,
  `X-Chunk-Duration-Sec`, `X-Part-Elapsed-Sec`; сегменты 1…120 с, первый
  короткий; текст части пересобирается из `recognized`-чанков в порядке
  `chunk_index`; ошибка ASR оставляет `failed` с аудио до TTL и повторяется
  `.../retry`; на 3600 с часть получает заголовок «Запись · часть N» и
  следующая начинается без заголовка (в UI — «Без названия»); 20-минутное
  напоминание, ошибка микрофона с «Повторить», отсутствие «10 минут» и
  автостопа 600 с проверяются тестами.
- Безопасность/гигиена: `innerHTML` и `dangerouslySetInnerHTML` запрещены;
  `window.Telegram.WebApp` читает только `web/src/telegram/adapter.ts`; SDK
  только в `web/src/telegram/`; `initData`/`ownerId` не попадают в DOM/консоль/
  URL/логи; в клиентский бандл не попадают `TELEGRAM_BOT_TOKEN`,
  `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENCODE_GO_API_KEY`,
  `OPENCODE_GO_SESSION`, `DATABASE_URL` и значения `initData` — это
  проверяет `test/web-build.test.ts` по исходникам и настоящей сборке;
  `web/dist/` не коммитится.
- Демо-константы/запрещённые термины («дневник», «Черновики», «До 10 минут»,
  «демо: 7-я минута», «демо: 25 минут») в UI «Стола» отсутствуют; `ui-gates`
  проверяет состав зон/оверлеев, русские тексты, фокус, отсутствие утечек и
  `innerHTML`, а `tokens.test.ts` — палитры, контраст, локальные шрифты,
  тач-цели, `prefers-reduced-motion` и каскад.
