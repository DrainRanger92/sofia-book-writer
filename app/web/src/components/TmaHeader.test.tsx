import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LampProvider } from "../theme/context";
import { TmaHeader } from "./TmaHeader";

const COMPONENTS_CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

const rule = (selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(
    COMPONENTS_CSS,
  );
  if (!match?.[1]) {
    throw new Error(`В components.css нет правила ${selector}`);
  }
  return match[1];
};

describe("TmaHeader: шапка TMA", () => {
  it("рендерит theme-header: круглую кнопку меню с иконкой menu, название книги и LampToggle без лишних элементов", () => {
    const onOpenMenu = vi.fn();
    const { rerender, container } = render(
      <LampProvider>
        <TmaHeader
          bookTitle="Роман о Софии"
          menuOpen={false}
          onOpenMenu={onOpenMenu}
        />
      </LampProvider>,
    );

    const header = container.querySelector("header");
    expect(header).not.toBeNull();
    expect(header).toHaveClass("tma-header", "theme-header");
    // В шапке ровно три смысловых элемента: кнопка меню, название, «Лампа».
    expect(within(header as HTMLElement).getAllByRole("button")).toHaveLength(2);
    expect(within(header as HTMLElement).queryByRole("link")).toBeNull();
    expect(header?.textContent).toBe("Роман о СофииЛампа");

    const menu = screen.getByRole("button", {
      name: "Открыть меню блокнота",
    });
    expect(menu).toHaveClass("tma-header__menu", "theme-desk-btn");
    expect(menu).toHaveTextContent("");
    expect(menu.children).toHaveLength(1);
    expect(menu).toHaveAttribute("aria-expanded", "false");
    expect(menu).toHaveAttribute("aria-haspopup", "dialog");
    expect(menu).toHaveAttribute("aria-controls", "binding-drawer");
    const menuIcon = menu.querySelector('[data-icon="menu"]');
    expect(menuIcon).not.toBeNull();
    expect(menuIcon).toHaveAttribute("aria-hidden", "true");
    expect(menuIcon).toHaveAttribute("focusable", "false");

    const title = screen.getByText("Роман о Софии");
    expect(title).toHaveClass("tma-header__book", "theme-desk-ink");
    expect(title).toHaveAttribute("title", "Роман о Софии");
    const lamp = screen.getByRole("button", {
      name: "Переключить свет лампы",
    });
    expect(lamp).toHaveTextContent("Лампа");

    fireEvent.click(menu);
    expect(onOpenMenu).toHaveBeenCalledTimes(1);

    rerender(
      <LampProvider>
        <TmaHeader
          bookTitle="Роман о Софии"
          menuOpen
          onOpenMenu={onOpenMenu}
        />
      </LampProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Открыть меню блокнота" }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("при отсутствии книги показывает фолбэк «София»", () => {
    const { rerender } = render(
      <TmaHeader bookTitle={null} menuOpen={false} onOpenMenu={() => undefined} />,
    );
    expect(screen.getByText("София")).toHaveClass("tma-header__book");

    rerender(
      <TmaHeader bookTitle="   " menuOpen={false} onOpenMenu={() => undefined} />,
    );
    expect(screen.getByText("София")).toBeInTheDocument();

    rerender(
      <TmaHeader bookTitle={undefined} menuOpen={false} onOpenMenu={() => undefined} />,
    );
    expect(screen.getByText("София")).toBeInTheDocument();
  });

  it("держит круглую кнопку меню и кнопку лампы в зонах ≥44×44 px с видимым фокусом", () => {
    const menu = rule(".tma-header__menu");
    expect(menu).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(menu).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(menu).toMatch(/width:\s*var\(--tap-min\)/u);
    expect(menu).toMatch(/height:\s*var\(--tap-min\)/u);
    expect(menu).toMatch(/border-radius:\s*var\(--radius-pill\)/u);
    expect(rule(".tma-header__menu:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(rule(".tma-header")).toMatch(/position:\s*sticky/u);
    expect(rule(".tma-header")).toContain("var(--safe-top)");
    expect(rule(".tma-header")).toContain("var(--safe-left)");
    expect(rule(".tma-header")).toContain("var(--safe-right)");
    expect(rule(".tma-header")).toMatch(
      /background-color:\s*var\(--bg-header\)/u,
    );
    expect(rule(".tma-header")).toMatch(
      /border-bottom:\s*1px solid var\(--border-header\)/u,
    );
    expect(rule(".lamp-toggle")).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(rule(".lamp-toggle")).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(rule(".lamp-toggle:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(rule(".lamp-toggle__label")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
  });

  it("оформляет название книги Lora headline-md и обрезает длинный текст", () => {
    const longTitle =
      "Очень длинное название книги, которое должно обрезаться в шапке без горизонтальной прокрутки";
    render(
      <LampProvider>
        <TmaHeader
          bookTitle={longTitle}
          menuOpen={false}
          onOpenMenu={() => undefined}
        />
      </LampProvider>,
    );
    const title = screen.getByText(longTitle);
    expect(title).toHaveClass("tma-header__book", "theme-desk-ink");
    expect(title).toHaveTextContent(longTitle);
    expect(title).toHaveAttribute("title", longTitle);

    const book = rule(".tma-header__book");
    expect(book).toMatch(/min-width:\s*0/u);
    expect(book).toMatch(/font-family:\s*var\(--font-display\)/u);
    expect(book).toMatch(/font-size:\s*var\(--font-size-headline-md\)/u);
    expect(book).toMatch(/line-height:\s*var\(--line-height-headline-md\)/u);
    expect(book).toMatch(/letter-spacing:\s*var\(--letter-spacing-headline-md\)/u);
    expect(book).toMatch(/overflow:\s*hidden/u);
    expect(book).toMatch(/text-overflow:\s*ellipsis/u);
    expect(book).toMatch(/white-space:\s*nowrap/u);
  });
});
