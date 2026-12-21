# `toHaveAttribute(name, undefined)` и `rule(".a")` на группе селекторов: 2 красных состояния × 2 failed теста (≈0,42M) и смена workdir с потерей правки

**Что случилось (цикл 51, T-016).** После написания компонентов и
`DeskPrimitives.test.tsx` (725 строк) первый целевой прогон (`npx vitest run
--project web web/src/components/components.test.tsx
web/src/components/DeskPrimitives.test.tsx web/src/styles/tokens.test.ts`,
шаг 38) дал **2 failed из 17** — обе ошибки в самом тесте, не в продукте:

1. `expect(active).toHaveAttribute("data-paused", undefined)` — в jest-dom
   второй аргумент `undefined` означает «атрибут **есть**» (проверка
   наличия), а не «значения нет»; у активной волны атрибута нет, тест упал.
   Нужно `expect(active).not.toHaveAttribute("data-paused")`.
2. CSS-хелпер `rule(selector)` строит regex `${escaped}\s*\{([^}]*)\}`, но
   правило паузы в `components.css` сгруппировано:
   `.desk-wave--paused .desk-wave__bar, .desk-wave.is-paused .desk-wave__bar,
   .desk-wave[data-paused="true"] .desk-wave__bar { animation-play-state:
   paused; }` — после первого селектора идёт `,`, а не `{`, хелпер бросил
   `Error: В components.css нет правила .desk-wave--paused .desk-wave__bar`.

Вторая попытка (шаг 39): dev сменил `workdir` на `app/` (чтобы запускать
`npx vitest` из `app`), но python-правка осталась с путём
`Path('app/web/src/components/DeskPrimitives.test.tsx')` → `FileNotFoundError`,
дерево не изменилось, тот же прогон снова 2 failed (впустую ≈0,21M токенов
одного шага). Только шаг 40 с путём `web/src/...` применил обе правки
(`not.toHaveAttribute` + regex по групповому правилу) → 107 passed (3 файла),
затем полный `npm test` с первого раза зелёный (1 769 passed / 14 skipped),
`lint`/`build` зелёные. Итог dev: 6 команд гейтов / **2 красных состояния**
(3 целевых прогона `vitest`, 4 failed-ассерта = ≈0,42M / 2 шага, ~6,5% dev).

**Уроки.**
- Проверять **отсутствие** атрибута только `not.toHaveAttribute(name)`;
  `toHaveAttribute(name, undefined)` в jest-dom — проверка наличия.
- Хелпер `rule(selector)` со схемой `${selector}\s*\{` применим только к
  одиночному селектору. Для правила, которое может быть в списке
  (`.a, .b, .c { … }`), искать `/selector[^{}]*\{([^}]*)\}/` (с проверкой, что
  селектор входит в список до `{`), либо явно проверять заранее заданный
  групповой regex; новые CSS-контрактные тесты прогонять целевым `vitest` до
  полного `npm test`.
- После смены `workdir` (репозиторий ↔ `app/`) перепроверять относительные
  пути в `cat >`/`python3`/`edit`; `FileNotFoundError` в выводе python —
  сигнал, что правка не применена, не гнать тест повторно.
- Точечно править тест `edit` с уникальным якорем (а не python-heredoc);
  правка 1–2 строк после красного прогона должна быть видна в метрике.

**Связано:** факты `162`, `180`, `215`; скилы `css-contract-gates`,
`test-gates`, `edit-batching`.
