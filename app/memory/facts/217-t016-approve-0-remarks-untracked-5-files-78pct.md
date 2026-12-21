# T-016: `APPROVE` без замечаний (1,09M / 16 шагов) при 5 untracked-файлах (974 строки, 78% вставок) вне diffstat; тесты в ревью не запускались

**Что случилось (цикл 51, T-016).** Разработчик создал 5 новых файлов
(`Sheet.tsx` 22, `ConfirmBar.tsx` 72, `ToastHost.tsx` 123, `OfflineBanner.tsx`
32, `DeskPrimitives.test.tsx` 725 — всего 974 строки) и изменил 5 существующих
(`Icon.tsx` +93/−44, `Waveform.tsx` +22/−8, `components.test.tsx` +24/−3,
`index.ts` +18, `components.css` +111). В конце выполнен `git status --short`
и `git diff --stat` (шаг 43 сессии `8dee84ab…`), но `git add -N` снова не
сделан: в ревью ушёл diffstat `6 files / +271/−58` (включая служебный
`tasks.md` +3/−3) — **5 новых файлов / 974 строки = 78,4% вставок приложения
скрыты**. Серия повторов `git add -N`: 21/27–32/36/39/49/50/**51** (факт
`210`).

**Как прошло ревью (`4c481f96…`, 1,09M / 16 шагов / 40 инструментов).**
Первым шагом `git status` + `git diff 70c7791 --stat` + `ls
app/web/src/components/` + `read` all 5 новых файлов (9 `read`-вызовов),
затем статические проверки (`tsc --noEmit -p web/tsconfig.json` и
`tsc --noEmit` — оба зелёные; `npm test` — `EACCES` на
`node_modules/.vite-temp/vitest.config.ts.timestamp-...mjs`; `vitest run
--configLoader runner` — 1 file failed / no tests), сверка критериев по
коду/CSS. **Вердикт: `APPROVE`, 0 замечаний** (впервые за несколько циклов
после 7 неблокирующих T-015, факт `214`). Все 7 замечаний T-015 остаются
долгом к T-032/гигиене — T-016 их не касается.

**Что покрыто тестами dev (и подтверждено финальным прогоном).**
`DeskPrimitives.test.tsx` 17 `it` проверяют: `Sheet`/`Overlay` через
`BottomSheet` (dialog/aria-modal/labelledby, закрытие кнопкой/Escape/фоном,
focus trap и возврат фокуса, `body.overflow`), `ConfirmBar` (текст, две
кнопки, `danger`, `pending`/`aria-busy`), `ToastHost` (таймеры 2,2/3,2/6,5 с,
`resolveToastDuration`, очистка при смене id/действии/размонтировании,
`alert`/`status`), `OfflineBanner` (дословный текст, `visible=false`),
`Waveform` (14 полос, `data-paused`, CSS `animation-play-state: paused`,
reduced-motion `animation: none`/`opacity: .85`), `Icon` (все имена,
`aria-hidden`/`focusable="false"`, без `use/image/text`/URL) и границы
(отсутствие API/`innerHTML`/внешних URL, зоны ≥44 px, переходы 150–300 ms).
Полный `SOFIA_TEST_BUILD=1 npm test` — 1 769 passed / 14 skipped (136 файлов /
5 skipped, 120,64 с), `lint` и `build` зелёные.

**Уроки.**
- `git add -N app/` — в том же шаге, что `write`/`cat >`, до гейтов; в отчёте
  dev перечислять новые файлы поимённо и писать «diffstat после `git add -N`»;
  если `git status --short` показывает `??` в `app/web/src` — это стоп-сигнал
  перед сдачей. Ревьюеру первым шагом `git status --short` + `ls`/`glob`
  новых каталогов, затем `read` untracked; не полагаться на diffstat.
- Когда тесты в read-only песочнице не запускаются, в отчёте ревьюера явно
  писать «0 прогонов (`EACCES`), проверено статически + `tsc`», перечислять
  сверенные контракты и опираться на зелёный полный прогон dev; стоимость
  такого ревью 1,0–1,5M / 15–20 шагов (T-014 1,14M / 18, T-016 1,09M / 16) —
  это ниже общего пола 1,9–3,1M, но не признак «дешёвого класса» (факт
  `216`).

**Связано:** факты `210`, `214`, `215`, `216`; ADR-103; скилы `review-scope`,
`readonly-review`, `ui-kit`, `css-contract-gates`.
