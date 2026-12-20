import { describe, expect, it } from "vitest";
import { booksLabel, chaptersLabel, wordsLabel } from "./words";

describe("объём в словах", () => {
  it("склоняет «слово» как на сервере: 1 слово, 2 слова, 5 слов", () => {
    expect(wordsLabel(0)).toBe("0 слов");
    expect(wordsLabel(1)).toBe("1 слово");
    expect(wordsLabel(2)).toBe("2 слова");
    expect(wordsLabel(4)).toBe("4 слова");
    expect(wordsLabel(5)).toBe("5 слов");
    expect(wordsLabel(11)).toBe("11 слов");
    expect(wordsLabel(21)).toBe("21 слово");
    expect(wordsLabel(22)).toBe("22 слова");
    expect(wordsLabel(25)).toBe("25 слов");
    expect(wordsLabel(101)).toBe("101 слово");
    expect(wordsLabel(111)).toBe("111 слов");
  });

  it("не показывает отрицательный и дробный объём", () => {
    expect(wordsLabel(-5)).toBe("0 слов");
    expect(wordsLabel(2.9)).toBe("2 слова");
    expect(wordsLabel(Number.NaN)).toBe("0 слов");
  });
});

describe("счётчики «Оглавления»: книги и главы", () => {
  it("склоняет «книга»: 1 книга, 2 книги, 5 книг", () => {
    expect(booksLabel(0)).toBe("0 книг");
    expect(booksLabel(1)).toBe("1 книга");
    expect(booksLabel(2)).toBe("2 книги");
    expect(booksLabel(4)).toBe("4 книги");
    expect(booksLabel(5)).toBe("5 книг");
    expect(booksLabel(11)).toBe("11 книг");
    expect(booksLabel(14)).toBe("14 книг");
    expect(booksLabel(21)).toBe("21 книга");
    expect(booksLabel(22)).toBe("22 книги");
    expect(booksLabel(25)).toBe("25 книг");
    expect(booksLabel(101)).toBe("101 книга");
    expect(booksLabel(111)).toBe("111 книг");
  });

  it("склоняет «глава»: 1 глава, 2 главы, 5 глав", () => {
    expect(chaptersLabel(0)).toBe("0 глав");
    expect(chaptersLabel(1)).toBe("1 глава");
    expect(chaptersLabel(2)).toBe("2 главы");
    expect(chaptersLabel(4)).toBe("4 главы");
    expect(chaptersLabel(5)).toBe("5 глав");
    expect(chaptersLabel(11)).toBe("11 глав");
    expect(chaptersLabel(14)).toBe("14 глав");
    expect(chaptersLabel(21)).toBe("21 глава");
    expect(chaptersLabel(22)).toBe("22 главы");
    expect(chaptersLabel(25)).toBe("25 глав");
    expect(chaptersLabel(101)).toBe("101 глава");
    expect(chaptersLabel(111)).toBe("111 глав");
  });

  it("не показывает отрицательные и дробные значения", () => {
    expect(booksLabel(-2)).toBe("0 книг");
    expect(booksLabel(2.9)).toBe("2 книги");
    expect(booksLabel(Number.NaN)).toBe("0 книг");
    expect(chaptersLabel(-1)).toBe("0 глав");
    expect(chaptersLabel(1.8)).toBe("1 глава");
    expect(chaptersLabel(Number.POSITIVE_INFINITY)).toBe("0 глав");
  });
});
