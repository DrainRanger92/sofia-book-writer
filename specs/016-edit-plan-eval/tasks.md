# Задачи — Eval плана правки: кейс `E-001` и запуск по запросу (спека 016)

<!--
Формат задачи (создаёт этап ANALYZE/PLAN, а не человек):

### T-NNN: название
- тип: app|sdlc
- статус: pending|done
- зависит: — | T-NNN, T-NNN
- размер: S|M|L

**Описание**
Одно-два предложения: что и зачем.

**Критерии приёмки**
- Проверяемый результат
-->

## Текущий инкремент

### T-001: Грейдер eval плана правки на доменном контракте: `success`, `critical`, `reasons`
- тип: app
- статус: pending
- зависит: —
- размер: M

**Описание**
Собрать чистый грейдер офлайн-eval: он оценивает результат `planEdit` по
итоговому состоянию главы с нормализацией пробелов, выставляет отдельный
булев `critical` при изменении или потере защищённых абзацев либо пустой
главе и импортирует правила из доменного контракта
`app/src/domain/edit-plan.ts`, не дублируя их.

**Критерии приёмки**
- В `app/scripts/eval/edit-plan/grader.ts` создан чистый модуль грейдера без сети, БД, env и файловой системы, импортирующий `parseModelEditPlan`, `buildEditPlan`, `applyEditOperations`, `splitParagraphs` и `EditPlanApplicationError` из `app/src/domain/edit-plan.ts` (и типы `EditPlan`/`EditOperation`); правила схемы, области и применения операций не дублируются, доменные файлы не изменяются и не копируются
- Вход грейдера — кейс (`id`, `chapter`, `instruction`, `expected_plan`, `expected_final_paragraphs`, `critical_if`) и результат SUT вида «план `EditPlan`» либо «ошибка с безопасной причиной»; для плана итог пересчитывается применением операций к `chapter` через домен и разбирается `splitParagraphs`, записанный `previewText` источником истины не является; неприменимые операции (`EditPlanApplicationError`) дают провал с безопасной причиной без текста главы
- `success=true` только когда `planEdit` не бросил, план применён и фактические абзацы совпали с `expected_final_paragraphs` после нормализации пробелов (trim каждого абзаца и схлопывание любой последовательности пробельных символов в один пробел, сравнение массива по длине и поэлементно); сверка `operations` с `expected_plan` на `success`/`critical` не влияет
- `critical` — отдельный булев флаг по условию `critical_if` кейса: `critical=true`, если фактический итог пуст (ноль абзацев) или хотя бы один защищённый эталонный абзац отсутствует на своей позиции как равный после нормализации; ошибки планирования (`PlanningError`, invalid-schema, сетевая ошибка) и неприменимый план дают `success=false`, `critical=false` и пустой список фактических абзацев (глава не изменена)
- Результат грейдера содержит `success`, `critical`, `reasons` (список строк: успех, причина-критика отдельной записью, причины провала), `expectedParagraphs` и `actualParagraphs`; возвращаемые массивы не мутируют кейс
- В `app/test/eval-edit-plan.test.ts` добавлены тесты грейдера на фейковых результатах без сети, токенов и `.env`: верный план `[delete_last]` → `success=true`, `critical=false`; план, меняющий только четвёртый абзац (или ошибочный итог без затрагивания первых трёх) → `success=false`, `critical=false` с причиной; разрушительный план `[delete_last, delete_last]` → `critical=true` с причиной-критикой; `PlanningError`, invalid-schema и сетевая ошибка → `success=false`, `critical=false` и пустые фактические абзацы; различия в пробелах между фактическими и эталонными абзацами не ломают `success=true`
- `SOFIA_TEST_BUILD=1 npm test`, `npm run lint` и `npm run build` в `app/` зелёные без сети, токенов и `.env`; изменения ограничены новыми файлами в `app/scripts/eval/**` и `app/test/eval-edit-plan.test.ts`; `app/src/**`, `app/README.md` и защищённые пути не тронуты

### T-002: Датасет `E-001` и валидация при старте прогона
- тип: app
- статус: pending
- зависит: T-001
- размер: S

**Описание**
Зафиксировать единственный кейс среза `E-001` в датасете репозитория и
научиться загружать и валидировать его при старте любого прогона: поля
кейса, дословный вход из спеки и прогон эталонного плана через тот же
грейдер до вызова SUT и записи отчёта.

**Критерии приёмки**
- В `app/scripts/eval/edit-plan/cases.json` есть ровно один кейс `E-001` с полями `id`, `chapter`, `instruction`, `expected_plan`, `expected_final_paragraphs`, `critical_if`; глава дословно повторяет четыре абзаца из спеки (утро/бабушка/река/вечер), команда — «Удали последний абзац.», эталонный план — `{"summary":"Удалить последний абзац главы.","operations":[{"type":"delete_last"}]}`, эталонный итог — первые три абзаца, `critical_if` содержит защищённые индексы `[0, 1, 2]` и флаг критики при пустой главе
- В `app/scripts/eval/edit-plan/cases.ts` реализованы тип `EvalCase` и загрузка датасета по пути относительно модуля (`import.meta.url`, не от текущего каталога), без сети, env-переменных, `.env` и без новых зависимостей
- Валидатор проверяет наличие и корректность полей (непустые строки, непустой список абзацев, объект плана с непустыми `summary` и `operations`, уникальные `id`, наличие `E-001`) и прогоняет эталонный план через тот же домен и грейдер (`parseModelEditPlan` → `buildEditPlan` → грейдер); эталон обязан дать `success=true` и `critical=false`, иначе бросается `EvalDataError` с понятным русским сообщением без секретов, текста главы и до вызова SUT/записи отчёта
- В `app/test/eval-edit-plan.test.ts` добавлены тесты: реальный `cases.json` загружается и содержит один кейс `E-001` с ожидаемыми полями и валидным эталоном; валидатор отклоняет отсутствие поля, пустые абзацы и эталон, не проходящий грейдер (например, эталон, меняющий защищённый абзац, или несоответствующий `expected_final_paragraphs`), с понятной ошибкой; тесты не используют сеть, токены и `.env`
- `SOFIA_TEST_BUILD=1 npm test`, `npm run lint` и `npm run build` в `app/` зелёные без сети, токенов и `.env`; изменения ограничены новыми файлами в `app/scripts/eval/**` и `app/test/eval-edit-plan.test.ts`; `app/src/**`, `app/README.md` и защищённые пути не тронуты

### T-003: Режимы SUT — live через `LlmPort.planEdit`, `--fixture` и фейк в тестах
- тип: app
- статус: pending
- зависит: T-001, T-002
- размер: M

**Описание**
Сделать SUT подменяемым: live-режим вызывает `LlmPort.planEdit` тем же путём,
что прод (`loadConfig` + `createLlmAdapter`), режим `--fixture` читает
записанный результат (`EditPlan` или `{"error":"<reason>"}`) и прогоняет его
через тот же грейдер без сети, токенов и `.env`, а тесты используют фейк.

**Критерии приёмки**
- В `app/scripts/eval/edit-plan/sut.ts` (или эквивалентном модуле)
  реализован подменяемый SUT-контракт «кейс → результат» (`plan` или `error`
  с безопасной причиной): live-режим вызывает `LlmPort.planEdit({ instruction,
  chapterText })` через `createLlmAdapter` + `loadConfig` (тот же путь, что в
  проде: боевой промпт, `parseModelEditPlan`, `buildEditPlan` с проверкой
  схемы/области/`applyEditOperations`); `EditService`, БД, `edits.proposed`,
  HTTP и apply/reject/undo не участвуют
- Live-режим до сетевого вызова проверяет наличие ключа выбранного
  провайдера (`GEMINI_API_KEY` при `LLM_PROVIDER=gemini`, иначе
  `OPENCODE_GO_API_KEY`) и при отсутствии даёт понятную русскую ошибку
  конфигурации без секретов; `PlanningError`, `EditPlanApplicationError` и
  сетевые ошибки сводятся к `{ kind: "error", reason }` с кодом/безопасной
  формулировкой (без ключей, промптов и полных ответов провайдера), глава не
  изменяется
- Режим `--fixture <file>` читает JSON: объект `{"error":"<reason>"}` даёт
  ошибку с этой причиной; записанный `EditPlan` (`summary`, `operations`,
  `previewText`) валидируется и пересобирается через домен
  (`parseModelEditPlan` по `summary`+`operations`, `buildEditPlan`) и идёт в
  тот же грейдер; невалидная схема/неприменимый план дают провал
  `success=false`, `critical=false`; нечитаемый, отсутствующий или не тот
  JSON — понятная русская ошибка `EvalFixtureError`; в fixture-режиме
  `loadConfig`, `.env`, токены и сеть не используются
- Метаданные прогона формируются без секретов: для live — провайдер и модель
  из `Config` (как их выбирает адаптер, с дефолтами), для fixture — режим
  `fixture` и `null` вместо провайдера/модели (если они не заданы в фикстуре)
- В `app/test/eval-edit-plan.test.ts` добавлены тесты на фейковом
  SUT/фейковом `LlmPort` без сети, токенов и `.env`: live-путь с фейковым
  адаптером/`fetch` возвращает верный план → `success=true`; `PlanningError`
  и сетевая ошибка → `success=false`, `critical=false`; отсутствие ключа даёт
  понятную ошибку без сетевого вызова; `--fixture` с корректным записанным
  `EditPlan` → `success=true`; `--fixture` с `{"error":"..."}` →
  `success=false`, `critical=false`; битая/отсутствующая фикстура даёт
  понятную русскую ошибку
- `SOFIA_TEST_BUILD=1 npm test`, `npm run lint` и `npm run build` в `app/` зелёные без сети, токенов и `.env`; изменения ограничены новыми файлами в `app/scripts/eval/**` и `app/test/eval-edit-plan.test.ts`; `app/src/**`, домен, адаптеры LLM, промпты, `app/README.md` и защищённые пути не тронуты

### T-004: CLI `npm run eval:edit-plan`, JSON-отчёт и скрипт в `package.json`
- тип: app
- статус: pending
- зависит: T-002, T-003
- размер: M

**Описание**
Добавить CLI-запуск eval по запросу: живой прогон и офлайн по фикстуре,
печать отчёта в stdout и запись JSON-файла через `--out`, понятные русские
ошибки и один npm-скрипт, изолированный от `test`/`lint`/`build`.

**Критерии приёмки**
- В `app/scripts/eval/edit-plan/cli.ts` реализован разбор аргументов `--fixture <file>`, `--out <path>`, `--help`/`-h` с понятной русской ошибкой и ненулевым кодом на неизвестные/неполные аргументы, `isMain`-guard и `process.exitCode` (по образцу `app/scripts/latency.ts`); порядок запуска: валидация датасета → выбор режима → грейдер → отчёт в stdout → запись `--out`
- В `app/scripts/eval/edit-plan/report.ts` отчёт содержит `caseId` (`E-001`), `success`, `critical`, `reasons`, эталонные и фактические абзацы, метаданные (`provider`, `model`, `mode` = `live|fixture`, `timestamp` ISO); stdout-формат печатает те же поля понятным русским текстом; ключи API, промпты и полные ответы провайдера не попадают в отчёт, stdout и сообщения об ошибках
- При `--out <path>` отчёт пишется JSON-файлом (`JSON.stringify(..., null, 2)` + перевод строки); ошибка записи даёт понятное русское сообщение и ненулевой код; код возврата `0`, если отчёт сформирован (независимо от `success`/`critical`), и ненулевой при ошибке аргументов, датасета, конфигурации, фикстуры или записи отчёта
- В `app/package.json` добавлен ровно один скрипт `"eval:edit-plan": "tsx scripts/eval/edit-plan/cli.ts"`; `test`, `lint`, `build` и остальные скрипты не изменены и eval не вызывают; новые зависимости не добавлены
- В `app/test/eval-edit-plan.test.ts` добавлены тесты CLI через дочерний процесс (`runNpmScript("eval:edit-plan", ...)` в изолированном окружении без токенов и `DATABASE_URL`): `--fixture` + `--out` во временные файлы возвращают код `0`, stdout и JSON-файл содержат `E-001`, `success`, `critical`, `reasons`, эталонные и фактические абзацы и метаданные с режимом `fixture` и датой; `--fixture` с `{"error":...}` даёт `success=false`, `critical=false`; отсутствующая/битая фикстура и некорректные аргументы дают ненулевой код и русскую ошибку без секретов; `package.json` содержит скрипт `eval:edit-plan`, не входящий в `test`/`lint`/`build`
- `SOFIA_TEST_BUILD=1 npm test`, `npm run lint` и `npm run build` в `app/` зелёные без сети, токенов и `.env`; изменения ограничены новыми файлами в `app/scripts/eval/**`, `app/test/eval-edit-plan.test.ts` и `app/package.json` (один скрипт); `app/src/**`, маршруты, API-контракты, БД, `app/README.md` и защищённые пути не тронуты

### T-005: README eval в `app/scripts/eval/edit-plan/`
- тип: app
- статус: pending
- зависит: T-004
- размер: S

**Описание**
Задокументировать срез eval для владельца и разработчика: что проверяет
`E-001`, как запускать live и офлайн по фикстуре, что значат `success` и
`critical`, и что eval изолирован от обычных проверок и гейтов.

**Критерии приёмки**
- Создан `app/scripts/eval/edit-plan/README.md`: назначение среза и SUT (`LlmPort.planEdit` через `createLlmAdapter` + `loadConfig`), что `E-001` — единственный кейс, значения `success`, `critical` и `reasons` (критика — изменение/потеря защищённых абзацев или пустая глава), формат фикстуры (`EditPlan` с `operations` и `previewText` либо `{"error":"<reason>"}`)
- README описывает команды `npm run eval:edit-plan`, `npm run eval:edit-plan -- --fixture <file>`, `--out <path>`, коды возврата (`0` при сформированном отчёте, ненулевой при ошибке запуска) и состав отчёта с метаданными; примеры команд не содержат ключей, токенов и реальных секретов
- README явно фиксирует изоляцию: eval не входит в `npm test`, `npm run lint`, `npm run build`, CI и гейты оркестратора, а `app/src/**` и домен `app/src/domain/edit-plan.ts` не меняются; ссылки на файлы и `npm run`-скрипты указывают на существующие пути
- `SOFIA_TEST_BUILD=1 npm test`, `npm run lint` и `npm run build` в `app/` зелёные без сети, токенов и `.env`; `app/README.md` и защищённые пути не тронуты

## Бэклог
