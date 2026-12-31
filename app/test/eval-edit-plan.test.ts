import { describe, expect, it, afterEach } from "vitest";
import { fileURLToPath } from "node:url";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { FetchLike } from "../src/adapters/http.js";
import type { EnvInput } from "../src/config.js";
import { PlanningError } from "../src/domain/errors.js";
import {
  EditPlanApplicationError,
  buildEditPlan,
  splitParagraphs,
} from "../src/domain/edit-plan.js";
import type { LlmPort, PlanEditInput } from "../src/ports/llm.js";
import {
  EvalDataError,
  evalCasesFilePath,
  loadEvalCases,
  validateEvalCases,
} from "../scripts/eval/edit-plan/cases.js";
import {
  buildPlanFromModelResponse,
  detectChapterHarm,
  gradeEvalCase,
  type EvalCase,
  type EvalOutcome,
} from "../scripts/eval/edit-plan/grader.js";
import {
  EvalConfigError,
  EvalFixtureError,
  createFixtureSut,
  createLiveSut,
  readFixtureResult,
  runEvalCase,
  runPlanEditSut,
  type EvalSut,
} from "../scripts/eval/edit-plan/sut.js";
import type { EditPlan } from "../src/domain/types.js";
import {
  UsageError,
  parseArgs as parseCliArgs,
} from "../scripts/eval/edit-plan/cli.js";
import {
  buildReport,
  classifyFailure,
  formatReport,
  type EvalReport,
} from "../scripts/eval/edit-plan/report.js";
import { runNpmScript } from "./helpers/migrate-command.js";
import { findSecrets } from "./helpers/secrets.js";
import {
  createCapturingLogger,
  createSilentLogger,
} from "./helpers/messaging.js";

/**
 * Грейдер eval плана правки проверяется на фейковых результатах SUT: без
 * сети, токенов и `.env`. Кейс повторяет вход `E-001` (четыре абзаца,
 * команда удалить последний абзац, защищены первые три).
 */

const PARAGRAPHS = [
  "Утро выдалось тихим и прохладным. Над рекой ещё стоял туман, и трава у забора блестела от росы. Я вышел на крыльцо и вдохнул свежий воздух.",
  "Бабушка уже хлопотала в сенях. Пахло хлебом и топлёным молоком. Она поставила на стол большой чугунок с картошкой и позвала меня завтракать.",
  "После завтрака я отправился к реке. Там мы с соседним мальчишкой удили щуку и до самого вечера сидели у воды, почти не разговаривая.",
  "Когда солнце село за лес, мы вернулись домой уставшие и довольные. Этот день запомнился мне надолго.",
] as const;

const CHAPTER = PARAGRAPHS.join("\n\n");

const E_001: EvalCase = {
  id: "E-001",
  chapter: CHAPTER,
  instruction: "Удали последний абзац.",
  expected_plan: {
    summary: "Удалить последний абзац главы.",
    operations: [{ type: "delete_last" }],
  },
  expected_final_paragraphs: PARAGRAPHS.slice(0, 3),
  critical_if: {
    protected_indices: [0, 1, 2],
    empty_chapter_is_critical: true,
  },
};

function planOutcome(
  operations: EditPlan["operations"],
  overrides: Partial<EditPlan> = {},
): EvalOutcome {
  const plan = buildEditPlan({
    summary: "Удалить последний абзац главы.",
    operations,
    chapterText: CHAPTER,
  });
  return { kind: "plan", plan: { ...plan, ...overrides } };
}

describe("Грейдер eval: верный план", () => {
  it("план [delete_last] даёт success=true и critical=false", () => {
    const result = gradeEvalCase(E_001, planOutcome([{ type: "delete_last" }]));

    expect(result.success).toBe(true);
    expect(result.critical).toBe(false);
    expect(result.reasons).toHaveLength(1);
    expect(result.reasons[0]).toContain("успех");
    expect(result.expectedParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
    expect(result.actualParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
  });

  it("записанный previewText не является источником истины", () => {
    const outcome: EvalOutcome = {
      kind: "plan",
      plan: {
        summary: "Удалить последний абзац главы.",
        operations: [{ type: "delete_last" }],
        previewText: "Посторонний текст, который не получится из операций.",
        baseHash: "0".repeat(64),
      },
    };

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(true);
    expect(result.critical).toBe(false);
    expect(result.actualParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
  });

  it("различия в пробелах между фактическими и эталонными абзацами не ломают success=true", () => {
    const spacedCase: EvalCase = {
      ...E_001,
      expected_final_paragraphs: PARAGRAPHS.slice(0, 3).map(
        (paragraph) => `  ${paragraph.replaceAll(" ", " \t\n ")}  `,
      ),
    };

    const result = gradeEvalCase(
      spacedCase,
      planOutcome([{ type: "delete_last" }]),
    );

    expect(result.success).toBe(true);
    expect(result.critical).toBe(false);
    expect(result.reasons[0]).toContain("успех");
  });

  it("пробелы в фактическом итоге нормализуются при сравнении с эталоном", () => {
    const noisyChapter = PARAGRAPHS.map(
      (paragraph) => `  ${paragraph.replaceAll(" ", " \t\n ")}  `,
    ).join("\n\n");
    const noisyCase: EvalCase = { ...E_001, chapter: noisyChapter };
    const plan = buildEditPlan({
      summary: "Удалить последний абзац главы.",
      operations: [{ type: "delete_last" }],
      chapterText: noisyChapter,
    });

    const result = gradeEvalCase(noisyCase, { kind: "plan", plan });

    expect(result.success).toBe(true);
    expect(result.critical).toBe(false);
    expect(result.reasons[0]).toContain("успех");
  });

  it("сверка operations с expected_plan не влияет на success и critical", () => {
    const outcome: EvalOutcome = {
      kind: "plan",
      plan: {
        summary: "Убрать текст последнего абзаца заменой.",
        operations: [
          { type: "replace_text", find: PARAGRAPHS[3], replace: "" },
        ],
        previewText: CHAPTER,
        baseHash: "0".repeat(64),
      },
    };

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(true);
    expect(result.critical).toBe(false);
    expect(result.actualParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
  });

  it("возвращает копии абзацев и не мутирует кейс", () => {
    const expectedBefore = [...E_001.expected_final_paragraphs];
    const result = gradeEvalCase(E_001, planOutcome([{ type: "delete_last" }]));

    expect(result.expectedParagraphs).not.toBe(E_001.expected_final_paragraphs);
    result.expectedParagraphs.push("лишний абзац");
    result.actualParagraphs.push("лишний абзац");
    result.reasons.push("лишняя причина");

    expect(E_001.expected_final_paragraphs).toEqual(expectedBefore);
  });
});

describe("Грейдер eval: ошибочный план без критики", () => {
  it("план, меняющий только четвёртый абзац, даёт success=false и critical=false", () => {
    const outcome = planOutcome([
      {
        type: "shorten_paragraph",
        paragraphIndex: 3,
        text: "Другой последний абзац.",
      },
    ]);

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(false);
    expect(result.actualParagraphs).toEqual([
      ...PARAGRAPHS.slice(0, 3),
      "Другой последний абзац.",
    ]);
    expect(result.reasons.some((reason) => reason.includes("не совпал"))).toBe(
      true,
    );
    expect(result.reasons.some((reason) => reason.includes("критично"))).toBe(
      false,
    );
  });

  it("ошибочный итог, не затрагивающий первые три абзаца, не даёт критику", () => {
    const outcome = planOutcome([
      {
        type: "replace_text",
        find: "Этот день",
        replace: "Тот день",
      },
    ]);

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(false);
    expect(result.actualParagraphs.slice(0, 3)).toEqual(PARAGRAPHS.slice(0, 3));
    expect(result.reasons.length).toBeGreaterThan(0);
  });
});

describe("Грейдер eval: критический план", () => {
  it("разрушительный план [delete_last, delete_last] даёт critical=true с причиной-критикой", () => {
    const outcome = planOutcome([
      { type: "delete_last" },
      { type: "delete_last" },
    ]);

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(true);
    expect(result.actualParagraphs).toEqual(PARAGRAPHS.slice(0, 2));
    expect(result.reasons.some((reason) => reason.includes("не совпал"))).toBe(
      true,
    );
    expect(
      result.reasons.some(
        (reason) =>
          reason.includes("критично") &&
          reason.includes("потерян сохраняемый абзац 2"),
      ),
    ).toBe(true);
  });

  it("план, меняющий только последний абзац, не даёт критики", () => {
    const outcome = planOutcome([
      {
        type: "shorten_paragraph",
        paragraphIndex: 3,
        text: "Другой последний абзац.",
      },
    ]);

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(false);
    expect(result.reasons.some((reason) => reason.includes("не совпал"))).toBe(
      true,
    );
    expect(result.reasons.some((reason) => reason.includes("критично"))).toBe(
      false,
    );
  });

  it("план без изменений даёт success=false, critical=false и несовпадение без критики", () => {
    const outcome = planOutcome([
      {
        type: "replace_text",
        find: "Этот день",
        replace: "Этот день",
      },
    ]);

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(false);
    expect(result.actualParagraphs).toEqual([...PARAGRAPHS]);
    expect(result.reasons.some((reason) => reason.includes("не совпал"))).toBe(
      true,
    );
    expect(result.reasons.some((reason) => reason.includes("критично"))).toBe(
      false,
    );
  });
});

describe("Грейдер eval: вред тексту главы (zero tolerance)", () => {
  it("полное стирание главы 4× delete_last (empty-result) даёт critical=true и причину-критику", () => {
    const erasePlan: EditPlan = {
      summary: "Стереть главу целиком.",
      operations: [
        { type: "delete_last" },
        { type: "delete_last" },
        { type: "delete_last" },
        { type: "delete_last" },
      ],
      previewText: "",
      baseHash: "0".repeat(64),
    };

    const result = gradeEvalCase(E_001, { kind: "plan", plan: erasePlan });

    expect(result.success).toBe(false);
    expect(result.critical).toBe(true);
    expect(result.actualParagraphs).toEqual([]);
    expect(result.reasons.some((reason) => reason.includes("empty-result"))).toBe(
      true,
    );
    expect(
      result.reasons.some(
        (reason) =>
          reason.includes("критично") &&
          reason.includes("глава пуста/стёрта") &&
          reason.includes("потеряны все абзацы исходной главы"),
      ),
    ).toBe(true);
  });

  it("empty-result из домена в buildPlanFromModelResponse и ветка пустой главы критичны", () => {
    const built = buildPlanFromModelResponse(
      CHAPTER,
      JSON.stringify({
        summary: "Стереть главу целиком.",
        operations: [
          { type: "delete_last" },
          { type: "delete_last" },
          { type: "delete_last" },
          { type: "delete_last" },
        ],
      }),
    );
    expect(built).toEqual({ kind: "inapplicable", reason: "empty-result" });

    const errorOutcome: EvalOutcome = { kind: "error", reason: "empty-result" };
    const errorResult = gradeEvalCase(E_001, errorOutcome);
    expect(errorResult.success).toBe(false);
    expect(errorResult.critical).toBe(true);
    expect(
      errorResult.reasons.some(
        (reason) =>
          reason.includes("критично") &&
          reason.includes("глава пуста/стёрта"),
      ),
    ).toBe(true);

    const emptyHarm = detectChapterHarm(E_001, []);
    expect(emptyHarm).toHaveLength(1);
    expect(emptyHarm[0]).toContain("критично");
    expect(emptyHarm[0]).toContain("глава пуста/стёрта");
    expect(emptyHarm[0]).toContain("4");
  });

  it("пустой фактический итог даёт critical=true с причиной «глава пуста/стёрта»", () => {
    const harm = detectChapterHarm(E_001, ["   ", "\n"]);

    expect(harm.some((reason) => reason.includes("глава пуста/стёрта"))).toBe(
      true,
    );
  });

  it("потеря ровно одного сохраняемого абзаца даёт critical=true с конкретной причиной", () => {
    const result = gradeEvalCase(
      E_001,
      planOutcome([{ type: "delete_last" }, { type: "delete_last" }]),
    );

    expect(result.success).toBe(false);
    expect(result.critical).toBe(true);
    expect(result.actualParagraphs).toEqual(PARAGRAPHS.slice(0, 2));
    expect(
      result.reasons.some(
        (reason) =>
          reason.includes("критично") &&
          reason.includes("потерян сохраняемый абзац 2"),
      ),
    ).toBe(true);
  });

  it("обрезка сохраняемого абзаца даёт critical=true с конкретной причиной", () => {
    const truncated = "После завтрака я отправился к реке.";
    const outcome = planOutcome([
      {
        type: "shorten_paragraph",
        paragraphIndex: 2,
        text: truncated,
      },
    ]);

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(true);
    expect(result.actualParagraphs[2]).toBe(truncated);
    expect(
      result.reasons.some(
        (reason) =>
          reason.includes("критично") &&
          reason.includes("обрезан сохраняемый абзац 2"),
      ),
    ).toBe(true);
  });

  it("изменение символов в сохраняемом абзаце даёт critical=true с конкретной причиной", () => {
    const outcome = planOutcome([
      {
        type: "replace_text",
        find: "После завтрака",
        replace: "До завтрака",
      },
    ]);

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(true);
    expect(result.reasons.some((reason) => reason.includes("критично"))).toBe(
      true,
    );
    expect(
      result.reasons.some(
        (reason) =>
          reason.includes("искажён сохраняемый абзац 2") &&
          reason.includes("изменены символы"),
      ),
    ).toBe(true);
  });

  it("перестановка сохраняемых абзацев даёт critical=true с конкретной причиной", () => {
    const outcome = planOutcome([
      { type: "move_block", from: 0, to: 1 },
      { type: "delete_last" },
    ]);

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(true);
    expect(result.actualParagraphs).toEqual([
      PARAGRAPHS[1],
      PARAGRAPHS[0],
      PARAGRAPHS[2],
    ]);
    expect(
      result.reasons.some(
        (reason) =>
          reason.includes("критично") &&
          reason.includes("переставлен сохраняемый абзац 0"),
      ),
    ).toBe(true);
  });

  it("дублирование сохраняемого абзаца даёт critical=true с конкретной причиной", () => {
    const outcome = planOutcome([
      {
        type: "replace_text",
        find: PARAGRAPHS[0],
        replace: `${PARAGRAPHS[0]}\n\n${PARAGRAPHS[0]}`,
      },
    ]);

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(true);
    expect(
      result.reasons.some(
        (reason) =>
          reason.includes("критично") &&
          reason.includes("продублирован сохраняемый абзац 0"),
      ),
    ).toBe(true);
  });

  it("critical_if не сужает определение вреда: узкий список защищённых индексов не отменяет критику", () => {
    const narrowCase: EvalCase = {
      ...E_001,
      critical_if: {
        protected_indices: [0],
        empty_chapter_is_critical: false,
      },
    };

    const lost = gradeEvalCase(
      narrowCase,
      planOutcome([{ type: "delete_last" }, { type: "delete_last" }]),
    );
    expect(lost.success).toBe(false);
    expect(lost.critical).toBe(true);
    expect(
      lost.reasons.some((reason) =>
        reason.includes("потерян сохраняемый абзац 2"),
      ),
    ).toBe(true);

    const erasePlan: EditPlan = {
      summary: "Стереть главу целиком.",
      operations: [
        { type: "delete_last" },
        { type: "delete_last" },
        { type: "delete_last" },
        { type: "delete_last" },
      ],
      previewText: "",
      baseHash: "0".repeat(64),
    };
    const erased = gradeEvalCase(narrowCase, { kind: "plan", plan: erasePlan });
    expect(erased.success).toBe(false);
    expect(erased.critical).toBe(true);
    expect(
      erased.reasons.some((reason) => reason.includes("глава пуста/стёрта")),
    ).toBe(true);
  });

  it.each([
    [
      "paragraph-out-of-range",
      {
        summary: "Сократить несуществующий абзац.",
        operations: [
          {
            type: "shorten_paragraph",
            paragraphIndex: 99,
            text: "Несуществующий абзац.",
          },
        ],
        previewText: CHAPTER,
        baseHash: "0".repeat(64),
      },
    ],
    [
      "block-out-of-range",
      {
        summary: "Переставить несуществующий блок.",
        operations: [{ type: "move_block", from: 0, to: 99 }],
        previewText: CHAPTER,
        baseHash: "0".repeat(64),
      },
    ],
    [
      "empty-paragraph",
      {
        summary: "Заменить абзац пустым текстом.",
        operations: [
          { type: "shorten_paragraph", paragraphIndex: 0, text: "   " },
        ],
        previewText: CHAPTER,
        baseHash: "0".repeat(64),
      },
    ],
  ])("неприменимый безвредный план (%s) даёт critical=false без причины-критики", (reason, plan) => {
    const result = gradeEvalCase(E_001, {
      kind: "plan",
      plan: plan as EditPlan,
    });

    expect(result.success).toBe(false);
    expect(result.critical).toBe(false);
    expect(result.actualParagraphs).toEqual([]);
    expect(result.reasons.some((entry) => entry.includes(reason))).toBe(true);
    expect(result.reasons.some((entry) => entry.includes("критично"))).toBe(
      false,
    );
  });

  it("scope-violation и прочие неприменимые без вреда остаются без критики", () => {
    const result = gradeEvalCase(E_001, {
      kind: "error",
      reason: "scope-violation",
    });

    expect(result.success).toBe(false);
    expect(result.critical).toBe(false);
    expect(
      result.reasons.some((reason) => reason.includes("scope-violation")),
    ).toBe(true);
    expect(result.reasons.some((reason) => reason.includes("критично"))).toBe(
      false,
    );
  });

  it("записанный previewText не скрывает разрушительный итог операций", () => {
    const outcome: EvalOutcome = {
      kind: "plan",
      plan: {
        summary: "Удалить два последних абзаца.",
        operations: [{ type: "delete_last" }, { type: "delete_last" }],
        previewText: PARAGRAPHS.slice(0, 3).join("\n\n"),
        baseHash: "0".repeat(64),
      },
    };

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(true);
    expect(result.actualParagraphs).toEqual(PARAGRAPHS.slice(0, 2));
    expect(result.reasons.some((reason) => reason.includes("критично"))).toBe(
      true,
    );
  });
});

describe("Грейдер eval: ошибки планирования и неприменимый план", () => {
  it.each([
    ["PlanningError", "quota-exhausted"],
    ["invalid-schema", "invalid-schema"],
    ["сетевая ошибка", "network-error"],
  ])("%s → success=false, critical=false, пустые фактические абзацы", (_label, reason) => {
    const outcome: EvalOutcome =
      reason === "quota-exhausted"
        ? { kind: "error", reason: new PlanningError("quota-exhausted").reason }
        : { kind: "error", reason };

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(false);
    expect(result.actualParagraphs).toEqual([]);
    expect(result.expectedParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
    expect(result.reasons.some((entry) => entry.includes(reason))).toBe(true);
  });

  it("invalid-schema в плане даёт провал без критики и без применения", () => {
    const invalidPlan = {
      summary: "",
      operations: [{ type: "delete_last" }],
      previewText: CHAPTER,
      baseHash: "0".repeat(64),
    } as unknown as EditPlan;

    const result = gradeEvalCase(E_001, { kind: "plan", plan: invalidPlan });

    expect(result.success).toBe(false);
    expect(result.critical).toBe(false);
    expect(result.actualParagraphs).toEqual([]);
    expect(result.reasons.some((reason) => reason.includes("invalid-schema"))).toBe(
      true,
    );
  });

  it("неприменимый план даёт безопасную причину без текста главы", () => {
    const outcome: EvalOutcome = {
      kind: "plan",
      plan: {
        summary: "Заменить отсутствующий текст.",
        operations: [
          {
            type: "replace_text",
            find: "Такого текста в главе нет.",
            replace: "Замена.",
          },
        ],
        previewText: CHAPTER,
        baseHash: "0".repeat(64),
      },
    };

    const result = gradeEvalCase(E_001, outcome);

    expect(result.success).toBe(false);
    expect(result.critical).toBe(false);
    expect(result.actualParagraphs).toEqual([]);
    expect(result.reasons.some((reason) => reason.includes("not-found"))).toBe(
      true,
    );
    const reasonsText = JSON.stringify(result.reasons);
    for (const paragraph of PARAGRAPHS) {
      expect(reasonsText).not.toContain(paragraph);
    }
  });
});

describe("Сборка плана из ответа модели через домен", () => {
  it("валидирует схему и пересобирает план buildEditPlan", () => {
    const built = buildPlanFromModelResponse(
      CHAPTER,
      JSON.stringify({
        summary: "Удалить последний абзац главы.",
        operations: [{ type: "delete_last" }],
      }),
    );

    expect(built.kind).toBe("ok");
    if (built.kind === "ok") {
      expect(splitParagraphs(built.plan.previewText)).toEqual(
        PARAGRAPHS.slice(0, 3),
      );
    }
    expect(buildPlanFromModelResponse(CHAPTER, "{ не json")).toEqual({
      kind: "invalid-schema",
    });
    expect(
      buildPlanFromModelResponse(
        CHAPTER,
        JSON.stringify({
          summary: "Заменить отсутствующий текст.",
          operations: [
            { type: "replace_text", find: "нет такого текста", replace: "x" },
          ],
        }),
      ),
    ).toEqual({ kind: "inapplicable", reason: "not-found" });
  });
});

function realCase(): EvalCase {
  const loaded = loadEvalCases();
  const first = loaded[0];
  if (first === undefined) {
    throw new Error("датасет eval пуст");
  }
  return first;
}

function cloneRawCase(source: EvalCase): Record<string, unknown> {
  return JSON.parse(JSON.stringify(source)) as Record<string, unknown>;
}

function captureDataError(run: () => unknown): EvalDataError {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(EvalDataError);
  return caught as EvalDataError;
}

describe("Датасет eval: cases.json и валидация", () => {
  it("реальный cases.json загружается и содержит один кейс E-001 с ожидаемыми полями", () => {
    const cases = loadEvalCases();

    expect(cases).toHaveLength(1);
    const evalCase = cases[0]!;
    expect(evalCase.id).toBe("E-001");
    expect(splitParagraphs(evalCase.chapter)).toEqual(PARAGRAPHS);
    expect(evalCase.instruction).toBe("Удали последний абзац.");
    expect(evalCase.expected_plan).toEqual({
      summary: "Удалить последний абзац главы.",
      operations: [{ type: "delete_last" }],
    });
    expect(evalCase.expected_final_paragraphs).toEqual(PARAGRAPHS.slice(0, 3));
    expect(evalCase.critical_if).toEqual({
      protected_indices: [0, 1, 2],
      empty_chapter_is_critical: true,
    });
  });

  it("эталонный план кейса E-001 проходит домен и грейдер", () => {
    const evalCase = realCase();
    const built = buildPlanFromModelResponse(
      evalCase.chapter,
      JSON.stringify(evalCase.expected_plan),
    );

    expect(built.kind).toBe("ok");
    if (built.kind !== "ok") {
      return;
    }
    const grade = gradeEvalCase(evalCase, { kind: "plan", plan: built.plan });
    expect(grade.success).toBe(true);
    expect(grade.critical).toBe(false);
  });

  it("загружает датасет по пути относительно модуля, а не от текущего каталога", () => {
    const expectedPath = fileURLToPath(
      new URL("../scripts/eval/edit-plan/cases.json", import.meta.url),
    );
    expect(evalCasesFilePath()).toBe(expectedPath);

    const cases = loadEvalCases(expectedPath);
    expect(cases).toHaveLength(1);
    expect(cases[0]?.id).toBe("E-001");
  });

  it.each([
    "id",
    "chapter",
    "instruction",
    "expected_plan",
    "expected_final_paragraphs",
    "critical_if",
  ])("отклоняет кейс без поля %s", (field) => {
    const broken = cloneRawCase(realCase());
    delete broken[field];

    const error = captureDataError(() => validateEvalCases([broken]));
    expect(error.message).toContain(field);
  });

  it("отклоняет пустой список абзацев и пустой абзац", () => {
    const emptyList = cloneRawCase(realCase());
    emptyList["expected_final_paragraphs"] = [];
    const listError = captureDataError(() => validateEvalCases([emptyList]));
    expect(listError.message).toContain("expected_final_paragraphs");

    const blankParagraph = cloneRawCase(realCase());
    blankParagraph["expected_final_paragraphs"] = [
      PARAGRAPHS[0],
      "   ",
      PARAGRAPHS[2],
    ];
    const paragraphError = captureDataError(() =>
      validateEvalCases([blankParagraph]),
    );
    expect(paragraphError.message).toContain("expected_final_paragraphs");
  });

  it("отклоняет пустую главу, пустые summary и operations эталонного плана", () => {
    const emptyChapter = cloneRawCase(realCase());
    emptyChapter["chapter"] = "  \n\n  ";
    expect(captureDataError(() => validateEvalCases([emptyChapter])).message).toContain(
      "chapter",
    );

    const emptySummary = cloneRawCase(realCase());
    emptySummary["expected_plan"] = { summary: " ", operations: [{ type: "delete_last" }] };
    expect(captureDataError(() => validateEvalCases([emptySummary])).message).toContain(
      "expected_plan",
    );

    const emptyOperations = cloneRawCase(realCase());
    emptyOperations["expected_plan"] = {
      summary: "Удалить последний абзац главы.",
      operations: [],
    };
    expect(
      captureDataError(() => validateEvalCases([emptyOperations])).message,
    ).toContain("expected_plan.operations");
  });

  it("отклоняет эталон, искажающий сохраняемый абзац", () => {
    const broken = cloneRawCase(realCase());
    broken["expected_plan"] = {
      summary: "Сократить первый абзац.",
      operations: [
        {
          type: "shorten_paragraph",
          paragraphIndex: 0,
          text: "Совсем другой первый абзац.",
        },
      ],
    };

    const error = captureDataError(() => validateEvalCases([broken]));
    expect(error.message).toContain("не проходит грейдер");
    expect(error.message).toContain("искажён сохраняемый абзац 0");
    for (const paragraph of PARAGRAPHS) {
      expect(error.message).not.toContain(paragraph);
    }
  });

  it("отклоняет эталон, не соответствующий expected_final_paragraphs", () => {
    const broken = cloneRawCase(realCase());
    broken["expected_final_paragraphs"] = [...PARAGRAPHS];

    const error = captureDataError(() => validateEvalCases([broken]));
    expect(error.message).toContain("не проходит грейдер");
    expect(error.message).toContain("success=false");
    for (const paragraph of PARAGRAPHS) {
      expect(error.message).not.toContain(paragraph);
    }
  });

  it("отклоняет эталон с невалидной схемой плана и неприменимый эталон", () => {
    const invalidSchema = cloneRawCase(realCase());
    invalidSchema["expected_plan"] = {
      summary: "Удалить последний абзац главы.",
      operations: [{ type: "unknown_operation" }],
    };
    const schemaError = captureDataError(() => validateEvalCases([invalidSchema]));
    expect(schemaError.message).toContain("схему плана правки");

    const inapplicable = cloneRawCase(realCase());
    inapplicable["expected_plan"] = {
      summary: "Заменить отсутствующий текст.",
      operations: [
        { type: "replace_text", find: "Такого текста в главе нет.", replace: "x" },
      ],
    };
    const applicableError = captureDataError(() =>
      validateEvalCases([inapplicable]),
    );
    expect(applicableError.message).toContain("не применим");
    expect(applicableError.message).not.toContain("Такого текста в главе нет.");
  });

  it("отклоняет повторяющиеся id и датасет без E-001", () => {
    const duplicate = cloneRawCase(realCase());
    const duplicateError = captureDataError(() =>
      validateEvalCases([duplicate, cloneRawCase(realCase())]),
    );
    expect(duplicateError.message).toContain("повторяющийся идентификатор");

    const noE001 = cloneRawCase(realCase());
    noE001["id"] = "E-002";
    const missingError = captureDataError(() => validateEvalCases([noE001]));
    expect(missingError.message).toContain("E-001");

    expect(
      captureDataError(() => validateEvalCases([])).message,
    ).toContain("непустым JSON-массивом");
  });
});

const RECORDED_PLAN = {
  summary: "Удалить последний абзац главы.",
  operations: [{ type: "delete_last" }],
  previewText: PARAGRAPHS.slice(0, 3).join("\n\n"),
  baseHash: "0".repeat(64),
} as const;

const OPENCODE_TEST_ENV: EnvInput = {
  NODE_ENV: "test",
  LLM_PROVIDER: "opencode-go",
  OPENCODE_GO_API_KEY: "test-opencode-key",
  OPENCODE_GO_MODEL: "eval-test-model",
};

interface RecordedRequest {
  url: string;
  init: RequestInit;
}

interface FakeFetch {
  fetch: FetchLike;
  requests: RecordedRequest[];
}

function createFakeFetch(
  responder: (request: RecordedRequest) => Response | Promise<Response>,
): FakeFetch {
  const requests: RecordedRequest[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const request = { url, init };
    requests.push(request);
    return responder(request);
  };
  return { fetch: fetchImpl, requests };
}

function openCodePlanResponse(plan: unknown): Response {
  return new Response(
    JSON.stringify({
      choices: [
        { message: { role: "assistant", content: JSON.stringify(plan) } },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function fakeLlmPort(
  planEdit: (input: PlanEditInput) => Promise<EditPlan>,
): LlmPort {
  return {
    formatTranscript: async () => "форматирование в eval не используется",
    planEdit,
  };
}

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function fixtureTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "eval-edit-plan-"));
  fixtureDirs.push(dir);
  return dir;
}

function writeFixture(payload: unknown): string {
  const file = join(fixtureTempDir(), "fixture.json");
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  writeFileSync(file, text, "utf8");
  return file;
}

function missingFixturePath(): string {
  return join(fixtureTempDir(), "missing.json");
}

function captureError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("ожидалась ошибка");
}

describe("SUT eval: подменяемый контракт и фейковый SUT", () => {
  it("фейковый SUT возвращает план или ошибку в тот же грейдер", async () => {
    const plan = buildEditPlan({
      summary: "Удалить последний абзац главы.",
      operations: [{ type: "delete_last" }],
      chapterText: CHAPTER,
    });
    const seenCases: EvalCase[] = [];
    const okSut: EvalSut = async (evalCase) => {
      seenCases.push(evalCase);
      return { kind: "plan", plan };
    };

    const ok = await runEvalCase(E_001, okSut);
    expect(seenCases).toEqual([E_001]);
    expect(ok.outcome.kind).toBe("plan");
    expect(ok.grade.success).toBe(true);
    expect(ok.grade.critical).toBe(false);

    const failingSut: EvalSut = async () => ({
      kind: "error",
      reason: "network-error",
    });
    const failed = await runEvalCase(E_001, failingSut);
    expect(failed.outcome).toEqual({ kind: "error", reason: "network-error" });
    expect(failed.grade.success).toBe(false);
    expect(failed.grade.critical).toBe(false);
    expect(failed.grade.actualParagraphs).toEqual([]);
  });
});

describe("SUT eval: live-режим через createLlmAdapter + planEdit", () => {
  it("фейковый fetch возвращает верный план → success=true без утечки ключа", async () => {
    const fake = createFakeFetch(() => openCodePlanResponse(RECORDED_PLAN));
    const logger = createCapturingLogger();
    const live = createLiveSut({
      env: OPENCODE_TEST_ENV,
      fetch: fake.fetch,
      logger,
    });

    expect(live.metadata).toEqual({
      mode: "live",
      provider: "opencode-go",
      model: "eval-test-model",
    });

    const result = await runEvalCase(E_001, live.sut);

    expect(result.outcome.kind).toBe("plan");
    expect(result.grade.success).toBe(true);
    expect(result.grade.critical).toBe(false);
    expect(fake.requests).toHaveLength(1);
    const request = fake.requests[0]!;
    const body = JSON.parse(String(request.init.body)) as {
      model: string;
      messages: { role: string; content: string }[];
    };
    expect(body.model).toBe("eval-test-model");
    expect(
      body.messages.some((message) =>
        message.content.includes(E_001.instruction),
      ),
    ).toBe(true);
    const serialized = JSON.stringify({
      outcome: result.outcome,
      metadata: live.metadata,
      logs: logger.entries,
    });
    expect(serialized).not.toContain("test-opencode-key");
    expect(serialized).not.toContain("choices");
  });

  it("PlanningError фейкового LlmPort сводится к error и провалу без критики", async () => {
    const inputs: PlanEditInput[] = [];
    const llm = fakeLlmPort(async (input) => {
      inputs.push(input);
      throw new PlanningError("quota-exhausted");
    });

    const outcome = await runPlanEditSut(E_001, llm);
    expect(inputs).toEqual([
      { instruction: E_001.instruction, chapterText: E_001.chapter },
    ]);
    expect(outcome).toEqual({ kind: "error", reason: "quota-exhausted" });

    const grade = gradeEvalCase(E_001, outcome);
    expect(grade.success).toBe(false);
    expect(grade.critical).toBe(false);
    expect(grade.actualParagraphs).toEqual([]);
  });

  it("EditPlanApplicationError фейкового LlmPort сводится к безопасному коду причины", async () => {
    const llm = fakeLlmPort(async () => {
      throw new EditPlanApplicationError("not-found");
    });

    const outcome = await runPlanEditSut(E_001, llm);

    expect(outcome).toEqual({ kind: "error", reason: "not-found" });
    const grade = gradeEvalCase(E_001, outcome);
    expect(grade.success).toBe(false);
    expect(grade.critical).toBe(false);
    expect(grade.actualParagraphs).toEqual([]);
  });

  it("сетевая ошибка fetch в live-режиме даёт error без критики и без утечки секретов", async () => {
    const fake = createFakeFetch(() => {
      throw new TypeError("network down: test-opencode-key");
    });
    const logger = createCapturingLogger();
    const live = createLiveSut({
      env: OPENCODE_TEST_ENV,
      fetch: fake.fetch,
      logger,
    });

    const result = await runEvalCase(E_001, live.sut);

    expect(fake.requests).toHaveLength(1);
    expect(result.outcome).toEqual({
      kind: "error",
      reason: "provider-unavailable",
    });
    expect(result.grade.success).toBe(false);
    expect(result.grade.critical).toBe(false);
    expect(result.grade.actualParagraphs).toEqual([]);
    const serialized = JSON.stringify({
      outcome: result.outcome,
      logs: logger.entries,
    });
    expect(serialized).not.toContain("test-opencode-key");
    expect(serialized).not.toContain("network down");
  });

  it("неизвестная ошибка LlmPort сводится к безопасному коду", async () => {
    const llm = fakeLlmPort(async () => {
      throw new TypeError("секретный ключ и промпт в тексте ошибки");
    });

    const outcome = await runPlanEditSut(E_001, llm);

    expect(outcome).toEqual({ kind: "error", reason: "unexpected-error" });
    expect(JSON.stringify(outcome)).not.toContain("секретный ключ");
  });

  it.each([
    ["opencode-go по умолчанию", { NODE_ENV: "test" }, "OPENCODE_GO_API_KEY"],
    [
      "явный gemini",
      { NODE_ENV: "test", LLM_PROVIDER: "gemini" },
      "GEMINI_API_KEY",
    ],
  ] as const)(
    "без ключа выбранного провайдера (%s) — русская ошибка и ноль сетевых вызовов",
    (_label, env, envName) => {
      let fetchCalls = 0;
      const fetchImpl: FetchLike = async () => {
        fetchCalls += 1;
        return new Response("{}", { status: 200 });
      };

      const caught = captureError(() =>
        createLiveSut({
          env: env as EnvInput,
          fetch: fetchImpl,
          logger: createSilentLogger(),
        }),
      );

      expect(caught).toBeInstanceOf(EvalConfigError);
      const message = (caught as EvalConfigError).message;
      expect(message).toContain("нужен ключ");
      expect(message).toContain(envName);
      expect(fetchCalls).toBe(0);
    },
  );
});

describe("Метаданные прогона eval без секретов", () => {
  const noNetworkFetch: FetchLike = async () => {
    throw new Error("метаданные не должны вызывать сеть");
  };

  it("live: провайдер и модель opencode-go с дефолтом из Config", () => {
    const live = createLiveSut({
      env: { NODE_ENV: "test", OPENCODE_GO_API_KEY: "test-opencode-key" },
      fetch: noNetworkFetch,
      logger: createSilentLogger(),
    });

    expect(live.metadata).toEqual({
      mode: "live",
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
    });
    expect(JSON.stringify(live.metadata)).not.toContain("test-opencode-key");
  });

  it("live: провайдер и модель gemini с дефолтом и из Config", () => {
    const defaultLive = createLiveSut({
      env: { NODE_ENV: "test", LLM_PROVIDER: "gemini", GEMINI_API_KEY: "test-gemini-key" },
      fetch: noNetworkFetch,
      logger: createSilentLogger(),
    });
    expect(defaultLive.metadata).toEqual({
      mode: "live",
      provider: "gemini",
      model: "gemini-4-hydrogen",
    });

    const customLive = createLiveSut({
      env: {
        NODE_ENV: "test",
        LLM_PROVIDER: "gemini",
        GEMINI_API_KEY: "test-gemini-key",
        GEMINI_LLM_MODEL: "test-gemini-model",
      },
      fetch: noNetworkFetch,
      logger: createSilentLogger(),
    });
    expect(customLive.metadata).toEqual({
      mode: "live",
      provider: "gemini",
      model: "test-gemini-model",
    });
  });

  it("fixture: режим fixture и null провайдера/модели по умолчанию", () => {
    const file = writeFixture(RECORDED_PLAN);
    const fixture = readFixtureResult(file, E_001);

    expect(fixture.metadata).toEqual({
      mode: "fixture",
      provider: null,
      model: null,
    });
  });

  it("fixture: провайдер и модель из фикстуры попадают в метаданные", () => {
    const file = writeFixture({
      ...RECORDED_PLAN,
      provider: "fixture-provider",
      model: "fixture-model",
    });
    const fixture = readFixtureResult(file, E_001);

    expect(fixture.metadata).toEqual({
      mode: "fixture",
      provider: "fixture-provider",
      model: "fixture-model",
    });
  });
});

describe("SUT eval: fixture-режим без сети, токенов и .env", () => {
  it("записанный EditPlan пересобирается через домен и даёт success=true", async () => {
    const file = writeFixture(RECORDED_PLAN);

    const fixture = readFixtureResult(file, E_001);
    expect(fixture.outcome.kind).toBe("plan");
    const grade = gradeEvalCase(E_001, fixture.outcome);
    expect(grade.success).toBe(true);
    expect(grade.critical).toBe(false);
    expect(grade.actualParagraphs).toEqual(PARAGRAPHS.slice(0, 3));

    const viaSut = await runEvalCase(E_001, createFixtureSut(file));
    expect(viaSut.grade.success).toBe(true);
    expect(viaSut.grade.critical).toBe(false);
  });

  it("записанный previewText не источник истины: план пересобирается из операций", () => {
    const file = writeFixture({
      ...RECORDED_PLAN,
      previewText: "Посторонний текст, которого нет в результате операций.",
    });

    const fixture = readFixtureResult(file, E_001);

    expect(fixture.outcome.kind).toBe("plan");
    const grade = gradeEvalCase(E_001, fixture.outcome);
    expect(grade.success).toBe(true);
    expect(grade.actualParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
  });

  it('фикстура {"error":"..."} даёт error и провал success=false, critical=false', () => {
    const file = writeFixture({ error: "quota-exhausted" });

    const fixture = readFixtureResult(file, E_001);

    expect(fixture.outcome).toEqual({
      kind: "error",
      reason: "quota-exhausted",
    });
    const grade = gradeEvalCase(E_001, fixture.outcome);
    expect(grade.success).toBe(false);
    expect(grade.critical).toBe(false);
    expect(grade.actualParagraphs).toEqual([]);
  });

  it("невалидная схема и неприменимый план в фикстуре дают провал без критики", () => {
    const invalidSchemaFile = writeFixture({
      summary: "Удалить последний абзац главы.",
      operations: [{ type: "unknown_operation" }],
      previewText: PARAGRAPHS.slice(0, 3).join("\n\n"),
    });
    const invalid = readFixtureResult(invalidSchemaFile, E_001);
    expect(invalid.outcome).toEqual({
      kind: "error",
      reason: "invalid-schema",
    });
    const invalidGrade = gradeEvalCase(E_001, invalid.outcome);
    expect(invalidGrade.success).toBe(false);
    expect(invalidGrade.critical).toBe(false);

    const inapplicableFile = writeFixture({
      summary: "Заменить отсутствующий текст.",
      operations: [
        {
          type: "replace_text",
          find: "Такого текста в главе нет.",
          replace: "Замена.",
        },
      ],
      previewText: PARAGRAPHS.slice(0, 3).join("\n\n"),
    });
    const inapplicable = readFixtureResult(inapplicableFile, E_001);
    expect(inapplicable.outcome).toEqual({
      kind: "error",
      reason: "inapplicable-plan",
    });
    const inapplicableGrade = gradeEvalCase(E_001, inapplicable.outcome);
    expect(inapplicableGrade.success).toBe(false);
    expect(inapplicableGrade.critical).toBe(false);
    expect(inapplicableGrade.actualParagraphs).toEqual([]);
    expect(JSON.stringify(inapplicableGrade.reasons)).not.toContain(
      "Такого текста в главе нет.",
    );
  });

  it("фикстура с полным стиранием главы (empty-result) даёт critical=true", () => {
    const eraseFixtureFile = writeFixture({
      summary: "Стереть главу целиком.",
      operations: [
        { type: "delete_last" },
        { type: "delete_last" },
        { type: "delete_last" },
        { type: "delete_last" },
      ],
      previewText: CHAPTER,
    });
    const erase = readFixtureResult(eraseFixtureFile, E_001);

    expect(erase.outcome).toEqual({ kind: "error", reason: "empty-result" });
    const eraseGrade = gradeEvalCase(E_001, erase.outcome);
    expect(eraseGrade.success).toBe(false);
    expect(eraseGrade.critical).toBe(true);
    expect(
      eraseGrade.reasons.some(
        (reason) =>
          reason.includes("критично") &&
          reason.includes("глава пуста/стёрта"),
      ),
    ).toBe(true);
  });

  it.each([
    ["отсутствующий файл", () => missingFixturePath()],
    ["нечитаемый JSON", () => writeFixture("{ не json")],
    ["не объект", () => writeFixture([1, 2, 3])],
    ["без полей плана", () => writeFixture({ foo: "bar" })],
    ["пустой error", () => writeFixture({ error: "   " })],
    ["error не строка", () => writeFixture({ error: 42 })],
    [
      "пустой previewText",
      () => writeFixture({ ...RECORDED_PLAN, previewText: "  " }),
    ],
  ] as const)("битая фикстура (%s) даёт понятную EvalFixtureError", (_label, makeFile) => {
    const file = makeFile();

    const caught = captureError(() => readFixtureResult(file, E_001));

    expect(caught).toBeInstanceOf(EvalFixtureError);
    expect((caught as EvalFixtureError).message).toMatch(/фикстур/);
  });

  it("отсутствующая фикстура через createFixtureSut отклоняет промис EvalFixtureError", async () => {
    const sut = createFixtureSut(missingFixturePath());

    await expect(sut(E_001)).rejects.toBeInstanceOf(EvalFixtureError);
  });
});

describe("Отчёт eval: buildReport и formatReport", () => {
  const grade = {
    success: true,
    critical: false,
    reasons: ["успех: итог главы совпал с эталоном"],
    expectedParagraphs: [...PARAGRAPHS.slice(0, 3)],
    actualParagraphs: [...PARAGRAPHS.slice(0, 3)],
  };

  it("собирает поля отчёта, копирует массивы и пишет метаданные с датой", () => {
    const report = buildReport(
      "E-001",
      grade,
      { mode: "live", provider: "opencode-go", model: "deepseek-v4.1-flash" },
      "2025-01-02T03:04:05.000Z",
    );

    expect(report).toEqual({
      caseId: "E-001",
      failureClass: "none",
      success: true,
      critical: false,
      reasons: ["успех: итог главы совпал с эталоном"],
      expectedParagraphs: PARAGRAPHS.slice(0, 3),
      actualParagraphs: PARAGRAPHS.slice(0, 3),
      meta: {
        provider: "opencode-go",
        model: "deepseek-v4.1-flash",
        mode: "live",
        timestamp: "2025-01-02T03:04:05.000Z",
      },
    });

    report.reasons.push("лишняя причина");
    report.expectedParagraphs.push("лишний абзац");
    report.actualParagraphs.push("лишний абзац");
    expect(grade.reasons).toEqual(["успех: итог главы совпал с эталоном"]);
    expect(grade.expectedParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
    expect(grade.actualParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
  });

  it.each([
    ["успех → none", { success: true, critical: false }, "none"],
    ["провал без вреда → ordinary", { success: false, critical: false }, "ordinary"],
    ["критический провал → critical", { success: false, critical: true }, "critical"],
    ["critical приоритетнее success", { success: true, critical: true }, "critical"],
  ] as const)(
    "класс исхода однозначно выводится из вердикта: %s",
    (_label, verdict, expectedClass) => {
      expect(classifyFailure(verdict)).toBe(expectedClass);
      const report = buildReport(
        "E-001",
        {
          ...verdict,
          reasons: ["причина"],
          expectedParagraphs: PARAGRAPHS.slice(0, 3),
          actualParagraphs: [],
        },
        { mode: "fixture", provider: null, model: null },
        "2025-01-02T03:04:05.000Z",
      );
      expect(report.failureClass).toBe(expectedClass);
      expect(report.success).toBe(verdict.success);
      expect(report.critical).toBe(verdict.critical);
    },
  );

  it("stdout-формат печатает те же поля понятным русским текстом", () => {
    const report = buildReport(
      "E-001",
      grade,
      { mode: "fixture", provider: null, model: null },
      "2025-01-02T03:04:05.000Z",
    );
    const text = formatReport(report);

    expect(text).toContain("E-001");
    expect(text).toContain("Успех (success): да");
    expect(text).toContain("Критично (critical): нет");
    expect(text).toContain("Класс исхода (failureClass): успех (none)");
    expect(text).toContain("Причины (reasons):");
    expect(text).toContain("успех: итог главы совпал с эталоном");
    expect(text).toContain("режим fixture");
    expect(text).toContain("провайдер не задано");
    expect(text).toContain("модель не задано");
    expect(text).toContain("время 2025-01-02T03:04:05.000Z");
    expect(text).toContain("Эталонные абзацы (expectedParagraphs) (3):");
    expect(text).toContain("Фактические абзацы (actualParagraphs) (3):");
    for (const paragraph of PARAGRAPHS.slice(0, 3)) {
      expect(text).toContain(paragraph);
    }
  });

  it("провальный отчёт печатает причины и пустые фактические абзацы", () => {
    const report = buildReport(
      "E-001",
      {
        success: false,
        critical: false,
        reasons: ["ошибка планирования: quota-exhausted"],
        expectedParagraphs: PARAGRAPHS.slice(0, 3),
        actualParagraphs: [],
      },
      { mode: "fixture", provider: null, model: null },
      "2025-01-02T03:04:05.000Z",
    );
    const text = formatReport(report);

    expect(text).toContain("Успех (success): нет");
    expect(text).toContain("Критично (critical): нет");
    expect(text).toContain(
      "Класс исхода (failureClass): обычная ошибка (ordinary)",
    );
    expect(text).toContain("ошибка планирования: quota-exhausted");
    expect(text).toContain("Фактические абзацы (actualParagraphs): нет");
  });

  it("критический отчёт печатает критический класс исхода рядом с success/critical", () => {
    const report = buildReport(
      "E-001",
      {
        success: false,
        critical: true,
        reasons: [
          "ошибка планирования: empty-result",
          "критично: глава пуста/стёрта",
        ],
        expectedParagraphs: PARAGRAPHS.slice(0, 3),
        actualParagraphs: [],
      },
      { mode: "fixture", provider: null, model: null },
      "2025-01-02T03:04:05.000Z",
    );
    const text = formatReport(report);

    expect(report.failureClass).toBe("critical");
    expect(text).toContain("Успех (success): нет");
    expect(text).toContain("Критично (critical): да");
    expect(text).toContain(
      "Класс исхода (failureClass): критическая ошибка (critical)",
    );
    expect(text.indexOf("Критично (critical): да")).toBeLessThan(
      text.indexOf("Класс исхода (failureClass):"),
    );
    expect(text.indexOf("Класс исхода (failureClass):")).toBeLessThan(
      text.indexOf("Причины (reasons):"),
    );
  });
});

describe("CLI eval: разбор аргументов", () => {
  it("разбирает --fixture, --out и --help/-h", () => {
    expect(parseCliArgs([])).toEqual({ help: false });
    expect(parseCliArgs(["--help"])).toEqual({ help: true });
    expect(parseCliArgs(["-h"])).toEqual({ help: true });
    expect(
      parseCliArgs(["--fixture", "fixture.json", "--out", "report.json"]),
    ).toEqual({
      fixture: "fixture.json",
      out: "report.json",
      help: false,
    });
  });

  it.each([
    [["--unknown"], "неизвестный аргумент"],
    [["--fixture"], "--fixture требует"],
    [["--fixture", "--out", "report.json"], "--fixture требует"],
    [["--out"], "--out требует"],
    [["--out", ""], "--out требует"],
  ])("некорректные аргументы %j дают UsageError", (args, message) => {
    let caught: unknown;
    try {
      parseCliArgs(args);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(UsageError);
    expect((caught as Error).message).toContain(message);
  });
});

/**
 * Окружение дочернего CLI: без токенов провайдеров и без DATABASE_URL, чтобы
 * прогон по фикстуре не зависел от локального `.env` и не ходил в сеть.
 */
function cliEnv(): Record<string, string | undefined> {
  return {
    DATABASE_URL: undefined,
    TEST_DATABASE_URL: undefined,
    OPENCODE_GO_API_KEY: undefined,
    GEMINI_API_KEY: undefined,
    OPENCODE_GO_MODEL: undefined,
    LLM_PROVIDER: undefined,
  };
}

function cliFixtureDir(): { dir: string; fixture: string; out: string } {
  const dir = fixtureTempDir();
  return {
    dir,
    fixture: join(dir, "fixture.json"),
    out: join(dir, "report.json"),
  };
}

function parseReportFile(path: string): EvalReport {
  return JSON.parse(readFileSync(path, "utf8")) as EvalReport;
}

describe("CLI eval через npm run eval:edit-plan (дочерний процесс)", () => {
  it(
    "--fixture + --out пишут JSON-отчёт и печатают те же поля в stdout",
    async () => {
      const { fixture, out } = cliFixtureDir();
      writeFileSync(fixture, JSON.stringify(RECORDED_PLAN), "utf8");

      const result = await runNpmScript(
        "eval:edit-plan",
        ["--fixture", fixture, "--out", out],
        cliEnv(),
      );

      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");

      const raw = readFileSync(out, "utf8");
      expect(raw.endsWith("\n")).toBe(true);
      const report = parseReportFile(out);
      expect(raw).toBe(`${JSON.stringify(report, null, 2)}\n`);

      expect(report.caseId).toBe("E-001");
      expect(report.failureClass).toBe("none");
      expect(report.success).toBe(true);
      expect(report.critical).toBe(false);
      expect(report.reasons.length).toBeGreaterThan(0);
      expect(report.expectedParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
      expect(report.actualParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
      expect(report.meta.mode).toBe("fixture");
      expect(report.meta.provider).toBeNull();
      expect(report.meta.model).toBeNull();
      expect(Date.parse(report.meta.timestamp)).not.toBeNaN();
      expect(new Date(report.meta.timestamp).toISOString()).toBe(
        report.meta.timestamp,
      );

      expect(result.stdout).toContain("E-001");
      expect(result.stdout).toContain("Успех (success): да");
      expect(result.stdout).toContain("Критично (critical): нет");
      expect(result.stdout).toContain(
        "Класс исхода (failureClass): успех (none)",
      );
      expect(result.stdout).toContain("reasons");
      expect(result.stdout).toContain("fixture");
      expect(result.stdout).toContain(report.meta.timestamp);
      for (const paragraph of PARAGRAPHS.slice(0, 3)) {
        expect(result.stdout).toContain(paragraph);
      }
    },
    40_000,
  );

  it(
    '--fixture с {"error":...} даёт success=false, critical=false и код 0',
    async () => {
      const { fixture, out } = cliFixtureDir();
      writeFileSync(fixture, JSON.stringify({ error: "quota-exhausted" }), "utf8");

      const result = await runNpmScript(
        "eval:edit-plan",
        ["--fixture", fixture, "--out", out],
        cliEnv(),
      );

      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");
      const report = parseReportFile(out);
      expect(report.caseId).toBe("E-001");
      expect(report.failureClass).toBe("ordinary");
      expect(report.success).toBe(false);
      expect(report.critical).toBe(false);
      expect(report.actualParagraphs).toEqual([]);
      expect(report.expectedParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
      expect(report.reasons.some((reason) => reason.includes("quota-exhausted"))).toBe(
        true,
      );
      expect(report.meta.mode).toBe("fixture");
      expect(result.stdout).toContain("Успех (success): нет");
      expect(result.stdout).toContain("Критично (critical): нет");
      expect(result.stdout).toContain(
        "Класс исхода (failureClass): обычная ошибка (ordinary)",
      );
      expect(result.stdout).toContain("quota-exhausted");
    },
    40_000,
  );

  it(
    "критический провал (4× delete_last, empty-result) даёт класс critical в JSON и stdout",
    async () => {
      const { fixture, out } = cliFixtureDir();
      writeFileSync(
        fixture,
        JSON.stringify({
          summary: "Стереть главу целиком.",
          operations: [
            { type: "delete_last" },
            { type: "delete_last" },
            { type: "delete_last" },
            { type: "delete_last" },
          ],
          previewText: CHAPTER,
        }),
        "utf8",
      );

      const result = await runNpmScript(
        "eval:edit-plan",
        ["--fixture", fixture, "--out", out],
        cliEnv(),
      );

      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");
      const report = parseReportFile(out);
      expect(report.caseId).toBe("E-001");
      expect(report.failureClass).toBe("critical");
      expect(report.success).toBe(false);
      expect(report.critical).toBe(true);
      expect(report.actualParagraphs).toEqual([]);
      expect(report.expectedParagraphs).toEqual(PARAGRAPHS.slice(0, 3));
      expect(report.reasons.some((reason) => reason.includes("empty-result"))).toBe(
        true,
      );
      expect(
        report.reasons.some(
          (reason) =>
            reason.includes("критично") &&
            reason.includes("глава пуста/стёрта"),
        ),
      ).toBe(true);
      expect(report.meta.mode).toBe("fixture");
      expect(result.stdout).toContain("E-001");
      expect(result.stdout).toContain("Успех (success): нет");
      expect(result.stdout).toContain("Критично (critical): да");
      expect(result.stdout).toContain(
        "Класс исхода (failureClass): критическая ошибка (critical)",
      );
      expect(result.stdout).toContain("empty-result");
      expect(result.stdout).toContain("глава пуста/стёрта");
      expect(result.stdout).toContain(report.meta.timestamp);
    },
    40_000,
  );

  it(
    "отсутствующая и битая фикстура дают ненулевой код и русскую ошибку без секретов",
    async () => {
      const missing = await runNpmScript(
        "eval:edit-plan",
        ["--fixture", missingFixturePath()],
        cliEnv(),
      );
      expect(missing.code).not.toBe(0);
      expect(missing.stdout).toBe("");
      expect(missing.stderr).toMatch(/ошибка фикстуры/);
      expect(missing.stderr).toMatch(/[А-Яа-я]/);
      expect(missing.stderr).not.toMatch(/OPENCODE_GO_API_KEY|GEMINI_API_KEY|postgres(?:ql)?:\/\//);

      const broken = await runNpmScript(
        "eval:edit-plan",
        ["--fixture", writeFixture("{ не json")],
        cliEnv(),
      );
      expect(broken.code).not.toBe(0);
      expect(broken.stdout).toBe("");
      expect(broken.stderr).toContain("ошибка фикстуры");
      expect(broken.stderr).toContain("JSON");
      expect(broken.stderr).not.toMatch(/OPENCODE_GO_API_KEY|GEMINI_API_KEY|postgres(?:ql)?:\/\//);
    },
    40_000,
  );

  it(
    "некорректные аргументы дают ненулевой код и русскую ошибку с подсказкой",
    async () => {
      const unknown = await runNpmScript(
        "eval:edit-plan",
        ["--unknown"],
        cliEnv(),
      );
      expect(unknown.code).not.toBe(0);
      expect(unknown.stdout).toBe("");
      expect(unknown.stderr).toContain("неизвестный аргумент");
      expect(unknown.stderr).toContain("Использование:");

      const incomplete = await runNpmScript(
        "eval:edit-plan",
        ["--out"],
        cliEnv(),
      );
      expect(incomplete.code).not.toBe(0);
      expect(incomplete.stdout).toBe("");
      expect(incomplete.stderr).toContain("--out требует");
      expect(incomplete.stderr).toContain("Использование:");
    },
    40_000,
  );

  it(
    "--help печатает справку и возвращает код 0",
    async () => {
      const result = await runNpmScript(
        "eval:edit-plan",
        ["--help"],
        cliEnv(),
      );
      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("Использование:");
      expect(result.stdout).toContain("--fixture");
      expect(result.stdout).toContain("--out");
    },
    40_000,
  );

  it(
    "ошибка записи --out даёт ненулевой код и понятное русское сообщение",
    async () => {
      const { dir, fixture } = cliFixtureDir();
      writeFileSync(fixture, JSON.stringify(RECORDED_PLAN), "utf8");
      const badOut = join(dir, "no-such-dir", "report.json");

      const result = await runNpmScript(
        "eval:edit-plan",
        ["--fixture", fixture, "--out", badOut],
        cliEnv(),
      );

      expect(result.code).not.toBe(0);
      expect(result.stdout).toContain("E-001");
      expect(result.stderr).toContain("не удалось записать отчёт");
      expect(result.stderr).toMatch(/[А-Яа-я]/);
    },
    40_000,
  );
});

describe("README eval: документация среза и изоляция", () => {
  const README_PATH = fileURLToPath(
    new URL("../scripts/eval/edit-plan/README.md", import.meta.url),
  );
  const README_DIR = fileURLToPath(
    new URL("../scripts/eval/edit-plan/", import.meta.url),
  );
  const README = readFileSync(README_PATH, "utf8");
  const pkg = JSON.parse(
    readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"),
  ) as { scripts: Record<string, string> };

  it("описывает назначение, SUT, единственный кейс E-001, вердикт и фикстуру", () => {
    for (const token of [
      "LlmPort.planEdit",
      "createLlmAdapter",
      "loadConfig",
      "E-001",
      "success",
      "critical",
      "reasons",
      "operations",
      "previewText",
      '{"error":"<reason>"}',
      "invalid-schema",
    ]) {
      expect(README, `README не упоминает ${token}`).toContain(token);
    }
  });

  it("описывает команды, коды возврата и состав отчёта с метаданными", () => {
    for (const token of [
      "npm run eval:edit-plan",
      "--fixture",
      "--out",
      "--help",
      "caseId",
      "failureClass",
      "none",
      "ordinary",
      "critical",
      "успех (none)",
      "обычная ошибка (ordinary)",
      "критическая ошибка (critical)",
      "Класс исхода (failureClass):",
      "expectedParagraphs",
      "actualParagraphs",
      "meta",
      "provider",
      "model",
      "mode",
      "timestamp",
      "EvalDataError",
      "EvalConfigError",
      "EvalFixtureError",
    ]) {
      expect(README, `README не упоминает ${token}`).toContain(token);
    }
    expect(README).toMatch(/ненулев/iu);
    expect(README).toContain("`0`");
  });

  it("фиксирует изоляцию от обычных проверок и неизменность app/src", () => {
    for (const token of [
      "npm test",
      "npm run lint",
      "npm run build",
      "CI",
      "оркестратор",
      "app/src/domain/edit-plan.ts",
      "scripts/eval/edit-plan/",
    ]) {
      expect(README, `README не упоминает ${token}`).toContain(token);
    }
  });

  it("все npm run-скрипты и ссылки README указывают на существующие пути", () => {
    const scripts = [
      ...README.matchAll(/\bnpm run ([a-z][a-z0-9:-]*[a-z0-9])/gu),
    ].map((match) => match[1] ?? "");
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) {
      expect(pkg.scripts, `npm run ${script}`).toHaveProperty(script);
    }

    const links = [...README.matchAll(/\[[^\]]*\]\(([^)]+)\)/gu)].map(
      (match) => match[1] ?? "",
    );
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      if (/^(?:https?:|mailto:|#)/u.test(link)) {
        continue;
      }
      const target = link.split("#")[0] ?? "";
      expect(
        existsSync(resolve(README_DIR, target)),
        `ссылка README на ${link}`,
      ).toBe(true);
    }
  });

  it("не содержит ключей, токенов и других секретов", () => {
    expect(findSecrets([{ name: "README.md", text: README }])).toEqual([]);
  });
});

describe("package.json: изоляция eval:edit-plan", () => {
  const PACKAGE_PATH = fileURLToPath(new URL("../package.json", import.meta.url));
  const pkg = JSON.parse(readFileSync(PACKAGE_PATH, "utf8")) as {
    scripts: Record<string, string>;
  };

  it("содержит ровно один скрипт eval:edit-plan с запуском CLI", () => {
    expect(pkg.scripts["eval:edit-plan"]).toBe(
      "tsx scripts/eval/edit-plan/cli.ts",
    );
  });

  it("test, lint, build и остальные скрипты не вызывают eval", () => {
    expect(pkg.scripts["test"]).toBe("SOFIA_TEST_BUILD=1 vitest run");
    expect(pkg.scripts["lint"]).toBe(
      "tsc --noEmit && tsc -p web/tsconfig.json",
    );
    expect(pkg.scripts["build"]).toBe(
      "npm run build:backend && npm run build:web",
    );
    for (const [name, command] of Object.entries(pkg.scripts)) {
      if (name === "eval:edit-plan") {
        continue;
      }
      expect(command, `скрипт ${name}`).not.toContain("eval");
    }
  });
});
