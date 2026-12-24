import { describe, expect, it } from "vitest";
import {
  clearStartParamUrl,
  parseStartParam,
} from "./startParam";

describe("стартовый параметр TMA", () => {
  it("распознаёт только значения белого списка newbook и mybooks", () => {
    expect(parseStartParam("?startapp=newbook")).toBe("newbook");
    expect(parseStartParam("?startapp=mybooks")).toBe("mybooks");
    expect(parseStartParam("?tgWebAppStartParam=newbook")).toBe("newbook");
    expect(parseStartParam("?tgWebAppStartParam=mybooks")).toBe("mybooks");
    // Приоритет у `startapp`, если заданы оба ключа.
    expect(
      parseStartParam("?tgWebAppStartParam=mybooks&startapp=newbook"),
    ).toBe("newbook");
  });

  it("игнорирует отсутствующий, пустой и неизвестный параметр", () => {
    expect(parseStartParam("")).toBeNull();
    expect(parseStartParam("?q=поезд")).toBeNull();
    expect(parseStartParam("?startapp=")).toBeNull();
    expect(parseStartParam("?tgWebAppStartParam=")).toBeNull();
    expect(parseStartParam("?startapp=other")).toBeNull();
    expect(parseStartParam("?startapp=NEWBOOK")).toBeNull();
    expect(parseStartParam("?startapp=newbook2")).toBeNull();
    expect(parseStartParam("?startapp")).toBeNull();
  });

  it("не путает стартовый параметр с query-параметрами экранов", () => {
    expect(parseStartParam("?paragraph=2&q=поезд")).toBeNull();
    expect(parseStartParam("?startapp=unknown&q=поезд")).toBeNull();
    expect(parseStartParam("?q=поезд&startapp=mybooks")).toBe("mybooks");
  });

  it("очищает стартовый параметр, сохраняя путь, другие query и хеш", () => {
    expect(
      clearStartParamUrl(
        "/search",
        "?startapp=newbook",
        "#result",
      ),
    ).toBe("/search#result");
    expect(
      clearStartParamUrl(
        "/chapters/abc/text",
        "?q=poezd&paragraph=2&startapp=mybooks",
        "#top",
      ),
    ).toBe("/chapters/abc/text?q=poezd&paragraph=2#top");
    expect(
      clearStartParamUrl(
        "/",
        "?tgWebAppStartParam=newbook&paragraph=1",
      ),
    ).toBe("/?paragraph=1");
    // Исходное кодирование остальных query-параметров не меняется.
    expect(
      clearStartParamUrl(
        "/search",
        "?q=%D0%BF%D0%BE%D0%B5%D0%B7%D0%B4&startapp=newbook",
      ),
    ).toBe("/search?q=%D0%BF%D0%BE%D0%B5%D0%B7%D0%B4");
    expect(
      clearStartParamUrl("/toc", "?startapp=mybooks&foo=bar", "#h"),
    ).toBe("/toc?foo=bar#h");
  });

  it("удаляет оба ключа старта и не оставляет пустой query", () => {
    expect(
      clearStartParamUrl(
        "/",
        "?startapp=newbook&tgWebAppStartParam=mybooks",
      ),
    ).toBe("/");
    expect(clearStartParamUrl("/desk", "")).toBe("/desk");
    expect(clearStartParamUrl("/", "?q=1")).toBe("/?q=1");
  });
});
