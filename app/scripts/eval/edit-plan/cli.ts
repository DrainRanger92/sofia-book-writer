/**
 * `npm run eval:edit-plan` — CLI eval плана правки главы
 * (specs/016-edit-plan-eval, T-004).
 *
 * Режимы:
 * - без `--fixture` — живой прогон кейса через `LlmPort.planEdit`
 *   (`loadConfig` + `createLlmAdapter`, ключ выбранного провайдера из env/.env);
 * - `--fixture <file>` — офлайн по записанной фикстуре без сети, токенов и `.env`;
 * - `--out <path>` — записать JSON-отчёт (`JSON.stringify(..., null, 2)` + `\n`).
 *
 * Порядок запуска: валидация датасета → выбор режима → грейдер → отчёт в
 * stdout → запись `--out`. Код возврата `0`, если отчёт сформирован (независимо
 * от `success`/`critical`: eval не гейт), и ненулевой при ошибке аргументов,
 * датасета, конфигурации, фикстуры или записи отчёта. Сообщения об ошибках —
 * на русском и не содержат ключей API, промптов и ответов провайдера.
 */
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createLogger } from "../../../src/logging.js";
import {
  EvalDataError,
  REQUIRED_EVAL_CASE_ID,
  loadEvalCases,
  type EvalCase,
} from "./cases.js";
import type { GradeResult } from "./grader.js";
import {
  buildReport,
  formatReport,
  type EvalReport,
} from "./report.js";
import {
  EvalConfigError,
  EvalFixtureError,
  createLiveSut,
  readFixtureResult,
  runEvalCase,
  type EvalOutcome,
  type EvalRunMetadata,
  type EvalSut,
} from "./sut.js";

const EXIT_OK = 0;
const EXIT_ERROR = 1;

const USAGE = [
  "Использование: npm run eval:edit-plan -- [--fixture <файл>] [--out <файл>]",
  "  --fixture  JSON-фикстура результата SUT вместо живого вызова LLM",
  "  --out      путь для записи JSON-отчёта",
  "  --help, -h показать эту справку",
].join("\n");

export interface EditPlanEvalOptions {
  fixture?: string;
  out?: string;
  help: boolean;
}

/** Ошибка аргументов: сообщение безопасно печатать, секретов в нём нет. */
export class UsageError extends Error {
  override readonly name = "UsageError";
}

function requireValue(
  argv: readonly string[],
  index: number,
  flag: string,
  description: string,
): string {
  const value = argv[index + 1];
  if (value === undefined || value.trim() === "" || value.startsWith("--")) {
    throw new UsageError(`${flag} требует ${description}`);
  }
  return value;
}

export function parseArgs(argv: readonly string[]): EditPlanEvalOptions {
  const options: EditPlanEvalOptions = { help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--fixture") {
      options.fixture = requireValue(argv, index, "--fixture", "путь к файлу фикстуры");
      index += 1;
      continue;
    }
    if (arg === "--out") {
      options.out = requireValue(argv, index, "--out", "путь к файлу отчёта");
      index += 1;
      continue;
    }
    throw new UsageError(`неизвестный аргумент: ${arg ?? ""}`);
  }
  return options;
}

const WRITE_ERROR_HINTS: Record<string, string> = {
  ENOENT: "каталог для файла не существует",
  EACCES: "нет прав на запись",
  EPERM: "нет прав на запись",
  EISDIR: "указан каталог вместо файла",
  ENOTDIR: "указан неверный путь",
  ENOSPC: "на диске нет места",
  EROFS: "файловая система доступна только для чтения",
};

function describeWriteFailure(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      const hint = WRITE_ERROR_HINTS[code];
      return hint === undefined ? `ошибка записи (${code})` : `${hint} (${code})`;
    }
  }
  return "ошибка ввода-вывода";
}

function fail(message: string): number {
  process.stderr.write(`${message}\n`);
  return EXIT_ERROR;
}

async function main(): Promise<number> {
  let options: EditPlanEvalOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : "ошибка аргументов";
    process.stderr.write(`${message}\n`);
    process.stderr.write(`${USAGE}\n`);
    return EXIT_ERROR;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return EXIT_OK;
  }

  // 1. Валидация датасета до выбора режима и вызова SUT.
  let evalCase: EvalCase;
  try {
    const cases = loadEvalCases();
    const found = cases.find((item) => item.id === REQUIRED_EVAL_CASE_ID);
    if (found === undefined) {
      throw new EvalDataError(
        `в датасете eval отсутствует обязательный кейс ${REQUIRED_EVAL_CASE_ID}`,
      );
    }
    evalCase = found;
  } catch (error) {
    if (error instanceof EvalDataError) {
      return fail(`ошибка датасета eval: ${error.message}`);
    }
    return fail("ошибка датасета eval: не удалось загрузить датасет");
  }

  // 2. Выбор режима: офлайн-фикстура или живой вызов LLM.
  let sut: EvalSut;
  let metadata: EvalRunMetadata;
  if (options.fixture !== undefined) {
    let outcome: EvalOutcome;
    try {
      const fixture = readFixtureResult(resolve(options.fixture), evalCase);
      outcome = fixture.outcome;
      metadata = fixture.metadata;
    } catch (error) {
      if (error instanceof EvalFixtureError) {
        return fail(`ошибка фикстуры: ${error.message}`);
      }
      return fail("ошибка фикстуры: не удалось прочитать файл фикстуры");
    }
    sut = async () => outcome;
  } else {
    try {
      const live = createLiveSut({ logger: createLogger("error") });
      sut = live.sut;
      metadata = live.metadata;
    } catch (error) {
      if (error instanceof EvalConfigError) {
        return fail(error.message);
      }
      return fail("ошибка конфигурации: не удалось подготовить live-режим eval");
    }
  }

  // 3. Грейдер: SUT (или фикстура) → общий вердикт.
  let grade: GradeResult;
  try {
    const execution = await runEvalCase(evalCase, sut);
    grade = execution.grade;
  } catch {
    return fail("ошибка грейдера eval: не удалось оценить результат");
  }

  // 4. Отчёт в stdout.
  let report: EvalReport;
  try {
    report = buildReport(evalCase.id, grade, metadata);
    process.stdout.write(`${formatReport(report)}\n`);
  } catch {
    return fail("ошибка отчёта eval: не удалось сформировать отчёт");
  }

  // 5. Запись JSON-отчёта по `--out`.
  if (options.out !== undefined) {
    try {
      await writeFile(
        resolve(options.out),
        `${JSON.stringify(report, null, 2)}\n`,
        "utf8",
      );
    } catch (error) {
      return fail(`не удалось записать отчёт: ${describeWriteFailure(error)}`);
    }
  }
  return EXIT_OK;
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exitCode = await main();
}
