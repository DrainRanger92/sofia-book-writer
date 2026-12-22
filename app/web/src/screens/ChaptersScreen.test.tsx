import { describe, expect, it } from "vitest";
import { DeskScreen } from "../desk/DeskScreen";
import { ChaptersScreen } from "./ChaptersScreen";

/**
 * Совместимость старого имени экрана: после cutover T-033 «Главы» — это
 * «Стол», файл остаётся тонким реэкспортом без отдельной реализации.
 */
describe("ChaptersScreen: реэкспорт «Стола»", () => {
  it("реэкспортирует DeskScreen без отдельной реализации", () => {
    expect(ChaptersScreen).toBe(DeskScreen);
  });
});
