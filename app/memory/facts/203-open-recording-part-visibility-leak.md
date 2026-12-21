# Незакрытая часть записи видна не только через `GET /api/dictation/recordings/:id`: утечка в `attachments`, `export` и семантический слой — блокер T-012 (`ISSUES`, фикс 17,78M)

**Что случилось (спека 011, T-012).** Критерий T-012 требовал: незакрытая
часть-лист (`state='draft'`, `format_status='idle'`, на неё ссылаются
`recording_chunks`) не появляется в активной ленте «Листы» до `finish` и
**доступна только через `GET /api/dictation/recordings/:id`**. Разработчик
скрыл её из `GET /api/dictation/texts`, поиска и эндпоинтов
`/api/dictation/texts/*` (`hiddenOpenPart`) и сдал зелёный `npm test`
(1 681 passed). Ревью №1 (`bf49bb05…`, 14,28M / 84 шага) нашло три пути, где
часть оставалась видимой/изменяемой:

1. **`POST /api/attachments`** (`services/attachments.ts`): читал лист напрямую
   из репозитория и проверял только `deleted_at`/`confirmed_at`. Незакрытую
   часть можно было прикрепить к главе (`variant: "raw"`), после чего
   `completeConfirmation` очищал тексты и ставил `confirmed_at`; сессия записи
   продолжала ссылаться чанками на подтверждённый лист — последующие чанки и
   `finishPart` теряли текст части или получали `404` (реальная порча
   состояния записи).
2. **`POST /api/export` со `scope: "sheet"`** (`services/export.ts`, T-009):
   проверял только `isActiveDictationText` и мог отправить в личный чат
   незавершённый текст части до `finish`.
3. **Семантический слой** (`SemanticIndexQueueRepository.listIndexableRefs`,
   `services/semantic-index.ts` `loadContent`, `SearchService.buildSemanticAdditions`,
   T-011): включал незакрытую часть в индексацию и проверял только
   `isActiveSheet`; после рестарта с включённым `EMBEDDINGS_PROVIDER` часть с
   распознанным текстом попадала в `GET /api/search` (`semantic: true`).

Плюс в T-011 новый изменяющий метод `DictationTextRepository.updateRawText`
(вызывался из `services/recordings.ts` и `services/retention.ts`) не был
обёрнут в `withSemanticIndexing` — формально нарушалось правило «задача
индексации после успешного изменения листа»; маскировалось тем, что после
`finish`/форматирования срабатывал `finishFormatReady`, но при retry после
закрытия/подтверждения текст и эмбеддинг могли разойтись (факт `204`).

**Как исправлено (фикс `0927aa47…`, 17,78M / 69 шагов / 62 `edit` в 24
файлах).** Условие видимости вынесено в общий `visibleDictationTextSql` и
`isOpenRecordingPart` (учитывает `executor` транзакции) и переиспользовано в
ленте, поиске, `dictation/texts/*`, `attachments`, `export` и семантическом
слое; `listIndexableRefs` исключает открытые части, `loadContent` удаляет
эмбеддинг такой части, `buildSemanticAdditions` пропускает её даже при
наличии вектора; `updateRawText` обёрнут в `withSemanticIndexing`. Добавлены
тесты на каждый путь отказа: `attachments` отклоняет незакрытую часть (`404`
без изменений главы/операции), `export` не отдаёт её, `semantic-index`
переиндексирует после `updateRawText` и удаляет эмбеддинг открытой части,
`api-semantic-search` не показывает её после рестарта. Ревью №2 —
`APPROVE` с 0 замечаний.

**Урок.** Критерий «видно только через X» — это **сквозной предикат
видимости**, а не проверка в одном списке:
- перед реализацией выпиши **всех читателей и писателей** сущности: лента,
  поиск (прямой и семантический), `/dictation/texts/*`, `attachments`,
  `export`, `capture`/`confirm`, фоновая очередь/индексатор, retention,
  админ/отладочные ручки; для каждого — тест «не видно/нельзя изменить»;
- один SQL/доменный предикат (`visibleDictationTextSql`/`isOpenRecordingPart`)
  в репозитории, а не копии условий по сервисам; транзакционные вызовы
  получают `executor`;
- на ревью `grep -rn "dictationTexts\|isActiveDictationText\|isActiveSheet\|listIndexableRefs\|resolveSheetAppendText" src/`
  и сверь каждый вызов с предикатом (ревьюер нашёл именно так);
- новый write-метод того же репозитория/таблицы обязан проходить через
  обёртку инварианта (здесь — `withSemanticIndexing`), даже если кажется, что
  позже сработает другой хук; проверять `grep` по имени метода и тестом
  «после изменения задача индексации поставлена/эмбеддинг обновлён»;
- цена ошибки: ревью №1 14,28M + фикс 17,78M + ревью №2 15,02M = 47,08M
  (39,5% цикла 119,13M); сам фикс 62 `edit` в 24 файлах (факты `201`–`204`,
  ADR-098, ADR-099, ADR-100).

**Связано:** факты `199`, `201`–`205`, `207`; ADR-044, ADR-098, ADR-099,
ADR-100; скилы `wiring-check`, `reversible-operations`, `db-concurrency`,
`api-vertical`, `review-followup`.
