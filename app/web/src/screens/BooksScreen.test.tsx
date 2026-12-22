import { describe, expect, it } from "vitest";
import { DeskScreen } from "../desk/DeskScreen";
import { BooksScreen } from "./BooksScreen";

/**
 * Совместимость старого имени экрана: после cutover T-033 «Книги» — это
 * «Стол», файл остаётся тонким реэкспортом без отдельной реализации.
 */
describe("BooksScreen: реэкспорт «Стола»", () => {
  it("реэкспортирует DeskScreen без отдельной реализации", () => {
    expect(BooksScreen).toBe(DeskScreen);
  });
});
