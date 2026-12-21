import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LampProvider } from "../theme/context";
import { LAMP_STORAGE_KEY } from "../theme/lamp";
import { LampToggle } from "./LampToggle";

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

describe("LampToggle: переключатель лампы", () => {
  it("показывает иконку и подпись, по умолчанию daylight, переключает data-lamp и aria-pressed без сети", () => {
    const originalFetch = globalThis.fetch;
    const fetchSpy = vi.fn<typeof fetch>(() =>
      Promise.reject(new Error("сеть не должна вызываться")),
    );
    globalThis.fetch = fetchSpy;

    try {
      render(
        <LampProvider>
          <LampToggle />
        </LampProvider>,
      );

      const toggle = screen.getByRole("button", {
        name: "Переключить свет лампы",
      });
      expect(toggle).toHaveTextContent("Лампа");
      expect(toggle).toHaveAttribute("aria-pressed", "false");
      expect(toggle).toHaveClass("lamp-toggle", "theme-desk-btn");
      expect(toggle).not.toHaveClass("lamp-toggle-on");
      const icon = toggle.querySelector(".lamp-toggle__icon");
      expect(icon).not.toBeNull();
      expect(icon).toHaveClass("theme-desk-icon");
      expect(icon).toHaveAttribute("aria-hidden", "true");
      expect(icon).toHaveAttribute("data-icon", "lamp");
      expect(document.documentElement).toHaveAttribute("data-lamp", "daylight");

      fireEvent.click(toggle);

      expect(toggle).toHaveAttribute("aria-pressed", "true");
      expect(document.documentElement).toHaveAttribute("data-lamp", "evening");
      expect(toggle).toHaveClass("lamp-toggle-on");
      expect(toggle).not.toHaveClass("theme-desk-btn");
      expect(icon).toHaveClass("theme-desk-icon");
      expect(sessionStorage.getItem(LAMP_STORAGE_KEY)).toBe("evening");

      fireEvent.click(toggle);

      expect(toggle).toHaveAttribute("aria-pressed", "false");
      expect(document.documentElement).toHaveAttribute("data-lamp", "daylight");
      expect(toggle).toHaveClass("theme-desk-btn");
      expect(toggle).not.toHaveClass("lamp-toggle-on");
      expect(sessionStorage.getItem(LAMP_STORAGE_KEY)).toBe("daylight");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("задаёт зону нажатия ≥44×44 px, видимый фокус, обычную и вечернюю иконку", () => {
    const toggle = rule(".lamp-toggle");
    expect(toggle).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(toggle).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(toggle).toMatch(/border-radius:\s*var\(--radius-pill\)/u);
    expect(rule(".lamp-toggle:focus-visible")).toMatch(
      /outline:\s*var\(--focus-ring\)/u,
    );
    expect(rule('.lamp-toggle[aria-pressed="true"]')).toMatch(
      /border-color:\s*var\(--lamp-border\)/u,
    );
    const toggleOn = rule(".lamp-toggle-on");
    expect(toggleOn).toMatch(/background-color:\s*var\(--lamp-toggle-on-bg\)/u);
    expect(toggleOn).toMatch(/border-color:\s*var\(--lamp-toggle-on-border\)/u);
    const iconRule = rule(".theme-desk-icon");
    expect(iconRule).toMatch(/color:\s*var\(--ink\)/u);
    expect(iconRule).toMatch(/fill:\s*none/u);
    const eveningFlame = rule(".lamp-toggle-on .theme-desk-icon");
    expect(eveningFlame).toMatch(/color:\s*var\(--accent\)/u);
    expect(eveningFlame).toMatch(/fill:\s*var\(--accent\)/u);
    const eveningSelector = rule(
      ':root[data-lamp="evening"] .lamp-toggle .theme-desk-icon',
    );
    expect(eveningSelector).toMatch(/fill:\s*var\(--accent\)/u);
    expect(rule(".theme-desk-btn")).toMatch(
      /background-color:\s*var\(--btn-shadow-bg\)/u,
    );
  });
});
