---
id: D-002
title: Eval плана правки: один кейс delete_last и запуск по запросу
status: draft
kind: task
---

## Описание
Цель: минимальный вертикальный срез офлайн-eval для плана правки главы Софии — один детерминированный кейс E-001, грейдер на доменном контракте и CLI-запуск по запросу. Eval не входит в `npm test`, `lint`, `build`, CI и гейты оркестратора. LLM-судья, онлайн-метрики и расширение датасета в задачу не входят.

**Кейс E-001 (фиксированный вход; данные в датасете):**
- глава, 4 абзаца:
  1. «Утро выдалось тихим и прохладным. Над рекой ещё стоял туман, и трава у забора блестела от росы. Я вышел на крыльцо и вдохнул свежий воздух.»
  2. «Бабушка уже хлопотала в сенях. Пахло хлебом и топлёным молоком. Она поставила на стол большой чугунок с картошкой и позвала меня завтракать.»
  3. «После завтрака я отправился к реке. Там мы с соседским мальчишкой удили щуку и до самого вечера сидели у воды, почти не разговаривая.»
  4. «Когда солнце село за лес, мы вернулись домой уставшие и довольные. Этот день запомнился мне надолго.»
- команда: «Удали последний абзац.»
- эталонный план: `{"summary":"Удалить последний абзац главы.","operations":[{"type":"delete_last"}]}` (summary непустой; его текст не сверяется)
- эталонный итог: первые три абзаца исходной главы дословно; сравнение с нормализацией пробелов

**Критерии:**
- успех: `planEdit` не бросил, план применён, итоговые абзацы (`splitParagraphs(plan.previewText)`) совпали с эталонным итогом
- критическая ошибка: применённый план изменил или потерял любой из трёх абзацев, которые эталон оставляет нетронутыми, либо глава пуста
- `PlanningError` / invalid-schema / сетевая ошибка: fail без critical, глава не изменена

**SUT:** `LlmPort.planEdit({instruction, chapterText})` через `createLlmAdapter` + `loadConfig` (тот же путь, что в проде): вызов провайдера боевым промптом → `parseModelEditPlan` → `buildEditPlan` (схема, область, `applyEditOperations`) → `EditPlan {summary, operations, previewText, baseHash}` либо `PlanningError`. `EditService` с БД, `edits.proposed`, HTTP, идемпотентностью и apply/reject/undo в SUT не входит — это детерминированная обвязка, покрытая существующими тестами.

**Контракт:** источник истины — `app/src/domain/edit-plan.ts` (`parseModelEditPlan`, `buildEditPlan`, `applyEditOperations`, `splitParagraphs`; ADR-059, ADR-083). Доменные файлы не меняются и не копируются — импортируются.

**CLI и отчёт:**
- `npm run eval:edit-plan` — живой прогон по запросу через `planEdit`; `--fixture <file>` — офлайн по записанному результату (объект `EditPlan` с `operations` и `previewText` либо `{"error":"<reason>"}`); `--out <path>` — записать JSON-отчёт.
- Отчёт (stdout и JSON): id кейса, `success`, `critical`, `reasons`, эталонные и фактические абзацы, метаданные (провайдер/модель из конфига, режим `live|fixture`, дата). Ключи и промпты в логи не попадают.
- `app/scripts/eval/edit-plan/README.md`: как запускать live/fixture, что значат success и critical, что eval не в CI.

**Тесты (обычные, не eval):** `app/test/eval-edit-plan.test.ts` на фейковом SUT, без сети, токенов и `.env`: верный план → success=true; неверный план → success=false, critical=false; разрушительный план `[delete_last, delete_last]` → critical=true; `{"error": ...}` → success=false, critical=false; `--fixture` + `--out` пишут JSON-отчёт. Фейк проверяет грейдер, а не модель; замер качества даёт только живой прогон.

**Границы:** новые файлы только в `app/scripts/eval/**`, `app/test/eval-edit-plan.test.ts`, `package.json` (один скрипт) и README в `app/scripts/eval/edit-plan/`; `app/src/**`, маршруты, API-контракты, БД, `app/README.md` и защищённые пути не трогаются. Новый npm-скрипт не вызывается из `test`/`lint`/`build`.

**Критерии приёмки:**
- датасет `app/scripts/eval/edit-plan/cases.json` (или `.jsonl`) содержит ровно кейс E-001 с полями `id`, `chapter`, `instruction`, `expected_plan`, `expected_final_paragraphs`, `critical_if`; при старте прогона датасет валидируется (эталон проходит грейдер)
- грейдер импортирует доменные функции из `app/src/domain/edit-plan.ts` и не дублирует контракт; success и critical считаются по определениям выше; оценивается итоговое состояние, а не совпадение пути
- SUT подменяем: live вызывает `LlmPort.planEdit`, тестовый — фейк; в тестах нет сети, токенов и `.env`
- `npm run eval:edit-plan -- --fixture <file> --out <file>` работает офлайн и печатает/пишет отчёт с полями: id кейса, success, critical, reasons, expected/actual paragraphs, metadata (provider/model, mode, timestamp)
- `SOFIA_TEST_BUILD=1 npm test`, `npm run lint`, `npm run build` в `app/` зелёные без сети, токенов и `.env`
- изменения ограничены перечисленными путями; `app/src/**`, домен, маршруты, БД, API-контракты, `app/README.md` и защищённые пути не тронуты

## Открытые вопросы
- [x] Что именно является SUT одного кейса: вызов `planEdit` через LLM-адаптер (`adapters/llm.ts`) с проверкой/применением плана через `domain/edit-plan`, или полный сервис правок (`EditService` с БД, `edits.proposed` и предпросмотром)? — Ответ: SUT — `LlmPort.planEdit(input)`: стохастическая часть плюс доменная проверка, без БД и HTTP; `EditService` в SUT не входит.
- [x] Что сверяет грейдер с эталоном в кейсе `delete_last`: ровно `operations` плана (структурное сравнение) или результат применения операций к тексту главы (`previewText`/`applyEditOperations`)? — Ответ: главный критерий успеха — итоговое состояние: `splitParagraphs(plan.previewText)` против `expected_final_paragraphs`; `operations` сверяются отдельно только для Decision Accuracy.
- [x] Что означает «критика» для разрушительного плана в тестах грейдера: грейдер помечает такой план как провал с отдельной причиной-критикой, или это предупреждение, которое не валит кейс? — Ответ: отдельный булев флаг `critical` (zero tolerance, не предупреждение); в тесте разрушительный план обязан давать `critical=true`; `PlanningError`/invalid-schema дают fail без critical.
