import type { ReactNode } from "react";

/** Встроенные декоративные иконки дизайн-системы (без внешних шрифтов и URL). */
export type IconName =
  | "menu"
  | "lamp"
  | "flame"
  | "mic"
  | "edit"
  | "pencil"
  | "export"
  | "share"
  | "close"
  | "back"
  | "arrow_forward"
  | "arrow_up"
  | "arrow_down"
  | "search"
  | "delete"
  | "check"
  | "book"
  | "books"
  | "drafts"
  | "sheet"
  | "toc"
  | "drag_indicator"
  | "drag_handle"
  | "chevron_right"
  | "chevron_left"
  | "chevron_down"
  | "chevron_up"
  | "auto_fix_high"
  | "ios_share"
  | "send"
  | "add"
  | "search_off"
  | "article"
  | "edit_note"
  | "library_books"
  | "wb_incandescent"
  | "light_mode"
  | "clear";

export interface IconProps {
  name: IconName;
  className?: string | undefined;
}

/**
 * Инлайновая SVG-иконка макета «Рукопись». Декоративная: скрыта от
 * скринридеров (`aria-hidden="true"`), не попадает в порядок табуляции
 * (`focusable="false"`) и наследует цвет и размер шрифта через
 * `currentColor`/`1em`. Внешние источники, шрифты и `use`/`image` не
 * используются; старые имена и разметка экранов сохранены.
 */
export function Icon({ name, className }: IconProps): ReactNode {
  const classes = ["icon", className ?? ""]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <svg
      className={classes}
      data-icon={name}
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {renderPaths(name)}
    </svg>
  );
}

function renderPaths(name: IconName): ReactNode {
  switch (name) {
    case "menu":
      return (
        <>
          <path d="M4 7h16" />
          <path d="M4 12h16" />
          <path d="M4 17h16" />
        </>
      );
    case "lamp":
      return (
        <>
          <path d="M12 3c1.5 1.9 2.1 3.2 2.1 4.4a2.1 2.1 0 0 1-4.2 0C9.9 6.2 10.5 4.9 12 3Z" />
          <path d="M8.5 10.5h7v7.5a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5Z" />
          <path d="M10 10.5V9M14 10.5V9" />
        </>
      );
    case "flame":
      return (
        <path d="M12 3c1.5 1.9 2.1 3.2 2.1 4.4a2.1 2.1 0 0 1-4.2 0C9.9 6.2 10.5 4.9 12 3Z" />
      );
    case "mic":
      return (
        <>
          <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z" />
          <path d="M19 12a7 7 0 0 1-14 0" />
          <path d="M12 19v2" />
        </>
      );
    case "edit":
    case "pencil":
      return (
        <>
          <path d="M4 20h4L19 9l-4-4L4 16v4z" />
          <path d="M13 7l4 4" />
        </>
      );
    case "export":
    case "share":
    case "ios_share":
      return (
        <>
          <path d="M12 16V4" />
          <path d="M8 8l4-4 4 4" />
          <path d="M4 14v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5" />
        </>
      );
    case "close":
    case "clear":
      return (
        <>
          <path d="M6 6l12 12" />
          <path d="M18 6L6 18" />
        </>
      );
    case "back":
      return (
        <>
          <path d="M19 12H5" />
          <path d="M11 6l-6 6 6 6" />
        </>
      );
    case "arrow_forward":
      return (
        <>
          <path d="M5 12h14" />
          <path d="M13 6l6 6-6 6" />
        </>
      );
    case "arrow_up":
      return (
        <>
          <path d="M12 19V5" />
          <path d="M6 11l6-6 6 6" />
        </>
      );
    case "arrow_down":
      return (
        <>
          <path d="M12 5v14" />
          <path d="M6 13l6 6 6-6" />
        </>
      );
    case "search":
      return (
        <>
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </>
      );
    case "delete":
      return (
        <>
          <path d="M4 7h16" />
          <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
          <path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13" />
          <path d="M10 11v6" />
          <path d="M14 11v6" />
        </>
      );
    case "check":
      return <path d="M5 12l5 5L20 7" />;
    case "book":
      return (
        <>
          <path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5z" />
          <path d="M6 19h13" />
          <path d="M8 7h7" />
        </>
      );
    case "books":
    case "library_books":
      return (
        <>
          <path d="M5 4h4v16H5z" />
          <path d="M10 4h4v16h-4z" />
          <path d="M15 5l3.5 1-4 15-3.5-1" />
        </>
      );
    case "drafts":
      return (
        <>
          <path d="M7 3h7l5 5v13H7z" />
          <path d="M14 3v5h5" />
          <path d="M9 13h7" />
          <path d="M9 17h5" />
        </>
      );
    case "sheet":
    case "article":
      return (
        <>
          <path d="M6 3h9l4 4v14H6z" />
          <path d="M15 3v4h4" />
          <path d="M9 12h7" />
          <path d="M9 16h5" />
        </>
      );
    case "toc":
      return (
        <>
          <path d="M4 6h2" />
          <path d="M9 6h11" />
          <path d="M4 12h2" />
          <path d="M9 12h11" />
          <path d="M4 18h2" />
          <path d="M9 18h11" />
        </>
      );
    case "drag_indicator":
    case "drag_handle":
      return (
        <>
          <circle cx="9" cy="6" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="15" cy="6" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="9" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="15" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="9" cy="18" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="15" cy="18" r="1.6" fill="currentColor" stroke="none" />
        </>
      );
    case "chevron_right":
      return <path d="M9 6l6 6-6 6" />;
    case "chevron_left":
      return <path d="M15 6l-6 6 6 6" />;
    case "chevron_down":
      return <path d="M6 9l6 6 6-6" />;
    case "chevron_up":
      return <path d="M6 15l6-6 6 6" />;
    case "auto_fix_high":
      return (
        <>
          <path d="M4 20l10-10" />
          <path d="M13 6l5 5" />
          <path d="M18 3v4" />
          <path d="M16 5h4" />
          <path d="M7 4v3" />
          <path d="M5.5 5.5h3" />
        </>
      );
    case "send":
      return (
        <>
          <path d="M21 3L10 14" />
          <path d="M21 3l-7 18-4-7-7-4Z" />
        </>
      );
    case "add":
      return (
        <>
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </>
      );
    case "search_off":
      return (
        <>
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
          <path d="M8 8l6 6" />
        </>
      );
    case "edit_note":
      return (
        <>
          <path d="M4 20h4L19 9l-4-4L4 16v4z" />
          <path d="M13 7l4 4" />
          <path d="M4 4h11" />
        </>
      );
    case "wb_incandescent":
      return renderPaths("lamp");
    case "light_mode":
      return (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" />
          <path d="M12 20v2" />
          <path d="M4.9 4.9l1.4 1.4" />
          <path d="M17.7 17.7l1.4 1.4" />
          <path d="M2 12h2" />
          <path d="M20 12h2" />
          <path d="M4.9 19.1l1.4-1.4" />
          <path d="M17.7 6.3l1.4-1.4" />
        </>
      );
  }
}
