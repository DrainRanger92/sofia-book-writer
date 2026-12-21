import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useRef, useState, type ReactNode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { BindingDrawer } from "./BindingDrawer";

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

const CHAPTER_ID = "22222222-2222-4222-8222-222222222222";

interface DrawerHarnessProps {
  initialOpen?: boolean;
  initialPath?: string;
  bookTitle?: string | null;
  activeChapterId?: string | null;
  activeChapterTitle?: string | null;
  draftsCount?: number | null;
  withReturnFocus?: boolean;
}

function DrawerHarness({
  initialOpen = false,
  initialPath = "/books",
  bookTitle = "Роман о Софии",
  activeChapterId = CHAPTER_ID,
  activeChapterTitle,
  draftsCount = 2,
  withReturnFocus = true,
}: DrawerHarnessProps): ReactNode {
  const [open, setOpen] = useState(initialOpen);
  const menuRef = useRef<HTMLButtonElement | null>(null);
  return (
    <MemoryRouter initialEntries={[initialPath]}>
      <button
        ref={menuRef}
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        Меню
      </button>
      <span data-testid="path-probe" />
      <BindingDrawer
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        bookTitle={bookTitle}
        activeChapterId={activeChapterId}
        activeChapterTitle={activeChapterTitle}
        draftsCount={draftsCount}
        returnFocusRef={withReturnFocus ? menuRef : undefined}
      />
    </MemoryRouter>
  );
}

const drawer = (): HTMLElement =>
  screen.getByRole("dialog", { name: "Навигация по блокноту" });

describe("BindingDrawer: меню-переплёт", () => {
  it("в закрытом состоянии не выводится в дерево доступности", () => {
    render(<DrawerHarness />);
    expect(
      screen.queryByRole("dialog", { name: "Навигация по блокноту" }),
    ).toBeNull();
    expect(screen.queryByRole("link", { name: "Глава" })).toBeNull();
    expect(document.querySelector(".binding-drawer")).toBeNull();
  });

  it("открывается диалогом-переплётом: шапка «Блокнот · Sofia», книга, пункты с иконками, подсказками и счётчиком", async () => {
    const user = userEvent.setup();
    render(<DrawerHarness initialPath="/drafts" draftsCount={3} />);

    await user.click(screen.getByRole("button", { name: "Меню" }));
    const dialog = drawer();
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-label", "Навигация по блокноту");
    expect(dialog).toHaveClass(
      "binding-drawer__panel",
      "notebook-spine",
      "theme-menu",
    );
    const rib = dialog.querySelector(".spine-edge-rib");
    expect(rib).not.toBeNull();
    expect(rib).toHaveAttribute("aria-hidden", "true");

    expect(within(dialog).getByText("Блокнот · Sofia")).toHaveClass(
      "binding-drawer__eyebrow",
    );
    const bookTitle = within(dialog).getByText("Роман о Софии");
    expect(bookTitle).toHaveClass("binding-drawer__title", "theme-desk-ink");

    const chapter = within(dialog).getByRole("link", { name: "Глава" });
    expect(chapter).toHaveAttribute("href", `/chapters/${CHAPTER_ID}`);
    expect(chapter).not.toHaveAttribute("aria-current");
    expect(chapter).not.toHaveClass("nav-bookmark-active");
    expect(chapter.querySelector('[data-icon="article"]')).not.toBeNull();
    expect(within(chapter).getByText("Лист")).toBeInTheDocument();

    const drafts = within(dialog).getByRole("link", { name: "Черновики" });
    expect(drafts).toHaveAttribute("href", "/drafts");
    expect(drafts).toHaveAttribute("aria-current", "page");
    expect(drafts).toHaveClass("nav-bookmark-active");
    expect(drafts.querySelector('[data-icon="edit_note"]')).not.toBeNull();
    const count = within(drafts).getByText("3");
    expect(count).toHaveClass("binding-drawer__count", "theme-active-badge");
    expect(count).toHaveAttribute("data-count", "3");

    const toc = within(dialog).getByRole("link", { name: "Оглавление" });
    expect(toc).toHaveAttribute("href", "/toc");
    expect(toc).not.toHaveAttribute("aria-current");
    expect(toc).not.toHaveClass("nav-bookmark-active");
    expect(toc.querySelector('[data-icon="library_books"]')).not.toBeNull();
    expect(within(toc).getByText("Книги и главы")).toBeInTheDocument();

    const exportLink = within(dialog).getByRole("link", { name: "Экспорт" });
    expect(exportLink).toHaveAttribute("href", "/export");
    expect(exportLink).not.toHaveAttribute("aria-current");
    expect(exportLink.querySelector('[data-icon="ios_share"]')).not.toBeNull();

    expect(
      within(dialog).getByText(
        "Переключайтесь между листами — активный всегда подсвечен лампой.",
      ),
    ).toHaveClass("binding-drawer__note");
    expect(within(dialog).getByRole("button", { name: "Закрыть меню" }))
      .toBeInTheDocument();
  });

  it("показывает название активной главы и длинного названия книги", async () => {
    render(
      <DrawerHarness
        initialOpen
        activeChapterTitle="Глава один"
        bookTitle="Очень длинное название активной книги, которое обрезается в шапке"
        draftsCount={0}
      />,
    );
    const dialog = drawer();
    expect(
      within(dialog).getByRole("link", { name: "Глава один" }),
    ).toHaveAttribute("href", `/chapters/${CHAPTER_ID}`);
    expect(within(dialog).getByText("Лист")).toBeInTheDocument();
    const title = dialog.querySelector(".binding-drawer__title");
    expect(title?.textContent).toBe(
      "Очень длинное название активной книги, которое обрезается в шапке",
    );
    expect(within(dialog).getByText("0")).toHaveClass(
      "binding-drawer__count",
      "theme-active-badge",
    );
  });

  it("на экране «Диктовка» подсвечивает раздел «Глава», а не «Оглавление»", () => {
    render(
      <DrawerHarness
        initialOpen
        initialPath="/dictation"
        activeChapterTitle="Глава один"
      />,
    );

    const chapter = within(drawer()).getByRole("link", {
      name: "Глава один",
    });
    expect(chapter).toHaveAttribute("aria-current", "page");
    expect(chapter).toHaveClass("nav-bookmark-active");
    const toc = within(drawer()).getByRole("link", { name: "Оглавление" });
    expect(toc).not.toHaveAttribute("aria-current");
    expect(toc).not.toHaveClass("nav-bookmark-active");
  });

  it("без активной главы ведёт раздел «Глава» на /toc и подсвечивает «Оглавление»", () => {
    render(
      <DrawerHarness
        initialOpen
        activeChapterId={null}
        draftsCount={null}
        initialPath="/books"
      />,
    );

    const chapter = within(drawer()).getByRole("link", { name: "Глава" });
    expect(chapter).toHaveAttribute("href", "/toc");
    const toc = within(drawer()).getByRole("link", { name: "Оглавление" });
    expect(toc).toHaveAttribute("aria-current", "page");
    expect(toc).toHaveClass("nav-bookmark-active");
    expect(
      within(drawer()).getByRole("link", { name: "Черновики" }),
    ).not.toHaveTextContent(/\d/u);
  });

  it("подставляет фолбэк «София» при пустом названии книги", () => {
    const { rerender } = render(
      <DrawerHarness initialOpen bookTitle={null} draftsCount={null} />,
    );
    expect(
      within(drawer()).getByText("София", { selector: ".binding-drawer__title" }),
    ).toBeInTheDocument();

    rerender(<DrawerHarness initialOpen bookTitle="   " draftsCount={null} />);
    expect(
      within(drawer()).getByText("София", { selector: ".binding-drawer__title" }),
    ).toBeInTheDocument();
  });

  it("закрывается кнопкой, фоном, Escape и выбором раздела, возвращая фокус на кнопку меню", async () => {
    const user = userEvent.setup();
    render(<DrawerHarness initialPath="/books" />);
    const trigger = screen.getByRole("button", { name: "Меню" });

    await user.click(trigger);
    expect(drawer()).toBeInTheDocument();
    expect(drawer().contains(document.activeElement)).toBe(true);
    await user.click(
      within(drawer()).getByRole("button", { name: "Закрыть меню" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    fireEvent.click(document.querySelector(".binding-drawer__backdrop") as Element);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    await user.click(within(drawer()).getByRole("link", { name: "Черновики" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("удерживает фокус внутри диалога по Tab и Shift+Tab", async () => {
    const user = userEvent.setup();
    render(<DrawerHarness initialOpen />);
    const dialog = drawer();
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>("a[href], button:not([disabled])"),
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) {
      throw new Error("В диалоге нет фокусируемых элементов");
    }
    expect(document.activeElement).toBe(first);

    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it("возвращает фокус на элемент, открывший меню, даже без returnFocusRef", async () => {
    const user = userEvent.setup();
    render(<DrawerHarness withReturnFocus={false} />);
    const trigger = screen.getByRole("button", { name: "Меню" });
    await user.click(trigger);
    expect(drawer()).toBeInTheDocument();
    expect(drawer().contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("задаёт ширину ~288 px, фон-переплёт с рёбрами, зоны ≥44×44 px и подписи макета", () => {
    const panel = rule(".binding-drawer__panel");
    expect(panel).toMatch(/width:\s*288px/u);
    expect(panel).toContain("var(--safe-left)");
    expect(panel).toContain("var(--safe-top)");
    expect(panel).toContain("var(--safe-bottom)");
    expect(panel).toContain("var(--safe-right)");
    expect(panel).toMatch(
      /animation:\s*drawer-in var\(--motion-surface\)/u,
    );

    const spine = rule(".notebook-spine");
    expect(spine).toMatch(/background-color:\s*var\(--bg-desk\)/u);
    expect(spine).toMatch(/border-right:\s*1px solid var\(--border-header\)/u);
    expect(spine).toMatch(/box-shadow:\s*var\(--notebook-spine-shadow\)/u);
    const rib = rule(".spine-edge-rib");
    expect(rib).toMatch(/position:\s*absolute/u);
    expect(rib).toMatch(/repeating-linear-gradient/u);
    expect(rib).toMatch(/pointer-events:\s*none/u);
    expect(rib).toMatch(/background:[\s\S]*var\(--spine-rib-line\)/u);

    for (const selector of [
      ".binding-drawer__close",
      ".binding-drawer__link",
    ]) {
      const body = rule(selector);
      expect(body, selector).toMatch(/min-width:\s*var\(--tap-min\)/u);
      expect(body, selector).toMatch(/min-height:\s*var\(--tap-min\)/u);
    }
    expect(rule(".binding-drawer__link:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(rule(".binding-drawer__link:focus-visible")).toMatch(
      /box-shadow:\s*var\(--focus-ring-shadow\)/u,
    );

    const eyebrow = rule(".binding-drawer__eyebrow");
    expect(eyebrow).toMatch(/font-size:\s*var\(--font-size-label-sm\)/u);
    expect(eyebrow).toMatch(/line-height:\s*var\(--line-height-label-sm\)/u);
    expect(eyebrow).toMatch(/letter-spacing:\s*var\(--letter-spacing-label-sm\)/u);

    const title = rule(".binding-drawer__title");
    expect(title).toMatch(/min-width:\s*0/u);
    expect(title).toMatch(/font-family:\s*var\(--font-display\)/u);
    expect(title).toMatch(/font-size:\s*var\(--font-size-headline-md\)/u);
    expect(title).toMatch(/text-overflow:\s*ellipsis/u);
    expect(title).toMatch(/white-space:\s*nowrap/u);

    const count = rule(".binding-drawer__count");
    expect(count).toMatch(/font-variant-numeric:\s*tabular-nums/u);
    expect(rule(".binding-drawer__label")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );

    const reduced = COMPONENTS_CSS.slice(
      COMPONENTS_CSS.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(reduced).toContain(".binding-drawer__panel");
    expect(reduced).toContain(".binding-drawer__backdrop");
    expect(reduced).toMatch(/animation:\s*none/u);
  });
});
