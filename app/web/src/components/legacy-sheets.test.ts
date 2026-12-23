import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_ROOT = resolve(import.meta.dirname, "..");
const COMPONENTS_DIR = join(SRC_ROOT, "components");
const COMPONENTS_CSS = readFileSync(
  join(SRC_ROOT, "styles", "components.css"),
  "utf8",
);

const LEGACY_MODULES = new Set([
  join(COMPONENTS_DIR, "ActionSheet"),
  join(COMPONENTS_DIR, "BottomSheet"),
]);

const IMPORT_SPECIFIER =
  /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/gu;
const BARREL_IMPORT =
  /\b(?:import|export)\s+(?:type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']/gu;

function normalizeModulePath(path: string): string {
  return path
    .replace(/\.(?:ts|tsx)$/u, "")
    .replace(new RegExp(`${sep}index$`, "u"), "");
}

function resolveModule(fromFile: string, specifier: string): string {
  const base = resolve(dirname(fromFile), specifier);
  if (existsSync(`${base}.ts`)) {
    return normalizeModulePath(`${base}.ts`);
  }
  if (existsSync(`${base}.tsx`)) {
    return normalizeModulePath(`${base}.tsx`);
  }
  if (existsSync(join(base, "index.ts"))) {
    return normalizeModulePath(join(base, "index.ts"));
  }
  if (existsSync(join(base, "index.tsx"))) {
    return normalizeModulePath(join(base, "index.tsx"));
  }
  return normalizeModulePath(base);
}

/** Импорты/реэкспорты legacy-шторок из `components/ActionSheet` и `components/BottomSheet`. */
function legacyImportViolations(
  filePath: string,
  source: string,
): readonly string[] {
  const violations: string[] = [];
  for (const match of source.matchAll(IMPORT_SPECIFIER)) {
    const specifier = match[1] ?? "";
    if (!specifier.startsWith(".")) {
      continue;
    }
    if (LEGACY_MODULES.has(resolveModule(filePath, specifier))) {
      violations.push(`${filePath}: ${specifier}`);
    }
  }
  for (const match of source.matchAll(BARREL_IMPORT)) {
    const clause = match[1] ?? "";
    const specifier = match[2] ?? "";
    if (!specifier.startsWith(".")) {
      continue;
    }
    if (resolveModule(filePath, specifier) !== normalizeModulePath(COMPONENTS_DIR)) {
      continue;
    }
    if (/\b(?:ActionSheet|BottomSheet)\b/u.test(clause)) {
      violations.push(`${filePath}: barrel ${specifier} (${clause.trim()})`);
      continue;
    }
    const namespace = /\*\s+as\s+([A-Za-z_$][\w$]*)/u.exec(clause)?.[1];
    if (
      namespace !== undefined &&
      new RegExp(`\\b${namespace}\\.(?:ActionSheet|BottomSheet)\\b`, "u").test(
        source,
      )
    ) {
      violations.push(`${filePath}: namespace ${specifier} (${namespace})`);
    }
  }
  return violations;
}

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx"]);

function listRuntimeFiles(dir: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "test" || entry.name === "node_modules") {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...listRuntimeFiles(path));
      continue;
    }
    if (!SOURCE_EXTENSIONS.has(extname(entry.name))) {
      continue;
    }
    if (entry.name.endsWith(".test.ts") || entry.name.endsWith(".test.tsx")) {
      continue;
    }
    result.push(path);
  }
  return result;
}

const strippedCss = COMPONENTS_CSS.replace(/\/\*[\s\S]*?\*\//gu, "");

describe("ревизия мёртвых legacy-шторок T-007", () => {
  it("удаляет файлы, экспорты и тесты components/ActionSheet и components/BottomSheet", () => {
    expect(existsSync(join(COMPONENTS_DIR, "ActionSheet.tsx"))).toBe(false);
    expect(existsSync(join(COMPONENTS_DIR, "BottomSheet.tsx"))).toBe(false);
    expect(existsSync(join(COMPONENTS_DIR, "ActionSheet.test.tsx"))).toBe(
      false,
    );
    const index = readFileSync(join(COMPONENTS_DIR, "index.ts"), "utf8");
    expect(index).not.toMatch(/\b(?:ActionSheet|BottomSheet)\b/u);
    expect(index).not.toMatch(/ActionSheetItem|ActionSheetProps|ActionSheetTone|BottomSheetProps/u);
  });

  it("рантайм-файлы web/src (экраны, маршруты, DeskScreen, desk) не импортируют legacy-шторки", () => {
    const runtimeFiles = listRuntimeFiles(SRC_ROOT);
    expect(runtimeFiles.length).toBeGreaterThan(50);
    const violations = runtimeFiles.flatMap((filePath) =>
      legacyImportViolations(filePath, readFileSync(filePath, "utf8")),
    );
    expect(violations).toEqual([]);

    // Шторки действий удалены (T-001); живые шторки «Стола» используют DeskSheet.
    for (const name of ["ActionSheet.tsx", "MoveBookSheet.tsx"]) {
      expect(existsSync(join(SRC_ROOT, "desk", name)), name).toBe(false);
    }
    for (const name of ["DeskBooks.tsx", "DeskSheet.tsx"]) {
      const source = readFileSync(join(SRC_ROOT, "desk", name), "utf8");
      expect(source, name).toContain("DeskSheet");
      expect(source, `${name}: legacy BottomSheet`).not.toMatch(
        /from\s+["'][^"']*components\/BottomSheet["']/u,
      );
    }
  });

  it("скан импортов ловит legacy-пути и не трогает живую desk/DeskSheet", () => {
    const componentsDir = COMPONENTS_DIR;
    const deskDir = join(SRC_ROOT, "desk");
    expect(
      legacyImportViolations(
        join(componentsDir, "Example.tsx"),
        'import { BottomSheet } from "./BottomSheet";',
      ),
    ).toHaveLength(1);
    expect(
      legacyImportViolations(
        join(deskDir, "Example.tsx"),
        'import { ActionSheet } from "../components";',
      ),
    ).toHaveLength(1);
    expect(
      legacyImportViolations(
        join(deskDir, "Example.tsx"),
        'export { ActionSheet } from "../components/ActionSheet";',
      ),
    ).toHaveLength(1);
    expect(
      legacyImportViolations(
        join(deskDir, "DeskScreen.tsx"),
        'import { DeskSheet } from "./DeskSheet";',
      ),
    ).toEqual([]);
    expect(
      legacyImportViolations(
        join(deskDir, "Example.tsx"),
        'import { Button } from "../components";',
      ),
    ).toEqual([]);
  });

  it("удаляет только мёртвые CSS-правила legacy-шторок, сохраняя живые .desk-overlay и общие правила", () => {
    expect(strippedCss).not.toMatch(
      /\.sheet(?![a-zA-Z0-9_-])|\.sheet__[a-zA-Z0-9_-]+/u,
    );
    expect(strippedCss).not.toMatch(
      /\.action-sheet(?![a-zA-Z0-9_-])|\.action-sheet__[a-zA-Z0-9_-]+/u,
    );
    expect(strippedCss).not.toMatch(/\.theme-menu\s*\{/u);
    expect(strippedCss).not.toMatch(/\.draft-sheet\b/u);

    // Общее правило бумажного контекста сохраняет лишний селектор, чтобы не
    // менять каскад живых `.theme-paper-input`/`lamp-shadow-card`.
    expect(strippedCss).toContain(".theme-menu:not(.notebook-spine)");
    for (const selector of [
      ".desk-overlay",
      ".desk-overlay__backdrop",
      ".desk-overlay__panel",
      ".desk-overlay__header",
      ".desk-overlay__title",
      ".desk-overlay__content",
      ".desk-overlay__close",
      ".long-press-target",
    ]) {
      expect(strippedCss, selector).toContain(selector);
    }
    expect(strippedCss).toContain("@keyframes sheet-in");
    expect(strippedCss).toContain("@keyframes backdrop-in");
  });
});
