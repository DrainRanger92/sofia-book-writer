import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState, type ReactNode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  ConfirmBar,
  Icon,
  OfflineBanner,
  OFFLINE_BANNER_TEXT,
  Overlay,
  Sheet,
  ToastHost,
  TOAST_ACTION_DURATION_MS,
  TOAST_DURATION_MS,
  TOAST_SERVICE_DURATION_MS,
  Waveform,
  resolveToastDuration,
  type IconName,
} from "./index";

const COMPONENTS_CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");
const TOKENS_CSS = readFileSync(
  join(import.meta.dirname, "../styles/tokens.css"),
  "utf8",
);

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

const REDUCED_MOTION = COMPONENTS_CSS.slice(
  COMPONENTS_CSS.indexOf("@media (prefers-reduced-motion: reduce)"),
);

function SheetHarness(): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Открыть лист
      </button>
      <Sheet
        open={open}
        title="Новая запись"
        onClose={() => setOpen(false)}
      >
        <p>Текст шторки</p>
        <button type="button">Действие в шторке</button>
      </Sheet>
    </div>
  );
}

describe("Sheet и Overlay «Стола»", () => {
  it("открывается диалогом с aria, блокирует прокрутку, закрывается кнопкой/Escape/фоном и возвращает фокус", async () => {
    render(<SheetHarness />);
    expect(screen.queryByRole("dialog")).toBeNull();
    const trigger = screen.getByRole("button", { name: "Открыть лист" });
    trigger.focus();
    await userEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Новая запись" });
    expect(dialog).toHaveClass("sheet__panel", "theme-menu");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy ?? "")).toHaveTextContent(
      "Новая запись",
    );
    expect(document.body.style.overflow).toBe("hidden");
    const close = within(dialog).getByRole("button", { name: "Закрыть" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(close).toHaveFocus();

    const action = within(dialog).getByRole("button", {
      name: "Действие в шторке",
    });
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(action).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(close).toHaveFocus();

    await userEvent.click(close);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(trigger).toHaveFocus();

    await userEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Новая запись" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(trigger).toHaveFocus();

    await userEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Новая запись" })).toBeInTheDocument();
    const backdrop = document.querySelector(".sheet__backdrop");
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as Element);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(trigger).toHaveFocus();
  });

  it("Overlay использует тот же контракт BottomSheet и закрывает кнопкой", async () => {
    const onClose = vi.fn();
    render(
      <Overlay open title="Поиск" onClose={onClose}>
        <p>Поле поиска</p>
      </Overlay>,
    );
    const dialog = screen.getByRole("dialog", { name: "Поиск" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-labelledby");
    const close = screen.getByRole("button", { name: "Закрыть" });
    expect(close).toBeInTheDocument();
    await userEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("держит радиус 24 px, зону закрытия ≥44×44, safe-area и токены движения", () => {
    expect(TOKENS_CSS).toMatch(/--radius-xl:\s*24px/u);
    expect(TOKENS_CSS).toMatch(/--radius-sheet:\s*24px/u);
    expect(TOKENS_CSS).toMatch(/--tap-min:\s*44px/u);

    const panel = rule(".sheet__panel");
    expect(panel).toMatch(
      /border-radius:\s*var\(--radius-xl\) var\(--radius-xl\) 0 0/u,
    );
    expect(panel).toMatch(
      /animation:\s*sheet-in var\(--motion-surface\) var\(--ease-surface\)/u,
    );
    expect(rule(".sheet__panel:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(rule(".sheet__backdrop")).toMatch(
      /animation:\s*backdrop-in var\(--motion-surface\) var\(--ease-surface\)/u,
    );
    const close = rule(".sheet__close");
    expect(close).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(close).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(close).toMatch(/transition:[\s\S]*var\(--motion-state\)/u);
    expect(rule(".sheet__close:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    for (const edge of ["top", "left", "right"]) {
      expect(rule(".sheet__header")).toContain(`var(--safe-${edge})`);
    }
    for (const edge of ["left", "right", "bottom"]) {
      expect(rule(".sheet__content")).toContain(`var(--safe-${edge})`);
    }
    expect(rule(".sheet")).toMatch(/z-index:\s*var\(--z-sheet\)/u);
  });
});

describe("ConfirmBar «Стола»", () => {
  it("показывает текст и две кнопки, danger-вариант и блокировку на время запроса", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(
      <ConfirmBar
        message="Сохранить изменения?"
        confirmLabel="Сохранить"
        cancelLabel="Не сохранять"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    const group = screen.getByRole("group", { name: "Сохранить изменения?" });
    expect(group).toHaveClass("confirm-bar");
    expect(group).not.toHaveClass("confirm-bar--danger");
    expect(screen.getByText("Сохранить изменения?")).toHaveClass(
      "confirm-bar__text",
    );
    const cancel = screen.getByRole("button", { name: "Не сохранять" });
    const confirm = screen.getByRole("button", { name: "Сохранить" });
    expect(cancel).toHaveClass(
      "desk-button",
      "desk-button--ghost",
      "confirm-bar__button",
    );
    expect(confirm).toHaveClass("desk-button", "confirm-bar__button");
    expect(confirm).not.toHaveClass("desk-button--danger");
    await userEvent.click(confirm);
    await userEvent.click(cancel);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);

    rerender(
      <ConfirmBar
        message="Удалить «Глава 1»?"
        confirmLabel="Удалить"
        tone="danger"
        pending
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    const dangerGroup = screen.getByRole("group", { name: "Удалить «Глава 1»?" });
    expect(dangerGroup).toHaveClass("confirm-bar", "confirm-bar--danger");
    const dangerConfirm = screen.getByRole("button", { name: "Удалить" });
    expect(dangerConfirm).toHaveClass(
      "desk-button",
      "desk-button--danger",
      "confirm-bar__button",
    );
    expect(dangerConfirm).toBeDisabled();
    expect(dangerConfirm).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Отмена" })).toBeDisabled();
    fireEvent.click(dangerConfirm);
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("оформлен токенами «Рукописи»: поверхности, danger, safe-area, перенос и зоны ≥44 px", () => {
    const bar = rule(".confirm-bar");
    expect(bar).toMatch(/background-color:\s*var\(--surface-2\)/u);
    expect(bar).toMatch(/border:\s*1px solid var\(--line-strong\)/u);
    expect(bar).toMatch(/border-radius:\s*var\(--radius-cloud\)/u);
    expect(bar).toMatch(/color:\s*var\(--ink\)/u);
    expect(bar).toMatch(/box-shadow:\s*var\(--shadow-lg\)/u);
    expect(bar).toContain("var(--safe-bottom)");
    expect(bar).toContain("var(--safe-left)");
    expect(bar).toContain("var(--safe-right)");
    expect(bar).toMatch(/animation:[\s\S]*var\(--transition-base\)/u);
    expect(rule(".confirm-bar--danger")).toMatch(
      /border-color:\s*var\(--danger\)/u,
    );
    const text = rule(".confirm-bar__text");
    expect(text).toMatch(/font-family:\s*var\(--font-body\)/u);
    expect(text).toMatch(/text-wrap:\s*pretty/u);
    expect(text).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(rule(".confirm-bar__actions")).toMatch(/flex-wrap:\s*wrap/u);
    const button = rule(".confirm-bar__button");
    expect(button).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(button).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(rule(".desk-button:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
  });
});

describe("ToastHost «Стола»", () => {
  it("показывает тёмную пилюлю над кнопками, role=status/alert и действие «Отменить»", async () => {
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    const { unmount } = render(
      <ToastHost
        toast={{
          id: "undo",
          text: "Глава поправлена",
          onAction,
        }}
        onDismiss={onDismiss}
      />,
    );
    const host = document.querySelector(".toast-host");
    expect(host).not.toBeNull();
    const pill = screen.getByRole("status");
    expect(pill).toHaveClass("desk-toast", "toast-host__toast");
    expect(pill).toHaveTextContent("Глава поправлена");
    expect(pill).toHaveAttribute("aria-live", "polite");
    const action = screen.getByRole("button", { name: "Отменить" });
    expect(action).toHaveClass("desk-toast__action");
    expect(action.tagName).toBe("BUTTON");
    await userEvent.click(action);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith("undo");
    unmount();

    render(<ToastHost toast={{ id: "err", text: "Не удалось сохранить", tone: "error" }} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Не удалось сохранить");
    expect(alert).toHaveAttribute("aria-live", "assertive");
    expect(screen.queryByRole("button", { name: "Отменить" })).toBeNull();

    const { container } = render(<ToastHost toast={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("держит таймеры 2,2 с / 3,2 с / 6,5 с, очищает их при смене тоста и размонтировании", () => {
    expect(TOAST_DURATION_MS).toBe(2200);
    expect(TOAST_SERVICE_DURATION_MS).toBe(3200);
    expect(TOAST_ACTION_DURATION_MS).toBe(6500);
    expect(resolveToastDuration({ id: "a", text: "Обычный" })).toBe(2200);
    expect(
      resolveToastDuration({ id: "b", text: "Служебный", tone: "service" }),
    ).toBe(3200);
    expect(
      resolveToastDuration({ id: "c", text: "С действием", onAction: () => undefined }),
    ).toBe(6500);
    expect(
      resolveToastDuration({ id: "d", text: "Свой", durationMs: 1234 }),
    ).toBe(1234);

    vi.useFakeTimers();
    try {
      const onDismiss = vi.fn();
      const view = render(
        <ToastHost
          toast={{ id: "info", text: "Лист в «Листах»" }}
          onDismiss={onDismiss}
        />,
      );
      act(() => {
        vi.advanceTimersByTime(TOAST_DURATION_MS - 1);
      });
      expect(onDismiss).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(onDismiss).toHaveBeenLastCalledWith("info");

      onDismiss.mockClear();
      view.rerender(
        <ToastHost
          toast={{ id: "service", text: "Отправлено в чат", tone: "service" }}
          onDismiss={onDismiss}
        />,
      );
      act(() => {
        vi.advanceTimersByTime(TOAST_SERVICE_DURATION_MS - 1);
      });
      expect(onDismiss).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(onDismiss).toHaveBeenLastCalledWith("service");

      onDismiss.mockClear();
      view.rerender(
        <ToastHost
          toast={{ id: "action", text: "Глава поправлена", onAction: () => undefined }}
          onDismiss={onDismiss}
        />,
      );
      act(() => {
        vi.advanceTimersByTime(TOAST_ACTION_DURATION_MS - 1);
      });
      expect(onDismiss).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(onDismiss).toHaveBeenLastCalledWith("action");

      // Смена тоста до срабатывания снимает прошлый таймер.
      onDismiss.mockClear();
      view.rerender(
        <ToastHost
          toast={{ id: "stale", text: "Старый", onAction: () => undefined }}
          onDismiss={onDismiss}
        />,
      );
      view.rerender(
        <ToastHost
          toast={{ id: "fresh", text: "Новый" }}
          onDismiss={onDismiss}
        />,
      );
      act(() => {
        vi.advanceTimersByTime(TOAST_ACTION_DURATION_MS);
      });
      expect(onDismiss).toHaveBeenCalledTimes(1);
      expect(onDismiss).toHaveBeenCalledWith("fresh");

      // Размонтирование очищает оставшийся таймер.
      onDismiss.mockClear();
      view.rerender(
        <ToastHost
          toast={{ id: "pending", text: "Ожидает", onAction: () => undefined }}
          onDismiss={onDismiss}
        />,
      );
      view.unmount();
      expect(vi.getTimerCount()).toBe(0);
      act(() => {
        vi.advanceTimersByTime(TOAST_ACTION_DURATION_MS * 2);
      });
      expect(onDismiss).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("действие «Отменить» снимает таймер и вызывает обработчики один раз", () => {
    vi.useFakeTimers();
    try {
      const onAction = vi.fn();
      const onDismiss = vi.fn();
      const view = render(
        <ToastHost
          toast={{ id: "undo", text: "Лист прикреплён", onAction }}
          onDismiss={onDismiss}
        />,
      );
      expect(vi.getTimerCount()).toBe(1);
      fireEvent.click(screen.getByRole("button", { name: "Отменить" }));
      expect(onAction).toHaveBeenCalledTimes(1);
      expect(onDismiss).toHaveBeenCalledTimes(1);
      expect(onDismiss).toHaveBeenCalledWith("undo");
      expect(vi.getTimerCount()).toBe(0);
      act(() => {
        vi.advanceTimersByTime(TOAST_ACTION_DURATION_MS);
      });
      expect(onDismiss).toHaveBeenCalledTimes(1);
      view.unmount();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("оформлен токенами «Рукописи»: тёмная пилюля, подчёркнутая кнопка, safe-area и перенос", () => {
    const host = rule(".toast-host");
    expect(host).toContain("var(--safe-bottom)");
    expect(host).toContain("var(--safe-left)");
    expect(host).toContain("var(--safe-right)");
    expect(host).toMatch(/max-width:[\s\S]*var\(--content-max\)/u);
    const pill = rule(".desk-toast");
    expect(pill).toMatch(/background-color:\s*var\(--ink\)/u);
    expect(pill).toMatch(/color:\s*var\(--bg\)/u);
    expect(pill).toMatch(/border-radius:\s*var\(--radius-cloud\)/u);
    expect(pill).toMatch(/text-wrap:\s*pretty/u);
    expect(pill).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(pill).toMatch(/animation:[\s\S]*var\(--transition-base\)/u);
    const action = rule(".desk-toast__action");
    expect(action).toMatch(/text-decoration:\s*underline/u);
    expect(action).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(action).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(action).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(rule(".desk-toast__action:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(rule(".desk-toast__text")).toMatch(/text-wrap:\s*pretty/u);
    expect(rule(".desk-toast__text")).toMatch(/overflow-wrap:\s*anywhere/u);
  });
});

describe("OfflineBanner «Стола»", () => {
  it("показывает точный текст плашки с role=status и скрывается при visible=false", () => {
    expect(OFFLINE_BANNER_TEXT).toBe(
      "Нет сети · всё сохраняется локально и отправится позже",
    );
    const { rerender } = render(<OfflineBanner />);
    const status = screen.getByRole("status");
    expect(status).toHaveClass("offline-banner");
    expect(status).toHaveTextContent(
      "Нет сети · всё сохраняется локально и отправится позже",
    );
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(screen.queryByRole("alert")).toBeNull();

    rerender(<OfflineBanner visible={false} />);
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<OfflineBanner className="desk-pill" />);
    expect(screen.getByRole("status")).toHaveClass("offline-banner", "desk-pill");
  });

  it("оформлена токенами «Рукописи», safe-area и переносом длинного текста", () => {
    const banner = rule(".offline-banner");
    expect(banner).toContain("var(--safe-top)");
    expect(banner).toContain("var(--safe-left)");
    expect(banner).toContain("var(--safe-right)");
    expect(banner).toMatch(/background-color:\s*var\(--surface\)/u);
    expect(banner).toMatch(/color:\s*var\(--ink\)/u);
    expect(banner).toMatch(/border:\s*1px solid var\(--line-strong\)/u);
    expect(banner).toMatch(/border-radius:\s*var\(--radius-sm\)/u);
    expect(banner).toMatch(/font-size:\s*var\(--font-size-min\)/u);
    expect(banner).toMatch(/text-align:\s*center/u);
    expect(banner).toMatch(/text-wrap:\s*pretty/u);
    expect(banner).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(banner).toMatch(/animation:[\s\S]*var\(--transition-base\)/u);
  });
});

describe("Waveform «Стола» на 14 полос", () => {
  it("рисует 14 полос, скрыта от скринридеров и поддерживает паузу и статику", () => {
    const { container } = render(
      <>
        <Waveform />
        <Waveform active paused />
        <Waveform active={false} />
        <Waveform bars={5} />
      </>,
    );
    const waveforms = container.querySelectorAll(".waveform");
    expect(waveforms).toHaveLength(4);

    const active = waveforms[0];
    expect(active).toHaveAttribute("aria-hidden", "true");
    expect(active).not.toHaveAttribute("data-paused");
    expect(active).toHaveClass(
      "waveform",
      "desk-wave",
      "wave-recording",
      "desk-wave--recording",
    );
    expect(active?.querySelectorAll(".desk-wave__bar")).toHaveLength(14);
    expect(active?.querySelector(".desk-wave__bar")).toHaveClass(
      "waveform__bar",
      "desk-wave__bar",
      "wave-bar",
    );

    const paused = waveforms[1];
    expect(paused).toHaveAttribute("aria-hidden", "true");
    expect(paused).toHaveAttribute("data-paused", "true");
    expect(paused).toHaveClass(
      "desk-wave",
      "desk-wave--recording",
      "desk-wave--paused",
      "waveform--paused",
    );

    const inactive = waveforms[2];
    expect(inactive).toHaveClass("waveform", "desk-wave", "waveform--static");
    expect(inactive).not.toHaveClass("wave-recording");
    expect(inactive?.querySelectorAll(".desk-wave__bar")).toHaveLength(14);

    const custom = waveforms[3];
    expect(custom?.querySelectorAll(".desk-wave__bar")).toHaveLength(5);
  });

  it("держит 14 полос CSS, паузу animation-play-state и статику в reduced-motion", () => {
    for (let bar = 1; bar <= 14; bar += 1) {
      expect(COMPONENTS_CSS).toContain(
        `.desk-wave__bar:nth-child(${bar})`,
      );
    }
    expect(COMPONENTS_CSS).not.toMatch(/\.desk-wave__bar:nth-child\(15\)/u);
    expect(rule(".desk-wave--recording .desk-wave__bar")).toMatch(
      /animation:\s*wave var\(--motion-wave\) var\(--ease-motion\) infinite alternate/u,
    );
    const pausedRule =
      /\.desk-wave--paused \.desk-wave__bar,\s*\.desk-wave\.is-paused \.desk-wave__bar,\s*\.desk-wave\[data-paused="true"\] \.desk-wave__bar\s*\{([^}]*)\}/u.exec(
        COMPONENTS_CSS,
      );
    expect(pausedRule?.[1]).toMatch(/animation-play-state:\s*paused/u);
    expect(rule(".desk-wave__bar")).toMatch(
      /background-color:\s*currentColor/u,
    );
    expect(REDUCED_MOTION).toContain(".desk-wave__bar");
    expect(REDUCED_MOTION).toMatch(
      /\.desk-wave__bar\s*\{[^}]*animation:\s*none/su,
    );
    expect(REDUCED_MOTION).toMatch(
      /\.desk-wave__bar\s*\{[^}]*opacity:\s*0\.85/su,
    );
  });
});

const DESK_ICON_NAMES: readonly IconName[] = [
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
];

describe("Icon: инлайновые SVG макета «Стол»", () => {
  it("содержит все имена макета и каждую декоративную иконку с aria-hidden и focusable=false", () => {
    const { container } = render(
      <div>
        {DESK_ICON_NAMES.map((name) => (
          <Icon key={name} name={name} />
        ))}
      </div>,
    );
    for (const name of DESK_ICON_NAMES) {
      const svg = container.querySelector(`[data-icon="${name}"]`);
      expect(svg, name).not.toBeNull();
      expect(svg?.tagName.toLowerCase(), name).toBe("svg");
      expect(svg).toHaveClass("icon");
      expect(svg).toHaveAttribute("aria-hidden", "true");
      expect(svg).toHaveAttribute("focusable", "false");
      expect(svg?.getAttribute("viewBox"), name).toBe("0 0 24 24");
      expect(svg?.querySelector("path, circle"), name).not.toBeNull();
      expect(svg?.querySelector("use, image, text"), name).toBeNull();
      const markup = svg?.outerHTML ?? "";
      expect(markup, name).not.toMatch(/https?:|url\(|@import/u);
      expect(markup, name).not.toMatch(/font-family|font-face/u);
    }
  });

  it("уточняет SVG макета: лампа/пламя, лупа, микрофон, корзина, отправка, ручка, крестик, книги/лист, search_off", () => {
    const { container } = render(
      <div>
        <Icon name="lamp" />
        <Icon name="flame" />
        <Icon name="search" />
        <Icon name="mic" />
        <Icon name="delete" />
        <Icon name="send" />
        <Icon name="export" />
        <Icon name="edit" />
        <Icon name="drag_indicator" />
        <Icon name="close" />
        <Icon name="book" />
        <Icon name="sheet" />
        <Icon name="search_off" />
        <Icon name="chevron_down" />
        <Icon name="chevron_up" />
        <Icon name="chevron_left" />
        <Icon name="chevron_right" />
        <Icon name="add" />
      </div>,
    );
    const count = (name: IconName, selector: string): number =>
      container.querySelectorAll(`[data-icon="${name}"] ${selector}`).length;
    expect(count("lamp", "path")).toBeGreaterThanOrEqual(3);
    expect(count("flame", "path")).toBe(1);
    expect(count("search", "circle")).toBe(1);
    expect(count("search", "path")).toBe(1);
    expect(count("mic", "path")).toBeGreaterThanOrEqual(3);
    expect(count("delete", "path")).toBeGreaterThanOrEqual(4);
    expect(count("send", "path")).toBe(2);
    expect(count("export", "path")).toBe(3);
    expect(count("edit", "path")).toBe(2);
    expect(count("drag_indicator", "circle")).toBe(6);
    expect(count("close", "path")).toBe(2);
    expect(count("book", "path")).toBeGreaterThanOrEqual(3);
    expect(count("sheet", "path")).toBeGreaterThanOrEqual(4);
    expect(count("search_off", "path")).toBe(2);
    expect(count("chevron_down", "path")).toBe(1);
    expect(count("chevron_up", "path")).toBe(1);
    expect(count("chevron_left", "path")).toBe(1);
    expect(count("chevron_right", "path")).toBe(1);
    expect(count("add", "path")).toBe(2);
  });
});

describe("границы и общие токены примитивов «Стола»", () => {
  it("компоненты презентационные: без API, innerHTML, внешних ресурсов и шрифтов", () => {
    const dir = import.meta.dirname;
    for (const name of [
      "Sheet.tsx",
      "ConfirmBar.tsx",
      "ToastHost.tsx",
      "OfflineBanner.tsx",
      "Waveform.tsx",
      "Icon.tsx",
    ]) {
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

  it("переходы 150–300 ms, чипы ≥36 px, интерактивные зоны ≥44×44 px и reduced-motion для новых классов", () => {
    expect(TOKENS_CSS).toMatch(/--motion-state:\s*150ms/u);
    expect(TOKENS_CSS).toMatch(/--motion-surface:\s*220ms/u);
    expect(TOKENS_CSS).toMatch(/--transition-slow:\s*300ms/u);
    expect(TOKENS_CSS).toMatch(/--tap-chip:\s*36px/u);
    expect(rule(".desk-pill")).toMatch(/min-height:\s*var\(--tap-chip\)/u);
    expect(rule(".desk-pill")).toMatch(/min-width:\s*var\(--tap-min\)/u);

    for (const selector of [".confirm-bar", ".offline-banner"]) {
      const body = rule(selector);
      expect(body, selector).not.toMatch(/\b\d+(?:\.\d+)?m?s\b/u);
      expect(body, selector).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/iu);
    }
    expect(rule(".confirm-bar")).toMatch(/var\(--transition-base\)/u);
    expect(rule(".offline-banner")).toMatch(/var\(--transition-base\)/u);

    expect(REDUCED_MOTION).toContain(".confirm-bar");
    expect(REDUCED_MOTION).toContain(".offline-banner");
    expect(REDUCED_MOTION).toContain(".desk-toast");
    expect(REDUCED_MOTION).toMatch(/animation:\s*none/u);
  });
});
