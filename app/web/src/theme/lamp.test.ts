import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetTestHygiene } from "../test/hygiene";
import {
  applyLampMode,
  DEFAULT_LAMP_MODE,
  LAMP_ATTRIBUTE,
  LAMP_STORAGE_KEY,
  readStoredLampMode,
  resolveLampMode,
  writeStoredLampMode,
  type LampMode,
} from "./lamp";

function setThemeColorMeta(): Element {
  document.head.innerHTML = '<meta name="theme-color" content="#f6f5f2" />';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    throw new Error("Не создан meta[name=theme-color]");
  }
  return meta;
}

describe("lamp.ts: константы и режим по умолчанию", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    document.documentElement.removeAttribute(LAMP_ATTRIBUTE);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("экспортирует константы режима, ключа хранения и атрибута", () => {
    expect(DEFAULT_LAMP_MODE).toBe("daylight");
    expect(LAMP_STORAGE_KEY).toBe("sofia.lamp.mode");
    expect(LAMP_ATTRIBUTE).toBe("data-lamp");
  });

  it("без сохранённого значения возвращает null и дневной режим daylight", () => {
    expect(readStoredLampMode()).toBeNull();
    expect(resolveLampMode()).toBe("daylight");
  });

  it("читает и записывает валидный режим в localStorage", () => {
    expect(writeStoredLampMode("daylight")).toBe(true);
    expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBe("daylight");
    expect(sessionStorage.getItem(LAMP_STORAGE_KEY)).toBeNull();
    expect(readStoredLampMode()).toBe("daylight");
    expect(resolveLampMode()).toBe("daylight");

    expect(writeStoredLampMode("evening")).toBe(true);
    expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBe("evening");
    expect(readStoredLampMode()).toBe("evening");
    expect(resolveLampMode()).toBe("evening");
  });

  it("игнорирует невалидное сохранённое значение и даёт daylight", () => {
    localStorage.setItem(LAMP_STORAGE_KEY, "day");
    expect(readStoredLampMode()).toBeNull();
    expect(resolveLampMode()).toBe("daylight");
  });

  it("при доступном localStorage не читает sessionStorage при отсутствии значения", () => {
    sessionStorage.setItem(LAMP_STORAGE_KEY, "evening");
    const getItem = vi.spyOn(sessionStorage, "getItem");
    try {
      expect(readStoredLampMode()).toBeNull();
      expect(resolveLampMode()).toBe("daylight");
      expect(getItem).not.toHaveBeenCalled();
    } finally {
      getItem.mockRestore();
    }
  });

  it("при доступном localStorage не читает sessionStorage при невалидном значении", () => {
    localStorage.setItem(LAMP_STORAGE_KEY, "day");
    sessionStorage.setItem(LAMP_STORAGE_KEY, "evening");
    const getItem = vi.spyOn(sessionStorage, "getItem");
    try {
      expect(readStoredLampMode()).toBeNull();
      expect(resolveLampMode()).toBe("daylight");
      expect(getItem).not.toHaveBeenCalled();
    } finally {
      getItem.mockRestore();
    }
  });

  it("не записывает невалидный режим", () => {
    expect(writeStoredLampMode("day" as LampMode)).toBe(false);
    expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.getItem(LAMP_STORAGE_KEY)).toBeNull();
  });
});

describe("lamp.ts: безопасная работа с localStorage и fallback", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("перехватывает исключение getItem и возвращает null/daylight", () => {
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage denied");
      });
    try {
      expect(readStoredLampMode()).toBeNull();
      expect(resolveLampMode()).toBe("daylight");
    } finally {
      getItem.mockRestore();
    }
  });

  it("перехватывает исключение setItem и возвращает false", () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage denied");
      });
    try {
      expect(writeStoredLampMode("daylight")).toBe(false);
    } finally {
      setItem.mockRestore();
    }
  });

  it("при ошибке чтения localStorage читает валидный режим из sessionStorage", () => {
    const originalGetItem = Storage.prototype.getItem;
    sessionStorage.setItem(LAMP_STORAGE_KEY, "evening");
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (this: Storage, key: string) {
        if (this === globalThis.localStorage) {
          throw new Error("localStorage denied");
        }
        return originalGetItem.call(this, key);
      });
    try {
      expect(readStoredLampMode()).toBe("evening");
      expect(resolveLampMode()).toBe("evening");
    } finally {
      getItem.mockRestore();
    }
  });

  it("при ошибке записи localStorage пишет режим в sessionStorage, но доступное чтение даёт daylight", () => {
    const originalSetItem = Storage.prototype.setItem;
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (this === globalThis.localStorage) {
          throw new Error("localStorage denied");
        }
        originalSetItem.call(this, key, value);
      });
    try {
      expect(writeStoredLampMode("evening")).toBe(true);
      expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBeNull();
      expect(sessionStorage.getItem(LAMP_STORAGE_KEY)).toBe("evening");
      expect(readStoredLampMode()).toBeNull();
      expect(resolveLampMode()).toBe("daylight");
    } finally {
      setItem.mockRestore();
    }
  });

  it("при недоступном localStorage использует sessionStorage как безопасный fallback", () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage",
    );
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("localStorage blocked");
      },
    });
    try {
      expect(readStoredLampMode()).toBeNull();
      expect(resolveLampMode()).toBe("daylight");
      expect(writeStoredLampMode("evening")).toBe(true);
      expect(sessionStorage.getItem(LAMP_STORAGE_KEY)).toBe("evening");
      expect(readStoredLampMode()).toBe("evening");
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, "localStorage", descriptor);
      } else {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      }
    }
  });

  it("перехватывает исключение при недоступных localStorage и sessionStorage", () => {
    const localDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage",
    );
    const sessionDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "sessionStorage",
    );
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("localStorage blocked");
      },
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      get() {
        throw new Error("sessionStorage blocked");
      },
    });
    try {
      expect(readStoredLampMode()).toBeNull();
      expect(writeStoredLampMode("daylight")).toBe(false);
      expect(resolveLampMode()).toBe("daylight");
    } finally {
      if (localDescriptor) {
        Object.defineProperty(globalThis, "localStorage", localDescriptor);
      } else {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      }
      if (sessionDescriptor) {
        Object.defineProperty(globalThis, "sessionStorage", sessionDescriptor);
      } else {
        delete (globalThis as { sessionStorage?: Storage }).sessionStorage;
      }
    }
  });
});

describe("lamp.ts: применение режима", () => {
  beforeEach(() => {
    document.documentElement.removeAttribute(LAMP_ATTRIBUTE);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("выставляет data-lamp и theme-color «Свечи» и «Бумаги»", () => {
    const meta = setThemeColorMeta();

    applyLampMode("evening");
    expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("evening");
    expect(meta).toHaveAttribute("content", "#18130E");

    applyLampMode("daylight");
    expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("daylight");
    expect(meta).toHaveAttribute("content", "#EBE3D2");
  });

  it("работает с переданным документом и создаёт theme-color при отсутствии", () => {
    const doc = document.implementation.createHTMLDocument("lamp");
    applyLampMode("daylight", doc);

    expect(doc.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBe("daylight");
    const meta = doc.querySelector('meta[name="theme-color"]');
    expect(meta?.getAttribute("content")).toBe("#EBE3D2");
  });

  it("не делает сетевых запросов при чтении, записи и применении режима", () => {
    const fetchSpy = vi.fn();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const xhrOpen = vi.spyOn(XMLHttpRequest.prototype, "open");
    try {
      localStorage.clear();
      sessionStorage.clear();
      readStoredLampMode();
      writeStoredLampMode("daylight");
      resolveLampMode();
      applyLampMode("daylight");
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(xhrOpen).not.toHaveBeenCalled();
    } finally {
      xhrOpen.mockRestore();
      globalThis.fetch = originalFetch;
    }
  });

  it("hygiene очищает data-lamp, theme-color, localStorage и sessionStorage", async () => {
    const meta = setThemeColorMeta();
    applyLampMode("daylight");
    localStorage.setItem(LAMP_STORAGE_KEY, "daylight");
    sessionStorage.setItem(LAMP_STORAGE_KEY, "evening");

    await resetTestHygiene();

    expect(document.documentElement.getAttribute(LAMP_ATTRIBUTE)).toBeNull();
    expect(document.documentElement.dataset["lamp"]).toBeUndefined();
    expect(meta).toHaveAttribute("content", "#EBE3D2");
    expect(localStorage.getItem(LAMP_STORAGE_KEY)).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.getItem(LAMP_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });
});
