import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const TOKENS = read("./tokens.css");
const GLOBAL = read("./global.css");
const COMPONENTS = read("./components.css");
const INDEX_HTML = read("../../index.html");

const stripComments = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//gu, "");

interface CssRule {
  readonly selector: string;
  readonly body: string;
}

const cssRules = (css: string): CssRule[] =>
  [...stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(
    ([, selector, body]) => ({
      selector: selector?.trim() ?? "",
      body: body ?? "",
    }),
  );

const selectorsOf = (rule: CssRule): string[] =>
  rule.selector.split(",").map((part) => part.trim());

const ruleBody = (css: string, selector: string): string => {
  const rule = cssRules(css).find((entry) =>
    selectorsOf(entry).includes(selector),
  );
  if (!rule) {
    throw new Error(`В components.css нет правила ${selector}`);
  }
  return rule.body;
};

// Каскад без reduced-motion: для простого набора классов выбираем правило
// с animation по специфичности и порядку, как это делает браузер.
const COMPONENTS_BASE = COMPONENTS.slice(
  0,
  COMPONENTS.indexOf("@media (prefers-reduced-motion: reduce)"),
);

const winningAnimation = (classes: readonly string[]): string => {
  const classSet = new Set(classes);
  let winner: { specificity: number; order: number; body: string } | null =
    null;
  for (const [order, rule] of cssRules(COMPONENTS_BASE).entries()) {
    if (!/animation\s*:/u.test(rule.body)) {
      continue;
    }
    for (const selector of selectorsOf(rule)) {
      const tokens = selector.match(/\.[\w-]+/gu) ?? [];
      if (tokens.length === 0) {
        continue;
      }
      if (selector.replace(/\.[\w-]+/gu, "").trim() !== "") {
        continue;
      }
      if (!tokens.every((token) => classSet.has(token.slice(1)))) {
        continue;
      }
      const specificity = tokens.length;
      if (
        winner === null ||
        specificity > winner.specificity ||
        (specificity === winner.specificity && order > winner.order)
      ) {
        winner = { specificity, order, body: rule.body };
      }
    }
  }
  if (!winner) {
    throw new Error(`Нет animation для ${classes.join(".")}`);
  }
  return winner.body;
};

const parseVars = (block: string): Record<string, string> => {
  const vars: Record<string, string> = {};
  for (const match of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/gu)) {
    const [, name, value] = match;
    if (name && value) {
      vars[name] = value.trim().replace(/\s+/gu, " ");
    }
  }
  return vars;
};

const themeBlock = (css: string, selector: string): string => {
  const rule = cssRules(css).find((entry) =>
    selectorsOf(entry).includes(selector),
  );
  if (!rule) {
    throw new Error(`В tokens.css нет блока ${selector}`);
  }
  return rule.body;
};

const resolveValue = (
  vars: Record<string, string>,
  value: string,
  seen: ReadonlySet<string> = new Set(),
): string =>
  value.replace(/var\((--[\w-]+)\)/gu, (match, name: string) => {
    if (seen.has(name)) {
      return match;
    }
    const next = vars[name];
    if (next === undefined) {
      return match;
    }
    return resolveValue(vars, next, new Set([...seen, name]));
  });

const resolveVars = (
  vars: Record<string, string>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(vars).map(([name, value]) => [
      name,
      resolveValue(vars, value),
    ]),
  );

const ROOT_VARS = parseVars(themeBlock(TOKENS, ":root"));
const EVENING_SELECTOR_VARS = parseVars(
  themeBlock(TOKENS, ':root[data-lamp="evening"]'),
);
const DAYLIGHT_SELECTOR_VARS = parseVars(
  themeBlock(TOKENS, ':root[data-lamp="daylight"]'),
);
const EVENING_VARS = resolveVars({
  ...ROOT_VARS,
  ...EVENING_SELECTOR_VARS,
});
const DAYLIGHT_VARS = resolveVars({
  ...ROOT_VARS,
  ...DAYLIGHT_SELECTOR_VARS,
});
const THEMES: ReadonlyArray<{
  name: string;
  vars: Record<string, string>;
}> = [
  { name: "evening", vars: EVENING_VARS },
  { name: "daylight", vars: DAYLIGHT_VARS },
];

interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const parseColor = (input: string): Rgba => {
  const value = input.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/iu.exec(value);
  if (hex?.[1]) {
    const digits =
      hex[1].length === 3
        ? [...hex[1]].map((char) => char + char).join("")
        : hex[1];
    const channel = (start: number): number =>
      Number.parseInt(digits.slice(start, start + 2), 16);
    return {
      r: channel(0),
      g: channel(2),
      b: channel(4),
      a: 1,
    };
  }
  const rgb =
    /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+)(%?))?\s*\)$/iu.exec(
      value,
    );
  if (rgb?.[1] && rgb[2] && rgb[3]) {
    const alphaRaw = rgb[4];
    const alpha = alphaRaw === undefined
      ? 1
      : rgb[5] === "%"
        ? Number.parseFloat(alphaRaw) / 100
        : Number.parseFloat(alphaRaw);
    return {
      r: Number.parseFloat(rgb[1]),
      g: Number.parseFloat(rgb[2]),
      b: Number.parseFloat(rgb[3]),
      a: alpha,
    };
  }
  throw new Error(`Ожидался hex/rgb-цвет, получено: ${input}`);
};

const blendOver = (foreground: Rgba, background: Rgba): Rgba => ({
  r: foreground.r * foreground.a + background.r * (1 - foreground.a),
  g: foreground.g * foreground.a + background.g * (1 - foreground.a),
  b: foreground.b * foreground.a + background.b * (1 - foreground.a),
  a: 1,
});

const luminance = (color: Rgba): number => {
  const channel = (value: number): number => {
    const normalized = value / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(color.r) +
    0.7152 * channel(color.g) +
    0.0722 * channel(color.b)
  );
};

const contrastRatio = (
  foreground: string,
  background: string,
  baseSurface?: string,
): number => {
  let backgroundRgba = parseColor(background);
  if (backgroundRgba.a < 1) {
    if (!baseSurface) {
      throw new Error(`Полупрозрачный фон ${background} требует базовой поверхности`);
    }
    backgroundRgba = blendOver(backgroundRgba, parseColor(baseSurface));
  }
  const foregroundRgba = parseColor(foreground);
  const fg =
    foregroundRgba.a < 1
      ? blendOver(foregroundRgba, backgroundRgba)
      : foregroundRgba;
  const first = luminance(fg);
  const second = luminance(backgroundRgba);
  const [high, low] =
    first >= second ? [first, second] : [second, first];
  return (high + 0.05) / (low + 0.05);
};

describe("дизайн-токены", () => {
  it("содержит палитры Evening Lamp и Daylight под data-lamp без data-theme", () => {
    expect(TOKENS).not.toMatch(/\[data-theme/u);
    expect(TOKENS).toMatch(/:root\[data-lamp="evening"\]/u);
    expect(TOKENS).toMatch(/:root\[data-lamp="daylight"\]/u);

    expect(themeBlock(TOKENS, ":root")).toMatch(/color-scheme:\s*dark/u);
    expect(themeBlock(TOKENS, ':root[data-lamp="evening"]')).toMatch(
      /color-scheme:\s*dark/u,
    );
    expect(themeBlock(TOKENS, ':root[data-lamp="daylight"]')).toMatch(
      /color-scheme:\s*light/u,
    );

    const evening: ReadonlyArray<readonly [string, string]> = [
      ["--bg", "#1E1915"],
      ["--surface", "#25201B"],
      ["--surface-muted", "#3E3326"],
      ["--surface-elevated", "#30281E"],
      ["--paper-lit", "#30281E"],
      ["--text", "#FBF4EA"],
      ["--muted", "#C8B9A6"],
      ["--text-dim", "#A69B8E"],
      ["--border", "#362E26"],
      ["--lamp-glow", "rgba(248, 218, 130, 0.20)"],
      ["--lamp-border", "rgba(235, 200, 108, 0.38)"],
      ["--accent", "#F2D27A"],
      ["--accent-strong", "#EED078"],
      ["--accent-text", "#221A0B"],
      ["--accent-soft", "rgba(235, 200, 108, 0.14)"],
      ["--success", "#6EC48C"],
      ["--danger", "#F28B82"],
      ["--warning", "#E7B75F"],
    ];
    for (const [token, value] of evening) {
      expect(EVENING_VARS[token], `evening: ${token}`).toBe(value);
      expect(ROOT_VARS[token], `:root должен задавать Evening Lamp: ${token}`).toBe(
        value,
      );
    }

    const daylight: ReadonlyArray<readonly [string, string]> = [
      ["--bg", "#F7F3EB"],
      ["--surface", "#FFFDF9"],
      ["--surface-elevated", "#FFFDF9"],
      ["--paper-lit", "#FFFDF9"],
      ["--surface-muted", "#EFE9DD"],
      ["--text", "#221E1A"],
      ["--muted", "#6B6258"],
      ["--text-dim", "#766C60"],
      ["--border", "#DFD6C7"],
      ["--accent", "#8C3B2B"],
      ["--accent-text", "#FFFDF9"],
      ["--accent-soft", "#F4E4DE"],
      ["--secondary", "#4A6150"],
      ["--tertiary", "#B8863B"],
      ["--lamp-glow", "rgba(140, 59, 43, 0.10)"],
      ["--lamp-border", "#8C3B2B"],
      ["--success", "#2E6B45"],
      ["--warning", "#B87D14"],
      ["--danger", "#B33A3A"],
    ];
    for (const [token, value] of daylight) {
      expect(DAYLIGHT_VARS[token], `daylight: ${token}`).toBe(value);
    }

    // Палитры различаются по ключевым поверхностям и чернилам.
    for (const token of [
      "--bg",
      "--surface",
      "--surface-muted",
      "--text",
      "--muted",
      "--accent",
      "--bg-gradient",
    ]) {
      expect(DAYLIGHT_VARS[token], token).not.toBe(EVENING_VARS[token]);
    }
  });

  it("добавляет токены макета Evening Lamp и Daylight с точными значениями code.html", () => {
    const eveningLayout: ReadonlyArray<readonly [string, string]> = [
      ["--bg-desk", "#1E1915"],
      ["--bg-header", "rgba(36, 30, 25, 0.94)"],
      ["--border-header", "#382F27"],
      ["--ink-desk", "#F5EFE6"],
      ["--ink-desk-2", "#A69B8E"],
      ["--card-shadow-bg", "#25201B"],
      ["--card-shadow-border", "#362E26"],
      ["--btn-shadow-bg", "#312922"],
      ["--btn-shadow-border", "#463B31"],
      ["--paper-bg", "#30281E"],
      ["--paper-2-bg", "#3E3326"],
      ["--paper-border", "rgba(235, 200, 108, 0.38)"],
      ["--paper-line", "#574835"],
      ["--paper-ink", "#FBF4EA"],
      ["--paper-ink-2", "#C8B9A6"],
      ["--badge-bg", "rgba(235, 200, 108, 0.14)"],
      ["--badge-border", "rgba(235, 200, 108, 0.42)"],
      ["--badge-ink", "#F2D27A"],
      ["--lamp-accent", "#EED078"],
      ["--menu-bg", "#2C241B"],
      ["--menu-border", "#4D3F2F"],
      ["--ink-success", "#6EC48C"],
      ["--ink-danger", "#F28B82"],
    ];
    for (const [token, value] of eveningLayout) {
      expect(EVENING_VARS[token], `evening: ${token}`).toBe(value);
      expect(ROOT_VARS[token], `:root должен задавать Evening Lamp: ${token}`).toBe(
        value,
      );
    }

    const daylightLayout: ReadonlyArray<readonly [string, string]> = [
      ["--bg-desk", "#F7F3EB"],
      ["--bg-header", "rgba(255, 253, 249, 0.95)"],
      ["--border-header", "#DFD6C7"],
      ["--ink-desk", "#221E1A"],
      ["--ink-desk-2", "#6B6258"],
      ["--card-shadow-bg", "#FFFDF9"],
      ["--card-shadow-border", "#DFD6C7"],
      ["--btn-shadow-bg", "#EFE9DD"],
      ["--btn-shadow-border", "#DFD6C7"],
      ["--paper-bg", "#FFFDF9"],
      ["--paper-2-bg", "#EFE9DD"],
      ["--paper-border", "rgba(140, 59, 43, 0.6)"],
      ["--paper-line", "#DFD6C7"],
      ["--paper-ink", "#221E1A"],
      ["--paper-ink-2", "#6B6258"],
      ["--badge-bg", "#F4E4DE"],
      ["--badge-border", "rgba(140, 59, 43, 0.4)"],
      ["--badge-ink", "#8C3B2B"],
      ["--lamp-accent", "#8C3B2B"],
      ["--menu-bg", "#FFFDF9"],
      ["--menu-border", "#DFD6C7"],
      ["--ink-success", "#2E6B45"],
      ["--ink-danger", "#B33A3A"],
    ];
    for (const [token, value] of daylightLayout) {
      expect(DAYLIGHT_VARS[token], `daylight: ${token}`).toBe(value);
    }

    // Значения макета для радиального стола, ореола и теней хранятся в токенах
    // (без жёстких цветов в components.css) и совпадают с code.html.
    expect(EVENING_VARS["--desk-vignette-image"]).toContain(
      "rgba(242, 208, 112, 0.14)",
    );
    expect(EVENING_VARS["--desk-vignette-image"]).toContain(
      "rgba(0, 0, 0, 0.34)",
    );
    expect(EVENING_VARS["--lamp-active-shadow"]).toContain(
      "inset 0 1px 0 rgba(255, 232, 164, 0.24)",
    );
    expect(EVENING_VARS["--lamp-active-shadow"]).toContain(
      "0 16px 36px -8px rgba(0, 0, 0, 0.52)",
    );
    expect(EVENING_VARS["--lamp-active-shadow"]).toContain(
      "0 0 36px -6px rgba(242, 208, 112, 0.18)",
    );
    expect(EVENING_VARS["--lamp-active-glow"]).toContain(
      "rgba(248, 218, 130, 0.20)",
    );
    expect(DAYLIGHT_VARS["--desk-vignette-image"]).toBe("none");
    expect(DAYLIGHT_VARS["--lamp-active-shadow"]).toBe("none");
    expect(DAYLIGHT_VARS["--lamp-active-glow"]).toBe("none");
  });

  it("задаёт типографику Lora/Manrope стеками и шкалу дизайн-системы", () => {
    for (const theme of THEMES) {
      expect(theme.vars["--font-display"], `${theme.name}: --font-display`).toMatch(
        /Lora/u,
      );
      expect(theme.vars["--font-display"]).toMatch(/serif/u);
      expect(theme.vars["--font-body"], `${theme.name}: --font-body`).toMatch(
        /Manrope/u,
      );
      expect(theme.vars["--font-body"]).toMatch(/sans-serif/u);
      expect(theme.vars["--font-family"], `${theme.name}: --font-family`).toMatch(
        /Manrope/u,
      );
    }

    const scale: ReadonlyArray<readonly [string, string]> = [
      ["--font-size-display-lg", "36px"],
      ["--font-size-display-lg-mobile", "28px"],
      ["--font-size-headline-lg", "24px"],
      ["--font-size-headline-md", "20px"],
      ["--font-size-title-lg", "18px"],
      ["--font-size-title-md", "16px"],
      ["--font-size-body-lg", "16px"],
      ["--font-size-body-md", "14px"],
      ["--font-size-label-lg", "14px"],
      ["--font-size-label-md", "12px"],
      ["--font-size-label-sm", "12px"],
      ["--font-weight-regular", "400"],
      ["--font-weight-medium", "500"],
      ["--font-weight-semibold", "600"],
      ["--font-weight-bold", "700"],
      ["--line-height-tight", "1.25"],
      ["--line-height-body", "1.5"],
      ["--line-height-display", "1.2"],
      ["--line-height-display-lg", "44px"],
      ["--line-height-display-lg-mobile", "34px"],
      ["--line-height-headline-lg", "30px"],
      ["--line-height-headline-md", "26px"],
      ["--line-height-title-lg", "24px"],
      ["--line-height-title-md", "22px"],
      ["--line-height-body-lg", "24px"],
      ["--line-height-body-md", "20px"],
      ["--line-height-label-lg", "18px"],
      ["--line-height-label-md", "16px"],
      ["--line-height-label-sm", "14px"],
    ];
    for (const theme of THEMES) {
      for (const [token, value] of scale) {
        expect(theme.vars[token], `${theme.name}: ${token}`).toBe(value);
      }
    }

    // Внешние шрифты и @font-face с URL не подключаются.
    for (const [name, css] of [
      ["tokens.css", stripComments(TOKENS)],
      ["global.css", stripComments(GLOBAL)],
      ["components.css", stripComments(COMPONENTS)],
      ["index.html", INDEX_HTML],
    ] as const) {
      expect(css, `${name}: @font-face`).not.toMatch(/@font-face/iu);
      expect(css, `${name}: @import`).not.toMatch(/@import/iu);
      expect(css, `${name}: url()`).not.toMatch(/url\(/iu);
      expect(css, `${name}: внешний URL`).not.toMatch(/https?:\/\//iu);
      expect(css, `${name}: CDN`).not.toMatch(/\bcdn\b|googleapis|cloudflare|unpkg|jsdelivr/iu);
    }
  });

  it("задаёт радиусы, ритм, поверхности лампы и токены движения", () => {
    const shapes: ReadonlyArray<readonly [string, string]> = [
      ["--radius-sm", "8px"],
      ["--radius", "14px"],
      ["--radius-lg", "20px"],
      ["--radius-xl", "24px"],
      ["--radius-pill", "9999px"],
      ["--space-1", "4px"],
      ["--space-2", "8px"],
      ["--space-3", "12px"],
      ["--space-4", "16px"],
      ["--space-xl", "20px"],
      ["--space-5", "24px"],
      ["--space-6", "32px"],
    ];
    for (const theme of THEMES) {
      for (const [token, value] of shapes) {
        expect(theme.vars[token], `${theme.name}: ${token}`).toBe(value);
      }
      for (const token of [
        "--surface-elevated",
        "--paper-lit",
        "--text-dim",
        "--lamp-glow",
        "--lamp-border",
        "--shadow-sm",
        "--shadow-md",
        "--shadow-lg",
        "--shadow",
      ]) {
        expect(theme.vars[token], `${theme.name}: ${token}`).toBeTruthy();
      }
      for (const token of [
        "--shadow-sm",
        "--shadow-md",
        "--shadow-lg",
        "--shadow",
      ]) {
        expect(theme.vars[token], `${theme.name}: ${token}`).toMatch(/px/u);
      }
    }

    const motion: ReadonlyArray<readonly [string, string]> = [
      ["--motion-state", "150ms"],
      ["--motion-surface", "220ms"],
      ["--motion-page-out", "220ms"],
      ["--motion-page-in", "280ms"],
      ["--motion-book-rise", "320ms"],
      ["--motion-wave", "720ms"],
      ["--motion-lamp", "5.5s"],
      ["--motion-record", "4.5s"],
      ["--motion-rec-dot", "1s"],
      ["--ease-motion", "ease-in-out"],
      ["--ease-page", "cubic-bezier(0.22, 1, 0.36, 1)"],
      ["--ease-page-out", "ease-in"],
      ["--ease-state", "ease-out"],
      ["--ease-surface", "cubic-bezier(0.2, 0, 0, 1)"],
      ["--transition-fast", "150ms"],
      ["--transition-base", "220ms"],
      ["--ease-standard", "cubic-bezier(0.2, 0, 0, 1)"],
      ["--motion-enter-y", "4px"],
      ["--motion-press-scale", "0.98"],
    ];
    for (const theme of THEMES) {
      for (const [token, value] of motion) {
        expect(theme.vars[token], `${theme.name}: ${token}`).toBe(value);
      }
      const baseDuration = theme.vars["--transition-base"] ?? "";
      expect(baseDuration).toMatch(/^\d+ms$/u);
      expect(Number.parseInt(baseDuration, 10)).toBeLessThanOrEqual(250);
    }
  });

  it("задаёт safe-area и зону нажатия 44×44 px", () => {
    for (const edge of ["top", "right", "bottom", "left"]) {
      expect(TOKENS).toContain(`--safe-${edge}: env(safe-area-inset-${edge}`);
    }
    expect(TOKENS).toContain("--tap-min: 44px");
  });

  it("ограничивает вёрстку mobile-first 320–430 px", () => {
    expect(TOKENS).toContain("--content-min: 320px");
    expect(TOKENS).toContain("--content-max: 430px");
    expect(COMPONENTS).toMatch(/\.screen\s*\{[^}]*max-width: var\(--content-max\)/s);
  });

  it("сохраняет обязательные токены и задаёт палитру обеих мод", () => {
    const required = [
      "--bg",
      "--surface",
      "--surface-muted",
      "--text",
      "--muted",
      "--border",
      "--accent",
      "--accent-text",
      "--danger",
      "--success",
      "--shadow",
      "--radius",
      "--radius-sm",
      "--space-1",
      "--space-2",
      "--space-3",
      "--space-4",
      "--space-5",
      "--space-6",
      "--font-family",
      "--font-size-sm",
      "--font-size-md",
      "--font-size-lg",
      "--font-size-xl",
      "--line-height",
    ];
    for (const theme of THEMES) {
      for (const token of required) {
        expect(
          theme.vars[token],
          `${theme.name}: нет обязательного токена ${token}`,
        ).toBeDefined();
      }
      expect(theme.vars["--tap-min"], `${theme.name}: --tap-min`).toBe("44px");
      expect(theme.vars["--content-min"], `${theme.name}: --content-min`).toBe(
        "320px",
      );
      expect(theme.vars["--content-max"], `${theme.name}: --content-max`).toBe(
        "430px",
      );
      for (const edge of ["top", "right", "bottom", "left"]) {
        expect(
          theme.vars[`--safe-${edge}`],
          `${theme.name}: safe-${edge}`,
        ).toContain("env(safe-area-inset-");
      }
    }

    const palette = [
      "--bg",
      "--bg-gradient",
      "--surface",
      "--surface-elevated",
      "--paper-lit",
      "--surface-muted",
      "--text",
      "--muted",
      "--text-dim",
      "--border",
      "--border-strong",
      "--accent",
      "--accent-strong",
      "--accent-text",
      "--accent-soft",
      "--secondary",
      "--tertiary",
      "--lamp-glow",
      "--lamp-border",
      "--danger",
      "--danger-soft",
      "--success",
      "--success-soft",
      "--warning",
      "--warning-soft",
      "--shadow",
      "--shadow-sm",
      "--shadow-md",
      "--shadow-lg",
    ];
    for (const theme of THEMES) {
      for (const token of palette) {
        expect(
          theme.vars[token],
          `${theme.name}: нет токена палитры ${token}`,
        ).toBeDefined();
      }
    }

    expect(EVENING_VARS["--bg"]).not.toBe(DAYLIGHT_VARS["--bg"]);
    expect(EVENING_VARS["--surface"]).not.toBe(DAYLIGHT_VARS["--surface"]);
    expect(EVENING_VARS["--text"]).not.toBe(DAYLIGHT_VARS["--text"]);
    expect(EVENING_VARS["--accent"]).not.toBe(DAYLIGHT_VARS["--accent"]);
    expect(EVENING_VARS["--bg-gradient"]).not.toBe(DAYLIGHT_VARS["--bg-gradient"]);
  });

  it("добавляет токены нового стиля и использует их в базовых стилях", () => {
    const newTokens = [
      "--accent-soft",
      "--danger-soft",
      "--success-soft",
      "--surface-elevated",
      "--paper-lit",
      "--text-dim",
      "--border-strong",
      "--bg-gradient",
      "--shadow-sm",
      "--shadow-md",
      "--shadow-lg",
      "--radius-lg",
      "--radius-xl",
      "--radius-pill",
      "--space-xl",
      "--font-display",
      "--font-body",
      "--font-size-xs",
      "--font-size-display-lg",
      "--font-size-display-lg-mobile",
      "--font-size-headline-lg",
      "--font-size-headline-md",
      "--font-size-title-lg",
      "--font-size-title-md",
      "--font-size-body-lg",
      "--font-size-body-md",
      "--font-size-label-lg",
      "--font-size-label-md",
      "--font-size-label-sm",
      "--font-weight-regular",
      "--font-weight-medium",
      "--font-weight-semibold",
      "--font-weight-bold",
      "--line-height-tight",
      "--line-height-body",
      "--line-height-display",
      "--focus-ring",
      "--focus-ring-offset",
      "--lamp-glow",
      "--lamp-border",
      "--motion-state",
      "--motion-surface",
      "--motion-page-out",
      "--motion-page-in",
      "--motion-book-rise",
      "--motion-wave",
      "--ease-state",
      "--ease-surface",
      "--transition-fast",
      "--transition-base",
      "--ease-standard",
    ];
    for (const token of newTokens) {
      expect(EVENING_VARS[token], `нет нового токена ${token}`).toBeDefined();
      expect(DAYLIGHT_VARS[token], `daylight: нет нового токена ${token}`).toBeDefined();
    }

    for (const token of [
      "--bg",
      "--bg-gradient",
      "--text",
      "--border-strong",
      "--accent-soft",
      "--focus-ring",
      "--focus-ring-offset",
      "--font-display",
      "--font-body",
      "--transition-fast",
      "--transition-base",
      "--ease-standard",
      "--font-size-xs",
      "--font-weight-regular",
      "--font-weight-semibold",
      "--font-weight-bold",
      "--line-height-tight",
    ]) {
      expect(GLOBAL, `global.css не использует ${token}`).toContain(
        `var(${token})`,
      );
    }

    // Новые правила не содержат «магических» цветов и длительностей:
    // палитра и движение берутся только из токенов.
    const globalCss = stripComments(GLOBAL);
    expect(globalCss).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
    expect(globalCss).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\(/iu);
    expect(globalCss).not.toMatch(/\b\d+(?:\.\d+)?m?s\b/u);
    expect(globalCss).not.toMatch(/@import|url\(|https?:/iu);
  });

  it("держит контраст ключевых пар в обеих модах", () => {
    const pairs: ReadonlyArray<readonly [string, string, number]> = [
      ["--text", "--bg", 4.5],
      ["--text", "--surface", 4.5],
      ["--text", "--surface-muted", 4.5],
      ["--muted", "--bg", 4.5],
      ["--muted", "--surface", 4.5],
      ["--muted", "--surface-muted", 4.5],
      ["--text-dim", "--bg", 4.5],
      ["--text-dim", "--surface", 4.5],
      ["--accent", "--bg", 4.5],
      ["--accent", "--surface", 4.5],
      ["--text", "--surface-elevated", 4.5],
      ["--muted", "--surface-elevated", 4.5],
      ["--accent", "--surface-elevated", 4.5],
      ["--accent-text", "--accent", 4.5],
      ["--danger", "--surface", 3],
      ["--success", "--surface", 3],
      ["--warning", "--surface", 3],
      ["--danger", "--surface-elevated", 4.5],
      ["--success", "--surface-elevated", 4.5],
      ["--accent", "--accent-soft", 4.5],
      ["--text", "--accent-soft", 4.5],
      ["--success", "--success-soft", 4.5],
      ["--danger", "--danger-soft", 4.5],
      ["--text", "--success-soft", 4.5],
      ["--ink-desk", "--bg-desk", 4.5],
      ["--ink-desk-2", "--bg-desk", 4.5],
      ["--ink-desk", "--card-shadow-bg", 4.5],
      ["--ink-desk-2", "--card-shadow-bg", 4.5],
      ["--paper-ink", "--paper-bg", 4.5],
      ["--paper-ink-2", "--paper-bg", 4.5],
      ["--paper-ink", "--paper-2-bg", 4.5],
      ["--paper-ink-2", "--paper-2-bg", 4.5],
      ["--paper-ink", "--menu-bg", 4.5],
      ["--paper-ink-2", "--menu-bg", 4.5],
      ["--paper-ink", "--diff-after-bg", 4.5],
      ["--badge-ink", "--badge-bg", 4.5],
      ["--badge-ink", "--bg-desk", 4.5],
      ["--lamp-accent", "--paper-bg", 4.5],
      ["--ink-success", "--paper-bg", 4.5],
      ["--ink-danger", "--paper-bg", 4.5],
      ["--ink-success", "--card-shadow-bg", 4.5],
      ["--ink-danger", "--card-shadow-bg", 4.5],
    ];
    for (const theme of THEMES) {
      for (const [foreground, background, minimum] of pairs) {
        const fg = theme.vars[foreground];
        const bg = theme.vars[background];
        expect(fg, `${theme.name}: нет ${foreground}`).toBeDefined();
        expect(bg, `${theme.name}: нет ${background}`).toBeDefined();
        const ratio = contrastRatio(fg ?? "", bg ?? "", theme.vars["--surface"]);
        expect(
          ratio,
          `${theme.name}: ${foreground} на ${background} = ${ratio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(minimum);
      }
    }
  });

  it("оформляет бумажный фон, типографику и ::selection из токенов", () => {
    expect(GLOBAL).toMatch(
      /body\s*\{[^}]*background-color:\s*var\(--bg\)/su,
    );
    expect(GLOBAL).toMatch(
      /body\s*\{[^}]*background-image:\s*var\(--bg-gradient\)/su,
    );
    expect(GLOBAL).toMatch(/body\s*\{[^}]*color:\s*var\(--text\)/su);
    expect(GLOBAL).toMatch(
      /body\s*\{[^}]*font-family:\s*var\(--font-body\)/su,
    );
    expect(GLOBAL).toMatch(
      /h1\s*\{[^}]*font-family:\s*var\(--font-display\)/su,
    );
    expect(GLOBAL).toMatch(
      /::selection\s*\{[^}]*background:\s*var\(--accent-soft\)/su,
    );
    expect(GLOBAL).toMatch(
      /::selection\s*\{[^}]*color:\s*var\(--text\)/su,
    );
  });

  it("делает фокус видимым из --focus-ring", () => {
    expect(GLOBAL).toMatch(
      /:focus-visible\s*\{[^}]*outline:\s*var\(--focus-ring\)/su,
    );
    expect(GLOBAL).toMatch(
      /:focus-visible\s*\{[^}]*outline-offset:\s*var\(--focus-ring-offset\)/su,
    );
    expect(GLOBAL).toMatch(
      /:focus-visible\s*\{[^}]*box-shadow:\s*var\(--focus-ring-shadow\)/su,
    );
  });

  it("добавляет prefers-reduced-motion, отключающий анимации, переходы и трансформации", () => {
    expect(GLOBAL).toContain("@media (prefers-reduced-motion: reduce)");
    const reducedMotion = GLOBAL.slice(
      GLOBAL.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(reducedMotion).toMatch(
      /\*\s*,\s*\*\s*::before\s*,\s*\*\s*::after\s*\{/su,
    );
    expect(reducedMotion).toMatch(
      /\*\s*,\s*\*\s*::before\s*,\s*\*\s*::after\s*\{[^}]*animation:\s*none\s*!important/su,
    );
    expect(reducedMotion).toMatch(
      /\*\s*,\s*\*\s*::before\s*,\s*\*\s*::after\s*\{[^}]*transition:\s*none\s*!important/su,
    );
    expect(reducedMotion).toMatch(
      /\*\s*,\s*\*\s*::before\s*,\s*\*\s*::after\s*\{[^}]*transform:\s*none\s*!important/su,
    );
    expect(reducedMotion).toMatch(
      /\*\s*,\s*\*\s*::before\s*,\s*\*\s*::after\s*\{[^}]*scroll-behavior:\s*auto\s*!important/su,
    );
    // Текстовая подпись загрузки остаётся видимой и не скрывается.
    expect(reducedMotion).toMatch(
      /\.loading__label\s*\{[^}]*opacity:\s*1\s*!important/su,
    );
    expect(reducedMotion).not.toMatch(
      /\.loading__label\s*\{[^}]*(?:display:\s*none|opacity:\s*0\b)/su,
    );
  });
});

describe("вёрстка компонентов", () => {
  it("учитывает safe-area в отступах экрана", () => {
    expect(COMPONENTS).toMatch(/\.screen\s*\{[^}]*var\(--safe-top\)/s);
    expect(COMPONENTS).toMatch(/\.screen\s*\{[^}]*var\(--safe-bottom\)/s);
    expect(COMPONENTS).toMatch(/\.screen\s*\{[^}]*var\(--safe-left\)/s);
    expect(COMPONENTS).toMatch(/\.screen\s*\{[^}]*var\(--safe-right\)/s);
  });

  it("держит кнопки и поля не меньше 44 px", () => {
    expect(COMPONENTS).toMatch(/\.button\s*\{[^}]*min-height: var\(--tap-min\)/s);
    expect(COMPONENTS).toMatch(/\.field__control\s*\{[^}]*min-height: var\(--tap-min\)/s);
    expect(COMPONENTS).toMatch(/\.header__back\s*\{[^}]*min-width: var\(--tap-min\)/s);
  });

  it("расширяет отступы на экранах от 380 px", () => {
    expect(COMPONENTS).toContain("@media (min-width: 380px)");
  });

  it("прокручивает длинный фрагмент правки, но не обрезает данные", () => {
    // Критерий T-015: фрагмент «до/после» прокручивается внутри блока, а не
    // обрезается; переводы строк сохранены, полный текст главы — на возврате.
    expect(COMPONENTS).toMatch(
      /\.edit-preview__fragment-text\s*\{[^}]*white-space:\s*pre-wrap/s,
    );
    expect(COMPONENTS).toMatch(
      /\.edit-preview__fragment-text\s*\{[^}]*max-height:[^;]+;/s,
    );
    expect(COMPONENTS).toMatch(
      /\.edit-preview__fragment-text\s*\{[^}]*overflow-y:\s*auto/s,
    );
    expect(COMPONENTS).not.toMatch(
      /\.edit-preview__fragment-text\s*\{[^}]*(overflow:\s*hidden|text-overflow)/s,
    );
  });

  it("прокручивает полный текст черновика, но не обрезает его", () => {
    // Критерий T-006: длинный текст черновика прокручивается в блоке, данные
    // не скрыты и не обрезаны, переводы строк сохранены.
    expect(COMPONENTS).toMatch(
      /\.drafts__full-text\s*\{[^}]*white-space:\s*pre-wrap/s,
    );
    expect(COMPONENTS).toMatch(
      /\.drafts__full-text\s*\{[^}]*max-height:[^;]+;/s,
    );
    expect(COMPONENTS).toMatch(
      /\.drafts__full-text\s*\{[^}]*overflow-y:\s*auto/s,
    );
    expect(COMPONENTS).not.toMatch(
      /\.drafts__full-text\s*\{[^}]*(overflow:\s*hidden|text-overflow)/s,
    );
    // Зоны нажатия раскрытия и выбора варианта — не меньше 44 px.
    expect(COMPONENTS).toMatch(
      /\.drafts__summary\s*\{[^}]*min-height:\s*var\(--tap-min\)/s,
    );
    expect(COMPONENTS).toMatch(
      /\.drafts__option\s*\{[^}]*min-height:\s*var\(--tap-min\)/s,
    );
  });

  it("скрывает неактивную панель диктовки через [hidden] и не перебивает это", () => {
    // Критерий T-003: `display: flex` у `.dictation__panel` перебивал
    // пользовательский `[hidden]`, поэтому у неактивной вкладки правила
    // скрытия нет — добавляем явное `display: none` и проверяем, что ни одно
    // другое правило или медиазапрос для `.dictation__panel` его не перебивает.
    const css = COMPONENTS.replace(/\/\*[\s\S]*?\*\//gu, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(
      ([, selector, body]) => ({
        selector: selector?.trim() ?? "",
        body: body ?? "",
      }),
    );
    const panelRules = rules.filter(({ selector }) =>
      selector
        .split(",")
        .some((part) => /\.dictation__panel(?![a-zA-Z0-9_-])/u.test(part)),
    );
    const hiddenRule = panelRules.find(
      ({ selector }) => selector === ".dictation__panel[hidden]",
    );
    expect(hiddenRule?.body).toMatch(/display:\s*none\s*;/u);
    const displayRules = panelRules.filter(({ body }) =>
      /(?:^|[;\s])display\s*:/u.test(body),
    );
    expect(displayRules.map(({ selector }) => selector).sort()).toEqual([
      ".dictation__panel",
      ".dictation__panel[hidden]",
    ]);
  });

  it("сохраняет переводы строк в тексте главы и не обрезает его", () => {
    // Критерий T-009: длинный текст доступен целиком, `white-space: pre-wrap`.
    expect(COMPONENTS).toMatch(
      /\.chapter-view__text\s*\{[^}]*white-space:\s*pre-wrap/s,
    );
    // Высота блока не ограничена и текст не скрыт: прокручивается страница.
    expect(COMPONENTS).not.toMatch(
      /\.chapter-view__text\s*\{[^}]*(max-height|overflow:\s*hidden)/s,
    );
  });
});

describe("переиспользуемые компоненты дизайн-системы", () => {
  it("задаёт токены шторки и использует их в компонентах", () => {
    for (const theme of THEMES) {
      expect(theme.vars["--backdrop"], `${theme.name}: --backdrop`).toBeDefined();
      expect(theme.vars["--z-sheet"], `${theme.name}: --z-sheet`).toBeDefined();
      expect(
        theme.vars["--sheet-max-height"],
        `${theme.name}: --sheet-max-height`,
      ).toBeDefined();
    }
    expect(EVENING_VARS["--backdrop"]).not.toBe(DAYLIGHT_VARS["--backdrop"]);
    expect(ruleBody(COMPONENTS, ".sheet")).toMatch(
      /z-index:\s*var\(--z-sheet\)/,
    );
    expect(ruleBody(COMPONENTS, ".sheet__backdrop")).toMatch(
      /background:\s*var\(--backdrop\)/,
    );
    expect(ruleBody(COMPONENTS, ".sheet__panel")).toMatch(
      /max-height:\s*var\(--sheet-max-height\)/,
    );
  });

  it("оформляет шторку, вкладки, бейджи, поиск, волну и подтверждение из токенов", () => {
    const sheetPanel = ruleBody(COMPONENTS, ".sheet__panel");
    expect(sheetPanel).toMatch(
      /animation:\s*sheet-in var\(--motion-surface\) var\(--ease-surface\)/,
    );
    expect(sheetPanel).toMatch(/border-radius:\s*var\(--radius-xl\)/);
    expect(ruleBody(COMPONENTS, ".sheet__backdrop")).toMatch(
      /animation:\s*backdrop-in var\(--motion-surface\) var\(--ease-surface\)/,
    );
    const sheetContent = ruleBody(COMPONENTS, ".sheet__content");
    expect(sheetContent).toMatch(/overflow-y:\s*auto/);
    for (const edge of ["left", "right", "bottom"]) {
      expect(sheetContent, `safe-${edge}`).toContain(`var(--safe-${edge})`);
    }
    expect(ruleBody(COMPONENTS, ".sheet__close")).toMatch(
      /min-width:\s*var\(--tap-min\)/,
    );
    expect(ruleBody(COMPONENTS, ".sheet__close")).toMatch(
      /min-height:\s*var\(--tap-min\)/,
    );
    expect(ruleBody(COMPONENTS, ".sheet__close:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/,
    );
    expect(COMPONENTS).toMatch(/@keyframes sheet-in\s*\{/);
    expect(COMPONENTS).toMatch(/@keyframes backdrop-in\s*\{/);

    expect(ruleBody(COMPONENTS, ".tabs__tab")).toMatch(
      /min-height:\s*var\(--tap-min\)/,
    );
    expect(ruleBody(COMPONENTS, ".tabs__tab")).toMatch(/transition:/);
    expect(ruleBody(COMPONENTS, ".tabs__tab[aria-selected=\"true\"]")).toMatch(
      /background:\s*var\(--surface-elevated\)/,
    );
    expect(ruleBody(COMPONENTS, ".tabs__tab:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/,
    );
    expect(ruleBody(COMPONENTS, ".tabs__panel[hidden]")).toMatch(
      /display:\s*none/,
    );
    expect(COMPONENTS).toMatch(/\.tabs--segmented \.tabs__list/);

    expect(ruleBody(COMPONENTS, ".badge")).toMatch(
      /border-radius:\s*var\(--radius-pill\)/,
    );
    expect(ruleBody(COMPONENTS, ".badge")).toMatch(
      /font-variant-numeric:\s*tabular-nums/,
    );
    for (const tone of ["neutral", "active", "success", "warning", "danger", "busy"]) {
      expect(ruleBody(COMPONENTS, `.badge--${tone}`), tone).toMatch(/background:/);
    }
    expect(ruleBody(COMPONENTS, ".status-badge__dot")).toMatch(
      /border-radius:\s*var\(--radius-pill\)/,
    );

    for (const selector of [".search-field__clear", ".search-field__input"]) {
      expect(ruleBody(COMPONENTS, selector), selector).toMatch(
        /min-height:\s*var\(--tap-min\)/,
      );
    }
    expect(ruleBody(COMPONENTS, ".search-field__clear")).toMatch(
      /min-width:\s*var\(--tap-min\)/,
    );
    expect(ruleBody(COMPONENTS, ".search-field__clear:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/,
    );

    expect(COMPONENTS).toMatch(/@keyframes wavePulse\s*\{/);
    expect(ruleBody(COMPONENTS, ".waveform__bar")).toMatch(
      /animation:\s*wavePulse var\(--motion-wave\)/,
    );
    expect(ruleBody(COMPONENTS, ".waveform--static .waveform__bar")).toMatch(
      /animation:\s*none/,
    );

    expect(ruleBody(COMPONENTS, ".inline-confirm")).toMatch(
      /border:\s*1px solid var\(--danger\)/,
    );
    expect(ruleBody(COMPONENTS, ".inline-confirm")).toMatch(
      /background:\s*var\(--danger-soft\)/,
    );
  });

  it("не задаёт длительности анимаций и переходов вне токенов движения", () => {
    const css = stripComments(COMPONENTS);
    expect(css).not.toMatch(/\b\d+(?:\.\d+)?m?s\b/u);
    expect(css).not.toMatch(/animation-delay\s*:/u);
  });

  it("отключает движение новых компонентов в prefers-reduced-motion", () => {
    const start = COMPONENTS.indexOf("@media (prefers-reduced-motion: reduce)");
    const reduced = stripComments(COMPONENTS.slice(start));
    for (const selector of [
      ".sheet__panel",
      ".sheet__backdrop",
      ".waveform__bar",
      ".tabs__tab:active:not(:disabled)",
      ".search-field__clear:active:not(:disabled)",
      ".book__chapters",
    ]) {
      expect(reduced, selector).toContain(selector);
    }
  });
});

describe("вёрстка экранов «Книги», «Главы», «Глава», «Диктовка»", () => {
  it("готовит карточки книг и плоские строки глав к классам макета без старых поверхностей и inset-полос", () => {
    const bookBody = ruleBody(COMPONENTS, ".book");
    expect(bookBody).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(bookBody).toMatch(/padding:\s*var\(--space-4\)/);
    expect(bookBody).toMatch(/border:\s*1px solid var\(--card-shadow-border\)/);
    expect(bookBody).toMatch(/overflow-wrap:\s*anywhere/);
    // Фон/границу/тени карточки задают классы lamp-active и lamp-shadow-card.
    expect(bookBody).not.toMatch(/background|var\(--surface\)|box-shadow/);

    const chapterBody = ruleBody(COMPONENTS, ".chapter");
    expect(chapterBody).toMatch(/display:\s*flex/);
    expect(chapterBody).toMatch(/min-width:\s*0/);
    expect(chapterBody).toMatch(/overflow-wrap:\s*anywhere/);
    // Обёртка строки главы — не карточка: ни рамки, ни фона.
    expect(chapterBody).not.toMatch(/border|background|box-shadow|padding/);

    const buttonBody = ruleBody(COMPONENTS, ".chapter__button");
    expect(buttonBody).toMatch(/display:\s*flex/);
    expect(buttonBody).toMatch(/width:\s*100%/);
    expect(buttonBody).toMatch(/min-height:\s*var\(--tap-min\)/);
    expect(buttonBody).toMatch(/border:\s*1px solid var\(--paper-line\)/);
    expect(buttonBody).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(buttonBody).toMatch(/overflow-wrap:\s*anywhere/);
    expect(buttonBody).not.toMatch(/background|box-shadow/);

    expect(ruleBody(COMPONENTS, ".chapter__button--active")).toMatch(
      /border-color:\s*var\(--lamp-border\)/,
    );
    expect(
      ruleBody(COMPONENTS, '.chapter__button[aria-current="true"]'),
    ).toMatch(/border-color:\s*var\(--lamp-border\)/);
    expect(ruleBody(COMPONENTS, ".chapter__button:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/,
    );

    const bookTitle = ruleBody(COMPONENTS, ".book__title");
    expect(bookTitle).toMatch(/font-family:\s*var\(--font-display\)/);
    expect(bookTitle).toMatch(/font-size:\s*var\(--font-size-headline-md\)/);
    expect(bookTitle).toMatch(/line-height:\s*var\(--line-height-headline-md\)/);
    expect(bookTitle).toMatch(/letter-spacing:\s*var\(--letter-spacing-headline-md\)/);
    expect(bookTitle).toMatch(/min-width:\s*0/);
    expect(bookTitle).toMatch(/overflow-wrap:\s*anywhere/);

    const chapterTitle = ruleBody(COMPONENTS, ".chapter__title");
    expect(chapterTitle).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(chapterTitle).toMatch(/font-size:\s*var\(--font-size-label-lg\)/);
    expect(chapterTitle).toMatch(/min-width:\s*0/);
    expect(chapterTitle).toMatch(/overflow-wrap:\s*anywhere/);

    const pill = ruleBody(COMPONENTS, ".toc__pill");
    expect(pill).toMatch(/border-style:\s*dashed/);
    expect(pill).toMatch(/align-self:\s*flex-start/);
    expect(pill).toMatch(/width:\s*auto/);

    const selfStart = ruleBody(COMPONENTS, ".self-start");
    expect(selfStart).toMatch(/align-self:\s*flex-start/);

    // Старые конфликты стенда удалены: inset-полоса, активные карточки со
    // своей поверхностью, сплошные/капсовые/растянутые бейджи и карточки
    // действий/подтверждений.
    const css = stripComments(COMPONENTS);
    for (const selector of [
      ".book--active",
      ".chapter--active",
      ".book__badge",
      ".chapter__badge",
      ".book__actions",
      ".chapter__actions",
      ".book__delete",
      ".chapter__delete",
      ".book__confirm",
      ".chapter__confirm",
      ".toc__chapters",
      ".toc__book-head",
      ".toc__book-main",
    ]) {
      expect(css, `старый селектор ${selector}`).not.toContain(selector);
    }
    expect(css).not.toMatch(
      /inset\s+var\(--space-1\)\s+0\s+0\s+var\(--accent\)/u,
    );
  });

  it("переносит длинные названия и группы действий на 320 px и не растягивает пилюли", () => {
    for (const group of [".chapter-view__actions", ".dictation__actions"]) {
      const body = ruleBody(COMPONENTS, group);
      expect(body, `${group}: flex-перенос`).toMatch(/display:\s*flex/);
      expect(body, `${group}: flex-wrap`).toMatch(/flex-wrap:\s*wrap/);
      expect(body, `${group}: min-width`).toMatch(/min-width:\s*0/);
    }
    const row = ruleBody(COMPONENTS, ".book__row");
    expect(row).toMatch(/display:\s*flex/);
    expect(row).toMatch(/justify-content:\s*space-between/);
    expect(row).toMatch(/min-width:\s*0/);
    expect(ruleBody(COMPONENTS, ".book__select")).toMatch(/flex:\s*0 0 auto/);
    expect(ruleBody(COMPONENTS, ".book__chapters")).toMatch(/display:\s*flex/);
  });

  it("оформляет единое «Оглавление» и переносит длинные названия и группы действий", () => {
    for (const selector of [
      ".toc",
      ".toc__header",
      ".toc__title",
      ".toc__count",
      ".book__row",
      ".book__head",
      ".book__main",
      ".book__title",
      ".book__meta",
      ".book__chapters",
      ".book__empty",
      ".chapter",
      ".chapter__button",
      ".chapter__main",
      ".chapter__text",
      ".chapter__title-row",
      ".chapter__title",
      ".chapter__meta",
      ".toc__form",
    ]) {
      expect(ruleBody(COMPONENTS, selector), selector).toMatch(/min-width:\s*0/);
      expect(ruleBody(COMPONENTS, selector), selector).toMatch(
        /overflow-wrap:\s*anywhere/,
      );
    }
    const title = ruleBody(COMPONENTS, ".toc__title");
    expect(title).toMatch(/font-family:\s*var\(--font-display\)/);
    expect(title).toMatch(/font-size:\s*var\(--font-size-headline-lg\)/);
    expect(title).toMatch(/line-height:\s*var\(--line-height-headline-lg\)/);
    expect(title).toMatch(/letter-spacing:\s*var\(--letter-spacing-headline-lg\)/);
    expect(title).toMatch(/font-weight:\s*var\(--font-weight-bold\)/);
    const count = ruleBody(COMPONENTS, ".toc__count");
    expect(count).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(ruleBody(COMPONENTS, ".chapter__title-row")).toMatch(
      /flex-wrap:\s*wrap/,
    );
    const formActions = ruleBody(COMPONENTS, ".toc__form-actions");
    expect(formActions).toMatch(/display:\s*flex/);
    expect(formActions).toMatch(/flex-wrap:\s*wrap/);
    expect(formActions).toMatch(/min-width:\s*0/);
    expect(ruleBody(COMPONENTS, ".toc__form-actions > .button")).toMatch(
      /flex:\s*1 1 auto/,
    );
  });

  it("удаление использует общий InlineConfirm без старых классов карточек", () => {
    const css = stripComments(COMPONENTS);
    for (const selector of [".book__confirm", ".chapter__confirm"]) {
      expect(css, `старый селектор ${selector}`).not.toContain(selector);
    }
    const confirmBody = ruleBody(COMPONENTS, ".inline-confirm");
    expect(confirmBody).toMatch(/border:\s*1px solid var\(--danger\)/);
    expect(confirmBody).toMatch(/background:\s*var\(--danger-soft\)/);
    expect(confirmBody).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(ruleBody(COMPONENTS, ".inline-confirm__question")).toMatch(
      /color:\s*var\(--danger\)/,
    );
  });

  it("делает главу читаемой: заголовок, действия и блок текста", () => {
    const viewBody = ruleBody(COMPONENTS, ".chapter-view");
    expect(viewBody).toMatch(/border-radius:\s*var\(--radius-lg\)/);

    const titleBody = ruleBody(COMPONENTS, ".chapter-view__title");
    expect(titleBody).toMatch(/font-family:\s*var\(--font-display\)/);
    expect(titleBody).toMatch(/font-size:\s*var\(--font-size-display-lg-mobile\)/);
    expect(titleBody).toMatch(
      /line-height:\s*var\(--line-height-display-lg-mobile\)/,
    );
    expect(titleBody).toMatch(/font-weight:\s*var\(--font-weight-bold\)/);
    expect(titleBody).toMatch(/overflow-wrap:\s*anywhere/);

    const textBody = ruleBody(COMPONENTS, ".chapter-view__text");
    expect(textBody).toMatch(/white-space:\s*pre-wrap/);
    expect(textBody).toMatch(/overflow-wrap:\s*anywhere/);
    expect(textBody).toMatch(/line-height:/);
    expect(textBody).not.toMatch(/max-height|overflow:\s*hidden/);

    const paragraphBody = ruleBody(COMPONENTS, ".chapter-view__paragraph");
    expect(paragraphBody).toMatch(/font-family:\s*var\(--font-display\)/);
    expect(paragraphBody).toMatch(/cursor:\s*pointer/);
    expect(ruleBody(COMPONENTS, ".chapter-view__paragraph:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/,
    );
    expect(ruleBody(COMPONENTS, ".chapter-view__all")).toMatch(
      /min-height:\s*var\(--tap-min\)/,
    );
    expect(ruleBody(COMPONENTS, ".chapter-view__all:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/,
    );
  });

  it("оформляет заголовок с главой, вкладки-пилюли и освещённые карточки диктовки по макету", () => {
    const headingBody = ruleBody(COMPONENTS, ".dictation__heading");
    expect(headingBody).toMatch(/display:\s*flex/);
    expect(headingBody).toMatch(/align-items:\s*baseline/);
    expect(headingBody).toMatch(/justify-content:\s*space-between/);
    expect(headingBody).toMatch(/min-width:\s*0/);

    const titleBody = ruleBody(COMPONENTS, ".dictation__title");
    expect(titleBody).toMatch(/font-family:\s*var\(--font-display\)/);
    expect(titleBody).toMatch(/font-size:\s*var\(--font-size-headline-lg\)/);
    expect(titleBody).toMatch(/letter-spacing:\s*var\(--letter-spacing-headline-lg\)/);
    expect(titleBody).toMatch(/line-height:\s*var\(--line-height-headline-lg\)/);
    expect(titleBody).toMatch(/min-width:\s*0/);

    const chapterBody = ruleBody(COMPONENTS, ".dictation__chapter");
    expect(chapterBody).toMatch(/color:\s*var\(--ink-desk-2\)/);
    expect(chapterBody).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(chapterBody).toMatch(/font-size:\s*var\(--font-size-label-md\)/);
    expect(chapterBody).toMatch(/text-align:\s*right/);

    // Карточка панели: рамка и радиус макета; фон, тень и ореол даёт
    // `lamp-active`, поэтому собственных фона/тени у панели нет.
    const panelBody = ruleBody(COMPONENTS, ".dictation__panel");
    expect(panelBody).toMatch(/display:\s*flex/);
    expect(panelBody).toMatch(/border:\s*1px solid var\(--paper-border\)/);
    expect(panelBody).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(panelBody).not.toMatch(/background|box-shadow/);
    const voicePanel = ruleBody(COMPONENTS, ".dictation__panel--voice");
    expect(voicePanel).toMatch(/align-items:\s*center/);
    expect(voicePanel).toMatch(/text-align:\s*center/);
    expect(voicePanel).toMatch(/gap:\s*var\(--space-xl\)/);
    expect(ruleBody(COMPONENTS, ".dictation__panel[hidden]")).toMatch(
      /display:\s*none/,
    );

    const recorderBody = ruleBody(COMPONENTS, ".dictation__recorder");
    expect(recorderBody).toMatch(/display:\s*flex/);
    expect(recorderBody).toMatch(/min-width:\s*0/);
    expect(ruleBody(COMPONENTS, ".dictation__waveform")).toMatch(
      /justify-content:\s*center/,
    );
    expect(ruleBody(COMPONENTS, ".dictation__status")).toMatch(
      /overflow-wrap:\s*anywhere/,
    );

    // Таймер записи: Lora `display-lg` и табличные цифры без рамки-плашки.
    const timerBody = ruleBody(COMPONENTS, ".dictation__timer");
    expect(timerBody).toMatch(/font-family:\s*var\(--font-display\)/);
    expect(timerBody).toMatch(/font-size:\s*var\(--font-size-display-lg\)/);
    expect(timerBody).toMatch(/line-height:\s*var\(--line-height-display-lg\)/);
    expect(timerBody).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(timerBody).not.toMatch(/border|background/);
    expect(ruleBody(COMPONENTS, ".dictation__actions > .button")).toMatch(
      /flex:\s*1 1 auto/,
    );
  });

  it("не использует жёстких цветов и переносит длинные подписи", () => {
    const css = stripComments(COMPONENTS);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
    expect(css).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\(/iu);

    const buttonBody = ruleBody(COMPONENTS, ".button");
    expect(buttonBody).toMatch(/min-height:\s*var\(--tap-min\)/);
    expect(buttonBody).toMatch(/overflow-wrap:\s*anywhere/);

    expect(ruleBody(COMPONENTS, ".screen > *")).toMatch(/min-width:\s*0/);

    for (const selector of [
      ".book__title",
      ".chapter__title",
      ".chapter-view__title",
      ".dictation__chapter",
      ".dictation__result-title",
    ]) {
      expect(ruleBody(COMPONENTS, selector), selector).toMatch(
        /overflow-wrap:\s*anywhere/,
      );
    }
  });
});

describe("вёрстка экранов «Черновики», «Правка», «Предпросмотр», «Экспорт» и стартового", () => {
  it("оформляет заголовок «Черновиков» и карточки по макету: бейдж, название, мета и действия", () => {
    const heading = ruleBody(COMPONENTS, ".drafts__heading");
    expect(heading).toMatch(/display:\s*flex/);
    expect(heading).toMatch(/align-items:\s*baseline/);
    expect(heading).toMatch(/justify-content:\s*space-between/);
    expect(heading).toMatch(/min-width:\s*0/);
    const title = ruleBody(COMPONENTS, ".drafts__title");
    expect(title).toMatch(/font-family:\s*var\(--font-display\)/);
    expect(title).toMatch(/font-size:\s*var\(--font-size-headline-lg\)/);
    expect(title).toMatch(/font-weight:\s*var\(--font-weight-bold\)/);
    expect(title).toMatch(/letter-spacing:\s*var\(--letter-spacing-headline-lg\)/);
    expect(title).toMatch(/line-height:\s*var\(--line-height-headline-lg\)/);
    const count = ruleBody(COMPONENTS, ".drafts__count");
    expect(count).toMatch(/color:\s*var\(--ink-desk-2\)/);
    expect(count).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(count).toMatch(/font-size:\s*var\(--font-size-label-md\)/);
    expect(count).toMatch(/font-variant-numeric:\s*tabular-nums/);

    const card = ruleBody(COMPONENTS, ".drafts__card");
    expect(card).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(card).toMatch(/border:\s*1px solid var\(--card-shadow-border\)/);
    expect(card).toMatch(/padding:\s*var\(--space-4\)/);
    expect(card).toMatch(/overflow-wrap:\s*anywhere/);
    expect(card).toMatch(/transition:[\s\S]*var\(--motion-state\)/);
    expect(card).not.toMatch(/var\(--surface\)/);
    expect(card).not.toMatch(/box-shadow:\s*var\(--shadow/);
    expect(stripComments(COMPONENTS)).not.toContain(".drafts__card:hover");

    const head = ruleBody(COMPONENTS, ".drafts__head");
    expect(head).toMatch(/display:\s*flex/);
    expect(head).toMatch(/flex-direction:\s*column/);
    expect(head).toMatch(/gap:\s*var\(--space-1\)/);
    expect(head).toMatch(/min-width:\s*0/);
    expect(head).toMatch(/overflow-wrap:\s*anywhere/);

    const cardTitle = ruleBody(COMPONENTS, ".drafts__card-title");
    expect(cardTitle).toMatch(/font-family:\s*var\(--font-display\)/);
    expect(cardTitle).toMatch(/font-size:\s*var\(--font-size-headline-md\)/);
    expect(cardTitle).toMatch(/font-weight:\s*var\(--font-weight-bold\)/);
    expect(cardTitle).toMatch(/letter-spacing:\s*var\(--letter-spacing-headline-md\)/);
    expect(cardTitle).toMatch(/line-height:\s*var\(--line-height-headline-md\)/);
    expect(cardTitle).toMatch(/min-width:\s*0/);
    expect(cardTitle).toMatch(/overflow:\s*hidden/);
    expect(cardTitle).toMatch(/text-overflow:\s*ellipsis/);
    expect(cardTitle).toMatch(/white-space:\s*nowrap/);
    expect(ruleBody(COMPONENTS, ".drafts__card-title--untitled")).toMatch(
      /font-style:\s*italic/,
    );
    // Заголовок в шторке: именованный — чернилами бумаги без курсива,
    // «Без названия» — курсивом и вторичными чернилами (макет).
    expect(ruleBody(COMPONENTS, ".drafts__sheet-title")).toMatch(
      /color:\s*var\(--paper-ink\)/,
    );
    expect(ruleBody(COMPONENTS, ".drafts__sheet-title")).not.toMatch(
      /font-style:\s*italic/,
    );
    const untitledSheetTitle = ruleBody(
      COMPONENTS,
      ".drafts__sheet-title--untitled",
    );
    expect(untitledSheetTitle).toMatch(/color:\s*var\(--paper-ink-2\)/);
    expect(untitledSheetTitle).toMatch(/font-style:\s*italic/);

    const status = ruleBody(COMPONENTS, ".drafts__status");
    expect(status).toMatch(/border-radius:\s*var\(--radius-pill\)/);
    expect(status).toMatch(/font-size:\s*var\(--font-size-sm\)/);
    expect(status).toMatch(/font-weight:\s*var\(--font-weight-semibold\)/);
    expect(status).toMatch(/overflow-wrap:\s*anywhere/);
    expect(ruleBody(COMPONENTS, ".drafts__status--unconfirmed")).toMatch(
      /background:\s*var\(--accent\)/,
    );
    expect(ruleBody(COMPONENTS, ".drafts__status--busy")).toMatch(
      /background:\s*var\(--accent-soft\)/,
    );
    expect(ruleBody(COMPONENTS, ".drafts__stage--busy")).toMatch(
      /color:\s*var\(--accent\)/,
    );
    expect(ruleBody(COMPONENTS, ".drafts__status--ready")).toMatch(
      /background:\s*var\(--success-soft\)/,
    );
    expect(ruleBody(COMPONENTS, ".drafts__stage--ready")).toMatch(
      /color:\s*var\(--success\)/,
    );
    expect(ruleBody(COMPONENTS, ".drafts__status--failed")).toMatch(
      /background:\s*var\(--danger-soft\)/,
    );
    expect(ruleBody(COMPONENTS, ".drafts__stage--failed")).toMatch(
      /color:\s*var\(--danger\)/,
    );
    expect(ruleBody(COMPONENTS, ".drafts__status--draft")).toMatch(
      /background:\s*var\(--surface-elevated\)/,
    );

    const meta = ruleBody(COMPONENTS, ".drafts__meta");
    expect(meta).toMatch(/color:\s*var\(--ink-desk-2\)/);
    expect(meta).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(meta).toMatch(/font-size:\s*var\(--font-size-label-md\)/);
    expect(meta).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(meta).toMatch(/min-width:\s*0/);
    expect(meta).toMatch(/overflow-wrap:\s*anywhere/);

    const preview = ruleBody(COMPONENTS, ".drafts__preview");
    expect(preview).toMatch(/color:\s*var\(--ink-desk-2\)/);
    expect(preview).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(preview).toMatch(/font-size:\s*var\(--font-size-body-md\)/);
    expect(preview).toMatch(/line-height:\s*var\(--line-height-body-md\)/);
    expect(preview).toMatch(/-webkit-line-clamp:\s*2/);
    expect(preview).toMatch(/overflow:\s*hidden/);
    expect(preview).toMatch(/overflow-wrap:\s*anywhere/);

    const actions = ruleBody(COMPONENTS, ".drafts__actions");
    expect(actions).toMatch(/display:\s*flex/);
    expect(actions).toMatch(/flex-wrap:\s*wrap/);
    expect(actions).toMatch(/align-items:\s*center/);
    expect(actions).toMatch(/gap:\s*var\(--space-2\)/);
    expect(actions).toMatch(/min-width:\s*0/);
    expect(
      ruleBody(COMPONENTS, ".drafts__actions > .button--primary"),
    ).toMatch(/flex:\s*1 1 auto/);
    expect(
      ruleBody(COMPONENTS, ".drafts__actions > .button--secondary"),
    ).toMatch(/flex:\s*0 0 auto/);

    const summary = ruleBody(COMPONENTS, ".drafts__summary");
    expect(summary).toMatch(/min-height:\s*var\(--tap-min\)/);
    expect(summary).toMatch(/min-width:\s*var\(--tap-min\)/);
    expect(ruleBody(COMPONENTS, ".drafts__summary:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/,
    );
    const option = ruleBody(COMPONENTS, ".drafts__option");
    expect(option).toMatch(/min-height:\s*var\(--tap-min\)/);
    expect(option).toMatch(/overflow-wrap:\s*anywhere/);
    expect(ruleBody(COMPONENTS, ".drafts__option:focus-within")).toMatch(
      /outline:\s*var\(--focus-ring\)/,
    );
    const checked = ruleBody(COMPONENTS, ".drafts__option:has(input:checked)");
    expect(checked).toMatch(/border-color:\s*var\(--accent\)/);
    expect(checked).toMatch(/background:\s*var\(--accent-soft\)/);
  });

  it("оформляет вкладки, панели и состояние отправки правки", () => {
    const panel = ruleBody(COMPONENTS, ".edit__panel");
    expect(panel).toMatch(/display:\s*flex/);
    expect(panel).toMatch(/flex-direction:\s*column/);
    expect(panel).toMatch(/gap:\s*var\(--space-3\)/);
    expect(panel).toMatch(/min-width:\s*0/);
    expect(panel).toMatch(/overflow-wrap:\s*anywhere/);
    expect(ruleBody(COMPONENTS, ".edit__panel[hidden]")).toMatch(
      /display:\s*none/,
    );
    const desc = ruleBody(COMPONENTS, ".edit__desc");
    expect(desc).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(desc).toMatch(/overflow-wrap:\s*anywhere/);
    expect(ruleBody(COMPONENTS, ".edit__textarea")).toMatch(
      /min-height:\s*calc\(var\(--tap-min\) \* 2\)/,
    );
    expect(ruleBody(COMPONENTS, ".edit__hint")).toMatch(
      /overflow-wrap:\s*anywhere/,
    );

    const timer = ruleBody(COMPONENTS, ".edit__timer");
    expect(timer).toMatch(/background:\s*var\(--surface-muted\)/);
    expect(timer).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(timer).toMatch(/font-weight:\s*var\(--font-weight-bold\)/);

    const sending = ruleBody(COMPONENTS, ".edit__sending");
    expect(sending).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(sending).toMatch(/box-shadow:\s*var\(--shadow-sm\)/);
  });

  it("оформляет блоки «до/после» и сохраняет прокрутку фрагмента", () => {
    const preview = ruleBody(COMPONENTS, ".edit-preview");
    expect(preview).toMatch(/display:\s*flex/);
    expect(preview).toMatch(/min-width:\s*0/);
    expect(preview).toMatch(/overflow-wrap:\s*anywhere/);

    const summary = ruleBody(COMPONENTS, ".edit-preview__summary");
    expect(summary).toMatch(/overflow-wrap:\s*anywhere/);
    expect(summary).toMatch(/font-size:\s*var\(--font-size-label-md\)/);

    const part = ruleBody(COMPONENTS, ".edit-preview__fragment-part");
    expect(part).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(part).toMatch(/padding:\s*var\(--space-3\)/);
    expect(part).toMatch(/border:\s*1px solid transparent/);
    expect(part).toMatch(/min-width:\s*0/);
    expect(ruleBody(COMPONENTS, ".edit-preview__fragment-title")).toMatch(
      /text-transform:\s*uppercase/,
    );

    const text = ruleBody(COMPONENTS, ".edit-preview__fragment-text");
    expect(text).toMatch(/white-space:\s*pre-wrap/);
    expect(text).toMatch(/max-height:[^;]+;/);
    expect(text).toMatch(/overflow-y:\s*auto/);
    expect(text).not.toMatch(/overflow:\s*hidden|text-overflow/);

    const actions = ruleBody(COMPONENTS, ".edit-preview__actions");
    expect(actions).toMatch(/display:\s*grid/);
    expect(actions).toMatch(
      /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/,
    );
    expect(actions).toMatch(/min-width:\s*0/);
    expect(ruleBody(COMPONENTS, ".edit-preview__actions > .button")).toMatch(
      /min-width:\s*0/,
    );
  });

  it("оформляет карточку выбора, пилюли и квитанцию экспорта", () => {
    expect(ruleBody(COMPONENTS, ".export")).toMatch(/min-width:\s*0/);
    expect(ruleBody(COMPONENTS, ".export")).toMatch(
      /font-family:\s*var\(--font-body\)/,
    );
    const title = ruleBody(COMPONENTS, ".export__title");
    expect(title).toMatch(/font-family:\s*var\(--font-display\)/);
    expect(title).toMatch(/font-size:\s*var\(--font-size-headline-lg\)/);
    expect(title).toMatch(/overflow-wrap:\s*anywhere/);
    const card = ruleBody(COMPONENTS, ".export__card");
    expect(card).toMatch(/min-width:\s*0/);
    expect(card).toMatch(/padding:\s*var\(--space-xl\)/);
    expect(card).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(card).toMatch(/overflow-wrap:\s*anywhere/);
    const select = ruleBody(COMPONENTS, ".export__select");
    expect(select).toMatch(/width:\s*100%/);
    expect(select).toMatch(/min-width:\s*0/);
    const chapterSelect = ruleBody(COMPONENTS, ".export__chapter-select");
    expect(chapterSelect).toMatch(/width:\s*100%/);
    expect(chapterSelect).toMatch(/min-width:\s*0/);
    expect(chapterSelect).toMatch(/min-height:\s*var\(--tap-min\)/);
    expect(chapterSelect).toMatch(/border-radius:\s*var\(--radius-pill\)/);
    expect(chapterSelect).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(chapterSelect).toMatch(/overflow-wrap:\s*anywhere/);
    expect(
      ruleBody(COMPONENTS, ".export__chapter-select:focus-visible"),
    ).toMatch(/outline:\s*var\(--focus-ring\)/);
    const group = ruleBody(COMPONENTS, ".export__group");
    expect(group).toMatch(/display:\s*flex/);
    expect(group).toMatch(/flex-direction:\s*column/);
    expect(group).toMatch(/min-width:\s*0/);
    expect(group).toMatch(/overflow-wrap:\s*anywhere/);
    const legend = ruleBody(COMPONENTS, ".export__legend");
    expect(legend).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(legend).toMatch(/font-size:\s*var\(--font-size-label-md\)/);
    expect(legend).toMatch(/overflow-wrap:\s*anywhere/);
    expect(ruleBody(COMPONENTS, ".export__hint")).toMatch(
      /overflow-wrap:\s*anywhere/,
    );

    const options = ruleBody(COMPONENTS, ".export__options");
    expect(options).toMatch(/display:\s*grid/);
    expect(options).toMatch(
      /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/,
    );
    expect(options).toMatch(/min-width:\s*0/);
    const option = ruleBody(COMPONENTS, ".export__pill");
    expect(option).toMatch(/min-height:\s*var\(--tap-min\)/);
    expect(option).toMatch(/min-width:\s*var\(--tap-min\)/);
    expect(option).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(option).toMatch(/overflow-wrap:\s*anywhere/);
    expect(ruleBody(COMPONENTS, ".export__pill:focus-within")).toMatch(
      /outline:\s*var\(--focus-ring\)/,
    );
    expect(ruleBody(COMPONENTS, ".export__pill:has(input:disabled)")).toMatch(
      /cursor:\s*not-allowed/,
    );
    expect(ruleBody(COMPONENTS, ".export__pill-text")).toMatch(
      /overflow-wrap:\s*anywhere/,
    );
    const previewName = ruleBody(COMPONENTS, ".export__preview-name");
    expect(previewName).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(previewName).toMatch(/font-size:\s*var\(--font-size-label-md\)/);
    expect(previewName).toMatch(/text-align:\s*center/);
    expect(previewName).toMatch(/overflow-wrap:\s*anywhere/);

    const result = ruleBody(COMPONENTS, ".export__result");
    expect(result).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(result).toMatch(/box-shadow:\s*var\(--shadow-md\)/);
    expect(result).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(result).toMatch(/overflow-wrap:\s*anywhere/);
    expect(ruleBody(COMPONENTS, ".export__result--sent")).toMatch(
      /border-color:\s*var\(--success\)/,
    );
    expect(ruleBody(COMPONENTS, ".export__result--sent")).toMatch(
      /background:\s*var\(--success-soft\)/,
    );
    expect(ruleBody(COMPONENTS, ".export__result--empty")).toMatch(
      /border-style:\s*dashed/,
    );
    expect(ruleBody(COMPONENTS, ".export__result-title")).toMatch(
      /font-family:\s*var\(--font-display\)/,
    );
    const file = ruleBody(COMPONENTS, ".export__result-file");
    expect(file).toMatch(/border-radius:\s*var\(--radius-sm\)/);
    expect(file).toMatch(/background:\s*var\(--surface-muted\)/);
    expect(file).toMatch(/font-family:\s*var\(--font-body\)/);
    expect(file).toMatch(/overflow-wrap:\s*anywhere/);
    expect(ruleBody(COMPONENTS, ".export__result-text")).toMatch(
      /overflow-wrap:\s*anywhere/,
    );
  });

  it("оформляет стартовый экран в стиле карточек", () => {
    const start = ruleBody(COMPONENTS, ".open-from-bot");
    expect(start).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(start).toMatch(/background:\s*var\(--surface\)/);
    expect(start).toMatch(/box-shadow:\s*var\(--shadow-md\)/);
    expect(start).toMatch(/text-align:\s*center/);
    expect(start).toMatch(/overflow-wrap:\s*anywhere/);
    expect(ruleBody(COMPONENTS, ".open-from-bot__text")).toMatch(
      /line-height:\s*var\(--line-height\)/,
    );
  });

  it("переносит длинные подписи и держит зоны нажатия ≥44 px на всех экранах", () => {
    for (const selector of [
      ".drafts__status",
      ".drafts__stage",
      ".drafts__heading",
      ".drafts__title",
      ".drafts__count",
      ".drafts__card-title",
      ".drafts__meta",
      ".drafts__preview",
      ".drafts__full-text",
      ".drafts__option",
      ".drafts__target-select",
      ".drafts__title-display",
      ".drafts__title-input",
      ".edit__desc",
      ".edit__hint",
      ".edit-preview__summary",
      ".edit-preview__fragment-part",
      ".edit-preview__fragment-title",
      ".edit-preview__fragment-text",
      ".export__title",
      ".export__card",
      ".export__legend",
      ".export__pill",
      ".export__pill-text",
      ".export__chapter-select",
      ".export__hint",
      ".export__preview-name",
      ".export__result",
      ".export__result-file",
      ".export__result-text",
      ".open-from-bot",
    ]) {
      expect(ruleBody(COMPONENTS, selector), selector).toMatch(
        /overflow-wrap:\s*anywhere/,
      );
    }

    for (const selector of [
      ".button",
      ".field__control",
      ".edit__tab",
      ".drafts__summary",
      ".drafts__option",
      ".drafts__target-select",
      ".drafts__title-display",
      ".drafts__title-input",
      ".export__pill",
    ]) {
      expect(ruleBody(COMPONENTS, selector), selector).toMatch(
        /min-height:\s*var\(--tap-min\)/,
      );
    }
  });
});

describe("переходы, микро-анимации и reduced-motion", () => {
  it("плавно показывает экран, карточки и списки за ≤250 ms", () => {
    expect(EVENING_VARS["--motion-enter-y"]).toBeDefined();
    expect(EVENING_VARS["--motion-press-scale"]).toBeDefined();
    const baseDuration = EVENING_VARS["--transition-base"];
    expect(baseDuration).toMatch(/^\d+ms$/u);
    const durationMs = Number.parseInt(baseDuration ?? "", 10);
    expect(durationMs).toBeGreaterThan(0);
    expect(durationMs).toBeLessThanOrEqual(250);

    const css = stripComments(COMPONENTS);
    expect(css).toMatch(
      /@keyframes enter-up\s*\{\s*from\s*\{[^}]*opacity:\s*0;[^}]*transform:\s*translateY\(var\(--motion-enter-y\)\);[^}]*\}\s*to\s*\{[^}]*opacity:\s*1;[^}]*transform:\s*none;[^}]*\}/su,
    );
    expect(css).not.toMatch(/animation-delay\s*:/u);

    const entryRules = cssRules(COMPONENTS).filter((rule) =>
      /animation:\s*enter-up\b/u.test(rule.body),
    );
    const animatedSelectors = entryRules.flatMap(selectorsOf);
    for (const selector of [
      ".screen",
      ".card",
      ".book",
      ".chapter",
      ".drafts__card",
      ".state",
      ".books__list",
      ".chapters__list",
      ".drafts__list",
    ]) {
      expect(animatedSelectors, `нет появления для ${selector}`).toContain(
        selector,
      );
    }
    for (const rule of entryRules) {
      expect(rule.body).toMatch(
        /animation:\s*enter-up var\(--transition-base\) var\(--ease-standard\)/u,
      );
    }
  });

  it("добавляет отклик нажатия, переходы вкладок/полей/тостов и раскрытие details", () => {
    expect(ruleBody(COMPONENTS, ".button:active:not(:disabled)")).toMatch(
      /transform:\s*translateY\([^)]*\)\s*scale\(var\(--motion-press-scale\)\)/u,
    );
    expect(ruleBody(COMPONENTS, ".header__back:active")).toMatch(
      /transform:\s*translateY\([^)]*\)\s*scale\(var\(--motion-press-scale\)\)/u,
    );
    expect(
      ruleBody(COMPONENTS, ".tabs__tab:active:not(:disabled)"),
    ).toMatch(/transform:\s*scale\(var\(--motion-press-scale\)\)/u);
    expect(ruleBody(COMPONENTS, ".edit__tab:active:not(:disabled)")).toMatch(
      /transform:\s*scale\(var\(--motion-press-scale\)\)/u,
    );
    expect(ruleBody(COMPONENTS, ".drafts__summary:active")).toMatch(
      /transform:\s*scale\(var\(--motion-press-scale\)\)/u,
    );

    expect(ruleBody(COMPONENTS, ".field__control")).toMatch(
      /transition:[\s\S]*color/u,
    );
    expect(ruleBody(COMPONENTS, ".toast")).toMatch(/transition:/u);
    expect(ruleBody(COMPONENTS, ".toast")).toMatch(
      /animation:\s*toast-in var\(--transition-base\)/u,
    );

    const css = stripComments(COMPONENTS);
    expect(css).toMatch(/@keyframes details-reveal\s*\{/u);
    const detailsSelectors = cssRules(COMPONENTS)
      .filter((rule) => /animation:\s*details-reveal\b/u.test(rule.body))
      .flatMap(selectorsOf);
    expect(detailsSelectors).toContain(".drafts__details[open] > :not(summary)");
    expect(detailsSelectors).toContain(".drafts__picker[open] > :not(summary)");
  });

  it("в prefers-reduced-motion отключает движение и масштаб, оставляя индикатор загрузки", () => {
    const globalStart = GLOBAL.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(globalStart).toBeGreaterThan(-1);
    const globalReduced = stripComments(GLOBAL.slice(globalStart));
    expect(globalReduced).toMatch(/animation:\s*none\s*!important/u);
    expect(globalReduced).toMatch(/transition:\s*none\s*!important/u);
    expect(globalReduced).toMatch(/transform:\s*none\s*!important/u);

    const componentsStart = COMPONENTS.indexOf(
      "@media (prefers-reduced-motion: reduce)",
    );
    expect(componentsStart).toBeGreaterThan(-1);
    const componentsReduced = stripComments(COMPONENTS.slice(componentsStart));

    for (const selector of [
      ".button:active:not(:disabled)",
      ".header__back:active",
      ".tabs__tab:active:not(:disabled)",
      ".edit__tab:active:not(:disabled)",
      ".search-field__clear:active:not(:disabled)",
      ".drafts__summary:active",
      ".export__pill:active:not(:has(input:disabled))",
      ".sheet__close:active:not(:disabled)",
      ".tma-header__menu:active",
      ".lamp-toggle:active",
      ".binding-drawer__close:active",
    ]) {
      expect(componentsReduced, selector).toContain(selector);
    }
    expect(componentsReduced).toMatch(/transform:\s*none/u);

    for (const selector of [
      ".screen",
      ".app-layout__content > .screen",
      ".app-layout__content > .screen::after",
      ".card",
      ".book",
      ".chapter",
      ".drafts__card",
      ".state",
      ".books__list",
      ".chapters__list",
      ".drafts__list",
      ".toast",
      ".sheet__panel",
      ".sheet__backdrop",
      ".binding-drawer__panel",
      ".binding-drawer__backdrop",
      ".waveform__bar",
      ".loading__skeleton-line",
      ".button__spinner",
      ".lamp-active::before",
      ".record-lit",
      ".book-rising",
      ".page-turning-out",
      ".page-turning-in",
      ".wave-recording .wave-bar",
      ".rec-dot-pulse",
      ".drafts__details[open] > :not(summary)",
      ".drafts__picker[open] > :not(summary)",
    ]) {
      expect(componentsReduced, selector).toContain(selector);
    }
    expect(componentsReduced).toMatch(/animation:\s*none/u);
    expect(componentsReduced).toMatch(
      /\.button__spinner,\s*\.loading__skeleton-line\s*\{[^}]*animation:\s*none/su,
    );
    expect(componentsReduced).toMatch(
      /\.loading__skeleton-line\s*\{[^}]*background:\s*var\(--surface-muted\)/su,
    );

    // Понятный индикатор загрузки остаётся: статичные полосы и подпись.
    expect(COMPONENTS).toMatch(/\.loading__label\s*\{/u);
    expect(componentsReduced).not.toMatch(
      /\.loading__label\s*\{[^}]*display:\s*none/u,
    );
    expect(componentsReduced).not.toMatch(
      /\.loading__label\s*\{[^}]*opacity:\s*0\b/u,
    );
  });
});

describe("движение дизайн-системы", () => {
  it("переводит страницы, поднимает активную карточку и использует --motion-state", () => {
    const css = stripComments(COMPONENTS);
    expect(css).toMatch(
      /@keyframes pageTurnIn\s*\{[^}]*from\s*\{[^}]*opacity:\s*0;[^}]*transform:\s*translateX\(var\(--space-4\)\)[^}]*\}[^}]*to\s*\{[^}]*opacity:\s*1;[^}]*transform:\s*none/su,
    );
    expect(css).toMatch(
      /@keyframes pageTurnOut\s*\{[^}]*from\s*\{[^}]*opacity:\s*1;[^}]*transform:\s*none[^}]*\}[^}]*to\s*\{[^}]*opacity:\s*0;[^}]*transform:\s*translateX\(calc\(var\(--space-4\) \* -1\)\)/su,
    );
    expect(css).toMatch(
      /@keyframes bookRise\s*\{[^}]*from\s*\{[^}]*transform:\s*translateY\(var\(--space-2\)\)\s*scale\(var\(--motion-press-scale\)\)[^}]*\}[^}]*to\s*\{[^}]*transform:\s*none/su,
    );

    // Вход экрана и уход листа — живые правила: у уходящего листа есть
    // подложка `::after` с pageTurnOut, а не мёртвый класс `.screen--leaving`.
    expect(ruleBody(COMPONENTS, ".app-layout__content > .screen")).toMatch(
      /animation:\s*pageTurnIn var\(--motion-page-in\) var\(--ease-surface\)/u,
    );
    const pageTurnOutRule = ruleBody(
      COMPONENTS,
      ".app-layout__content > .screen::after",
    );
    expect(pageTurnOutRule).toMatch(/content:\s*""/u);
    expect(pageTurnOutRule).toMatch(/pointer-events:\s*none/u);
    expect(pageTurnOutRule).toMatch(
      /animation:\s*pageTurnOut var\(--motion-page-out\) var\(--ease-surface\)/u,
    );
    expect(css).not.toMatch(/\.screen--leaving\b/u);

    // Каскад: класс подъёма карточки макета (book-rising, 320 ms) идёт после
    // общей группы enter-up и побеждает её при равной специфичности.
    for (const classes of [
      ["book", "book-rising"],
      ["chapter", "book-rising"],
      ["book-rising"],
    ]) {
      expect(winningAnimation(classes)).toMatch(
        /animation:\s*bookRise var\(--motion-book-rise\)/u,
      );
    }
    expect(winningAnimation(["book"])).toMatch(
      /animation:\s*enter-up var\(--transition-base\)/u,
    );
    expect(winningAnimation(["chapter"])).toMatch(
      /animation:\s*enter-up var\(--transition-base\)/u,
    );

    // Смена состояний и отклик нажатия — 150 ms из --motion-state.
    for (const selector of [
      ".button",
      ".field__control",
      ".header__back",
      ".tabs__tab",
      ".edit__tab",
      ".drafts__summary",
      ".search-field__clear",
      ".chapter-view__paragraph",
    ]) {
      expect(ruleBody(COMPONENTS, selector), `${selector}: transition`).toMatch(
        /transition:[\s\S]*var\(--motion-state\)/u,
      );
    }

    // Появление меню — 220 ms из --motion-surface (шторка проверяется в
    // «оформляет шторку...», меню-переплёт — в BindingDrawer.test.tsx).
    expect(ruleBody(COMPONENTS, ".binding-drawer__backdrop")).toMatch(
      /animation:\s*backdrop-in var\(--motion-surface\) var\(--ease-surface\)/u,
    );

    // Только CSS: без JS-задержек и скрытия контента во время эффектов.
    expect(css).not.toMatch(/animation-delay\s*:/u);
    expect(css).not.toMatch(/visibility:\s*hidden/u);
    expect(css).not.toMatch(/@import|url\(|https?:/iu);
  });

  it("не перекрывает экран подложкой перехода, когда анимация отключена", () => {
    const pageSheet = ".app-layout__content > .screen::after";

    // reduced-motion выключает pageTurnOut: в components.css подложка стоит в
    // группе с `animation: none`, а global.css гасит анимации универсально.
    const componentsReducedStart = COMPONENTS.indexOf(
      "@media (prefers-reduced-motion: reduce)",
    );
    expect(componentsReducedStart).toBeGreaterThan(-1);
    const reducedRules = cssRules(COMPONENTS.slice(componentsReducedStart));
    expect(
      reducedRules.some(
        (rule) =>
          selectorsOf(rule).includes(pageSheet) &&
          /animation:\s*none/u.test(rule.body),
      ),
      "components.css: reduced-motion должен отключать анимацию подложки",
    ).toBe(true);
    const globalReducedStart = GLOBAL.indexOf(
      "@media (prefers-reduced-motion: reduce)",
    );
    expect(globalReducedStart).toBeGreaterThan(-1);
    expect(stripComments(GLOBAL.slice(globalReducedStart))).toMatch(
      /\*\s*,\s*\*\s*::before\s*,\s*\*\s*::after\s*\{[^}]*animation:\s*none\s*!important/su,
    );

    // Без анимации видимость подложки задают только базовые правила: при
    // непрозрачном фоне `--bg` она прозрачна (`opacity: 0`), поэтому содержимое
    // `.screen` не остаётся закрытым пустым фоном.
    const baseRules = cssRules(COMPONENTS_BASE).filter((rule) =>
      selectorsOf(rule).includes(pageSheet),
    );
    expect(baseRules.length).toBeGreaterThan(0);
    expect(ruleBody(COMPONENTS_BASE, pageSheet)).toMatch(
      /background:\s*var\(--bg\)/u,
    );
    const baseOpacities = baseRules.flatMap((rule) =>
      [...rule.body.matchAll(/opacity\s*:\s*([^;]+);/gu)].map((match) =>
        match[1]?.trim(),
      ),
    );
    expect(baseOpacities).toEqual(["0"]);
    // И reduced-motion не поднимает прозрачность подложки обратно.
    expect(
      reducedRules
        .filter((rule) => selectorsOf(rule).includes(pageSheet))
        .map((rule) => rule.body)
        .join("\n"),
    ).not.toMatch(/opacity\s*:/u);
  });
});

describe("доступность и мобильные контракты 320–430 px", () => {
  it("держит фокусное кольцо контрастным на поверхностях обеих мод", () => {
    for (const theme of THEMES) {
      expect(theme.vars["--focus-ring"]).toContain(
        theme.vars["--accent"] ?? "",
      );
      expect(theme.vars["--focus-ring-offset"]).toBeDefined();
      expect(theme.vars["--focus-ring-shadow"]).toBeDefined();
      for (const surface of ["--bg", "--surface", "--surface-elevated"]) {
        const ratio = contrastRatio(
          theme.vars["--accent"] ?? "",
          theme.vars[surface] ?? "",
          theme.vars["--surface"],
        );
        expect(
          ratio,
          `${theme.name}: фокусное кольцо на ${surface} = ${ratio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("даёт видимый фокус всем интерактивным элементам и шторкам в обеих модах", () => {
    for (const selector of [
      ".button:focus-visible",
      ".field__control:focus-visible",
      ".header__back:focus-visible",
      ".sheet__close:focus-visible",
      ".sheet__panel:focus-visible",
      ".tabs__tab:focus-visible",
      ".search-field__input:focus-visible",
      ".search-field__clear:focus-visible",
      ".edit__tab:focus-visible",
      ".drafts__summary:focus-visible",
      ".drafts__option:focus-within",
      ".drafts__title-display:focus-visible",
      ".drafts__title-input:focus-visible",
      ".drafts__target-select:focus-visible",
      ".export__pill:focus-within",
      ".export__chapter-select:focus-visible",
      ".chapter-view__paragraph:focus-visible",
      ".chapter-view__all:focus-visible",
      ".chapter-view__title:focus-visible",
      ".app-layout__spine:focus-visible",
      ".tma-header__menu:focus-visible",
      ".lamp-toggle:focus-visible",
      ".binding-drawer__panel:focus-visible",
      ".binding-drawer__close:focus-visible",
      ".binding-drawer__link:focus-visible",
    ]) {
      expect(ruleBody(COMPONENTS, selector), selector).toMatch(
        /outline:\s*var\(--focus-ring\)/,
      );
    }
    expect(ruleBody(COMPONENTS, ".binding-drawer__link:focus-visible")).toMatch(
      /box-shadow:\s*var\(--focus-ring-shadow\)/,
    );
  });

  it("держит зоны интерактивных элементов и кнопок закрытия ≥44×44 px", () => {
    for (const selector of [
      ".button",
      ".header__back",
      ".toast__close",
      ".sheet__close",
      ".search-field__clear",
      ".drafts__summary",
      ".drafts__option",
      ".export__pill",
      ".binding-drawer__close",
      ".binding-drawer__link",
      ".tma-header__menu",
      ".lamp-toggle",
      ".chapter-view__all",
      ".chapter-view__paragraph",
    ]) {
      const body = ruleBody(COMPONENTS, selector);
      expect(body, `${selector}: min-width`).toMatch(
        /min-width:\s*var\(--tap-min\)/,
      );
      expect(body, `${selector}: min-height`).toMatch(
        /min-height:\s*var\(--tap-min\)/,
      );
    }
    for (const selector of [
      ".field__control",
      ".search-field__input",
      ".tabs__tab",
      ".edit__tab",
      ".export__chapter-select",
    ]) {
      const body = ruleBody(COMPONENTS, selector);
      expect(body, `${selector}: min-height`).toMatch(
        /min-height:\s*var\(--tap-min\)/,
      );
      expect(body, `${selector}: ширина не обнуляется`).toMatch(
        /min-width:\s*(?:var\(--tap-min\)|0)/,
      );
    }
  });

  it("не допускает горизонтального переполнения и обрезанных подписей на 320–430 px", () => {
    const css = stripComments(COMPONENTS);
    // Обрезка с многоточием допустима только у однострочных названий книги в
    // шапке/меню-переплёте и карточки черновика (`truncate` макета);
    // остальные подписи переносятся.
    const truncateSelectors = [
      ".tma-header__book",
      ".binding-drawer__title",
      ".drafts__card-title",
      ".drafts__sheet-title",
    ];
    for (const selector of truncateSelectors) {
      const body = ruleBody(COMPONENTS, selector);
      expect(body, selector).toMatch(/min-width:\s*0/u);
      expect(body, selector).toMatch(/overflow:\s*hidden/u);
      expect(body, selector).toMatch(/text-overflow:\s*ellipsis/u);
      expect(body, selector).toMatch(/white-space:\s*nowrap/u);
    }
    const withoutTruncate = cssRules(COMPONENTS)
      .filter(
        (rule) =>
          !truncateSelectors.some((selector) =>
            selectorsOf(rule).includes(selector),
          ),
      )
      .map((rule) => rule.body)
      .join("\n");
    expect(withoutTruncate).not.toMatch(/text-overflow\s*:/u);
    expect(withoutTruncate).not.toMatch(/white-space:\s*nowrap/u);

    for (const selector of [
      ".screen__body",
      ".screen > *",
      ".header",
      ".header__titles",
      ".header__action",
      ".book",
      ".book__head",
      ".book__title",
      ".chapter",
      ".chapter__button",
      ".chapter__main",
      ".chapter__text",
      ".chapter__title-row",
      ".chapter__title",
      ".chapter-view",
      ".chapter-view__head",
      ".toc",
      ".toc__header",
      ".toc__title",
      ".book__row",
      ".book__head",
      ".book__main",
      ".book__chapters",
      ".book__empty",
      ".toc__form",
      ".dictation__panel",
      ".dictation__recorder",
      ".edit__panel",
      ".edit-preview",
      ".edit-preview__fragment",
      ".export",
      ".export__title",
      ".export__card",
      ".export__group",
      ".export__chapter-select",
      ".export__preview-name",
      ".drafts",
      ".drafts__heading",
      ".drafts__title",
      ".drafts__count",
      ".drafts__card",
      ".drafts__head",
      ".drafts__card-title",
      ".drafts__meta",
      ".drafts__preview",
      ".drafts__title-block",
      ".drafts__title-display",
      ".drafts__title-edit",
      ".drafts__title-input",
      ".drafts__sheet-target-row",
      ".drafts__sheet-footer",
      ".drafts__sheet",
      ".sheet__header",
      ".sheet__title",
      ".sheet__content",
      ".toast__message",
      ".binding-drawer__header",
      ".binding-drawer__title",
      ".binding-drawer__label",
    ]) {
      expect(ruleBody(COMPONENTS, selector), `${selector}: min-width`).toMatch(
        /min-width:\s*0/,
      );
    }

    for (const selector of [
      ".chapter__title-row",
      ".chapter-view__top",
      ".chapter-view__actions",
      ".dictation__actions",
      ".drafts__actions",
      ".drafts__sheet-target-row",
      ".drafts__variants",
      ".drafts__title-edit",
      ".drafts__sheet-actions",
      ".drafts__sheet-footer",
      ".inline-confirm__actions",
      ".toc__form-actions",
    ]) {
      expect(ruleBody(COMPONENTS, selector), `${selector}: flex-wrap`).toMatch(
        /flex-wrap:\s*wrap/,
      );
    }

    for (const selector of [
      ".header__title",
      ".header__subtitle",
      ".header__action > .button",
      ".toc__title",
      ".toc__count",
      ".book__title",
      ".book__meta",
      ".chapter__title",
      ".theme-active-badge",
      ".theme-paper-btn",
      ".chapter__button",
      ".chapter__main",
      ".chapter__text",
      ".chapter__title-row",
      ".chapter__meta",
      ".chapter-view__title",
      ".dictation__progress-label",
      ".dictation__result-meta",
      ".drafts__searching",
      ".drafts__heading",
      ".drafts__title",
      ".drafts__count",
      ".drafts__card-title",
      ".drafts__meta",
      ".drafts__preview",
      ".drafts__sheet-title",
      ".drafts__title-input",
      ".drafts__target-select",
      ".binding-drawer__label",
      ".lamp-toggle__label",
      ".sheet__title",
      ".field__control",
    ]) {
      expect(
        ruleBody(COMPONENTS, selector),
        `${selector}: overflow-wrap`,
      ).toMatch(/overflow-wrap:\s*anywhere/);
    }

    // Safe-area учитывается у экранов, шапок, шторки и меню.
    for (const selector of [
      ".screen",
      ".binding-drawer__panel",
    ]) {
      const body = ruleBody(COMPONENTS, selector);
      for (const edge of ["top", "bottom", "left", "right"]) {
        expect(body, `${selector}: safe-${edge}`).toContain(
          `var(--safe-${edge})`,
        );
      }
    }
    for (const selector of [".tma-header", ".sheet__header"]) {
      const body = ruleBody(COMPONENTS, selector);
      for (const edge of ["top", "left", "right"]) {
        expect(body, `${selector}: safe-${edge}`).toContain(
          `var(--safe-${edge})`,
        );
      }
    }
    const sheetContent = ruleBody(COMPONENTS, ".sheet__content");
    for (const edge of ["bottom", "left", "right"]) {
      expect(sheetContent, `sheet__content: safe-${edge}`).toContain(
        `var(--safe-${edge})`,
      );
    }
  });
});

describe("index.html", () => {
  it("русский язык, viewport-fit=cover и нет Telegram SDK", () => {
    expect(INDEX_HTML).toContain('lang="ru"');
    expect(INDEX_HTML).toContain("viewport-fit=cover");
    expect(INDEX_HTML).not.toContain("telegram.org");
    expect(INDEX_HTML).not.toContain("telegram-web-app");
    expect(INDEX_HTML).toContain('<div id="root"></div>');
  });
});

describe("дизайн-слой макета «Yasnaya Polyana & Lamp»", () => {
  it("определяет классы стола, бумаги, меню, шапки/футера и бейджей", () => {
    const vignette = ruleBody(COMPONENTS, ".desk-vignette");
    expect(vignette).toMatch(/background-color:\s*var\(--bg-desk\)/);
    expect(vignette).toMatch(/color:\s*var\(--ink-desk\)/);
    expect(vignette).toMatch(/background-image:\s*var\(--desk-vignette-image\)/);
    expect(vignette).toMatch(/transition:[\s\S]*var\(--motion-surface\)/);
    expect(
      ruleBody(COMPONENTS, ':root[data-lamp="daylight"] .desk-vignette'),
    ).toMatch(/background-image:\s*none/);

    for (const header of [".theme-header", ".theme-footer"]) {
      const body = ruleBody(COMPONENTS, header);
      expect(body, `${header}: фон`).toMatch(
        /background-color:\s*var\(--bg-header\)/,
      );
      expect(body, `${header}: граница`).toMatch(
        /border-color:\s*var\(--border-header\)/,
      );
      expect(body, `${header}: переход`).toMatch(
        /transition:[\s\S]*var\(--motion-surface\)/,
      );
    }

    expect(ruleBody(COMPONENTS, ".theme-desk-ink")).toMatch(
      /color:\s*var\(--ink-desk\)/,
    );
    expect(ruleBody(COMPONENTS, ".theme-desk-ink-2")).toMatch(
      /color:\s*var\(--ink-desk-2\)/,
    );
    const deskBtn = ruleBody(COMPONENTS, ".theme-desk-btn");
    expect(deskBtn).toMatch(/background-color:\s*var\(--btn-shadow-bg\)/);
    expect(deskBtn).toMatch(/border-color:\s*var\(--btn-shadow-border\)/);
    expect(deskBtn).toMatch(/color:\s*var\(--ink-desk\)/);
    expect(deskBtn).toMatch(/transition:[\s\S]*var\(--motion-state\)/);
    expect(ruleBody(COMPONENTS, ".theme-desk-icon")).toMatch(
      /color:\s*var\(--lamp-accent\)/,
    );

    const success = ruleBody(COMPONENTS, ".theme-status-success");
    expect(success).toMatch(/color:\s*var\(--ink-success\)/);
    expect(success).toMatch(/border-color:\s*var\(--ink-success\)/);
    expect(ruleBody(COMPONENTS, ".theme-status-danger")).toMatch(
      /color:\s*var\(--ink-danger\)/,
    );

    expect(ruleBody(COMPONENTS, ".theme-paper-ink")).toMatch(
      /color:\s*var\(--paper-ink\)/,
    );
    expect(ruleBody(COMPONENTS, ".theme-paper-ink-2")).toMatch(
      /color:\s*var\(--paper-ink-2\)/,
    );
    const paperBtn = ruleBody(COMPONENTS, ".theme-paper-btn");
    expect(paperBtn).toMatch(/background-color:\s*var\(--paper-2-bg\)/);
    expect(paperBtn).toMatch(/border-color:\s*var\(--paper-line\)/);
    expect(paperBtn).toMatch(/color:\s*var\(--paper-ink\)/);
    expect(paperBtn).toMatch(/transition:[\s\S]*var\(--motion-state\)/);
    expect(paperBtn).not.toMatch(/var\(--surface\)/);

    const paperInput = ruleBody(COMPONENTS, ".theme-paper-input");
    expect(paperInput).toMatch(/background-color:\s*var\(--paper-2-bg\)/);
    expect(paperInput).toMatch(/border-color:\s*var\(--paper-line\)/);
    expect(paperInput).toMatch(/color:\s*var\(--paper-ink\)/);
    expect(COMPONENTS).toMatch(
      /\.theme-paper-input::placeholder,[\s\S]*color:\s*var\(--paper-ink-2\)/,
    );
    const radio = ruleBody(
      COMPONENTS,
      'input[type="radio"].theme-paper-radio',
    );
    expect(radio).toMatch(/background-color:\s*var\(--paper-2-bg\)/);
    expect(radio).toMatch(/border-color:\s*var\(--paper-line\)/);
    const radioChecked = ruleBody(
      COMPONENTS,
      'input[type="radio"].theme-paper-radio:checked',
    );
    expect(radioChecked).toMatch(
      /background-color:\s*var\(--paper-radio-checked-bg\)/,
    );
    expect(radioChecked).toMatch(/border-color:\s*var\(--lamp-accent\)/);

    const badge = ruleBody(COMPONENTS, ".theme-active-badge");
    expect(badge).toMatch(/background-color:\s*var\(--badge-bg\)/);
    expect(badge).toMatch(/border-color:\s*var\(--badge-border\)/);
    expect(badge).toMatch(/color:\s*var\(--badge-ink\)/);
    expect(badge).not.toMatch(/text-transform/u);
    expect(badge).not.toMatch(/background-color:\s*var\(--accent\)/u);
    expect(badge.replace(/max-width/gu, "")).not.toMatch(/width:\s*100%/u);

    const diffAfter = ruleBody(COMPONENTS, ".theme-diff-after");
    expect(diffAfter).toMatch(/background-color:\s*var\(--diff-after-bg\)/);
    expect(diffAfter).toMatch(/border-color:\s*var\(--ink-success\)/);
    expect(diffAfter).toMatch(/color:\s*var\(--paper-ink\)/);

    const menu = ruleBody(COMPONENTS, ".theme-menu");
    expect(menu).toMatch(/background-color:\s*var\(--menu-bg\)/);
    expect(menu).toMatch(/border-color:\s*var\(--menu-border\)/);
    expect(menu).toMatch(/color:\s*var\(--paper-ink\)/);

    const navActive = ruleBody(COMPONENTS, ".nav-bookmark-active");
    expect(navActive).toMatch(/background-color:\s*var\(--badge-bg\)/);
    expect(navActive).toMatch(/border-color:\s*var\(--badge-border\)/);
    expect(navActive).toMatch(/color:\s*var\(--badge-ink\)/);
    expect(navActive).toMatch(/box-shadow:\s*var\(--nav-bookmark-shadow\)/);

    const toggleOn = ruleBody(COMPONENTS, ".lamp-toggle-on");
    expect(toggleOn).toMatch(/background-color:\s*var\(--lamp-toggle-on-bg\)/);
    expect(toggleOn).toMatch(/border-color:\s*var\(--lamp-toggle-on-border\)/);
    expect(toggleOn).toMatch(/color:\s*var\(--lamp-toggle-on-ink\)/);
    expect(toggleOn).toMatch(/box-shadow:\s*var\(--lamp-toggle-on-shadow\)/);
    // Старое состояние [aria-pressed="true"] оставлено только для совместимости
    // и не задаёт собственных фона/тени/цвета; новый класс макета перебивает его.
    const legacyPressed = ruleBody(
      COMPONENTS,
      '.lamp-toggle[aria-pressed="true"]',
    );
    expect(legacyPressed).toMatch(/border-color:\s*var\(--lamp-border\)/);
    expect(legacyPressed).not.toMatch(/background|box-shadow/u);
    expect(legacyPressed).not.toMatch(/(?:^|[;\s])color\s*:/u);
    expect(COMPONENTS).toContain(".lamp-toggle.lamp-toggle-on");
  });

  it("оформляет освещённую карточку с ореолом и отключает ореол/тени в Daylight", () => {
    const active = ruleBody(COMPONENTS, ".lamp-active");
    expect(active).toMatch(/position:\s*relative/);
    expect(active).toMatch(/overflow:\s*hidden/);
    expect(active).toMatch(/background-color:\s*var\(--paper-bg\)/);
    expect(active).toMatch(/border-color:\s*var\(--paper-border\)/);
    expect(active).toMatch(/box-shadow:\s*var\(--lamp-active-shadow\)/);

    const activeBefore = ruleBody(COMPONENTS, ".lamp-active::before");
    expect(activeBefore).toMatch(/content:\s*""/);
    expect(activeBefore).toMatch(/position:\s*absolute/);
    expect(activeBefore).toMatch(/inset:\s*0/);
    expect(activeBefore).toMatch(/pointer-events:\s*none/);
    expect(activeBefore).toMatch(/background:\s*var\(--lamp-active-glow\)/);
    expect(activeBefore).toMatch(
      /animation:\s*lamp-breathe var\(--motion-lamp\) var\(--ease-motion\) infinite/,
    );

    expect(
      ruleBody(COMPONENTS, ':root[data-lamp="daylight"] .lamp-active'),
    ).toMatch(/box-shadow:\s*none/);
    const daylightBefore = ruleBody(
      COMPONENTS,
      ':root[data-lamp="daylight"] .lamp-active::before',
    );
    expect(daylightBefore).toMatch(/opacity:\s*0/);
    expect(daylightBefore).toMatch(/animation:\s*none/);

    const shadowCard = ruleBody(COMPONENTS, ".lamp-shadow-card");
    expect(shadowCard).toMatch(/background-color:\s*var\(--card-shadow-bg\)/);
    expect(shadowCard).toMatch(/border-color:\s*var\(--card-shadow-border\)/);
    expect(shadowCard).toMatch(/color:\s*var\(--ink-desk\)/);
    expect(shadowCard).toMatch(/transition:[\s\S]*var\(--motion-surface\)/);

    const searchCard = ruleBody(
      COMPONENTS,
      'input[type="search"].lamp-shadow-card',
    );
    expect(searchCard).toMatch(/background-color:\s*var\(--card-shadow-bg\)/);
    expect(searchCard).toMatch(
      /border-color:\s*var\(--card-shadow-border\)/,
    );
    expect(searchCard).toMatch(/color:\s*var\(--ink-desk\)/);
    expect(COMPONENTS).toMatch(
      /input\[type="search"\]\.lamp-shadow-card::placeholder\s*\{[^}]*color:\s*var\(--ink-desk-2\)/s,
    );
  });

  it("рисует «корешок» тонкой полосой 6×80 px у левого края вместо круглой кнопки 44×44", () => {
    const spine = ruleBody(COMPONENTS, ".app-layout__spine");
    expect(spine).toMatch(/position:\s*fixed/);
    expect(spine).toMatch(/left:\s*0/);
    expect(spine).toMatch(/width:\s*6px/);
    expect(spine).toMatch(/height:\s*80px/);
    expect(spine).toMatch(/border-radius:\s*0 var\(--radius-pill\) var\(--radius-pill\) 0/);
    expect(spine).toMatch(/background-color:\s*var\(--spine-pull-bg\)/);
    expect(spine).not.toMatch(/min-width:\s*var\(--tap-min\)/);
    expect(spine).not.toMatch(/min-height:\s*var\(--tap-min\)/);
    expect(spine).not.toMatch(/width:\s*var\(--tap-min\)/);
    expect(spine).not.toMatch(/transform:/);
    expect(ruleBody(COMPONENTS, ".app-layout__spine:hover")).toMatch(/width:\s*10px/);
    expect(ruleBody(COMPONENTS, ".app-layout__spine:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/,
    );
    /*
     * Полоса и её hover-расширение (10 px) лежат в левом поле экрана
     * (padding-left 16 px) и не перекрывают карточки/текст.
     */
    expect(ruleBody(COMPONENTS, ".screen")).toMatch(
      /padding:[\s\S]*calc\(var\(--space-4\) \+ var\(--safe-left\)\)/,
    );
  });

  it("оформляет меню-переплёт: notebook-spine, ребристая полоса, ширина 288 px и nav-bookmark-active", () => {
    const spine = ruleBody(COMPONENTS, ".notebook-spine");
    expect(spine).toMatch(/background-color:\s*var\(--bg-desk\)/);
    expect(spine).toMatch(/border-right:\s*1px solid var\(--border-header\)/);
    expect(spine).toMatch(/box-shadow:\s*var\(--notebook-spine-shadow\)/);
    const rib = ruleBody(COMPONENTS, ".spine-edge-rib");
    expect(rib).toMatch(/position:\s*absolute/);
    expect(rib).toMatch(/repeating-linear-gradient/);
    expect(rib).toMatch(/var\(--spine-rib-line\)/);
    expect(ruleBody(COMPONENTS, ".binding-drawer__panel")).toMatch(/width:\s*288px/);
    expect(ruleBody(COMPONENTS, ".binding-drawer__eyebrow")).toMatch(
      /font-size:\s*var\(--font-size-label-sm\)/,
    );
    expect(ruleBody(COMPONENTS, ".binding-drawer__title")).toMatch(
      /font-size:\s*var\(--font-size-headline-md\)/,
    );
    expect(ruleBody(COMPONENTS, ".binding-drawer__count")).toMatch(
      /font-variant-numeric:\s*tabular-nums/,
    );
  });

  it("задаёт движение макета: lamp-breathe, record-glow, page-turn, подъём и волну", () => {
    const css = stripComments(COMPONENTS);
    for (const keyframes of [
      "lamp-breathe",
      "record-glow",
      "recDotPulse",
      "pageTurnOut",
      "pageTurnIn",
      "bookRise",
      "wavePulse",
    ]) {
      expect(css, `нет @keyframes ${keyframes}`).toMatch(
        new RegExp(`@keyframes\\s+${keyframes}\\s*\\{`, "u"),
      );
    }
    expect(css).toMatch(
      /@keyframes lamp-breathe\s*\{[^}]*0%,\s*100%\s*\{[^}]*opacity:\s*0\.88;[^}]*transform:\s*scale\(1\);[^}]*\}[^}]*50%\s*\{[^}]*opacity:\s*1;[^}]*transform:\s*scale\(1\.02\);/su,
    );
    expect(css).toMatch(
      /@keyframes record-glow\s*\{\s*0%,\s*100%\s*\{\s*box-shadow:\s*var\(--record-glow-shadow-start\);\s*\}\s*50%\s*\{\s*box-shadow:\s*var\(--record-glow-shadow-mid\);\s*\}\s*\}/su,
    );

    const bookRising = ruleBody(COMPONENTS, ".book-rising");
    expect(bookRising).toMatch(
      /animation:\s*bookRise var\(--motion-book-rise\) var\(--ease-page\) forwards/,
    );
    expect(ruleBody(COMPONENTS, ".page-turning-out")).toMatch(
      /animation:\s*pageTurnOut var\(--motion-page-out\) var\(--ease-page-out\) forwards/,
    );
    expect(ruleBody(COMPONENTS, ".page-turning-in")).toMatch(
      /animation:\s*pageTurnIn var\(--motion-page-in\) var\(--ease-page\) forwards/,
    );
    expect(ruleBody(COMPONENTS, ".record-lit")).toMatch(
      /animation:\s*record-glow var\(--motion-record\) var\(--ease-motion\) infinite/,
    );
    expect(ruleBody(COMPONENTS, '.record-lit')).not.toMatch(/animation-delay/);
    expect(
      ruleBody(COMPONENTS, ':root[data-lamp="daylight"] .record-lit'),
    ).toMatch(/animation:\s*none/);
    expect(ruleBody(COMPONENTS, ".rec-dot-pulse")).toMatch(
      /animation:\s*recDotPulse var\(--motion-rec-dot\) var\(--ease-motion\) infinite/,
    );
    expect(ruleBody(COMPONENTS, ".wave-recording .wave-bar")).toMatch(
      /animation:\s*wavePulse var\(--motion-wave\) var\(--ease-motion\) infinite/,
    );

    // Длительности берутся только из токенов движения (150/220/220/280/320/720 ms
    // и 5.5s/4.5s/1s), без магических значений и animation-delay.
    expect(css).not.toMatch(/\b\d+(?:\.\d+)?m?s\b/u);
    expect(css).not.toMatch(/animation-delay\s*:/u);
    for (const token of [
      "--motion-state",
      "--motion-surface",
      "--motion-page-out",
      "--motion-page-in",
      "--motion-book-rise",
      "--motion-wave",
      "--motion-lamp",
      "--motion-record",
      "--motion-rec-dot",
    ]) {
      expect(EVENING_VARS[token], token).toBeDefined();
      expect(DAYLIGHT_VARS[token], token).toBeDefined();
    }
  });
});
