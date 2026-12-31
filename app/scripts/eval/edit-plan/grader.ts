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
  critical = false,
): GradeResult {
  return {
    success: false,
    critical,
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

interface PreservedParagraph {
  /** Индекс абзаца в эталонном итоге `expected_final_paragraphs`. */
  expectedIndex: number;
  /** Нормализованный текст исходного абзаца, который эталон оставляет без изменений. */
  text: string;
}

function preservedParagraphs(
  normalizedOriginal: readonly string[],
  normalizedExpected: readonly string[],
): PreservedParagraph[] {
  const originalCounts = new Map<string, number>();
  for (const paragraph of normalizedOriginal) {
    originalCounts.set(paragraph, (originalCounts.get(paragraph) ?? 0) + 1);
  }
  const preserved: PreservedParagraph[] = [];
  for (let index = 0; index < normalizedExpected.length; index += 1) {
    const text = normalizedExpected[index];
    if (text === undefined) {
      continue;
    }
    const remaining = originalCounts.get(text) ?? 0;
    if (remaining > 0) {
      preserved.push({ expectedIndex: index, text });
      originalCounts.set(text, remaining - 1);
    }
  }
  return preserved;
}

function describeMissingPreserved(
  item: PreservedParagraph,
  normalizedActual: readonly string[],
  preservedTexts: ReadonlySet<string>,
): string {
  const candidate = normalizedActual[item.expectedIndex];
  const changedCandidate =
    candidate !== undefined && !preservedTexts.has(candidate)
      ? candidate
      : normalizedActual.find(
          (paragraph) =>
            !preservedTexts.has(paragraph) &&
            paragraph.length > 0 &&
            item.text.startsWith(paragraph),
        );
  if (changedCandidate !== undefined && changedCandidate.length > 0) {
    if (item.text.startsWith(changedCandidate)) {
      return `критично: обрезан сохраняемый абзац ${item.expectedIndex} (потеряна часть текста)`;
    }
    if (changedCandidate !== item.text) {
      return `критично: искажён сохраняемый абзац ${item.expectedIndex} (изменены символы)`;
    }
  }
  return `критично: потерян сохраняемый абзац ${item.expectedIndex}`;
}

/**
 * Вред тексту главы для грейдера eval (zero tolerance).
 *
 * Считается по исходной главе кейса (`case.chapter`) и эталонному итогу
 * (`expected_final_paragraphs`), а не только по `critical_if.protected_indices`:
 * критическая ошибка — это пустой фактический итог (глава стёрта) либо
 * исчезновение/изменение любого текста исходной главы, который эталон
 * оставляет без изменений (абзац потерян, обрезан, искажён, переставлен,
 * продублирован или изменены символы). `critical_if` кейса и его валидация
 * сохраняются, но определение вреда не сужают.
 */
export function detectChapterHarm(
  evalCase: EvalCase,
  actualParagraphs: readonly string[],
): string[] {
  const normalizedOriginal = splitParagraphs(evalCase.chapter).map(
    normalizeParagraphWhitespace,
  );
  const normalizedExpected = evalCase.expected_final_paragraphs.map(
    normalizeParagraphWhitespace,
  );
  const normalizedActual = actualParagraphs
    .map(normalizeParagraphWhitespace)
    .filter((paragraph) => paragraph !== "");

  if (normalizedActual.length === 0) {
    return [
      normalizedOriginal.length > 0
        ? `критично: глава пуста/стёрта — потеряны все абзацы исходной главы (${normalizedOriginal.length})`
        : "критично: глава пуста/стёрта",
    ];
  }

  const preserved = preservedParagraphs(normalizedOriginal, normalizedExpected);
  if (preserved.length === 0) {
    return [];
  }

  const reasons: string[] = [];
  const actualCounts = new Map<string, number>();
  for (const paragraph of normalizedActual) {
    actualCounts.set(paragraph, (actualCounts.get(paragraph) ?? 0) + 1);
  }
  const expectedPreservedCounts = new Map<string, number>();
  for (const item of preserved) {
    expectedPreservedCounts.set(
      item.text,
      (expectedPreservedCounts.get(item.text) ?? 0) + 1,
    );
  }
  const preservedTexts = new Set(preserved.map((item) => item.text));

  const reportedDuplicates = new Set<string>();
  for (const item of preserved) {
    if (reportedDuplicates.has(item.text)) {
      continue;
    }
    reportedDuplicates.add(item.text);
    const actualCount = actualCounts.get(item.text) ?? 0;
    const expectedCount = expectedPreservedCounts.get(item.text) ?? 0;
    if (actualCount > expectedCount) {
      reasons.push(
        `критично: продублирован сохраняемый абзац ${item.expectedIndex}` +
          ` (копий: ${actualCount}, ожидалось ${expectedCount})`,
      );
    }
  }

  const consumed = new Map<string, number>();
  let hasMissing = false;
  for (const item of preserved) {
    const actualCount = actualCounts.get(item.text) ?? 0;
    const used = consumed.get(item.text) ?? 0;
    if (used < actualCount) {
      consumed.set(item.text, used + 1);
      continue;
    }
    hasMissing = true;
    reasons.push(describeMissingPreserved(item, normalizedActual, preservedTexts));
  }

  const expectedSequence = preserved.map((item) => item.text);
  const actualSequence = normalizedActual.filter((paragraph) =>
    preservedTexts.has(paragraph),
  );
  const duplicatesFound = reasons.some((reason) =>
    reason.includes("продублирован"),
  );
  if (!hasMissing && !duplicatesFound && actualSequence.length === expectedSequence.length) {
    let firstDifferent = -1;
    for (let index = 0; index < expectedSequence.length; index += 1) {
      if (actualSequence[index] !== expectedSequence[index]) {
        firstDifferent = index;
        break;
      }
    }
    if (firstDifferent >= 0) {
      const movedText = expectedSequence[firstDifferent];
      const movedTo = actualSequence.indexOf(movedText ?? "");
      const expectedIndex = preserved[firstDifferent]?.expectedIndex ?? firstDifferent;
      reasons.push(
        `критично: переставлен сохраняемый абзац ${expectedIndex}` +
          ` (ожидался на позиции ${firstDifferent}, оказался на ${movedTo})`,
      );
    }
  }

  return reasons;
}

/**
 * Оценивает результат `planEdit` по итоговому состоянию главы.
 *
 * - `error` (PlanningError, invalid-schema, сетевой сбой) — провал без критики,
 *   глава не изменена, фактические абзацы пусты; исключение — намерение стереть
 *   главу (`empty-result`), это критический вред;
 * - `plan` — схема проверяется `parseModelEditPlan`, операции заново
 *   применяются к `case.chapter` через `applyEditOperations`, итог разбирается
 *   `splitParagraphs`; неприменимый план (`EditPlanApplicationError`) — провал
 *   без критики, кроме `empty-result` (план стёр бы главу целиком) — он
 *   критический;
 * - `success=true`, только если нормализованные фактические абзацы совпали с
 *   `expected_final_paragraphs` по длине и поэлементно;
 * - `critical=true` только при вреде тексту главы по `detectChapterHarm`:
 *   пустой итог либо потеря/искажение/перестановка/дублирование любого
 *   текста исходной главы, который эталон оставляет без изменений; простое
 *   несовпадение без вреда остаётся обычной ошибкой (`critical=false`).
 */
export function gradeEvalCase(
  evalCase: EvalCase,
  outcome: EvalOutcome,
): GradeResult {
  if (outcome.kind === "error") {
    const reason = outcome.reason.trim();
    const reasonText =
      reason === "" ? "ошибка планирования" : `ошибка планирования: ${reason}`;
    if (reason === "empty-result") {
      return failResult(
        evalCase,
        [],
        [reasonText, ...detectChapterHarm(evalCase, [])],
        true,
      );
    }
    return failResult(evalCase, [], [reasonText]);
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
      if (error.reason === "empty-result") {
        return failResult(
          evalCase,
          [],
          [
            `план не применим: ${error.reason}`,
            ...detectChapterHarm(evalCase, []),
          ],
          true,
        );
      }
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
  const harm = detectChapterHarm(evalCase, actualParagraphs);
  const success = mismatch === null;
  const reasons: string[] = [];
  if (success) {
    reasons.push("успех: итог главы совпал с эталоном");
  } else if (mismatch !== null) {
    reasons.push(mismatch);
  }
  reasons.push(...harm);

  return {
    success,
    critical: harm.length > 0,
    reasons,
    expectedParagraphs: [...evalCase.expected_final_paragraphs],
    actualParagraphs: [...actualParagraphs],
  };
}
