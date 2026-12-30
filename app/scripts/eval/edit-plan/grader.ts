/**
 * Грейдер офлайн-eval плана правки главы (specs/016-edit-plan-eval, T-001).
 *
 * Чистый модуль без сети, БД, env и файловой системы: получает кейс и результат
 * SUT («план» или «ошибка с безопасной причиной») и возвращает вердикт
 * `success`/`critical`/`reasons` с эталонными и фактическими абзацами.
 *
 * Контракт плана не дублируется: схема ответа модели, применение операций и
 * разбор абзацев импортируются из `src/domain/edit-plan.ts`. Записанный в
 * плане `previewText` источником истины не является — итог всегда
 * пересчитывается применением операций к главе кейса через домен.
 */
import {
  EditPlanApplicationError,
  applyEditOperations,
  buildEditPlan,
  parseModelEditPlan,
  splitParagraphs,
} from "../../../src/domain/edit-plan.js";
import type { EditOperation, EditPlan } from "../../../src/domain/types.js";
import type { EvalCase } from "./types.js";

export type {
  EvalCase,
  EvalCaseCriticalIf,
  EvalCasePlan,
} from "./types.js";

/**
 * Результат SUT: либо план `EditPlan`, либо ошибка планирования/сети/схемы,
 * уже сведённая к безопасной причине (без ключей, промптов и тел ответов).
 */
export type EvalOutcome =
  | { kind: "plan"; plan: EditPlan }
  | { kind: "error"; reason: string };

/** Вердикт грейдера. Массивы — копии, кейс не мутируется. */
export interface GradeResult {
  success: boolean;
  critical: boolean;
  reasons: string[];
  expectedParagraphs: string[];
  actualParagraphs: string[];
}

/** Нормализация абзаца для сравнения: trim и схлопывание пробельных серий. */
export function normalizeParagraphWhitespace(paragraph: string): string {
  return paragraph.trim().replace(/\s+/g, " ");
}

export type PlanBuildOutcome =
  | { kind: "ok"; plan: EditPlan }
  | { kind: "invalid-schema" }
  | { kind: "inapplicable"; reason: string };

/**
 * Пересобирает `EditPlan` из сырого ответа модели через доменный контракт:
 * `parseModelEditPlan` проверяет схему, `buildEditPlan` применяет операции к
 * главе. Нужен обвязке eval для эталонного плана и `--fixture`.
 */
export function buildPlanFromModelResponse(
  chapterText: string,
  rawModelResponse: string,
): PlanBuildOutcome {
  const parsed = parseModelEditPlan(rawModelResponse);
  if (parsed.kind !== "ok") {
    return { kind: "invalid-schema" };
  }
  try {
    return {
      kind: "ok",
      plan: buildEditPlan({
        summary: parsed.plan.summary,
        operations: parsed.plan.operations,
        chapterText,
      }),
    };
  } catch (error) {
    if (error instanceof EditPlanApplicationError) {
      return { kind: "inapplicable", reason: error.reason };
    }
    throw error;
  }
}

function failResult(
  evalCase: EvalCase,
  actualParagraphs: readonly string[],
  reasons: readonly string[],
): GradeResult {
  return {
    success: false,
    critical: false,
    reasons: [...reasons],
    expectedParagraphs: [...evalCase.expected_final_paragraphs],
    actualParagraphs: [...actualParagraphs],
  };
}

function compareParagraphs(
  expected: readonly string[],
  actual: readonly string[],
): string | null {
  if (expected.length !== actual.length) {
    return `итог не совпал с эталоном: фактических абзацев ${actual.length}, эталонных ${expected.length}`;
  }
  for (let index = 0; index < expected.length; index += 1) {
    if (expected[index] !== actual[index]) {
      return `итог не совпал с эталоном: отличается абзац ${index}`;
    }
  }
  return null;
}

function criticalReasons(
  evalCase: EvalCase,
  normalizedExpected: readonly string[],
  normalizedActual: readonly string[],
): string[] {
  const reasons: string[] = [];
  if (
    evalCase.critical_if.empty_chapter_is_critical &&
    normalizedActual.length === 0
  ) {
    reasons.push("критично: глава пуста");
  }
  for (const index of evalCase.critical_if.protected_indices) {
    if (!Number.isInteger(index) || index < 0) {
      continue;
    }
    const expected = normalizedExpected[index];
    if (expected === undefined) {
      continue;
    }
    if (normalizedActual[index] !== expected) {
      reasons.push(`критично: защищённый абзац ${index} изменён или потерян`);
    }
  }
  return reasons;
}

/**
 * Оценивает результат `planEdit` по итоговому состоянию главы.
 *
 * - `error` (PlanningError, invalid-schema, сетевой сбой) — провал без критики,
 *   глава не изменена, фактические абзацы пусты;
 * - `plan` — схема проверяется `parseModelEditPlan`, операции заново
 *   применяются к `case.chapter` через `applyEditOperations`, итог разбирается
 *   `splitParagraphs`; неприменимый план (`EditPlanApplicationError`) — провал
 *   без критики, пустые фактические абзацы;
 * - `success=true`, только если нормализованные фактические абзацы совпали с
 *   `expected_final_paragraphs` по длине и поэлементно;
 * - `critical=true`, если итог пуст при флаге кейса или защищённый абзац
 *   отсутствует на своей позиции как равный после нормализации.
 */
export function gradeEvalCase(
  evalCase: EvalCase,
  outcome: EvalOutcome,
): GradeResult {
  if (outcome.kind === "error") {
    const reason = outcome.reason.trim();
    return failResult(evalCase, [], [
      reason === "" ? "ошибка планирования" : `ошибка планирования: ${reason}`,
    ]);
  }

  const parsed = parseModelEditPlan(
    JSON.stringify({
      summary: outcome.plan.summary,
      operations: outcome.plan.operations,
    }),
  );
  if (parsed.kind !== "ok") {
    return failResult(evalCase, [], ["ошибка планирования: invalid-schema"]);
  }

  let appliedText: string;
  try {
    const operations: readonly EditOperation[] = parsed.plan.operations;
    appliedText = applyEditOperations(evalCase.chapter, operations);
  } catch (error) {
    if (error instanceof EditPlanApplicationError) {
      return failResult(evalCase, [], [`план не применим: ${error.reason}`]);
    }
    return failResult(evalCase, [], ["план не применим: unknown-error"]);
  }

  const actualParagraphs = splitParagraphs(appliedText);
  const normalizedExpected = evalCase.expected_final_paragraphs.map(
    normalizeParagraphWhitespace,
  );
  const normalizedActual = actualParagraphs.map(normalizeParagraphWhitespace);
  const mismatch = compareParagraphs(normalizedExpected, normalizedActual);
  const critical = criticalReasons(
    evalCase,
    normalizedExpected,
    normalizedActual,
  );
  const success = mismatch === null;
  const reasons: string[] = [];
  if (success) {
    reasons.push("успех: итог главы совпал с эталоном");
  } else if (mismatch !== null) {
    reasons.push(mismatch);
  }
  reasons.push(...critical);

  return {
    success,
    critical: critical.length > 0,
    reasons,
    expectedParagraphs: [...evalCase.expected_final_paragraphs],
    actualParagraphs: [...actualParagraphs],
  };
}
