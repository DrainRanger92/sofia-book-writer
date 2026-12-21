import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { useState, type ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
  Badge,
  BottomSheet,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Header,
  Icon,
  InlineConfirm,
  Loading,
  Screen,
  SearchField,
  SegmentedTabs,
  StatusBadge,
  Tabs,
  TabsPanel,
  Toast,
  Waveform,
} from "./index";

const COMPONENTS_CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

const bodyOverflow = (): string => document.body.style.overflow;

/** Тело CSS-правила по точному селектору (без комментариев). */
const rule = (selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(
    COMPONENTS_CSS,
  );
  if (!match?.[1]) {
    throw new Error(`В components.css нет правила ${selector}`);
  }
  return match[1];
};

describe("базовые компоненты", () => {
  it("Screen — основная область с привязкой к заголовку", () => {
    render(
      <Screen labelledBy="title">
        <p>Контент</p>
      </Screen>,
    );
    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("aria-labelledby", "title");
    expect(main).toHaveTextContent("Контент");
  });

  it("Header показывает заголовок, подзаголовок и возврат", () => {
    render(
      <MemoryRouter>
        <Header title="Главы" titleId="title" subtitle="Моя книга" backTo="/books" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Главы" })).toHaveAttribute(
      "id",
      "title",
    );
    expect(screen.getByText("Моя книга")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Назад" })).toHaveAttribute("href", "/books");
  });

  it("Header переносит длинный заголовок и скрывает возврат без backTo", () => {
    const longTitle =
      "Очень длинное название главы, которое не должно обрезаться на узком экране";
    const longSubtitle =
      "Длинное название книги для проверки переноса текста в шапке мини-приложения";
    const { rerender } = render(
      <MemoryRouter>
        <Header title={longTitle} subtitle={longSubtitle} />
      </MemoryRouter>,
    );
    const heading = screen.getByRole("heading", { level: 1, name: longTitle });
    expect(heading).toHaveClass("header__title");
    expect(heading).toHaveTextContent(longTitle);
    expect(screen.getByText(longSubtitle)).toHaveClass("header__subtitle");
    expect(screen.queryByRole("link", { name: "Назад" })).toBeNull();

    rerender(
      <MemoryRouter>
        <Header title={longTitle} backTo="/books" backLabel="К списку книг" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "К списку книг" })).toHaveAttribute(
      "href",
      "/books",
    );
  });

  it("Button блокируется при loading и сообщает об этом", async () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <Button variant="primary" fullWidth onClick={onClick}>
        Создать
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Создать" });
    expect(button).toHaveClass("button", "button--primary", "button--full");
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <Button loading onClick={onClick}>
        Создать
      </Button>,
    );
    const loadingButton = screen.getByRole("button", { name: "Создать" });
    expect(loadingButton).toHaveClass("button", "button--primary", "button--loading");
    expect(loadingButton).toBeDisabled();
    expect(loadingButton).toHaveAttribute("aria-busy", "true");
    const spinner = loadingButton.querySelector(".button__spinner");
    expect(spinner).not.toBeNull();
    expect(spinner).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(loadingButton);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("Button поддерживает варианты secondary, danger и ghost", () => {
    render(
      <>
        <Button variant="secondary">Вторичная</Button>
        <Button variant="danger">Опасная</Button>
        <Button variant="ghost">Призрачная</Button>
      </>,
    );
    expect(screen.getByRole("button", { name: "Вторичная" })).toHaveClass(
      "button",
      "button--secondary",
    );
    expect(screen.getByRole("button", { name: "Опасная" })).toHaveClass(
      "button",
      "button--danger",
    );
    expect(screen.getByRole("button", { name: "Призрачная" })).toHaveClass(
      "button",
      "button--ghost",
    );
  });

  it("Field отдаёт значение, ошибку и подсказку", () => {
    const onChange = vi.fn();
    render(
      <Field
        label="Название"
        value=""
        onChange={onChange}
        hint="1…200 символов"
        error="Название не может быть пустым"
      />,
    );
    const input = screen.getByLabelText("Название");
    expect(input).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(input, { target: { value: "Моя книга" } });
    expect(onChange).toHaveBeenCalledWith("Моя книга");
    const error = screen.getByRole("alert");
    const hint = screen.getByText("1…200 символов");
    expect(error).toHaveTextContent("Название не может быть пустым");
    expect(hint).toBeInTheDocument();
    expect(input).toHaveAttribute(
      "aria-describedby",
      `${error.id} ${hint.id}`,
    );
    expect(input).toHaveClass("field__control", "theme-paper-input");
    expect(input.closest(".field")).toHaveClass("field--invalid");
  });

  it("Field без ошибки связывает подсказку и не выставляет aria-invalid", () => {
    render(
      <Field
        label="Название"
        value="Моя книга"
        onChange={() => undefined}
        hint="1…200 символов"
      />,
    );
    const input = screen.getByLabelText("Название");
    const hint = screen.getByText("1…200 символов");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).toHaveAttribute("aria-describedby", hint.id);
    expect(input.closest(".field")).not.toHaveClass("field--invalid");
  });

  it("Field с hideLabel оставляет доступную подпись скрытой визуально", () => {
    render(
      <Field
        label="Текст диктовки"
        hideLabel
        value=""
        onChange={() => undefined}
        multiline
      />,
    );
    const textarea = screen.getByLabelText("Текст диктовки");
    expect(screen.getByText("Текст диктовки")).toHaveClass("visually-hidden");
    expect(textarea.tagName).toBe("TEXTAREA");
    expect(textarea).toHaveClass("field__control", "theme-paper-input");
  });

  it("Card выводит заголовок и содержимое", () => {
    render(
      <Card title="Активная книга">
        <p>Глава 1</p>
      </Card>,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Активная книга" })).toBeInTheDocument();
    expect(screen.getByText("Глава 1")).toBeInTheDocument();
    const card = document.querySelector(".card");
    expect(card).not.toBeNull();
    expect(card).toHaveClass("card", "lamp-shadow-card");
  });

  it("EmptyState, ErrorState и Loading показывают русские состояния", async () => {
    const onRetry = vi.fn();
    render(
      <>
        <EmptyState title="У вас пока нет книг" description="Создайте первую книгу." />
        <ErrorState message="Проверьте сеть." onRetry={onRetry} />
        <Loading label="Загрузка книг…" />
      </>,
    );
    expect(screen.getByText("У вас пока нет книг")).toBeInTheDocument();
    expect(screen.getByText("Создайте первую книгу.")).toBeInTheDocument();
    expect(document.querySelector(".state--empty")).toHaveClass(
      "state",
      "state--empty",
      "lamp-shadow-card",
    );

    const errorState = screen.getByRole("alert");
    expect(errorState).toHaveTextContent("Не удалось загрузить");
    expect(errorState).toHaveTextContent("Проверьте сеть.");
    expect(errorState).toHaveClass(
      "state",
      "state--error",
      "lamp-shadow-card",
    );
    const retry = screen.getByRole("button", { name: "Повторить" });
    await userEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);

    const loading = screen.getByRole("status");
    expect(loading).toHaveTextContent("Загрузка книг…");
    expect(loading).toHaveAttribute("aria-live", "polite");
    const skeleton = loading.querySelector(".loading__skeleton");
    expect(skeleton).not.toBeNull();
    expect(skeleton).toHaveAttribute("aria-hidden", "true");
    expect(loading.querySelectorAll(".loading__skeleton-line").length).toBe(3);
  });

  it("EmptyState показывает декоративную иконку пустого состояния по макету", () => {
    render(
      <EmptyState
        icon="search_off"
        title="Ничего не найдено"
        description="Попробуйте другое слово или очистите поиск."
      />,
    );
    const state = document.querySelector(".state--empty");
    expect(state).not.toBeNull();
    const icon = state?.querySelector(".state__icon");
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute("data-icon", "search_off");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon).toHaveClass("state__icon", "theme-desk-ink-2");
    expect(screen.getByText("Ничего не найдено")).toHaveClass("state__title");
    expect(
      screen.getByText("Попробуйте другое слово или очистите поиск."),
    ).toHaveClass("state__text");
  });

  it("ErrorState без повтора не показывает кнопку «Повторить»", () => {
    render(<ErrorState message="Попробуйте позже." />);
    const errorState = screen.getByRole("alert");
    expect(errorState).toHaveTextContent("Не удалось загрузить");
    expect(errorState).toHaveTextContent("Попробуйте позже.");
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
  });

  it("Toast закрывается и озвучивает ошибку", async () => {
    const onClose = vi.fn();
    render(<Toast tone="error" message="Не удалось сохранить" onClose={onClose} />);

    const toast = screen.getByRole("alert");
    expect(toast).toHaveTextContent("Не удалось сохранить");
    expect(toast).toHaveClass("toast", "toast--error", "lamp-shadow-card");
    const close = screen.getByRole("button", { name: "Закрыть уведомление" });
    expect(close).toHaveClass("toast__close");
    await userEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Toast информации озвучивается как status и закрывается по метке", async () => {
    const onClose = vi.fn();
    render(<Toast tone="info" message="Книга сохранена" onClose={onClose} />);
    const toast = screen.getByRole("status");
    expect(toast).toHaveTextContent("Книга сохранена");
    expect(toast).toHaveClass("toast", "toast--info", "lamp-shadow-card");
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Закрыть уведомление" }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Toast без текста не рендерится и без onClose не показывает кнопку", () => {
    const { container, rerender } = render(<Toast />);
    expect(container).toBeEmptyDOMElement();

    rerender(<Toast tone="info" message="Готово" />);
    expect(screen.getByRole("status")).toHaveTextContent("Готово");
    expect(screen.queryByRole("button", { name: "Закрыть уведомление" })).toBeNull();
  });
});

describe("стили базовых компонентов", () => {
  it("обновляет кнопки, поля и шапку, сохраняя зоны ≥44 px и видимый фокус", () => {
    const button = rule(".button");
    expect(button).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(button).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(button).toMatch(/transition:/u);
    expect(button).toMatch(/transition:[\s\S]*var\(--motion-state\)/u);
    expect(button).toMatch(/border-radius:\s*var\(--radius-pill\)/u);
    expect(button).toMatch(/font-family:\s*var\(--font-body\)/u);
    expect(button).toMatch(/font-size:\s*var\(--font-size-label-lg\)/u);
    expect(rule(".button:hover:not(:disabled)")).toMatch(/box-shadow:/u);
    expect(rule(".button:active:not(:disabled)")).toMatch(
      /transform:\s*translateY\([^)]*\)\s*scale\(var\(--motion-press-scale\)\)/u,
    );
    expect(rule(".button:disabled")).toMatch(/cursor:\s*not-allowed/u);
    expect(rule(".button:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(rule(".button:focus-visible")).toMatch(
      /box-shadow:\s*var\(--focus-ring-shadow\)/u,
    );
    expect(COMPONENTS_CSS).toContain(".button--primary");
    expect(COMPONENTS_CSS).toContain(".button--secondary");
    expect(COMPONENTS_CSS).toContain(".button--danger");
    expect(COMPONENTS_CSS).toContain(".button--ghost");
    expect(COMPONENTS_CSS).toMatch(/\.button--primary:hover:not\(:disabled\)/u);
    expect(COMPONENTS_CSS).toMatch(/\.button\[aria-busy="true"\]/u);
    expect(rule(".button__spinner")).toMatch(/animation:\s*button-spin/u);

    const field = rule(".field__control");
    expect(field).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(field).toMatch(/transition:/u);
    expect(field).toMatch(/border-radius:\s*var\(--radius\)/u);
    expect(field).toMatch(/border:\s*1px solid var\(--paper-line\)/u);
    expect(field).toMatch(/background:\s*var\(--paper-2-bg\)/u);
    expect(field).toMatch(/color:\s*var\(--paper-ink\)/u);
    expect(field).toMatch(/font-family:\s*var\(--font-body\)/u);
    expect(rule(".field__label")).toMatch(
      /font-size:\s*var\(--font-size-label-lg\)/u,
    );
    expect(rule(".field__control:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(rule('.field__control[aria-invalid="true"]')).toMatch(
      /border-color:\s*var\(--danger\)/u,
    );
    expect(rule(".field__error")).toMatch(/color:\s*var\(--danger\)/u);

    const back = rule(".header__back");
    expect(back).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(back).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(back).toMatch(/transition:/u);
    expect(rule(".header__back:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(rule(".header__title")).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(rule(".header__subtitle")).toMatch(/overflow-wrap:\s*anywhere/u);
  });

  it("оформляет карточки, вкладки, состояния, скелетон и тосты", () => {
    const card = rule(".card");
    expect(card).toMatch(/border-radius:\s*var\(--radius-lg\)/u);
    expect(card).toMatch(/border:\s*1px solid var\(--card-shadow-border\)/u);
    expect(card).toMatch(/background:\s*var\(--card-shadow-bg\)/u);
    expect(card).toMatch(/color:\s*var\(--ink-desk\)/u);
    expect(card).toMatch(/box-shadow:\s*none/u);
    expect(rule(".card__title")).toMatch(
      /font-family:\s*var\(--font-display\)/u,
    );
    const state = rule(".state");
    expect(state).toMatch(/border-radius:\s*var\(--radius-lg\)/u);
    expect(state).toMatch(/background:\s*var\(--card-shadow-bg\)/u);
    expect(state).toMatch(/color:\s*var\(--ink-desk\)/u);
    expect(rule(".state--empty")).toMatch(/text-align:\s*center/u);
    expect(rule(".state__title")).toMatch(
      /font-family:\s*var\(--font-display\)/u,
    );
    expect(rule(".state__icon")).toMatch(
      /font-size:\s*var\(--font-size-display-lg-mobile\)/u,
    );
    expect(rule(".state--error")).toMatch(
      /border-color:\s*var\(--danger\)/u,
    );
    expect(COMPONENTS_CSS).toMatch(
      /\.state\.state--error\s*\{[^}]*border-color:\s*var\(--danger\)/su,
    );
    expect(rule(".loading")).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(rule(".loading__label")).toMatch(
      /font-size:\s*var\(--font-size-body-md\)/u,
    );
    expect(rule(".loading__skeleton-line")).toMatch(
      /animation:\s*loading-shimmer/u,
    );
    const toast = rule(".toast");
    expect(toast).toMatch(/border-radius:\s*var\(--radius-lg\)/u);
    expect(toast).toMatch(/background:\s*var\(--card-shadow-bg\)/u);
    expect(toast).toMatch(/font-family:\s*var\(--font-body\)/u);
    expect(toast).toMatch(/animation:\s*toast-in/u);
    expect(toast).toMatch(/animation:[\s\S]*var\(--transition-base\)/u);
    expect(toast).toMatch(/transition:[\s\S]*var\(--motion-state\)/u);
    expect(rule(".toast--error")).toMatch(/border-color:\s*var\(--danger\)/u);
    expect(rule(".toast__close")).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(rule(".toast__close")).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(COMPONENTS_CSS).toMatch(
      /\.card,[\s\S]*?\.state,[\s\S]*?\.inline-confirm,[\s\S]*?animation:\s*enter-up var\(--transition-base\)/u,
    );

    expect(COMPONENTS_CSS).toMatch(
      /\.edit__tabs\s*\{[^}]*border-radius:\s*var\(--radius\)/su,
    );
    expect(COMPONENTS_CSS).toMatch(
      /\.edit__tab\s*\{[^}]*min-height:\s*var\(--tap-min\)/su,
    );
    expect(COMPONENTS_CSS).toMatch(
      /\.edit__tab\[aria-selected="true"\][^{]*\{[^}]*background:\s*var\(--surface-elevated\)/su,
    );
    expect(COMPONENTS_CSS).toMatch(
      /\.edit__tab:focus-visible[^{]*\{[^}]*outline:\s*var\(--focus-ring\)/su,
    );
    // «Диктовка» использует общие вкладки-пилюли (`SegmentedTabs`) и
    // освещённые карточки макета, поэтому старых `.dictation__tabs`/`.tab` нет.
    expect(COMPONENTS_CSS).not.toContain(".dictation__tabs");
    expect(COMPONENTS_CSS).not.toMatch(/\.dictation__tab(?![a-zA-Z0-9_-])/u);
  });

  it("сохраняет mobile-first, safe-area и reduced-motion", () => {
    const screen = rule(".screen");
    expect(screen).toMatch(/max-width:\s*var\(--content-max\)/u);
    expect(screen).toMatch(/min-width:\s*var\(--content-min\)/u);
    for (const edge of ["top", "right", "bottom", "left"]) {
      expect(screen).toContain(`var(--safe-${edge})`);
    }
    expect(COMPONENTS_CSS).toContain("@media (min-width: 380px)");
    expect(COMPONENTS_CSS).toContain("@media (prefers-reduced-motion: reduce)");
    const reduced = COMPONENTS_CSS.slice(
      COMPONENTS_CSS.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(reduced).toMatch(/animation:\s*none/u);
    expect(reduced).toMatch(/transform:\s*none/u);
  });
});

function SheetHarness(): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Открыть шторку
      </button>
      <BottomSheet open={open} title="Правка главы" onClose={() => setOpen(false)}>
        <p>Содержимое шторки</p>
        <button type="button">Действие</button>
      </BottomSheet>
    </div>
  );
}

function SheetWithHiddenHarness(): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Открыть шторку со скрытой панелью
      </button>
      <BottomSheet
        open={open}
        title="Шторка со скрытыми вкладками"
        onClose={() => setOpen(false)}
      >
        <button type="button">Видимое действие</button>
        <div hidden>
          <button type="button">Скрытое действие</button>
        </div>
      </BottomSheet>
    </div>
  );
}

function TabsHarness(): ReactNode {
  const [value, setValue] = useState("voice");
  return (
    <Tabs
      items={[
        { id: "voice", label: "Голосом" },
        { id: "text", label: "Текстом" },
      ]}
      value={value}
      onChange={setValue}
      ariaLabel="Способ правки"
    >
      <TabsPanel tabId="voice">
        <p>Голосовая форма</p>
        <input aria-label="Инструкция голосом" />
      </TabsPanel>
      <TabsPanel tabId="text">
        <p>Текстовая форма</p>
        <input aria-label="Инструкция текстом" />
      </TabsPanel>
    </Tabs>
  );
}

function SearchHarness(): ReactNode {
  const [value, setValue] = useState("");
  return <SearchField label="Поиск по черновикам" value={value} onChange={setValue} />;
}

const ICON_NAMES = [
  "menu",
  "lamp",
  "flame",
  "mic",
  "edit",
  "pencil",
  "export",
  "share",
  "close",
  "back",
  "arrow_forward",
  "arrow_up",
  "arrow_down",
  "search",
  "delete",
  "check",
  "book",
  "books",
  "drafts",
  "sheet",
  "toc",
  "drag_indicator",
  "drag_handle",
  "chevron_right",
  "chevron_left",
  "chevron_down",
  "chevron_up",
  "auto_fix_high",
  "ios_share",
  "send",
  "add",
  "search_off",
  "article",
  "edit_note",
  "library_books",
  "wb_incandescent",
  "light_mode",
  "clear",
] as const;

const BADGE_TONES = [
  "neutral",
  "active",
  "success",
  "warning",
  "danger",
  "busy",
] as const;

describe("переиспользуемые компоненты", () => {
  it("Icon рисует инлайновые декоративные SVG без внешних ресурсов", () => {
    const { container } = render(
      <div>
        {ICON_NAMES.map((name) => (
          <Icon key={name} name={name} />
        ))}
      </div>,
    );
    for (const name of ICON_NAMES) {
      const svg = container.querySelector(`[data-icon="${name}"]`);
      expect(svg, name).not.toBeNull();
      expect(svg?.tagName.toLowerCase()).toBe("svg");
      expect(svg).toHaveClass("icon");
      expect(svg).toHaveAttribute("aria-hidden", "true");
      expect(svg).toHaveAttribute("focusable", "false");
      expect(svg?.querySelector("path, circle")).not.toBeNull();
      expect(svg?.querySelector("use, image")).toBeNull();
      expect(svg?.outerHTML ?? "").not.toMatch(/https?:/u);
    }
  });

  it("BottomSheet открывается диалогом, блокирует прокрутку и закрывается кнопкой", async () => {
    render(<SheetHarness />);
    expect(screen.queryByRole("dialog")).toBeNull();
    const trigger = screen.getByRole("button", { name: "Открыть шторку" });
    await userEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Правка главы" });
    expect(dialog).toHaveClass("sheet__panel", "theme-menu");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy ?? "")).toHaveTextContent(
      "Правка главы",
    );
    expect(dialog).toHaveTextContent("Содержимое шторки");
    expect(document.body.style.overflow).toBe("hidden");
    const close = screen.getByRole("button", { name: "Закрыть" });
    expect(close).toHaveAttribute("aria-label", "Закрыть");
    expect(close.querySelector('[data-icon="close"]')).not.toBeNull();
    expect(close.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(close).toHaveFocus();

    await userEvent.click(close);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(trigger).toHaveFocus();
  });

  it("BottomSheet закрывается фоном, Escape и при размонтировании возвращает фокус", async () => {
    const first = render(<SheetHarness />);
    const trigger = screen.getByRole("button", { name: "Открыть шторку" });
    await userEvent.click(trigger);
    const backdrop = document.querySelector(".sheet__backdrop");
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as Element);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    await userEvent.click(trigger);
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(trigger).toHaveFocus();

    await userEvent.click(trigger);
    expect(bodyOverflow()).toBe("hidden");
    first.unmount();
    expect(bodyOverflow()).toBe("");
  });

  it("BottomSheet удерживает фокус, пропуская скрытые панели вкладок", async () => {
    render(<SheetWithHiddenHarness />);
    await userEvent.click(
      screen.getByRole("button", { name: "Открыть шторку со скрытой панелью" }),
    );
    const close = screen.getByRole("button", { name: "Закрыть" });
    const visible = screen.getByRole("button", { name: "Видимое действие" });
    expect(close).toHaveFocus();

    // Скрытая кнопка в конце DOM не должна становиться последней точкой
    // фокус-ловушки: Shift+Tab с первой кнопки ведёт на видимое действие.
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(visible).toHaveFocus();

    fireEvent.keyDown(document, { key: "Tab" });
    expect(close).toHaveFocus();
  });

  it("BottomSheet с готовым содержимым шапки сохраняет доступное имя диалога и кнопку закрытия", () => {
    render(
      <BottomSheet
        open
        title="Просмотр черновика"
        onClose={() => {}}
        headerContent={<p>Бейджи и выбор цели</p>}
      >
        <p>Текст черновика</p>
      </BottomSheet>,
    );
    const dialog = screen.getByRole("dialog", { name: "Просмотр черновика" });
    expect(dialog).toHaveClass("theme-menu", "sheet__panel");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    const label = document.getElementById(labelledBy ?? "");
    expect(label).toHaveClass("visually-hidden");
    expect(label).toHaveTextContent("Просмотр черновика");
    expect(dialog.querySelector(".sheet__header-body")).toHaveTextContent(
      "Бейджи и выбор цели",
    );
    expect(dialog.querySelector(".sheet__title")).toBeNull();
    const close = screen.getByRole("button", { name: "Закрыть" });
    expect(close.querySelector('[data-icon="close"]')).not.toBeNull();
    expect(dialog).toHaveTextContent("Текст черновика");
  });

  it("Tabs связывает вкладки и панели, оставляя неактивную панель в DOM с hidden", async () => {
    render(<TabsHarness />);
    const tablist = screen.getByRole("tablist", { name: "Способ правки" });
    expect(tablist).toBeInTheDocument();
    expect(tablist).toHaveClass("tabs__list", "lamp-shadow-card");
    const voiceTab = screen.getByRole("tab", { name: "Голосом" });
    const textTab = screen.getByRole("tab", { name: "Текстом" });
    expect(voiceTab).toHaveClass("tabs__tab", "theme-active-badge");
    expect(textTab).toHaveClass("tabs__tab");
    expect(textTab).not.toHaveClass("theme-active-badge");
    expect(voiceTab).toHaveAttribute("aria-selected", "true");
    expect(textTab).toHaveAttribute("aria-selected", "false");
    expect(voiceTab).toHaveAttribute("tabindex", "0");
    expect(textTab).toHaveAttribute("tabindex", "-1");

    const voiceControls = voiceTab.getAttribute("aria-controls");
    const textControls = textTab.getAttribute("aria-controls");
    expect(voiceControls).toBeTruthy();
    expect(textControls).toBeTruthy();
    const voicePanel = document.getElementById(voiceControls ?? "");
    const textPanel = document.getElementById(textControls ?? "");
    expect(voicePanel).toHaveAttribute("role", "tabpanel");
    expect(textPanel).toHaveAttribute("role", "tabpanel");
    expect(voicePanel).toHaveAttribute("aria-labelledby", voiceTab.id);
    expect(textPanel).toHaveAttribute("aria-labelledby", textTab.id);
    expect(voicePanel).not.toHaveAttribute("hidden");
    expect(textPanel).toHaveAttribute("hidden");
    expect(screen.getByText("Текстовая форма")).toBeInTheDocument();
    const voiceInput = screen.getByLabelText("Инструкция голосом");

    await userEvent.click(textTab);
    expect(textTab).toHaveAttribute("aria-selected", "true");
    expect(voiceTab).toHaveAttribute("aria-selected", "false");
    expect(textTab).toHaveClass("tabs__tab", "theme-active-badge");
    expect(voiceTab).not.toHaveClass("theme-active-badge");
    expect(textPanel).not.toHaveAttribute("hidden");
    expect(voicePanel).toHaveAttribute("hidden");
    expect(voiceInput).toBeInTheDocument();

    fireEvent.keyDown(textTab, { key: "ArrowLeft" });
    expect(voiceTab).toHaveAttribute("aria-selected", "true");
    expect(voiceTab).toHaveFocus();
  });

  it("SegmentedTabs добавляет сегментированный вариант вкладок", () => {
    render(
      <SegmentedTabs
        items={[
          { id: "raw", label: "Исходный" },
          { id: "formatted", label: "Отформатированный" },
        ]}
        value="raw"
        onChange={() => undefined}
        ariaLabel="Вариант текста"
      >
        <TabsPanel tabId="raw">Исходный текст</TabsPanel>
        <TabsPanel tabId="formatted">Отформатированный текст</TabsPanel>
      </SegmentedTabs>,
    );
    const tablist = screen.getByRole("tablist", { name: "Вариант текста" });
    expect(tablist.parentElement).toHaveClass("tabs", "tabs--segmented");
    expect(tablist).toHaveClass("tabs__list", "lamp-shadow-card");
    expect(screen.getByRole("tab", { name: "Исходный" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Исходный" })).toHaveClass(
      "tabs__tab",
      "theme-active-badge",
    );
    expect(document.querySelector(".tabs__panel[hidden]")).toHaveTextContent(
      "Отформатированный текст",
    );
  });

  it("Badge и StatusBadge поддерживают тона и декоративную точку", () => {
    render(
      <>
        {BADGE_TONES.map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
        <StatusBadge tone="success">Готово</StatusBadge>
        <StatusBadge tone="danger" dot={false}>
          Ошибка
        </StatusBadge>
      </>,
    );
    for (const tone of BADGE_TONES) {
      const badge = screen.getByText(tone);
      expect(badge).toHaveClass("badge", `badge--${tone}`);
    }
    const status = screen.getByText("Готово");
    expect(status).toHaveClass(
      "badge",
      "status-badge",
      "badge--success",
      "theme-diff-after",
      "theme-status-success",
    );
    expect(status.querySelector(".status-badge__dot")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(screen.getByText("active")).toHaveClass(
      "badge",
      "badge--active",
      "theme-active-badge",
    );
    expect(
      screen.getByText("danger").closest(".badge"),
    ).toHaveClass("badge--danger", "theme-status-danger");
    expect(
      screen
        .getByText("Ошибка")
        .querySelector(".status-badge__dot"),
    ).toBeNull();
  });

  it("SearchField имеет доступную подпись, передаёт ввод и очищает значение", async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <SearchField label="Поиск по черновикам" value="" onChange={onChange} />,
    );
    const input = screen.getByLabelText("Поиск по черновикам");
    expect(input).toHaveAttribute("type", "search");
    expect(input).toHaveClass("search-field__input", "lamp-shadow-card");
    expect(document.querySelector(".search-field__icon")).toHaveClass(
      "search-field__icon",
      "theme-desk-ink-2",
    );
    expect(document.querySelector(".search-field__icon")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(screen.queryByRole("button", { name: "Очистить поиск" })).toBeNull();
    fireEvent.change(input, { target: { value: "глава" } });
    expect(onChange).toHaveBeenCalledWith("глава");

    rerender(
      <SearchField
        label="Поиск по черновикам"
        value="глава"
        onChange={onChange}
        hideLabel
        hint="Ищем по названию и тексту"
      />,
    );
    expect(screen.getByText("Поиск по черновикам")).toHaveClass(
      "visually-hidden",
    );
    expect(input).toHaveAttribute(
      "aria-describedby",
      screen.getByText("Ищем по названию и тексту").id,
    );
    const clear = screen.getByRole("button", { name: "Очистить поиск" });
    expect(clear).toHaveClass("search-field__clear");
    await userEvent.click(clear);
    expect(onChange).toHaveBeenLastCalledWith("");
  });

  it("SearchField обновляет значение при вводе через управляемое состояние", async () => {
    render(<SearchHarness />);
    const input = screen.getByLabelText("Поиск по черновикам");
    await userEvent.type(input, "письмо");
    expect(input).toHaveValue("письмо");
    await userEvent.click(
      screen.getByRole("button", { name: "Очистить поиск" }),
    );
    expect(input).toHaveValue("");
  });

  it("Waveform скрыта от скринридеров, рисует полосы и умеет быть статичной", () => {
    const { container } = render(
      <>
        <Waveform />
        <Waveform bars={5} active={false} />
      </>,
    );
    const waveforms = container.querySelectorAll(".waveform");
    expect(waveforms).toHaveLength(2);
    const first = waveforms[0];
    expect(first).toHaveAttribute("aria-hidden", "true");
    expect(first?.querySelectorAll(".waveform__bar")).toHaveLength(14);
    expect(first?.querySelectorAll(".desk-wave__bar")).toHaveLength(14);
    expect(first?.querySelector(".waveform__bar")).toHaveClass(
      "waveform__bar",
      "desk-wave__bar",
      "wave-bar",
    );
    expect(first).toHaveClass(
      "waveform",
      "desk-wave",
      "wave-recording",
      "desk-wave--recording",
    );
    expect(first).not.toHaveClass("waveform--static");
    expect(first).not.toHaveClass("desk-wave--paused");
    const second = waveforms[1];
    expect(second).toHaveAttribute("aria-hidden", "true");
    expect(second).toHaveClass("waveform", "desk-wave", "waveform--static");
    expect(second).not.toHaveClass("wave-recording");
    expect(second).not.toHaveClass("desk-wave--recording");
    expect(second?.querySelectorAll(".waveform__bar")).toHaveLength(5);
  });

  it("InlineConfirm показывает «Удалить?»/«Да»/«Отмена» и блокируется на время запроса", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(
      <InlineConfirm onConfirm={onConfirm} onCancel={onCancel} />,
    );
    const group = screen.getByRole("group", { name: "Удалить?" });
    expect(group).toHaveClass("inline-confirm");
    expect(group).toHaveTextContent("Удалить?");
    expect(screen.getByRole("button", { name: "Да" })).toHaveClass(
      "button",
      "button--danger",
    );
    expect(screen.getByRole("button", { name: "Отмена" })).toHaveClass(
      "button",
      "button--secondary",
    );
    await userEvent.click(screen.getByRole("button", { name: "Да" }));
    await userEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);

    rerender(
      <InlineConfirm onConfirm={onConfirm} onCancel={onCancel} pending />,
    );
    const confirm = screen.getByRole("button", { name: "Да" });
    const cancel = screen.getByRole("button", { name: "Отмена" });
    expect(confirm).toBeDisabled();
    expect(cancel).toBeDisabled();
    expect(confirm).toHaveAttribute("aria-busy", "true");
    expect(confirm).toHaveClass("button--loading");
    fireEvent.click(confirm);
    fireEvent.click(cancel);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("компоненты презентационные: без API, innerHTML и внешних ресурсов", () => {
    const dir = import.meta.dirname;
    const sources = readdirSync(dir).filter(
      (name) =>
        (name.endsWith(".ts") || name.endsWith(".tsx")) &&
        !name.endsWith(".test.ts") &&
        !name.endsWith(".test.tsx"),
    );
    expect(sources.length).toBeGreaterThan(0);
    for (const name of sources) {
      const source = readFileSync(join(dir, name), "utf8");
      expect(source, name).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|axios/u);
      expect(source, name).not.toMatch(
        /dangerouslySetInnerHTML|innerHTML|outerHTML/u,
      );
      expect(source, name).not.toMatch(/https?:\/\//u);
      expect(source, name).not.toMatch(/@import|url\(/u);
      expect(source, name).not.toMatch(
        /from\s+["'](?:\.\.\/api|\.\.\/lib\/validation)/u,
      );
    }
  });
});

describe("стили переиспользуемых компонентов", () => {
  it("оформляет нижнюю шторку с прокруткой, safe-area и появлением ~220 ms", () => {
    const panel = rule(".sheet__panel");
    expect(panel).toMatch(
      /animation:\s*sheet-in var\(--motion-surface\) var\(--ease-surface\)/u,
    );
    expect(panel).toMatch(/max-height:\s*var\(--sheet-max-height\)/u);
    expect(panel).toMatch(
      /border-radius:\s*var\(--radius-xl\) var\(--radius-xl\) 0 0/u,
    );
    expect(panel).toMatch(/border:\s*1px solid var\(--menu-border\)/u);
    expect(panel).toMatch(/background:\s*var\(--menu-bg\)/u);
    expect(panel).toMatch(/color:\s*var\(--paper-ink\)/u);
    expect(rule(".sheet")).toMatch(/z-index:\s*var\(--z-sheet\)/u);
    expect(rule(".sheet__backdrop")).toMatch(/background:\s*var\(--backdrop\)/u);
    expect(rule(".sheet__backdrop")).toMatch(
      /animation:\s*backdrop-in var\(--motion-surface\) var\(--ease-surface\)/u,
    );
    const content = rule(".sheet__content");
    expect(content).toMatch(/overflow-y:\s*auto/u);
    expect(content).toContain("var(--safe-bottom)");
    expect(content).toContain("var(--safe-left)");
    expect(content).toContain("var(--safe-right)");
    expect(rule(".sheet__header")).toContain("var(--safe-top)");
    expect(rule(".sheet__header")).toContain("var(--safe-left)");
    expect(rule(".sheet__header")).toContain("var(--safe-right)");
    expect(rule(".sheet__title")).toMatch(
      /font-family:\s*var\(--font-display\)/u,
    );
    expect(rule(".sheet__close")).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(rule(".sheet__close")).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(rule(".sheet__close")).toMatch(/transition:/u);
    expect(rule(".sheet__close:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(COMPONENTS_CSS).toMatch(/@keyframes sheet-in\s*\{/u);
    expect(COMPONENTS_CSS).toMatch(/@keyframes backdrop-in\s*\{/u);
    expect(COMPONENTS_CSS).toMatch(
      /\.theme-menu\s*\{[^}]*background-color:\s*var\(--menu-bg\)/su,
    );
  });

  it("оформляет вкладки, бейджи, поиск, волну и инлайн-подтверждение из токенов", () => {
    const tabsList = rule(".tabs__list");
    expect(tabsList).toMatch(/border-radius:\s*var\(--radius-pill\)/u);
    expect(tabsList).toMatch(/background:\s*var\(--card-shadow-bg\)/u);
    const tab = rule(".tabs__tab");
    expect(tab).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(tab).toMatch(/transition:[\s\S]*var\(--motion-state\)/u);
    expect(tab).toMatch(/border-radius:\s*var\(--radius-pill\)/u);
    expect(tab).toMatch(/font-family:\s*var\(--font-body\)/u);
    expect(rule('.tabs__tab[aria-selected="true"]')).toMatch(
      /background:\s*var\(--surface-elevated\)/u,
    );
    expect(rule('.tabs__tab[aria-selected="true"]')).toMatch(
      /border-color:\s*var\(--badge-border\)/u,
    );
    expect(rule(".tabs__tab:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(rule(".tabs__panel[hidden]")).toMatch(/display:\s*none/u);

    expect(rule(".badge")).toMatch(/border-radius:\s*var\(--radius-pill\)/u);
    expect(rule(".badge")).toMatch(/font-variant-numeric:\s*tabular-nums/u);
    for (const tone of BADGE_TONES) {
      expect(rule(`.badge--${tone}`), tone).toMatch(/background:/u);
    }
    expect(rule(".badge--active")).toMatch(/background:\s*var\(--badge-bg\)/u);
    expect(rule(".badge--active")).toMatch(/color:\s*var\(--badge-ink\)/u);
    expect(rule(".status-badge__dot")).toMatch(
      /border-radius:\s*var\(--radius-pill\)/u,
    );

    const clear = rule(".search-field__clear");
    expect(clear).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(clear).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(rule(".search-field__clear:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    const searchInput = rule(".search-field__input");
    expect(searchInput).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(searchInput).toMatch(/border-radius:\s*var\(--radius-pill\)/u);
    expect(searchInput).toMatch(/background:\s*var\(--card-shadow-bg\)/u);
    expect(searchInput).toMatch(/font-family:\s*var\(--font-body\)/u);
    expect(searchInput).toMatch(/transition:[\s\S]*var\(--motion-state\)/u);
    expect(rule(".search-field__input:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );

    expect(COMPONENTS_CSS).toMatch(/@keyframes wavePulse\s*\{/u);
    expect(rule(".waveform__bar")).toMatch(
      /animation:\s*wavePulse var\(--motion-wave\)/u,
    );
    expect(rule(".waveform--static .waveform__bar")).toMatch(
      /animation:\s*none/u,
    );

    const inlineConfirm = rule(".inline-confirm");
    expect(inlineConfirm).toMatch(/border:\s*1px solid var\(--danger\)/u);
    expect(inlineConfirm).toMatch(/border-radius:\s*var\(--radius-lg\)/u);
    expect(inlineConfirm).toMatch(
      /background:\s*var\(--danger-soft\)/u,
    );
    expect(rule(".inline-confirm__actions > .button")).toMatch(
      /flex:\s*1 1 auto/u,
    );
  });

  it("гасит движение новых компонентов при prefers-reduced-motion", () => {
    const reduced = COMPONENTS_CSS.slice(
      COMPONENTS_CSS.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(reduced).toContain(".sheet__panel");
    expect(reduced).toContain(".sheet__backdrop");
    expect(reduced).toContain(".waveform__bar");
    expect(reduced).toContain(".tabs__tab:active:not(:disabled)");
    expect(reduced).toContain(".search-field__clear:active:not(:disabled)");
    expect(reduced).toContain(".inline-confirm");
    expect(reduced).toMatch(/animation:\s*none/u);
    expect(reduced).toMatch(/transform:\s*none/u);
    expect(reduced).toMatch(
      /\.waveform__bar[\s\S]*?\{[^}]*animation:\s*none/u,
    );
  });
});
