# Цикл 53 (011 T-022…T-026): оверлеи листа/главы, ИИ-правка, прикрепление и экспорт — 137,84M без LEARN

**Дата/сессии.** 22.12.2026, 07:53–10:15 +0700, база `92d87fc`. Шесть сессий
в `~/.dsh/sessions/--home-friend-sofia-book-writer--/`: dev T-022 `29ce1276…`
(07:53–08:23), dev T-023 `ac920343…` (08:23–08:42), dev T-024 `d8b07d79…`
(08:42–09:04), dev T-025 `1ee2e39b…` (09:04–09:25), dev T-026 `cdf02420…`
(09:25–09:59), ревью `b61acbec…` (09:59–10:15). ANALYZE, PLAN и фикс-раунда
не было. Ревью — статическое, `APPROVE` + 4 неблокирующих замечания
(факт `224`).

| Этап | Токены | Шаги | Инстр. | Время | Токены/шаг | Что сделано |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| dev T-022 `29ce1276…` | **29,73M** | 100 | 156 | 30,2 мин | 297k | 152 `bash`, 2 `read`, 2 `job_output`; **0 `write`/`edit`**, 27 python-heredoc + 6 `cat >`; `SheetOverlay.tsx` 423, `ManualSheetEdit.tsx` 533, `sheetFormat.ts` 84, тесты `SheetOverlay.test.tsx` 724 / `ManualSheetEdit.test.tsx` 873; 28 команд гейтов, 2 полных `npm test`; M |
| dev T-023 `ac920343…` | **17,10M** | 70 | 141 | 19,4 мин | 244k | 87 `bash`, 17 `read`, 5 `write` + 30 `edit`, 0 python; `AttachPicker.tsx` 350, `AttachPicker.test.tsx` 1 518, `attachFlow.ts` 133, `attachCache.ts` 183, `api/attachments.ts` 81, 9 команд гейтов, 1 полный `npm test`; M |
| dev T-024 `d8b07d79…` | **22,76M** | 76 | 135 | 22,2 мин | 299k | 122 `bash`, 11 `read`, 1 `grep`/1 `glob`, 0 `write`/`edit`, 13 python + 7 `cat >`; `ChapterOverlay.tsx` 340, `ManualChapterEdit.tsx` 611, `chapterCache.ts` 158, `api/chapters.ts` 47, тесты `ChapterOverlay.test.tsx` 604 / `ManualChapterEdit.test.tsx` 928; 11 гейтов, 2 полных `npm test`; M |
| dev T-025 `1ee2e39b…` | **16,03M** | 67 | 100 | 20,4 мин | 239k | 94 `bash`, 6 `read`, 0 `write`/`edit`, 11 python + 2 `cat >`; `AiEditOverlay.tsx` 1 109, `AiEditOverlay.test.tsx` 1 179, `test/edit-fakes.ts` +10; 15 гейтов, 2 полных `npm test`; S |
| dev T-026 `cdf02420…` | **30,64M** | 103 | 155 | 34,3 мин | 297k | 134 `bash`, 14 `read`, 1 `glob`, 2 `write` + 4 `job_output`, 17 python + 1 `cat >`; `ExportSheet.tsx` 888, `ExportSheet.test.tsx` 1 734, `api/export.ts` +2/−2; 32 команды гейтов, 4 полных `npm test`; M |
| ревью `b61acbec…` | **21,58M** | 91 | 163 | 15,5 мин | 237k | 148 `bash`, 15 `read`, 0 правок; `lint`/`tsc` зелёный, `npm test`/`vitest` — `EACCES` (`node_modules/.vite-temp`, `/tmp`), 0 успешных прогонов тестов; `APPROVE` + 4 |
| **Итого без LEARN** | **137,84M** | **507** | **850** | **142,0 мин** | **272k** | dev 116,26M (84,3%) + ревью 21,58M (15,7%); LEARN — текущая сессия |

**Дифф.** 35 файлов `app/web` (19 новых + 16 изменённых) / **+14 706 / −35**:
продукт ≈6 508 строк (12 новых файлов: `AiEditOverlay` 1 109, `ExportSheet`
888, `ManualChapterEdit` 611, `ManualSheetEdit` 533, `SheetOverlay` 423,
`AttachPicker` 350, `ChapterOverlay` 340, `attachCache` 183, `chapterCache`
158, `attachFlow` 133, `sheetFormat` 84, `api/attachments` 81; плюс правки
`DeskScreen` +287, `index.ts` +227, `components.css` +859, кэшей/API), тесты
≈8 198 строк (7 новых файлов: `ExportSheet.test` 1 734, `AttachPicker.test`
1 518, `AiEditOverlay.test` 1 179, `ManualChapterEdit.test` 928,
`ManualSheetEdit.test` 873, `SheetOverlay.test` 724, `ChapterOverlay.test`
604; плюс фейки/расширения тестов). **`git add -N` снова не сделан:** 7
untracked-файлов / 5 259 строк (~36% вставок) не попали в `git diff --stat`,
ревьюер читал их через `read`/`git status` (факт `224`, скил `review-scope`).
Финальные гейты разработчиков: 4 полных `npm test` в T-026 и 2 в T-022/T-024/
T-025, финальный прогон зелёный; ревью гейты не подтвердило (`EACCES`).

**Что сделано (T-022…T-026).**
- **Лист (T-022).** `SheetOverlay` показывает лист через `DeskOverlayStack`:
  шапка с «‹», названием (`title || "Новая запись"`), удалением; подзаголовок
  `<дата> · <время>`; сегмент «Отформатировал»/«Как сказал» (при
  `format_status=failed` скрыт, плашка «Не удалось отформатировать — показываем
  как сказали.» + «Повторить» и сырой текст); текст PT Serif 17,5 px с
  переносами/прокруткой; действия «Прикрепить к книге или главе…», «Править
  текст», «Отправить в чат»; удаление с подтверждением. `ManualSheetEdit` —
  ручная правка без ИИ: `PATCH /api/dictation/texts/:textId/text` с `variant`/
  `expectedText`/`expectedUpdatedAt`, пустой текст не сохраняется, несохранённый
  выход даёт «Сохранить изменения?», `409 sheet_changed` показывает русскую
  ошибку с повтором/копированием и сохраняет ввод, успех — тост «Сохранено»;
  `sheetFormat.ts` — чистые правила варианта/подзаголовка.
- **Прикрепление (T-023).** `AttachPicker` — шторка «Куда прикрепить лист?» со
  списком книг/глав и «＋ Новая глава/книга», зонами ≥44 px и состояниями
  загрузки/ошибки/пустого списка; `attachFlow.ts`/`attachCache.ts` вызывают
  `POST /api/attachments` с выбранным вариантом текста и `Idempotency-Key`,
  убирают лист из ленты, обновляют кэши `books`/`structure`/`session`/кэш
  листов/поиска и показывают тост 6,5 с с «Отменить», вызывающей
  `POST /api/operations/:operationId/undo`; при `409 undo_conflict`/сети —
  понятная ошибка без потери текста, повтор с тем же ключом не дублирует
  абзацы.
- **Глава и ручная правка (T-024).** `ChapterOverlay` — оверлей главы «Стола»:
  «‹», название, иконка «поделиться», `<N слов> · <название книги>`, абзацы
  `<p>` с тапом/Enter/Space, пустое состояние, «Править текст»/«ИИ-правка».
  `ManualChapterEdit` — правка всего текста или абзаца (`scope: "chapter" |
  "paragraph"` через `PATCH /api/chapters/:chapterId/text`, `expectedText`/
  `expectedUpdatedAt`, `Idempotency-Key`), пустой абзац при сохранении удаляет
  абзац, пустая глава допустима; `409 chapter_changed` с повтором/копированием
  без потери ввода; `chapterCache.ts` — единая точка обновления
  `chapter`/`structure`/`session`/`search` и производных объёма слов.
- **ИИ-правка (T-025).** `AiEditOverlay` переносит существующий поток правки в
  оверлей «Стола»: сегмент «Голосом»/«Текстом», поле инструкции, карточки
  «До»/«После», `POST /api/edits/text|audio` с областью абзаца и
  `Idempotency-Key`, `apply`/`reject`, прежние `409 edit_stale`/
  `edit_already_decided`/`no_active_chapter`; после «Применить» — тост «Глава
  поправлена · Отменить» (6,5 с) → `POST /api/edits/undo`; ошибки/пустая глава
  показывают русские сообщения и не теряют инструкцию.
- **Экспорт (T-026).** `ExportSheet` — шторка «Отправить в чат» с сегментом
  «Что отправить» («Вся книга»/«Эта глава», для листа скрыт), форматом
  Markdown/DOCX, строкой «Будет отправлен: <имя файла>» по
  `web/src/lib/export-filename.ts` (включая лист), `POST /api/export` со
  `scope`/`targetId`/`format`/`Idempotency-Key`, тостом «Отправлено в чат:
  <имя файла>», обработкой `empty-book`/`400/404/409/502/503`/сети и
  предвыбором из query.
- **Общие правила.** Все оверлеи открываются только через `DeskOverlayStack`
  (`role="dialog"`, `aria-modal`, `aria-labelledby`, `aria-hidden`,
  focus-trap, Escape/фон/BackButton), тач-зоны ≥44 px, 320–430 px без
  горизонтальной прокрутки, только токены «Рукописи» и `prefers-reduced-motion`,
  без `innerHTML`/`dangerouslySetInnerHTML`, без утечек `initData`/`ownerId`/
  текста в DOM/логи.

**Уроки.**
1. **Батч из пяти оверлеев — 116,26M dev, ревью 21,58M (15,7%).** Задачи шли
   без ANALYZE/PLAN и без фикса, но каждая стоила 16–31M dev: 0 `write`/`edit`
   и 27 python-правок в T-022, 30,6M в T-026 при тесте 1 734 строки и 4 полных
   `npm test`. Общий объём — 35 файлов / +14 706, вдвое больше цикла 52.
2. **Ярлыки `M`/`S` снова мимо в 3–5 раз:** T-022…T-026 — 4 `M` + `S`, факт
   16,03–30,64M dev; T-025 с ярлыком `S` (16,03M) дороже T-023 (`M`, 17,10M)
   почти вплотную, а T-026 (`M`) — 30,64M. Бюджет по классу: «шторка поверх
   готового API с крупным тестом 700–1 700 строк» 16–31M dev на задачу
   (факт `223`).
3. **`git add -N` не сделан ни одной задачей** (7 untracked / 5 259 строк,
   ~36% вставок скрыты): серия циклов 21/27–32/36/39/49–53. Ревьюер нашёл
   файлы через `git status`/`read`, но ревью всё равно 21,58M / 91 шаг.
4. **Ревью батча 35 файлов / +14,7k строк без прогонов `npm test` — 21,58M /
   91 шаг** (выше прежнего класса 16–18M / 85–90): читаются реализации
   6 крупных тестов (1 500–1 700 строк), 0 успешных прогонов из-за `EACCES`.
   При таком батче закладывать 20–22M / 90–100 шагов и один фикс-раунд
   12–16M при `ISSUES`.
5. **Дублирование ~300 строк** в `ManualSheetEdit.tsx`/`ManualChapterEdit.tsx`
   (сохранение/конфликт/повтор/копирование) — кандидат на общий хук/helper до
   следующей ручной правки (замечание `APPROVE`, факт `224`).

**Связано:** факты `201`–`221`, `222`–`224`; ADR-104…ADR-107; скилы
`desk-shell`, `review-scope`, `readonly-review`, `edit-batching`,
`cycle-cost-audit`, `retro-lean`, `intake`.
