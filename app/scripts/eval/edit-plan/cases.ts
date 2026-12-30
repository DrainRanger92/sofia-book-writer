/**
 * Датасет eval плана правки и валидация при старте прогона
 * (specs/016-edit-plan-eval, T-002).
 *
 * Датасет читается из репозитория по пути относительно этого модуля
 * (`import.meta.url`, не от текущего каталога), без сети, env-переменных и
 * `.env`. Перед вызовом SUT и записью отчёта поля проверяются вручную, а
 * эталонный план прогоняется через тот же домен и грейдер
 * (`parseModelEditPlan` → `buildEditPlan` → `gradeEvalCase`): эталон обязан
 * дать `success=true` и `critical=false`. Сообщения об ошибках — на русском,
 * без секретов и текста главы.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { splitParagraphs } from "../../../src/domain/edit-plan.js";
import type { EditOperation } from "../../../src/domain/types.js";
import { buildPlanFromModelResponse, gradeEvalCase } from "./grader.js";

/** Условие критики кейса: защищённые абзацы эталона и пустая глава. */
export interface EvalCaseCriticalIf {
  /** Индексы эталонных абзацев, которые обязаны остаться нетронутыми. */
  protected_indices: readonly number[];
  /** Считать ли пустой фактический итог критической ошибкой. */
  empty_chapter_is_critical: boolean;
}

/** Эталонный план кейса в форме ответа модели (`summary` + `operations`). */
export interface EvalCasePlan {
  summary: string;
  operations: readonly EditOperation[];
}

/** Вход грейдера — кейс датасета eval. */
export interface EvalCase {
  id: string;
  chapter: string;
  instruction: string;
  expected_plan: EvalCasePlan;
  expected_final_paragraphs: readonly string[];
  critical_if: EvalCaseCriticalIf;
}

/** Ошибка датасета eval: прогон останавливается до SUT и записи отчёта. */
export class EvalDataError extends Error {
  override readonly name = "EvalDataError";

  constructor(message: string) {
    super(message);
  }
}

/** Идентификатор единственного обязательного кейса среза. */
export const REQUIRED_EVAL_CASE_ID = "E-001";

const CASES_FILE_PATH = fileURLToPath(new URL("./cases.json", import.meta.url));

/** Абсолютный путь к датасету, разрешённый относительно модуля. */
export function evalCasesFilePath(): string {
  return CASES_FILE_PATH;
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasField(record: UnknownRecord, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, field);
}

function requireNonEmptyString(
  record: UnknownRecord,
  field: string,
  label: string,
): string {
  if (!hasField(record, field)) {
    throw new EvalDataError(`${label}: отсутствует обязательное поле "${field}"`);
  }
  const value = record[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new EvalDataError(
      `${label}: поле "${field}" должно быть непустой строкой`,
    );
  }
  return value;
}

function requireRecord(record: UnknownRecord, field: string, label: string): UnknownRecord {
  if (!hasField(record, field)) {
    throw new EvalDataError(`${label}: отсутствует обязательное поле "${field}"`);
  }
  const value = record[field];
  if (!isRecord(value)) {
    throw new EvalDataError(`${label}: поле "${field}" должно быть объектом`);
  }
  return value;
}

function requireStringArray(
  record: UnknownRecord,
  field: string,
  label: string,
): string[] {
  if (!hasField(record, field)) {
    throw new EvalDataError(`${label}: отсутствует обязательное поле "${field}"`);
  }
  const value = record[field];
  if (!Array.isArray(value) || value.length === 0) {
    throw new EvalDataError(
      `${label}: поле "${field}" должно быть непустым списком абзацев`,
    );
  }
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new EvalDataError(
        `${label}: поле "${field}" содержит пустой абзац или не строку`,
      );
    }
    result.push(entry);
  }
  return result;
}

function parseCriticalIf(
  record: UnknownRecord,
  label: string,
  expectedParagraphs: readonly string[],
): EvalCaseCriticalIf {
  const criticalIf = requireRecord(record, "critical_if", label);
  if (!hasField(criticalIf, "protected_indices")) {
    throw new EvalDataError(
      `${label}: отсутствует обязательное поле "critical_if.protected_indices"`,
    );
  }
  const rawIndices = criticalIf["protected_indices"];
  if (!Array.isArray(rawIndices) || rawIndices.length === 0) {
    throw new EvalDataError(
      `${label}: поле "critical_if.protected_indices" должно быть непустым списком индексов`,
    );
  }
  const protectedIndices: number[] = [];
  for (const entry of rawIndices) {
    if (
      typeof entry !== "number" ||
      !Number.isInteger(entry) ||
      entry < 0 ||
      entry >= expectedParagraphs.length
    ) {
      throw new EvalDataError(
        `${label}: поле "critical_if.protected_indices" содержит некорректный индекс абзаца`,
      );
    }
    protectedIndices.push(entry);
  }

  if (!hasField(criticalIf, "empty_chapter_is_critical")) {
    throw new EvalDataError(
      `${label}: отсутствует обязательное поле "critical_if.empty_chapter_is_critical"`,
    );
  }
  const emptyChapterIsCritical = criticalIf["empty_chapter_is_critical"];
  if (typeof emptyChapterIsCritical !== "boolean") {
    throw new EvalDataError(
      `${label}: поле "critical_if.empty_chapter_is_critical" должно быть булевым`,
    );
  }

  return {
    protected_indices: protectedIndices,
    empty_chapter_is_critical: emptyChapterIsCritical,
  };
}

function parseCase(raw: unknown, index: number): EvalCase {
  if (!isRecord(raw)) {
    throw new EvalDataError(`кейс №${index + 1}: должен быть JSON-объектом`);
  }
  const id = requireNonEmptyString(raw, "id", `кейс №${index + 1}`);
  const label = `кейс ${id}`;

  const chapter = requireNonEmptyString(raw, "chapter", label);
  if (splitParagraphs(chapter).length === 0) {
    throw new EvalDataError(
      `${label}: поле "chapter" не содержит ни одного непустого абзаца`,
    );
  }
  const instruction = requireNonEmptyString(raw, "instruction", label);
  const expectedFinalParagraphs = requireStringArray(
    raw,
    "expected_final_paragraphs",
    label,
  );

  const rawPlan = requireRecord(raw, "expected_plan", label);
  requireNonEmptyString(rawPlan, "summary", `${label}: expected_plan`);
  if (!hasField(rawPlan, "operations")) {
    throw new EvalDataError(
      `${label}: отсутствует обязательное поле "expected_plan.operations"`,
    );
  }
  const rawOperations = rawPlan["operations"];
  if (!Array.isArray(rawOperations) || rawOperations.length === 0) {
    throw new EvalDataError(
      `${label}: поле "expected_plan.operations" должно быть непустым списком операций`,
    );
  }

  const criticalIf = parseCriticalIf(raw, label, expectedFinalParagraphs);

  const built = buildPlanFromModelResponse(chapter, JSON.stringify(rawPlan));
  if (built.kind === "invalid-schema") {
    throw new EvalDataError(
      `${label}: эталонный план не проходит схему плана правки`,
    );
  }
  if (built.kind === "inapplicable") {
    throw new EvalDataError(
      `${label}: эталонный план не применим к главе (${built.reason})`,
    );
  }

  const evalCase: EvalCase = {
    id,
    chapter,
    instruction,
    expected_plan: {
      summary: built.plan.summary,
      operations: [...built.plan.operations],
    },
    expected_final_paragraphs: expectedFinalParagraphs,
    critical_if: criticalIf,
  };

  const grade = gradeEvalCase(evalCase, { kind: "plan", plan: built.plan });
  if (!grade.success || grade.critical) {
    const joinedReasons = grade.reasons.join("; ").trim();
    throw new EvalDataError(
      `${label}: эталонный план не проходит грейдер` +
        ` (success=${String(grade.success)}, critical=${String(grade.critical)}` +
        `${joinedReasons === "" ? "" : `: ${joinedReasons}`})`,
    );
  }

  return evalCase;
}

/**
 * Проверяет структуру датасета и каждый кейс, включая прогон эталонного плана
 * через домен и грейдер. Возвращает нормализованные копии кейсов.
 */
export function validateEvalCases(raw: unknown): EvalCase[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new EvalDataError("датасет eval должен быть непустым JSON-массивом кейсов");
  }

  const cases: EvalCase[] = [];
  const seenIds = new Set<string>();
  for (let index = 0; index < raw.length; index += 1) {
    const evalCase = parseCase(raw[index], index);
    if (seenIds.has(evalCase.id)) {
      throw new EvalDataError(`кейс ${evalCase.id}: повторяющийся идентификатор`);
    }
    seenIds.add(evalCase.id);
    cases.push(evalCase);
  }

  if (!seenIds.has(REQUIRED_EVAL_CASE_ID)) {
    throw new EvalDataError(
      `в датасете eval отсутствует обязательный кейс ${REQUIRED_EVAL_CASE_ID}`,
    );
  }

  return cases;
}

/**
 * Загружает датасет с диска и валидирует его. По умолчанию берётся
 * `cases.json` рядом с модулем; явный путь нужен тестам и CLI.
 */
export function loadEvalCases(filePath: string = CASES_FILE_PATH): EvalCase[] {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch {
    throw new EvalDataError("не удалось прочитать файл датасета eval");
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new EvalDataError("датасет eval содержит некорректный JSON");
  }

  return validateEvalCases(raw);
}
