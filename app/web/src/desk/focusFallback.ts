/**
 * Доступный запасной фокус для шторок и оверлеев «Стола» (T-024, T-027).
 *
 * Единый список фокусируемых элементов и fallback, если триггер и явный
 * кандидат больше не в DOM: первый видимый фокусируемый элемент `main` или
 * заголовок. Используется `DeskOverlayStack` и `useReturnFocus`, чтобы не
 * дублировать правила.
 */
export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/** Доступный фокус, если триггер и явный fallback больше не в DOM. */
export function focusAvailableFallback(): void {
  if (typeof document === "undefined") {
    return;
  }
  const root =
    document.querySelector<HTMLElement>("main, [role='main']") ?? document.body;
  const candidate = Array.from(
    root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).find(
    (element) =>
      element.closest("[hidden]") === null &&
      element.closest('[aria-hidden="true"]') === null,
  );
  if (candidate) {
    candidate.focus();
    return;
  }
  const heading = root.querySelector<HTMLElement>(
    "h1, h2, h3, [role='heading']",
  );
  if (heading) {
    if (!heading.hasAttribute("tabindex")) {
      heading.setAttribute("tabindex", "-1");
    }
    heading.focus();
  }
}
