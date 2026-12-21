# Цикл 48 (011 T-009…T-013 и T-035): экспорт листа, поиск/эмбеддинги и чанковая запись — 119,13M без LEARN; dev 70,67M, проверка 47,08M (39,5%), 77 файлов / +10 721

**Дата/сессии.** 21.12.2026, 17:38–20:14 +0700, база `7adce06` (после цикла 47
и переноса T-009…T-013 в текущий инкремент). Десять сессий в
`~/.dsh/sessions/--home-friend-sofia-book-writer--/`: ANALYZE `b8487714…`
(1,38M / 23 шага / 40 инструментов / 4,6 мин; inbox пуст, добавил T-035 по
сбою VERSION цикла 47), dev T-009 `5e540ede…`, T-010 `53d49842…`,
T-011 `f3d11367…`, T-012 `7cf8fd51…`, T-013 `4c0cb258…`, T-035 `b81a0dd3…`,
ревью №1 `bf49bb05…` (`ISSUES`), фикс `0927aa47…`, ревью №2 `ce6e7fd1…`
(`APPROVE` с 0 замечаний); LEARN — текущая сессия `74b9dcb8…` (в сумму без
LEARN не входит).

| Этап | Токены | Шаги | Инстр. | Время | Что сделано |
| --- | ---: | ---: | ---: | ---: | --- |
| ANALYZE `b8487714…` | **1,38M** | 23 | 40 | 4,6 мин | 39 `bash`, 1 `edit`; добавил T-035 (флейк `EditSheet.test.tsx`) в `specs/011/tasks.md` |
| dev T-009 (`S`, экспорт листа `scope: "sheet"`) `5e540ede…` | **6,46M** | 45 | 73 | 10,5 мин | 67 `bash` (33 `sed`, 9 python-правок + 1 `cat >`), 6 `read`, **0 `write`/`edit`**; 14 файлов (1 новый тест 335 строк + 2 расширенных), 7 гейтов / 0 красных (5 тестов, lint, build), финал 1 637 passed / 14 skipped |
| dev T-010 (`M`, прямой поиск `GET /api/search`) `53d49842…` | **15,94M** | 78 | 137 | 20,2 мин | 60 `bash` (14 `sed`), 29 `read`, **4 `write` + 44 `edit`**, 13 файлов (новые `domain/search.ts` 285, `services/search.ts` 333, `handlers/search.ts` 63, тест `api-search` 859); 9 гейтов (tsc 3, vitest/npm test 5, lint), 4 красных (`tsc`: дубль `Logger`/5 аргументов; целевой тест сниппета); финал 1 646 passed |
| dev T-011 (`M`, семантический слой поиска) `f3d11367…` | **17,64M** | 74 | 118 | 23,6 мин | 88 `bash` (39 `sed`, 16 python + 1 `cat >`), 14 `read`, **9 `write` + 5 `edit`**; ~30 файлов (новые `ports/embeddings.ts` 51, `adapters/embeddings.ts` 212, `db/repositories/semantic-embeddings.ts` 221, `services/semantic-index.ts` 780, `services/semantic-search.ts` 129, тесты 1 294 строки + helpers 271; README/`.env.example`/config); 14 проверок, 3 красных (tsc, целевой vitamine, полный `npm test` на `EditSheet`/`web-build`), финал 1 669 passed |
| dev T-012 (`M`, чанковая запись, ASR, склейка, `finish`, заметки) `7cf8fd51…` | **20,09M** | 90 | 116 | 21,8 мин | 68 `bash` (19 `sed`, 21 python + 7 `cat >`), 31 `read`, **5 `write` + 8 `edit`**; ~30 файлов (новые `services/recordings.ts` 1 163, `handlers/recordings.ts` 396, `db/repositories/recordings.ts` 388, тест `api-recordings` 1 457, helpers 85); 6 гейтов, 2 красных (TS-ошибки/redeclare и 5 failed из-за 401/500 до фикса); финал 1 676 passed |
| dev T-013 (`M`, лимит 3600 с, «Часть N+1», продолжение, retention) `4c0cb258…` | **9,64M** | 49 | 64 | 15,1 мин | 48 `bash` (14 `sed`, 15 python-правок), 14 `read`, **0 `write`/`edit`**; 9 файлов (расширения `recordings.ts`/`retention.ts`/`api-recordings`/`retention.test` +224); 6 гейтов, 2 красных (retention-тест), финал 1 681 passed / 14 skipped |
| dev T-035 (`S`, флейк `EditSheet.test.tsx`) `b81a0dd3…` | **0,90M** | 14 | 20 | 11,8 мин | 10 `bash`, 9 `read`, **1 `edit`** (только тест); 50 целевых прогонов + 3 полных `npm test` (1 681 passed), lint/build зелёные (факт `206`) |
| ревью №1 `bf49bb05…` | **14,28M** | 84 | 111 | 14,9 мин | 96 `bash` (46 `grep`, 30 `sed`, 10 ls/wc, 9 git), 15 `read`, 0 правок; `vitest`/`npm test` — `EACCES`, 0 прогонов; **`ISSUES`**: 2 блока (утечка незакрытой части записи в `attachments`/`export`/семантику; `updateRawText` мимо `withSemanticIndexing`) + 5 замечаний качества |
| фикс `0927aa47…` | **17,78M** | 69 | 187 | 18,4 мин | 102 `bash` (41 `sed`, 0 python), 23 `read`, **62 `edit`** в 24 файлах; 11 гейтов / 2 красных (`api-attachments` 16 failed → 1 failed → зелёный), 2 полных `npm test`; финал 1 688 passed / 14 skipped, `lint`/`build` зелёные |
| ревью №2 `ce6e7fd1…` | **15,02M** | 85 | 106 | 15,1 мин | 88 `bash` (40 `grep`, 26 `sed`, 9 git, 7 cat), 17 `read`, 1 `job_output`, `npm test` — `EACCES`; 0 правок; **`APPROVE` с 0 замечаний** |

**Итог цикла без LEARN — 119,13M / 611 шагов / 972 инструмента / 2 ч 36 мин
(сумма активных сессий 156,0 мин).** Доли: ANALYZE 1,2% (1,38M), dev **59,3%**
(70,67M / 350 шагов / 528 инструментов / 201,9k на шаг), проверка **39,5%**
(47,08M / 238 шагов / 404 инструмента): ревью №1 14,28M (12,0%), фикс 17,78M
(14,9%, в 1,24× дороже первого ревью), ревью №2 15,02M (12,6%, в 1,05×
первого). Ревью-стек почти равен половине разработки; повторное ревью не
подешевело после фикса (30 файлов/24 файла фикса, весь дифф вырос до 77
файлов / +10 721). Финальное дерево: `SOFIA_TEST_BUILD=1 npm test` — **1 688
passed / 14 skipped** (129 файлов passed / 5 skipped), `npm run lint` и
`npm run build` зелёные (по отчёту фикса; ревьюеры в read-only гейты не
запускали).

**Дифф.** 77 файлов `app/` + `specs/011/tasks.md` / **+10 721/−84** (58
изменённых + 19 новых intent-to-add, все видны в `git diff --stat` — `git add
-N` не пропущен, факт `008`): `src/` 40 файлов / +5 581/−68, тесты 30 / +5 033/−4,
`web/` 3 / +20/−6, доки+specs 4 / +87/−6. 19 новых файлов: 11 `src/` +4 021
строка (`services/recordings.ts` 1 163, `services/semantic-index.ts` 780,
`handlers/recordings.ts` 396, `db/repositories/recordings.ts` 388,
`services/search.ts` 333, `domain/search.ts` 285, `db/repositories/semantic-embeddings.ts`
221, `adapters/embeddings.ts` 212, `services/semantic-search.ts` 129,
`handlers/search.ts` 63, `ports/embeddings.ts` 51) и 8 тестовых +4 301 строка
(`api-recordings.test.ts` 1 457, `api-search.test.ts` 859,
`semantic-index.test.ts` 605, `api-semantic-search.test.ts` 449,
`export-sheet.test.ts` 335, `helpers/semantic.ts` 271,
`embeddings-adapter.test.ts` 240, `helpers/recordings.ts` 85). Расширены
`contracts.ts` (+366/−8), `ports/repositories.ts` (+271), `retention.ts`
(+168/−6), `config.ts` (+101/−6), `db/repositories/dictation-texts.ts` (+87),
`export.ts` (+66/−4), `api-export.test.ts` (+202), `retention.test.ts` (+224),
`config.test.ts` (+104); README +=40, `.env.example` +13, phone env +6.

**Что именно сделано.** (1) **T-009:** `scope: "sheet"` в `EXPORT_SCOPES`,
контрактах и UI-типах; `ExportService.exportSheet` собирает один раздел
(`title ?? "Лист"`, `formatted_text` → `raw_text`), Markdown/DOCX рендереры,
fallback имени файла `sheet` на сервере и в UI с паритетным тестом, `404` для
чужого/удалённого/подтверждённого/пустого листа, идемпотентность и отсутствие
текста в логах. (2) **T-010:** `GET /api/search?q=` (`zod` 1…200 code points,
пустой/пробельный — пустые группы, длинный — русская `400`), owner-scoped
поиск по активным листам/главам/книгам с `pg-mem`-совместимым SQL (без
`strpos`/`ESCAPE`), группы `{sheets, chapters, books}`, сниппет ≤2 строк/~200
символов, мета по типу, детерминированный порядок/лимит, `semantic: false`,
`503 tma_unavailable`, без LLM/логов. (3) **T-011:** `EmbeddingPort`,
OpenAI-совместимый адаптер `/embeddings` через `fetchWithTimeout` (без новых
зависимостей), `EMBEDDINGS_PROVIDER=disabled|openai-compatible` по умолчанию
`disabled`, ключ только в env; таблица `semantic_embeddings` без текста
(вектор/хэш/модель), `SemanticIndexQueue`/`withSemanticIndexing` ставит
неблокирующие задачи после успешных мутаций, сверяет `content_hash`/модель,
upsert/delete, переживает рестарт; гибридный поиск всегда делает прямой,
добавляет семантические совпадения с `semantic: true` по косинусу владельца,
дедуплицирует с приоритетом прямых и деградирует до прямого при отключении/
ошибке/таймауте. (4) **T-012:** `POST /api/dictation/recordings`,
`GET /api/dictation/recordings/:id` (только владелец), загрузка чанков с
заголовками `X-Recording-Part` 1…96 / `X-Chunk-Index` ≥0 /
`X-Chunk-Duration-Sec` 1…120 и `Idempotency-Key`, сохранение аудио с TTL,
часть-лист `draft/idle`, чанк `(session_id, part_index, chunk_index)`, ASR
через `AsrPort`, пересборка `raw_text` части по `chunk_index` (out-of-order и
повторы без дублей), `failed` + `502 transcription_failed`, `retry` по
сохранённому аудио, `finish` части/сессии, `FormattingQueue` для непустых
частей, `POST /api/dictation/notes` (`format_status='ready'`, без ИИ). (5)
**T-013:** потолок части 3600 с (`400 part_too_long` при 3601), авто-разбиение
«Запись · часть N» с финализацией и новой частью `N+1` без заголовка,
продление `expires_at` активностью с потолком 24 ч, истёкшая сессия не
продолжается, `retention` финализирует непустые открытые части и чистит
сессии/чанки/аудио, не трогая листы/книги/главы. (6) **T-035:** детерминированное
ожидание вкладки «Текстом»/исчезновения предпросмотра в `EditSheet.test.tsx`
без изменения кода приложения.

**Ревью и фикс.** Ревью №1 нашло два блокирующих класса дефектов (факты
`203`–`204`): незакрытая часть записи была видна через `POST /api/attachments`,
`POST /api/export` и семантический слой (`listIndexableRefs`/`loadContent`/
`buildSemanticAdditions`) вопреки критерию «только через `GET
/api/dictation/recordings/:id`»; новый `DictationTextRepository.updateRawText`
не был обёрнут в `withSemanticIndexing`. Плюс 5 замечаний качества/границ
(`readFile` в сервисе мимо `AudioStoragePort`, дублирующий алиас
`dictationTexts`, дубль склейки транскриптов, `NotFoundError("chapter")` для
листа, сирота-строка `audio_files` при гонке дубля чанка). Фикс `0927aa47…`
(17,78M / 69 шагов / 62 `edit` в 24 файлах) ввёл общий
`visibleDictationTextSql`/`isOpenRecordingPart`, обёртку `updateRawText`,
доменный `concatenateRecognizedTranscripts`, обязательный
`AudioStoragePort.read`, `ResourceKind "sheet"` и `AudioFileRepository.deleteUnused`,
добавил тесты на каждую утечку и гонку; ревью №2 вернуло `APPROVE` с 0
замечаний. Экономика цикла и промахи оценок — факты `202`, `205`; скилы
`api-vertical`, `wiring-check`, `readonly-review`, `review-rounds`,
`db-concurrency`, `edit-batching`, `cycle-cost-audit`.

**Связано:** факты `197`–`207`, `008`, `015`, `017`, `194`–`196`; ADR-097,
ADR-098, ADR-099, ADR-100; спека 011 T-009…T-013, T-035.
