/**
 * Единственный адаптер Telegram WebApp (specs/003-tma/plan.md §3, §5.4).
 *
 * Это единственный файл UI, который читает `window.Telegram.WebApp`; экраны,
 * компоненты и API-клиент получают `initData`, тему, safe-area и back-кнопку
 * только через `TelegramContext`. Официальный скрипт SDK подключён тегом в
 * `web/index.html` и заполняет `window.Telegram.WebApp`; npm-пакет SDK в
 * исходники не импортируется.
 *
 * Порядок источников:
 * 1. мост `window.__SOFIA_NATIVE__` (тонкая оболочка WebView на Android/iOS);
 * 2. `window.Telegram.WebApp`;
 * 3. браузерная заглушка с пустым `initData` — UI работает без Telegram,
 *    а сервер отвечает 401, и приложение показывает «Откройте из бота».
 *
 * Адаптер не ходит в сеть и не хранит `initData`: строка живёт только в
 * памяти вкладки и уходит в заголовке `X-Telegram-Init-Data`.
 */

export type TelegramColorScheme = "light" | "dark";

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** События Telegram WebApp, на которые подписывается UI. */
export type TelegramEventName =
  | "fullscreenChanged"
  | "safeAreaChanged"
  | "contentSafeAreaChanged"
  | "viewportChanged";

export const TELEGRAM_EVENTS: readonly TelegramEventName[] = [
  "fullscreenChanged",
  "safeAreaChanged",
  "contentSafeAreaChanged",
  "viewportChanged",
] as const;

/** Минимальная версия Bot API для полноэкранного режима TMA. */
export const FULLSCREEN_MIN_VERSION = "8.0";

/** Контракт адаптера: всё, что UI знает о Telegram. */
export interface TelegramContext {
  readonly initData: string;
  /**
   * Непрозрачный отпечаток владельца для локальной офлайн-очереди: хэш от
   * идентификатора пользователя Telegram и бота (specs/011-sofia-desk, T-014).
   * `null` — идентификатор недоступен, очередь живёт только в памяти.
   */
  readonly ownerScope?: string | null;
  readonly colorScheme: TelegramColorScheme;
  readonly themeParams: Readonly<Record<string, string>>;
  /**
   * Отступы WebView: `top`/`right`/`left` — сумма `safeAreaInset` и
   * `contentSafeAreaInset` (шапка Telegram), `bottom` — только
   * `safeAreaInset.bottom` (без лишней полосы снизу).
   */
  readonly safeArea: SafeAreaInsets;
  /**
   * Стабильная высота видимой области WebView в px из `viewportStableHeight`;
   * `0` — значение отсутствует или невалидно, UI берёт fallback `100dvh`.
   */
  readonly viewportStableHeight: number;
  ready(): void;
  expand(): void;
  /**
   * Просит полноэкранный режим на поддерживаемом клиенте (версия ≥ 8.0 по
   * `isVersionAtLeast` при его наличии и метод `requestFullscreen`). При
   * неподдерживаемом клиенте, отсутствии метода или исключении вызывает
   * `expand()` как fallback и возвращает `false`.
   */
  requestFullscreen(): boolean;
  /** Проверка версии WebApp; без метода или при исключении — `false`. */
  isVersionAtLeast(version: string): boolean;
  /**
   * Подписка на событие WebApp. Один слушатель Telegram на событие
   * регистрируется на всех подписчиков; возвращённая функция отписывает
   * только этого подписчика и снимает слушатель Telegram, когда он последний.
   */
  onEvent(event: TelegramEventName, handler: () => void): () => void;
  disableVerticalSwipes(): void;
  enableVerticalSwipes(): void;
  showBackButton(visible: boolean): void;
  onBackButton(handler: () => void): () => void;
  openBot(username: string): void;
  close(): void;
}

interface TelegramBackButtonLike {
  show?(): void;
  hide?(): void;
  onClick?(handler: () => void): void;
  offClick?(handler: () => void): void;
}

interface TelegramWebAppLike {
  initData?: string;
  /** Нестандартные поля оболочки/тестовых хостов для отпечатка владельца. */
  botId?: string | number;
  botUsername?: string;
  colorScheme?: string;
  themeParams?: Record<string, string | undefined>;
  safeAreaInset?: Partial<SafeAreaInsets>;
  contentSafeAreaInset?: Partial<SafeAreaInsets>;
  viewportHeight?: number;
  viewportStableHeight?: number;
  BackButton?: TelegramBackButtonLike;
  ready?(): void;
  expand?(): void;
  requestFullscreen?(): void;
  isVersionAtLeast?(version: string): boolean;
  onEvent?(event: string, handler: () => void): void;
  offEvent?(event: string, handler: () => void): void;
  disableVerticalSwipes?(): void;
  enableVerticalSwipes?(): void;
  openTelegramLink?(url: string): void;
  close?(): void;
}

/**
 * Мост нативной оболочки. Оболочка отдаёт те же данные, что и Telegram, и
 * может не реализовывать часть методов — тогда используются заглушки.
 */
export interface SofiaNativeBridge {
  initData?: string;
  botId?: string | number;
  botUsername?: string;
  colorScheme?: string;
  themeParams?: Record<string, string | undefined>;
  safeArea?: Partial<SafeAreaInsets>;
  contentSafeAreaInset?: Partial<SafeAreaInsets>;
  viewportHeight?: number;
  viewportStableHeight?: number;
  ready?(): void;
  expand?(): void;
  requestFullscreen?(): void;
  isVersionAtLeast?(version: string): boolean;
  onEvent?(event: string, handler: () => void): void;
  offEvent?(event: string, handler: () => void): void;
  disableVerticalSwipes?(): void;
  enableVerticalSwipes?(): void;
  showBackButton?(visible: boolean): void;
  onBackButton?(handler: () => void): () => void;
  openBot?(username: string): void;
  close?(): void;
}

/** Хост, у которого читаются Telegram-данные; в браузере это `window`. */
export interface TelegramHost {
  Telegram?: { WebApp?: TelegramWebAppLike };
  __SOFIA_NATIVE__?: SofiaNativeBridge;
  matchMedia?(query: string): { matches: boolean };
  open?(url: string): unknown;
}

const noop = (): void => undefined;
const noopUnsubscribe = (): void => undefined;
const TELEGRAM_BOT_URL_PREFIX = "https://t.me/";
const BOT_USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{2,63}$/;

/** Имя бота по умолчанию для отпечатка владельца, если хост его не передал. */
const DEFAULT_OWNER_BOT = "sofia-book-writer";
const OWNER_SCOPE_PREFIX = "v1-";
const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const UINT64_MASK = 0xffffffffffffffffn;

function parseInitDataFields(initData: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const pair of initData.split("&")) {
    const separator = pair.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = pair.slice(0, separator);
    const raw = pair.slice(separator + 1);
    let value = raw;
    try {
      value = decodeURIComponent(raw);
    } catch {
      value = raw;
    }
    fields.set(key, value);
  }
  return fields;
}

function telegramUserId(fields: ReadonlyMap<string, string>): string | null {
  const rawUser = fields.get("user");
  if (!rawUser) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(rawUser);
    if (typeof parsed !== "object" || parsed === null || !("id" in parsed)) {
      return null;
    }
    const id = (parsed as { id?: unknown }).id;
    if (typeof id === "number" && Number.isFinite(id)) {
      return String(id);
    }
    if (typeof id === "string" && id.trim() !== "") {
      return id.trim();
    }
    return null;
  } catch {
    return null;
  }
}

function asBotIdentity(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return `id:${value}`;
  }
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  return null;
}

function ownerFingerprint(bot: string, userId: string): string {
  const source = `${OWNER_SCOPE_PREFIX}\u0000${bot}\u0000${userId}`;
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= BigInt(source.charCodeAt(index));
    hash = (hash * FNV_PRIME) & UINT64_MASK;
  }
  return `${OWNER_SCOPE_PREFIX}${hash.toString(16).padStart(16, "0")}`;
}

/**
 * Стабильный непрозрачный отпечаток владельца из `initData` и бота.
 *
 * Сырые идентификаторы пользователя и бота не выходят за пределы функции и не
 * попадают в локальное хранилище. Без `user.id` возвращается `null`: очередь
 * тогда работает только в памяти.
 */
export function computeOwnerScope(
  initData: string,
  botId?: string | number | null,
): string | null {
  const fields = parseInitDataFields(initData);
  const userId = telegramUserId(fields);
  if (userId === null) {
    return null;
  }
  const bot =
    asBotIdentity(botId) ??
    asBotIdentity(fields.get("bot_id")) ??
    asBotIdentity(fields.get("bot_username")) ??
    DEFAULT_OWNER_BOT;
  return ownerFingerprint(bot, userId);
}

function detectHost(): TelegramHost | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  // Единственное чтение window.Telegram.WebApp во всём UI: доступ идёт через
  // приведение хоста, прямых обращений в экранах и компонентах нет.
  return window as unknown as TelegramHost;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asInset(value: unknown): number {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(numeric) && numeric > 0 ? Math.min(Math.round(numeric), 400) : 0;
}

/** Сумма отступов `safeAreaInset` и `contentSafeAreaInset`, не больше 400 px. */
function sumInset(primary: unknown, content: unknown): number {
  return Math.min(asInset(primary) + asInset(content), 400);
}

/** Стабильная высота WebView: положительное конечное число px, иначе 0. */
function asViewportHeight(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.min(Math.round(value), 10000)
    : 0;
}

function asColorScheme(value: unknown): TelegramColorScheme | undefined {
  return value === "dark" || value === "light" ? value : undefined;
}

/**
 * Тема из `themeParams.bg_color`, когда Telegram не прислал `colorScheme`
 * (нативная оболочка и старые WebView). Яркость считается по sRGB-каналам:
 * тёмный фон — тёмная палитра, светлый — светлая.
 */
function inferColorScheme(
  themeParams: Readonly<Record<string, string>>,
): TelegramColorScheme | undefined {
  const background = themeParams["bg_color"];
  const match = background
    ? /^#?([0-9a-f]{6}|[0-9a-f]{3})$/iu.exec(background.trim())
    : null;
  if (!match?.[1]) {
    return undefined;
  }
  const hex =
    match[1].length === 3
      ? [...match[1]].map((char) => `${char}${char}`).join("")
      : match[1];
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);
  if (![red, green, blue].every((channel) => Number.isFinite(channel))) {
    return undefined;
  }
  const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
  return luminance < 0.5 ? "dark" : "light";
}

/** Палитра: `colorScheme` Telegram, затем яркость `themeParams`, затем light. */
function resolveColorScheme(
  colorScheme: unknown,
  themeParams: Readonly<Record<string, string>>,
): TelegramColorScheme {
  return asColorScheme(colorScheme) ?? inferColorScheme(themeParams) ?? "light";
}

function asThemeParams(
  value: Record<string, string | undefined> | undefined,
): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  if (!value || typeof value !== "object") {
    return result;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string" || entry === "" || key.length > 64) {
      continue;
    }
    result[key] = entry;
  }
  return result;
}

function asSafeArea(
  safeArea: Partial<SafeAreaInsets> | undefined,
  contentSafeArea?: Partial<SafeAreaInsets> | undefined,
): SafeAreaInsets {
  const primary = safeArea ?? {};
  const content = contentSafeArea ?? {};
  return {
    top: sumInset(primary.top, content.top),
    right: sumInset(primary.right, content.right),
    bottom: asInset(primary.bottom),
    left: sumInset(primary.left, content.left),
  };
}

function detectPreferredColorScheme(host: TelegramHost | undefined): TelegramColorScheme {
  try {
    const matches = host?.matchMedia?.("(prefers-color-scheme: dark)")?.matches === true;
    return matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

interface CssStyleLike {
  setProperty(name: string, value: string): void;
  removeProperty?(name: string): void;
}

interface CssRootLike {
  style?: CssStyleLike;
}

function resolveCssRoot(root?: CssRootLike | null): CssRootLike | null {
  if (root === undefined) {
    return typeof document !== "undefined" ? document.documentElement : null;
  }
  return root;
}

/**
 * Выставляет CSS-переменные safe-area на корне документа. Значения уже
 * санитизированы и ограничены `asInset`; при недоступном DOM вызов безопасен.
 */
export function applySafeAreaCssVariables(
  safeArea: SafeAreaInsets,
  root?: CssRootLike | null,
): void {
  const style = resolveCssRoot(root)?.style;
  if (!style) {
    return;
  }
  try {
    style.setProperty("--safe-top", `${safeArea.top}px`);
    style.setProperty("--safe-right", `${safeArea.right}px`);
    style.setProperty("--safe-bottom", `${safeArea.bottom}px`);
    style.setProperty("--safe-left", `${safeArea.left}px`);
  } catch {
    // Недоступный style (например, тестовый хост) не должен ронять UI.
  }
}

/** CSS-переменная высоты корневого контейнера; в CSS fallback `100dvh`. */
export const VIEWPORT_STABLE_HEIGHT_VARIABLE = "--viewport-stable-height";

/**
 * Применяет высоту WebView из `viewportStableHeight` к корню документа.
 * Отсутствующее/невалидное значение (≤ 0, NaN, Infinity) снимает переменную,
 * чтобы CSS использовал fallback `100dvh`; вызов безопасен без DOM.
 */
export function applyViewportHeightCssVariable(
  height: number | null | undefined,
  root?: CssRootLike | null,
): void {
  const style = resolveCssRoot(root)?.style;
  if (!style) {
    return;
  }
  try {
    if (typeof height === "number" && Number.isFinite(height) && height > 0) {
      style.setProperty(VIEWPORT_STABLE_HEIGHT_VARIABLE, `${Math.round(height)}px`);
      return;
    }
    if (typeof style.removeProperty === "function") {
      style.removeProperty(VIEWPORT_STABLE_HEIGHT_VARIABLE);
    } else {
      style.setProperty(VIEWPORT_STABLE_HEIGHT_VARIABLE, "");
    }
  } catch {
    // Недоступный style не должен ронять UI.
  }
}

interface VersionedTarget {
  isVersionAtLeast?(version: string): boolean;
}

function readVersionAtLeast(
  target: VersionedTarget,
  version: string,
): boolean {
  const check = target.isVersionAtLeast;
  if (typeof check !== "function") {
    return false;
  }
  try {
    return check.call(target, version) === true;
  } catch {
    return false;
  }
}

function expandSafely(target: { expand?(): void }): void {
  try {
    target.expand?.();
  } catch {
    // Fallback expand не должен бросать наружу.
  }
}

interface FullscreenTarget extends VersionedTarget {
  requestFullscreen?(): void;
  expand?(): void;
}

/**
 * Полноэкранный режим по Bot API ≥ 8.0: нужен метод `requestFullscreen` и
 * (если клиент умеет проверять версию) `isVersionAtLeast("8.0")`. Любая
 * недоступность или исключение — безопасный fallback `expand()`.
 */
function requestFullscreenWithFallback(target: FullscreenTarget): boolean {
  const request = target.requestFullscreen;
  if (typeof request !== "function") {
    expandSafely(target);
    return false;
  }
  if (
    typeof target.isVersionAtLeast === "function" &&
    !readVersionAtLeast(target, FULLSCREEN_MIN_VERSION)
  ) {
    expandSafely(target);
    return false;
  }
  try {
    request.call(target);
    return true;
  } catch {
    expandSafely(target);
    return false;
  }
}

function callMethodSafely(
  target: unknown,
  method: (() => void) | undefined,
): void {
  if (typeof method !== "function") {
    return;
  }
  try {
    method.call(target);
  } catch {
    // Отсутствующий/сломанный метод WebApp или моста — no-op.
  }
}

interface TelegramEventTargetLike {
  onEvent?(event: string, handler: () => void): void;
  offEvent?(event: string, handler: () => void): void;
}

/**
 * Общий шлюз событий: один слушатель Telegram на событие, сколько бы
 * подписчиков ни было; обработчик события обновляет safe-area/CSS-переменные
 * до вызова подписчиков. Последняя отписка снимает слушатель Telegram.
 */
function createEventSource(
  source: TelegramEventTargetLike,
  onSafeAreaEvent: () => void,
): (event: TelegramEventName, handler: () => void) => () => void {
  const handlers = new Map<TelegramEventName, Map<() => void, number>>();
  const wrappers = new Map<TelegramEventName, () => void>();

  return (event, handler) => {
    if (!TELEGRAM_EVENTS.includes(event)) {
      return noopUnsubscribe;
    }
    const subscribe = source.onEvent;
    if (typeof subscribe !== "function") {
      return noopUnsubscribe;
    }
    let eventHandlers = handlers.get(event);
    if (!eventHandlers) {
      eventHandlers = new Map();
      handlers.set(event, eventHandlers);
    }
    eventHandlers.set(handler, (eventHandlers.get(handler) ?? 0) + 1);

    if (!wrappers.has(event)) {
      const wrapper = (): void => {
        onSafeAreaEvent();
        const current = handlers.get(event);
        if (!current) {
          return;
        }
        for (const listener of [...current.keys()]) {
          try {
            listener();
          } catch {
            // Один сбойный подписчик не должен ломать остальных.
          }
        }
      };
      try {
        subscribe.call(source, event, wrapper);
        wrappers.set(event, wrapper);
      } catch {
        const current = handlers.get(event);
        if (current) {
          const count = current.get(handler) ?? 0;
          if (count > 1) {
            current.set(handler, count - 1);
          } else {
            current.delete(handler);
          }
          if (current.size === 0) {
            handlers.delete(event);
          }
        }
        return noopUnsubscribe;
      }
    }

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      const current = handlers.get(event);
      if (!current) {
        return;
      }
      const count = current.get(handler);
      if (count === undefined) {
        return;
      }
      if (count > 1) {
        current.set(handler, count - 1);
        return;
      }
      current.delete(handler);
      if (current.size > 0) {
        return;
      }
      handlers.delete(event);
      const wrapper = wrappers.get(event);
      if (wrapper) {
        wrappers.delete(event);
        try {
          source.offEvent?.call(source, event, wrapper);
        } catch {
          // Отписка не должна бросать наружу.
        }
      }
    };
  };
}

/** Ссылка на бота; невалидный username не превращается в URL. */
function botUrl(username: string): string | null {
  return BOT_USERNAME_PATTERN.test(username) ? `${TELEGRAM_BOT_URL_PREFIX}${username}` : null;
}

function fromWebApp(webApp: TelegramWebAppLike, host: TelegramHost): TelegramContext {
  const backButton = webApp.BackButton;
  const themeParams = asThemeParams(webApp.themeParams);
  const initData = asString(webApp.initData);
  const readSafeArea = (): SafeAreaInsets =>
    asSafeArea(webApp.safeAreaInset, webApp.contentSafeAreaInset);
  const readViewportStableHeight = (): number =>
    asViewportHeight(webApp.viewportStableHeight);
  const onEvent = createEventSource(webApp, () => {
    applySafeAreaCssVariables(readSafeArea());
  });
  return {
    initData,
    ownerScope: computeOwnerScope(
      initData,
      webApp.botId ?? webApp.botUsername ?? null,
    ),
    colorScheme: resolveColorScheme(webApp.colorScheme, themeParams),
    themeParams,
    get safeArea(): SafeAreaInsets {
      return readSafeArea();
    },
    get viewportStableHeight(): number {
      return readViewportStableHeight();
    },
    ready: () => {
      webApp.ready?.();
    },
    expand: () => {
      webApp.expand?.();
    },
    requestFullscreen: () => requestFullscreenWithFallback(webApp),
    isVersionAtLeast: (version) => readVersionAtLeast(webApp, version),
    onEvent,
    disableVerticalSwipes: () => {
      callMethodSafely(webApp, webApp.disableVerticalSwipes);
    },
    enableVerticalSwipes: () => {
      callMethodSafely(webApp, webApp.enableVerticalSwipes);
    },
    showBackButton: (visible) => {
      if (visible) {
        backButton?.show?.();
      } else {
        backButton?.hide?.();
      }
    },
    onBackButton: (handler) => {
      if (!backButton?.onClick) {
        return noopUnsubscribe;
      }
      backButton.onClick(handler);
      return () => {
        backButton.offClick?.(handler);
      };
    },
    openBot: (username) => {
      const url = botUrl(username);
      if (!url) {
        return;
      }
      if (webApp.openTelegramLink) {
        webApp.openTelegramLink(url);
        return;
      }
      host.open?.(url);
    },
    close: () => {
      webApp.close?.();
    },
  };
}

function fromBridge(bridge: SofiaNativeBridge): TelegramContext {
  const themeParams = asThemeParams(bridge.themeParams);
  const initData = asString(bridge.initData);
  const readSafeArea = (): SafeAreaInsets =>
    asSafeArea(bridge.safeArea, bridge.contentSafeAreaInset);
  const readViewportStableHeight = (): number =>
    asViewportHeight(bridge.viewportStableHeight);
  const onEvent = createEventSource(bridge, () => {
    applySafeAreaCssVariables(readSafeArea());
  });
  return {
    initData,
    ownerScope: computeOwnerScope(
      initData,
      bridge.botId ?? bridge.botUsername ?? null,
    ),
    colorScheme: resolveColorScheme(bridge.colorScheme, themeParams),
    themeParams,
    get safeArea(): SafeAreaInsets {
      return readSafeArea();
    },
    get viewportStableHeight(): number {
      return readViewportStableHeight();
    },
    ready: () => {
      bridge.ready?.();
    },
    expand: () => {
      bridge.expand?.();
    },
    requestFullscreen: () => requestFullscreenWithFallback(bridge),
    isVersionAtLeast: (version) => readVersionAtLeast(bridge, version),
    onEvent,
    disableVerticalSwipes: () => {
      callMethodSafely(bridge, bridge.disableVerticalSwipes);
    },
    enableVerticalSwipes: () => {
      callMethodSafely(bridge, bridge.enableVerticalSwipes);
    },
    showBackButton: (visible) => {
      bridge.showBackButton?.(visible);
    },
    onBackButton: (handler) => {
      const unsubscribe = bridge.onBackButton?.(handler);
      return typeof unsubscribe === "function" ? unsubscribe : noopUnsubscribe;
    },
    openBot: (username) => {
      if (!botUrl(username)) {
        return;
      }
      bridge.openBot?.(username);
    },
    close: () => {
      bridge.close?.();
    },
  };
}

function browserStub(host: TelegramHost | undefined): TelegramContext {
  return {
    initData: "",
    ownerScope: null,
    colorScheme: detectPreferredColorScheme(host),
    themeParams: {},
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    viewportStableHeight: 0,
    ready: noop,
    expand: noop,
    requestFullscreen: () => false,
    isVersionAtLeast: () => false,
    onEvent: () => noopUnsubscribe,
    disableVerticalSwipes: noop,
    enableVerticalSwipes: noop,
    showBackButton: noop,
    onBackButton: () => noopUnsubscribe,
    openBot: noop,
    close: noop,
  };
}

/**
 * Создаёт контекст из переданного хоста (для тестов) или из `window`.
 * Браузер без Telegram получает заглушку с пустым `initData`.
 */
export function createTelegramContext(
  host: TelegramHost | undefined = detectHost(),
): TelegramContext {
  if (host?.__SOFIA_NATIVE__) {
    return fromBridge(host.__SOFIA_NATIVE__);
  }
  const webApp = host?.Telegram?.WebApp;
  if (webApp) {
    return fromWebApp(webApp, host ?? {});
  }
  return browserStub(host);
}

let cachedContext: TelegramContext | undefined;

/** Один адаптер на вкладку: `initData` читается один раз при первом обращении. */
export function getTelegramContext(): TelegramContext {
  cachedContext ??= createTelegramContext();
  return cachedContext;
}
