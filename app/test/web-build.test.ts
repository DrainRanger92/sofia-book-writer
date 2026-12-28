/**
 * Гейт клиентского бандла (T-006/T-018): сборка `web/dist` не содержит
 * секретов, Telegram SDK и живого `initData`, а единственный файл, читающий
 * `window.Telegram.WebApp`, — адаптер.
 *
 * Исходники сканируются всегда. Настоящий `vite build` во временный каталог
 * включается `SOFIA_TEST_BUILD=1` — его выставляет `npm test`, поэтому сборка
 * сканируется в штатном прогоне гейтов (критерий T-018), а `npm run test:build`
 * запускает только этот файл. Сеть не нужна: `vite` и плагины стоят локально.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SECRET_ENV_NAMES, SECRET_VALUE_PATTERNS } from "./helpers/secrets.js";

const APP_ROOT = fileURLToPath(new URL("..", import.meta.url));
const WEB_ROOT = join(APP_ROOT, "web");
const VITE_BIN = join(APP_ROOT, "node_modules", "vite", "bin", "vite.js");

/** Локальные шрифты «Рукописи» (specs/011-sofia-desk/plan.md §2.2): стабильные имена. */
const LOCAL_FONT_FILES = [
  "old-standard-tt-400.woff2",
  "old-standard-tt-700.woff2",
  "old-standard-tt-400-italic.woff2",
  "pt-serif-400.woff2",
  "pt-serif-700.woff2",
  "pt-serif-400-italic.woff2",
  "pt-serif-700-italic.woff2",
  "manrope-400.woff2",
  "manrope-500.woff2",
  "manrope-600.woff2",
  "manrope-700.woff2",
  "manrope-800.woff2",
] as const;

const LOCAL_OFL_FILES = [
  "OFL-Old-Standard-TT.txt",
  "OFL-PT-Serif.txt",
  "OFL-Manrope.txt",
] as const;

/** Официальный скрипт Telegram Mini Apps — единственная внешняя ссылка в index.html. */
const TELEGRAM_SDK_TAG =
  '<script src="https://telegram.org/js/telegram-web-app.js"></script>';

/** Внешние источники шрифтов и CDN запрещены в UI, CSS и сборке. */
const EXTERNAL_FONT_PATTERN =
  /fonts\.googleapis\.com|fonts\.gstatic\.com|googleapis|gstatic|\bcdn\b|cdnjs|unpkg|jsdelivr|cloudflare/iu;

/**
 * Значения секретов, если они заданы в окружении разработчика/CI. Гейт должен
 * проходить без `.env` и токенов, но не пропускать их в бандл, когда они есть.
 * Читается в момент проверки, чтобы не зависеть от порядка импорта.
 */
function secretValues(): string[] {
  return SECRET_ENV_NAMES.map((name) => process.env[name]).filter(
    (value): value is string => typeof value === "string" && value.trim().length >= 8,
  );
}

/** Имена, шаблоны и фактические значения секретов в тексте. */
function expectNoSecrets(text: string, label: string): void {
  for (const secret of SECRET_ENV_NAMES) {
    expect(text, `${label}: ${secret}`).not.toContain(secret);
  }
  for (const name of SECRET_ENV_NAMES) {
    expect(text, `${label}: значение ${name}`).not.toMatch(SECRET_VALUE_PATTERNS[name]);
  }
  for (const value of secretValues()) {
    expect(text, label).not.toContain(value);
  }
}

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".css", ".html"] as const;

function readText(path: string): string {
  return readFileSync(path, "utf8");
}

function listFiles(root: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") {
      continue;
    }
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      result.push(...listFiles(path));
    } else if (SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
      result.push(path);
    }
  }
  return result;
}

const sourceFiles = listFiles(join(WEB_ROOT, "src"));
const sourceEntries = sourceFiles.map((path) => ({
  path,
  text: readText(path),
}));
const productionSources = sourceEntries.filter(
  (entry) => !entry.path.endsWith(".test.ts") && !entry.path.endsWith(".test.tsx"),
);

const readScripts = (): Record<string, string> => {
  const packageJson = JSON.parse(readText(join(APP_ROOT, "package.json"))) as {
    scripts?: Record<string, string>;
  };
  return packageJson.scripts ?? {};
};

describe("npm-скрипты сборки и проверки типов", () => {
  const scripts = readScripts();

  it("build собирает backend и web/dist через vite build", () => {
    expect(scripts["build"]).toBeDefined();
    expect(scripts["build"]).toContain("build:backend");
    expect(scripts["build"]).toContain("build:web");
    expect(scripts["build:backend"]).toContain("tsc -p tsconfig.build.json");
    expect(scripts["build:web"]).toContain("vite build");
  });

  it("dev раздаёт собранный UI тем же сервером, dev:web поднимает Vite", () => {
    expect(scripts["dev"]).toContain("tsx src/index.ts");
    expect(scripts["dev:web"]).toContain("vite");
    const viteConfig = readText(join(WEB_ROOT, "vite.config.ts"));
    expect(viteConfig).toMatch(/proxy:\s*\{/);
    expect(viteConfig).toContain('"/api"');
    expect(viteConfig).toContain("outDir: \"dist\"");

    // `npm run dev` раздаёт web/dist тем же сервером: конфиг по умолчанию
    // указывает на него, а HTTP-слой передаёт каталог в serveStatic.
    const configSource = readText(join(APP_ROOT, "src", "config.ts"));
    expect(configSource).toContain('default("./web/dist")');
    const serverSource = readText(join(APP_ROOT, "src", "http", "server.ts"));
    expect(serverSource).toContain("deps.config.tmaStaticDir");
  });

  it("lint проверяет web/tsconfig.json", () => {
    expect(scripts["lint"]).toContain("web/tsconfig.json");
    expect(existsSync(join(WEB_ROOT, "tsconfig.json"))).toBe(true);
  });

  it("npm test запускает оба проекта Vitest: node и web (jsdom + Testing Library)", () => {
    expect(scripts["test"]).toContain("vitest");

    // Критерий «сборка сканируется» не должен быть opt-in: гейты оркестратора
    // вызывают только `npm test`, поэтому он же включает скан бандла.
    expect(scripts["test"]).toContain("SOFIA_TEST_BUILD=1");
    expect(scripts["test:build"]).toContain("SOFIA_TEST_BUILD=1");
    expect(scripts["test:build"]).toContain("test/web-build.test.ts");

    const vitestConfig = readText(join(APP_ROOT, "vitest.config.ts"));
    expect(vitestConfig).toContain('name: "node"');
    expect(vitestConfig).toContain('name: "web"');
    expect(vitestConfig).toContain('environment: "jsdom"');
    expect(vitestConfig).toContain("test/**/*.test.ts");
    expect(vitestConfig).toContain("web/src/**/*.test.{ts,tsx}");
    expect(vitestConfig).toContain("web/src/test/setup.ts");
  });
});

describe("web/dist в .gitignore", () => {
  it("собранный UI не коммитится", () => {
    const gitignore = readText(join(APP_ROOT, ".gitignore"));
    expect(gitignore).toMatch(/^web\/dist\/$/m);
  });
});

describe("исходники UI: границы адаптера и безопасность", () => {
  it("только telegram/adapter.ts читает window.Telegram.WebApp", () => {
    const readers = productionSources
      .filter((entry) => /window\.Telegram|Telegram\.WebApp|__SOFIA_NATIVE__/.test(entry.text))
      .map((entry) => entry.path);
    expect(readers).toHaveLength(1);
    expect(readers[0]?.endsWith(join("telegram", "adapter.ts"))).toBe(true);
  });

  it("экраны и компоненты не подключают Telegram SDK, а index.html — ровно один тег SDK", () => {
    for (const entry of productionSources) {
      expect(entry.text, entry.path).not.toMatch(
        /@telegram-apps|telegram-web-app\.js|telegram\.org/,
      );
    }
    const indexHtml = readText(join(WEB_ROOT, "index.html"));
    // Клиенты Telegram (например, Desktop) не инжектируют window.Telegram.WebApp
    // сами: без тега официального скрипта адаптер получает заглушку и UI
    // показывает «Откройте из бота». Кроме этого тега внешних ссылок нет.
    expect(indexHtml.split(TELEGRAM_SDK_TAG)).toHaveLength(2);
    expect(indexHtml.replace(TELEGRAM_SDK_TAG, "")).not.toMatch(
      /telegram\.org|telegram-web-app/,
    );
  });

  it("index.html, CSS и исходники не подключают внешние URL, @import и Google Fonts", () => {
    const indexHtml = readText(join(WEB_ROOT, "index.html"));
    expect(indexHtml.replace(TELEGRAM_SDK_TAG, "")).not.toMatch(/https?:\/\//);
    expect(indexHtml).not.toMatch(/@import/iu);
    expect(indexHtml).not.toMatch(EXTERNAL_FONT_PATTERN);

    for (const entry of productionSources) {
      if (entry.path.endsWith(".css")) {
        // Комментарии не являются объявлениями: проверяем сами правила.
        const css = entry.text.replace(/\/\*[\s\S]*?\*\//gu, "");
        expect(css, `${entry.path}: @import`).not.toMatch(/@import/iu);
        expect(css, `${entry.path}: внешний URL`).not.toMatch(
          /https?:\/\//iu,
        );
        expect(css, `${entry.path}: CDN`).not.toMatch(
          EXTERNAL_FONT_PATTERN,
        );
        for (const match of css.matchAll(/url\(\s*([^)]*?)\s*\)/giu)) {
          expect(match[1], `${entry.path}: url() только локальный`).toMatch(
            /^["']?\/fonts\/[\w.-]+\.woff2["']?$/u,
          );
        }
      }
      if (entry.path.endsWith(".html")) {
        expect(entry.text, `${entry.path}: внешний URL`).not.toMatch(
          /https?:\/\//iu,
        );
        expect(entry.text, `${entry.path}: @import`).not.toMatch(/@import/iu);
        expect(entry.text, `${entry.path}: CDN`).not.toMatch(
          EXTERNAL_FONT_PATTERN,
        );
      }
    }
  });

  it("хранит локальные woff2 и лицензии OFL в web/public/fonts", () => {
    const fontDir = join(WEB_ROOT, "public", "fonts");
    const entries = readdirSync(fontDir, { withFileTypes: true });
    expect(entries.every((entry) => entry.isFile())).toBe(true);
    const woff2 = entries
      .map((entry) => entry.name)
      .filter((name) => name.endsWith(".woff2"))
      .sort();
    expect(woff2).toEqual([...LOCAL_FONT_FILES].sort());

    for (const name of LOCAL_FONT_FILES) {
      const bytes = readFileSync(join(fontDir, name));
      expect(bytes.byteLength, `${name}: размер`).toBeGreaterThan(1024);
      expect(bytes.subarray(0, 4).toString("ascii"), `${name}: woff2`).toBe(
        "wOF2",
      );
    }
    for (const name of LOCAL_OFL_FILES) {
      const text = readText(join(fontDir, name));
      expect(text, `${name}: OFL`).toMatch(
        /SIL OPEN FONT LICENSE\s+Version 1\.1/iu,
      );
    }

    const tokensCss = readText(join(WEB_ROOT, "src", "styles", "tokens.css"));
    const faces = [...tokensCss.matchAll(/@font-face\s*\{([^{}]*)\}/gu)];
    expect(faces.length).toBeGreaterThanOrEqual(LOCAL_FONT_FILES.length);
    for (const name of LOCAL_FONT_FILES) {
      expect(tokensCss, `${name}: указан в @font-face`).toContain(
        `/fonts/${name}`,
      );
    }
  });

  it("не использует innerHTML, outerHTML и dangerouslySetInnerHTML", () => {
    for (const entry of productionSources) {
      expect(entry.text, entry.path).not.toMatch(/dangerouslySetInnerHTML/);
      // Ловит и `el.innerHTML = …`, и `el.innerHTML += …`.
      expect(entry.text, entry.path).not.toMatch(/\.(?:inner|outer)HTML\s*\+?=/);
      expect(entry.text, entry.path).not.toMatch(/insertAdjacentHTML|document\.write\s*\(/);
    }
  });

  it("не содержит имён OPENCODE_GO_* и их значений", () => {
    for (const entry of sourceEntries) {
      expect(entry.text, entry.path).not.toMatch(/OPENCODE_GO_[A-Z_]+/);
    }
  });

  it("не содержит имён и характерных значений секретных переменных", () => {
    for (const entry of productionSources) {
      expectNoSecrets(entry.text, entry.path);
      // Значение initData приходит из адаптера в рантайме: в коде и фикстурах
      // не должно быть ни готовой строки, ни её характерных полей.
      expect(entry.text, entry.path).not.toMatch(/query_id=|auth_date=|hash=/);
      expect(entry.text, entry.path).not.toMatch(
        /initData\s*[:=]\s*["'`][^"'`]+["'`]/,
      );
    }
  });

  it("сканер значений не вакуумный: шаблоны ловят характерные формы", () => {
    const samples: Record<(typeof SECRET_ENV_NAMES)[number], string> = {
      TELEGRAM_BOT_TOKEN: `${"1".repeat(10)}:${"A".repeat(35)}`,
      GEMINI_API_KEY: `AIza${"A".repeat(35)}`,
      GROQ_API_KEY: `gsk_${"A".repeat(24)}`,
      OPENCODE_GO_API_KEY: `oc_sk_${"A".repeat(24)}`,
      EMBEDDINGS_API_KEY: `sk-${"A".repeat(32)}`,
      DATABASE_URL: `postgres://user:${"A".repeat(12)}@db.example.test/app`,
    };
    for (const name of SECRET_ENV_NAMES) {
      expect(SECRET_VALUE_PATTERNS[name].test(samples[name]), name).toBe(true);
    }
  });

  it("все маршруты «Стола» объявлены в routes.tsx, а URL-пути — в paths.ts", () => {
    const routes = readText(join(WEB_ROOT, "src", "routes.tsx"));
    const paths = readText(join(WEB_ROOT, "src", "paths.ts"));

    // Канонические маршруты «Стола», оверлеи и совместимые редиректы
    // остаются в таблице маршрутов.
    for (const path of [
      "/chapters/:chapterId",
      "/chapters/:chapterId/text",
      "/chapters/:chapterId/edit",
      "/edits/:editId",
      "/sheets/:textId",
      "/sheets/:textId/edit",
      "/chapters/:chapterId/dictate",
      "/books/:bookId/chapters",
      "/books/:bookId",
      "/chapters",
      "/desk",
    ]) {
      expect(routes, path).toContain(`"${path}"`);
    }
    expect(routes).toContain('path: "*"');
    expect(routes).toContain("PATHS.home");
    expect(routes).toContain("PATHS.toc");
    expect(routes).toContain("PATHS.drafts");
    expect(routes).toContain("PATHS.dictation");
    expect(routes).toContain("PATHS.search");
    expect(routes).toContain("PATHS.books");
    expect(routes).toContain("PATHS.export");
    expect(routes).toContain("LEGACY_PATHS.books");
    // Единственный экран — «Стол»; старые экраны/оболочка не импортируются.
    expect(routes).toContain("DeskScreen");
    expect(routes).not.toMatch(
      /ChapterScreen|TocScreen|DictationScreen|DraftsScreen|ExportScreen|DraftSheet|EditSheet|AppLayout|TmaHeader|BindingDrawer/u,
    );

    // Ссылки экранов строятся из PATHS, а не из строк по месту.
    for (const path of [
      '"/"',
      '"/toc"',
      '"/drafts"',
      '"/dictation"',
      '"/export"',
      '"/search"',
      '"/books"',
      "`/chapters/${chapterId}`",
      "`/chapters/${chapterId}/text`",
      "`/sheets/${textId}`",
      "`/edits/${editId}`",
      "`/books/${bookId}/chapters`",
    ]) {
      expect(paths, path).toContain(path);
    }
  });
});

/**
 * Настоящий `vite build` включается `SOFIA_TEST_BUILD=1`; его выставляет
 * `npm test`, поэтому штатный прогон гейтов сканирует и сборку, а
 * `npm run test:build` делает то же только для этого файла.
 */
const RUN_BUNDLE_GATE = process.env["SOFIA_TEST_BUILD"] === "1";

describe.skipIf(!RUN_BUNDLE_GATE)("собранный клиентский бандл", () => {
  let outDir = "";

  beforeAll(() => {
    outDir = mkdtempSync(join(tmpdir(), "sofia-web-dist-"));
    execFileSync(
      process.execPath,
      [VITE_BIN, "build", WEB_ROOT, "--outDir", outDir, "--emptyOutDir", "--logLevel", "warn"],
      {
        cwd: APP_ROOT,
        stdio: "pipe",
        env: { ...process.env, NODE_ENV: "production" },
        timeout: 120_000,
      },
    );
  }, 180_000);

  afterAll(() => {
    if (outDir) {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  const bundleFiles = (): string[] => {
    const assets = join(outDir, "assets");
    const names = existsSync(assets)
      ? readdirSync(assets).map((name) => join(assets, name))
      : [];
    return [...names, join(outDir, "index.html")];
  };

  it("собирает index.html и JS-ассеты без внешних скриптов, кроме тега Telegram SDK", () => {
    const indexHtml = readText(join(outDir, "index.html"));
    expect(indexHtml).toContain('<div id="root"></div>');
    expect(indexHtml).toContain('lang="ru"');
    expect(indexHtml).toContain(TELEGRAM_SDK_TAG);
    expect(indexHtml.replace(TELEGRAM_SDK_TAG, "")).not.toMatch(/src="https?:/);

    const assets = readdirSync(join(outDir, "assets"));
    expect(assets.some((name) => name.endsWith(".js"))).toBe(true);
    expect(assets.some((name) => name.endsWith(".css"))).toBe(true);
  });

  it("копирует локальные шрифты и не содержит внешних URL, Google Fonts и @import", () => {
    const indexHtml = readText(join(outDir, "index.html"));
    expect(indexHtml.replace(TELEGRAM_SDK_TAG, "")).not.toMatch(/https?:\/\//);
    expect(indexHtml).not.toMatch(/@import/iu);
    expect(indexHtml).not.toMatch(EXTERNAL_FONT_PATTERN);

    const assets = readdirSync(join(outDir, "assets"));
    const cssNames = assets.filter((name) => name.endsWith(".css"));
    expect(cssNames.length).toBeGreaterThan(0);
    const builtCss = cssNames
      .map((name) => readText(join(outDir, "assets", name)))
      .join("\n");
    expect(builtCss).not.toMatch(/@import/iu);
    expect(builtCss).not.toMatch(/https?:\/\//iu);
    expect(builtCss).not.toMatch(EXTERNAL_FONT_PATTERN);
    for (const match of builtCss.matchAll(/url\(\s*([^)]*?)\s*\)/giu)) {
      expect(match[1], "собранный CSS: url() только локальный /fonts/...").toMatch(
        /^["']?\/fonts\/[\w.-]+\.woff2["']?$/u,
      );
    }
    for (const name of LOCAL_FONT_FILES) {
      expect(builtCss, `CSS: @font-face ${name}`).toContain(`/fonts/${name}`);
    }
    expect((builtCss.match(/@font-face/gu) ?? []).length).toBeGreaterThanOrEqual(
      LOCAL_FONT_FILES.length,
    );
    expect((builtCss.match(/font-display:\s*swap/gu) ?? []).length).toBeGreaterThanOrEqual(
      LOCAL_FONT_FILES.length,
    );
    for (const family of ["Old Standard TT", "PT Serif", "Manrope"]) {
      expect(builtCss, `CSS: локальное семейство ${family}`).toContain(family);
    }
    for (const fallback of [
      "Iowan Old Style",
      "Palatino Linotype",
      "Times New Roman",
      "system-ui",
      "-apple-system",
      "Helvetica Neue",
    ]) {
      expect(builtCss, `CSS: fallback ${fallback}`).toContain(fallback);
    }

    const builtJs = assets
      .filter((name) => name.endsWith(".js"))
      .map((name) => readText(join(outDir, "assets", name)))
      .join("\n");
    expect(builtJs).not.toMatch(EXTERNAL_FONT_PATTERN);
    expect(builtJs).not.toMatch(/@import/iu);

    const fontsDir = join(outDir, "fonts");
    const copied = readdirSync(fontsDir).sort();
    for (const name of [...LOCAL_FONT_FILES, ...LOCAL_OFL_FILES]) {
      expect(copied, `сборка: ${name}`).toContain(name);
    }
  });

  it("собирается без файлов шрифтов: @font-face и fallback-стеки остаются рабочими", async () => {
    const noFontsOut = mkdtempSync(join(tmpdir(), "sofia-web-nofonts-"));
    try {
      const { build } = await import("vite");
      await build({
        root: WEB_ROOT,
        configFile: join(WEB_ROOT, "vite.config.ts"),
        publicDir: false,
        logLevel: "silent",
        build: {
          outDir: noFontsOut,
          emptyOutDir: true,
          sourcemap: false,
          target: "es2022",
        },
      });
      expect(existsSync(join(noFontsOut, "fonts"))).toBe(false);
      const cssName = readdirSync(join(noFontsOut, "assets")).find((name) =>
        name.endsWith(".css"),
      );
      expect(cssName).toBeDefined();
      const css = readText(join(noFontsOut, "assets", cssName ?? ""));
      expect(css).toContain("@font-face");
      expect(css).toContain("/fonts/old-standard-tt-400.woff2");
      expect(css).toContain("Iowan Old Style");
      expect(css).toContain("Palatino Linotype");
      expect(css).toContain("Times New Roman");
      expect(css).toContain("system-ui");
      expect(css).toContain("-apple-system");
      expect(css).not.toMatch(/https?:\/\//iu);
      expect(css).not.toMatch(/@import/iu);
      expect(readText(join(noFontsOut, "index.html"))).toContain(
        '<div id="root"></div>',
      );
    } finally {
      rmSync(noFontsOut, { recursive: true, force: true });
    }
  }, 120_000);

  it("не содержит секретных переменных, SDK и живого initData", () => {
    const bundle = bundleFiles()
      .filter((path) => existsSync(path))
      .map((path) => ({ path, text: readText(path) }));

    for (const { path, text } of bundle) {
      expectNoSecrets(text, path);
      expect(text, path).not.toMatch(/OPENCODE_GO_[A-Z_]+/);
      if (path.endsWith("index.html")) {
        // В собранной разметке остаётся ровно один тег официального SDK.
        expect(text, path).toContain(TELEGRAM_SDK_TAG);
        const withoutSdk = text.replace(TELEGRAM_SDK_TAG, "");
        expect(withoutSdk, path).not.toMatch(/telegram-web-app|telegram\.org|@telegram-apps/);
        expect(withoutSdk, path).not.toMatch(/query_id=|auth_date=/);
        expect(withoutSdk, path).not.toMatch(
          /initData["']?\s*[:=]\s*["'][^"']+["']/,
        );
        continue;
      }
      expect(text, path).not.toMatch(/telegram-web-app|telegram\.org|@telegram-apps/);
      // Живое значение initData приходит из WebApp в рантайме: в бандле нет
      // ни характерных полей строки, ни непустой константы initData.
      expect(text, path).not.toMatch(/query_id=|auth_date=/);
      expect(text, path).not.toMatch(/initData["']?\s*[:=]\s*["'][^"']+["']/);
    }
  });

  it("отправляет initData заголовком и читает WebApp только из адаптера", () => {
    const js = bundleFiles()
      .filter((path) => path.endsWith(".js"))
      .map((path) => readText(path))
      .join("\n");

    expect(js).toContain("X-Telegram-Init-Data");
    expect(js).toContain("initData");
    const telegramReads = js.match(/Telegram\s*\??\.\s*WebApp/g) ?? [];
    // После минификации единственное чтение window.Telegram.WebApp остаётся
    // внутри адаптера; SDK-пакета и второго чтения в экранах нет.
    expect(telegramReads).toHaveLength(1);
    expect(js).toContain("__SOFIA_NATIVE__");
  });
});
