# План — Eval плана правки: кейс `E-001` и запуск по запросу (спека 016)

## 1. Цель и границы

Собрать минимальный вертикальный срез офлайн-eval для стохастической части
плана правки главы «Софии»: один детерминированный кейс `E-001` («Удали
последний абзац.»), грейдер на доменном контракте
`app/src/domain/edit-plan.ts` и CLI-запуск по запросу
(`npm run eval:edit-plan`) в живом режиме и офлайн по записанной фикстуре без
сети, токенов и `.env`.

Входит:

- датасет `E-001` (четыре абзаца главы, команда, эталонный план
  `{"summary":"Удалить последний абзац главы.","operations":[{"type":"delete_last"}]}`,
  эталонный итог — первые три абзаца, условие критики `critical_if`) и его
  валидация при старте любого прогона до вызова SUT и записи отчёта;
- грейдер `success`/`critical`/`reasons` на импортируемом доменном контракте
  (`parseModelEditPlan`, `buildEditPlan`, `applyEditOperations`,
  `splitParagraphs`): успех по итоговому состоянию с нормализацией пробелов,
  отдельный булев `critical` (zero tolerance), ошибки планирования — fail без
  `critical`;
- подменяемый SUT: live через `LlmPort.planEdit` (`createLlmAdapter` +
  `loadConfig`), `--fixture <file>` без сети/токенов/`.env`, фейк в тестах;
- CLI `npm run eval:edit-plan` (`--fixture <file>`, `--out <path>`) и
  JSON-отчёт в stdout и файлом: id кейса, `success`, `critical`, `reasons`,
  эталонные и фактические абзацы, метаданные (провайдер/модель из конфига,
  режим `live|fixture`, дата/время) без ключей API, промптов и полных ответов
  провайдера;
- README eval в `app/scripts/eval/edit-plan/` и обычный тест
  `app/test/eval-edit-plan.test.ts` на фейковом SUT.

Не входит:

- LLM-судья, онлайн-метрики, расширение датасета другими кейсами и сравнение
  моделей;
- `EditService` с БД, `edits.proposed`, HTTP-маршруты, идемпотентность и
  apply/reject/undo в SUT или обвязке eval;
- изменение доменного контракта `app/src/domain/edit-plan.ts`, адаптеров LLM,
  промптов, серверных маршрутов, API-контрактов и схемы БД; новые зависимости;
- запуск eval из `npm test`, `lint`, `build`, CI и гейтов оркестратора;
- изменение `app/README.md` и защищённых путей; отдельные задачи-приёмки с
  evidence (живой прогон при необходимости проверяет владелец вручную).

Границы изменений:

- новые файлы только в `app/scripts/eval/**` (датасет, грейдер, загрузка
  кейсов, режимы SUT, отчёт, CLI, README);
- `app/package.json` — ровно один новый скрипт `eval:edit-plan`;
- тест `app/test/eval-edit-plan.test.ts` (обычный тест, не eval).

После каждой задачи в `app/` зелёные `SOFIA_TEST_BUILD=1 npm test`,
`npm run lint` и `npm run build` без сети, токенов и `.env`; `lint`
(`tsc --noEmit`) покрывает `scripts/**/*.ts`, поэтому новые скрипты eval
должны проходить строгую типизацию без исключений из `tsconfig.json`.

## 2. Зафиксированные технические решения

### 2.1 Грейдер на доменном контракте (T-001)

- Модуль `app/scripts/eval/edit-plan/grader.ts` — чистые функции без сети,
  БД, env и файловой системы. Он импортирует из
  `app/src/domain/edit-plan.ts` `splitParagraphs`, `parseModelEditPlan`,
  `buildEditPlan`, `applyEditOperations` и `EditPlanApplicationError` (и типы
  `EditPlan`/`EditOperation`), не копируя и не меняя доменные правила.
- Вход грейдера — кейс `EvalCase` (поля `id`, `chapter`, `instruction`,
  `expected_plan`, `expected_final_paragraphs`, `critical_if`) и результат
  SUT `EvalOutcome` одного из двух видов:
  - `{ kind: "plan", plan: EditPlan }` — план, пришедший от live-пути
    (`buildEditPlan`) или собранный из фикстуры;
  - `{ kind: "error", reason: string }` — `PlanningError`, невалидная схема,
    сетевая ошибка или иная ошибка прогона, уже сведённая к безопасной
    причине (без текста ошибки с ключами/промптами и без тел ответов).
- Оценка по итоговому состоянию:
  - при `error` — `success=false`, `critical=false`, `reasons` содержит
    причину ошибки; `actualParagraphs` пустой (глава не изменена);
  - при `plan` грейдер заново применяет операции к `case.chapter` через
    домен (`applyEditOperations`/`buildEditPlan`), а итог разбирает
    `splitParagraphs(previewText)` — записанный `previewText` не является
    источником истины; если операции неприменимы
    (`EditPlanApplicationError`) — fail без `critical`, причина безопасна
    (код ошибки домена, без текста главы);
  - нормализация пробелов для сравнения: у каждого абзаца `trim` и схлопывание
    любой последовательности пробельных символов (включая переводы строк) в
    один пробел; сравнение массивов абзацев поэлементно и по длине;
  - `success=true` только если `planEdit` не бросил, план применён и
    нормализованные фактические абзацы совпали с нормализованными
    `expected_final_paragraphs`; сверка `operations` с `expected_plan`
    (`Decision Accuracy`) может считаться справочно и на `success`/`critical`
    не влияет.
- `critical` — отдельный булев флаг (zero tolerance, не предупреждение) по
  условию `critical_if` кейса: индексы эталонных абзацев, которые обязаны
  остаться нетронутыми (для `E-001` — первые три абзаца, индексы 0, 1, 2), и
  признак «пустая глава — критика». `critical=true`, если пуст фактический
  итог (ноль абзацев) или хотя бы один защищённый эталонный абзац отсутствует
  в фактическом итоге на своей позиции как дословно равный после
  нормализации. План `[delete_last, delete_last]` теряет третий абзац —
  `critical=true`; «безобидно неверный» план, меняющий только четвёртый
  абзац или оставляющий его (первые три на месте, но итог не равен эталону),
  даёт `success=false`, `critical=false`.
- Результат грейдера — `GradeResult`: `success`, `critical`, `reasons`
  (список строк: успех, причина-критика отдельной записью, причины провала),
  `expectedParagraphs`, `actualParagraphs` (копии, чтобы отчёт не мутировал
  кейс).
- Тесты (в `app/test/eval-edit-plan.test.ts`, растут по задачам): верный план
  → `success=true`, `critical=false`; безобидно неверный план → `success=false`,
  `critical=false` с причиной; `[delete_last, delete_last]` →
  `critical=true` при пустом/усечённом итоге; `PlanningError`,
  invalid-schema и сетевая ошибка (через `{ kind: "error" }`) → `success=false`,
  `critical=false`, глава не изменена, `actualParagraphs` пустой; нормализация
  пробелов не влияет на равенство абзацев.

### 2.2 Датасет `E-001` и валидация при старте (T-002)

- `app/scripts/eval/edit-plan/cases.json` — JSON-массив с ровно одним кейсом
  `E-001` (поля `id`, `chapter`, `instruction`, `expected_plan`,
  `expected_final_paragraphs`, `critical_if`). Значения дословно из спеки:
  глава из 4 абзацев (утро/бабушка/река/вечер), команда «Удали последний
  абзац.», эталонный план `{"summary":"Удалить последний абзац главы.","operations":[{"type":"delete_last"}]}`,
  эталонный итог — первые три абзаца, `critical_if` — защищённые индексы
  `[0, 1, 2]` и флаг критики при пустой главе.
- `app/scripts/eval/edit-plan/cases.ts` — тип `EvalCase`, загрузка датасета по
  пути относительно модуля (`import.meta.url`, не от cwd), ручная валидация
  полей (наличие и типы: непустые строки, массив абзацев, объект плана с
  `summary` и непустым массивом `operations`, уникальность `id`, наличие
  `E-001`) и проверка эталона грейдером: эталонный план прогоняется через
  тот же домен и грейдер (`parseModelEditPlan(JSON.stringify(expected_plan))`
  → `buildEditPlan` → грейдер) и обязан дать `success=true`,
  `critical=false`. Любое нарушение — `EvalDataError` с понятным русским
  сообщением (без значений-секретов и текста главы), прогон завершается до
  вызова SUT и до записи отчёта.
- Датасет читается из репозитория, не зависит от сети, env-переменных и
  `.env`; расширение датасета не требуется.
- Тесты: загрузка реального `cases.json` даёт один кейс `E-001` с ожидаемыми
  полями; валидация ловит отсутствие поля, пустые абзацы и эталон, не
  проходящий грейдер (например, эталон, меняющий защищённый абзац или с
  неверным `expected_final_paragraphs`), с понятной ошибкой.

### 2.3 Режимы SUT: live, `--fixture` и фейк (T-003)

- Модуль `app/scripts/eval/edit-plan/sut.ts` (при необходимости рядом
  `report.ts`-типы): тип SUT-функции `(evalCase: EvalCase) => Promise<EvalOutcome>`
  и общая сборка результата. SUT подменяется, грейдер и датасет от режима не
  зависят.
- Live-режим: `loadDotEnvFile()`, затем `loadConfig()` и
  `createLlmAdapter({ config, fetch: globalThis.fetch, logger })` — тот же
  путь, что в проде; затем `llm.planEdit({ instruction, chapterText })`.
  Внутри адаптера уже выполняются боевой промпт, `parseModelEditPlan` и
  `buildEditPlan` (схема, область, `applyEditOperations`); `EditService`,
  БД, `edits.proposed`, HTTP и apply/reject/undo не участвуют. Перед вызовом
  проверяется наличие ключа выбранного провайдера (`GEMINI_API_KEY` для
  `LLM_PROVIDER=gemini`, `OPENCODE_GO_API_KEY` для `opencode-go`) —
  отсутствие даёт понятную русскую ошибку конфигурации, ненулевой код возврата
  и отсутствие сетевого вызова. `PlanningError` (включая invalid-schema,
  quota-exhausted, inapplicable-plan), `EditPlanApplicationError` и сетевые
  ошибки сводятся к `{ kind: "error", reason }` с кодом причины без ключей,
  промптов и полных ответов; глава не изменяется (SUT возвращает только
  результат, ничего не пишет). Метаданные провайдера/модели для отчёта берутся
  из `Config` (`llmProvider ?? "opencode-go"`, соответствующая модель модели
  провайдера с дефолтом адаптера).
- `--fixture <file>`: `readFixtureResult(path, evalCase)` читает JSON: либо
  `{"error":"<reason>"}` → `{ kind: "error", reason }`, либо записанный
  `EditPlan` (`summary`, `operations`, `previewText`) → валидация через
  `parseModelEditPlan` по `summary`+`operations` и сборка через
  `buildEditPlan`, после чего тот же грейдер; невалидная схема/неприменимый
  план → `{ kind: "error", reason: "invalid-schema" | ... }` (как ошибка
  планирования, без `critical`), нечитаемый файл/не тот JSON → понятная
  русская `EvalFixtureError` и ненулевой код возврата. `loadConfig`,
  `.env`, токены и сеть в этом режиме не используются; в метаданных отчёта
  режим `fixture`, провайдер/модель — `null`, если не заданы в фикстуре.
- Фейк для тестов: SUT возвращает заранее заданные `EditPlan`/`PlanningError`/
  сетевую ошибку (через `{ kind: "error" }` или фейковый `LlmPort`); сеть,
  токены и `.env` не нужны — фейк проверяет грейдер и обвязку, а не модель.
- Тесты: live-путь на фейковом `fetch`/фейковом `LlmPort` (без сети)
  прогоняет кейс через `planEdit`-контракт и грейдер; отсутствие ключа даёт
  понятную ошибку без сетевого запроса; `--fixture` с корректным записанным
  `EditPlan` даёт `success=true`; `--fixture` с `{"error":"..."}` даёт
  `success=false`, `critical=false`; битая/отсутствующая фикстура — понятная
  русская ошибка.

### 2.4 CLI `npm run eval:edit-plan`, JSON-отчёт и `package.json` (T-004)

- `app/scripts/eval/edit-plan/report.ts`: `buildReport(caseId, grade, meta)` и
  `formatReport(report)` — JSON-объект отчёта с полями: `caseId` (`E-001`),
  `success`, `critical`, `reasons` (список строк), `expectedParagraphs`,
  `actualParagraphs`, `meta` (`provider`, `model`, `mode`: `live|fixture`,
  `timestamp` ISO). Печать в stdout — компактный русский текст с теми же
  полями. Ключи API, промпты и полные ответы провайдера в отчёт, stdout и
  логи не попадают; `reason` ошибок — только коды/безопасные формулировки.
- `app/scripts/eval/edit-plan/cli.ts` (по образцу `app/scripts/latency.ts`):
  разбор аргументов `--fixture <file>`, `--out <path>`, `--help`/`-h` с
  `UsageError` на неизвестные/неполные аргументы; `isMain`-guard и
  `process.exitCode` для запуска через `tsx` и импорта из тестов. Порядок
  запуска: валидация датасета → выбор режима (`fixture` или `live`) →
  грейдер → отчёт в stdout → при `--out` запись JSON-файла
  (`JSON.stringify(report, null, 2)` + перевод строки; ошибка записи —
  понятная русская ошибка и ненулевой код). Код возврата: `0`, если отчёт
  сформирован (независимо от `success`/`critical` — eval не гейт),
  ненулевой при ошибке аргументов, датасета, конфигурации, фикстуры или
  записи отчёта. Все сообщения об ошибках — на русском, без секретов.
- `app/package.json`: ровно один новый скрипт
  `"eval:edit-plan": "tsx scripts/eval/edit-plan/cli.ts"`; `test`, `lint`,
  `build` и прочие скрипты не меняются, eval из них не вызывается; новые
  зависимости не добавляются.
- Тесты: запуск `runNpmScript("eval:edit-plan", ["--fixture", <временная
  фикстура>, "--out", <временный файл>])` (изолированное окружение, без
  токенов и `DATABASE_URL`) возвращает код `0`, stdout и JSON-файл содержат
  `E-001`, `success`/`critical`/`reasons`, эталонные и фактические абзацы,
  метаданные с режимом `fixture` и датой; `--fixture` с `{"error": ...}` даёт
  `success=false`, `critical=false`; отсутствующая/битая фикстура и
  некорректные аргументы дают ненулевой код и русскую ошибку без секретов;
  `package.json` содержит один скрипт `eval:edit-plan`, не входящий в
  `test`/`lint`/`build`.

### 2.5 README eval и изоляция (T-005)

- `app/scripts/eval/edit-plan/README.md`: назначение среза и SUT, что `E-001`
  — единственный кейс, значения `success`/`critical`/`reasons` и что критику
  даёт изменение защищённых абзацев или пустая глава, формат фикстуры
  (`EditPlan` либо `{"error":"..."}`), команды запуска (`npm run
  eval:edit-plan`, `-- --fixture <file>`, `-- --out <path>`), коды возврата,
  состав отчёта и метаданных, границы изменений (`app/src/**` не трогается) и
  изоляция: eval не входит в `npm test`, `lint`, `build`, CI и гейты
  оркестратора; примеры команд не содержат секретов и реальных ключей.
- README не ссылается на несуществующие файлы и `npm run`-скрипты;
  `app/README.md` и защищённые пути не меняются.

## 3. Порядок и зависимости

1. **T-001** (app, M) — грейдер на доменном контракте: `success`, `critical`,
   `reasons`, эталонные и фактические абзацы, нормализация пробелов; тесты на
   фейковых результатах.
2. **T-002** (app, S, зависит от T-001) — датасет `cases.json` с `E-001` и
   загрузка/валидация с прогоном эталона через грейдер.
3. **T-003** (app, M, зависит от T-001, T-002) — режимы SUT: live через
   `createLlmAdapter` + `loadConfig` и `LlmPort.planEdit`, `--fixture` без
   сети/токенов/`.env`, фейк в тестах.
4. **T-004** (app, M, зависит от T-002, T-003) — CLI `scripts/eval/edit-plan/cli.ts`,
   отчёт в stdout и `--out`, скрипт `eval:edit-plan` в `package.json`.
5. **T-005** (app, S, зависит от T-004) — `app/scripts/eval/edit-plan/README.md`.

Все пять задач входят в текущий инкремент, бэклог пуст: срез компактный и
цельный. После каждой задачи приложение остаётся рабочим: новые файлы лежат
только в `app/scripts/eval/**` и `app/test/`, прод-пути и домен не меняются,
eval не вызывается из `test`/`lint`/`build`. После T-001…T-003 грейдер,
датасет и режимы проверяются обычным тестом; после T-004 доступен CLI; после
T-005 срез документирован.

## 4. Проверки и приёмка

- После каждой app-задачи в `app/`: `SOFIA_TEST_BUILD=1 npm test`,
  `npm run lint`, `npm run build` зелёные без сети, токенов и `.env`;
  существующие тесты не ослаблены, новые проверки покрывают FR-1…FR-5.
- `app/test/eval-edit-plan.test.ts` работает на фейковом SUT без сети,
  токенов и `.env` и покрывает: верный план → `success=true`; безобидно
  неверный план → `success=false`, `critical=false`; `[delete_last, delete_last]`
  → `critical=true`; `{"error": ...}` → `success=false`, `critical=false`;
  нормализацию пробелов; валидацию датасета (эталон, не проходящий грейдер);
  `--fixture` + `--out` с требуемыми полями и метаданными.
- Изоляция: `app/src/**`, домен `edit-plan.ts`, адаптеры LLM, промпты,
  маршруты, API-контракты, БД, `app/README.md` и защищённые пути
  (`orchestrator/`, `dsh/`, `docker/`, `aidevteam.toml`, `aidevteam`) не
  тронуты; новые зависимости отсутствуют; ключи API, промпты и полные ответы
  провайдера не попадают в stdout, JSON-отчёт, логи и тесты.
- Живой прогон `npm run eval:edit-plan` с реальным ключом владелец при
  необходимости проверяет вручную; отдельные задачи-приёмки с evidence не
  создаются.
