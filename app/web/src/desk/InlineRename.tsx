import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type CompositionEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { describeError } from "../lib/errors";
import type { TitleValidation } from "../lib/validation";

/**
 * Инлайн-переименование названий «Стола» (specs/013-sofia-desk-simplify
 * plan.md §2.4, T-004).
 *
 * Общий хук и поле для книги в облаке и главы в строке списка: по нажатию
 * карандаша название заменяется полем на месте (без шторки и кнопки
 * «Сохранить»), автофокус и выделение текущего значения. Сохранение
 * запускается по `blur`, `Enter` и `compositionend`; `Escape` отменяет без
 * запроса и возвращает прежнее название и фокус. Повторные `blur`/`Enter` во
 * время запроса не создают дублей, ошибка сохраняет введённый текст и
 * показывает русскую ошибку (`role="alert"`). Валидация и `trim` — те же, что
 * у существующих форм (`validateBookTitle`/`validateChapterTitle`).
 */

export const BOOK_RENAME_INPUT_LABEL = "Название книги";
export const CHAPTER_RENAME_INPUT_LABEL = "Название главы";
export const SHEET_RENAME_INPUT_LABEL = "Название листа";
export const BOOK_RENAME_FAILED_MESSAGE =
  "Не удалось переименовать книгу. Попробуйте ещё раз.";
export const CHAPTER_RENAME_FAILED_MESSAGE =
  "Не удалось переименовать главу. Попробуйте ещё раз.";
export const SHEET_RENAME_FAILED_MESSAGE =
  "Не удалось переименовать лист. Попробуйте ещё раз.";

/** Доступное имя карандаша книги: «Переименовать книгу «…»». */
export function bookRenameLabel(title: string): string {
  return `Переименовать книгу «${title}»`;
}

/** Доступное имя карандаша главы: «Переименовать главу «…»». */
export function chapterRenameLabel(title: string): string {
  return `Переименовать главу «${title}»`;
}

/** Доступное имя карандаша листа: «Переименовать лист «…»». */
export function sheetRenameLabel(title: string): string {
  return `Переименовать лист «${title}»`;
}

export interface InlineRenameOptions {
  /** Текущее сохранённое название (значение поля при открытии). */
  readonly title: string;
  /** Та же проверка, что у формы создания: `trim` и 1…200 символов. */
  readonly validate: (raw: string) => TitleValidation;
  /** Сохранение на сервере; отклонение промиса даёт русскую ошибку. */
  readonly onSave: (value: string) => Promise<void>;
  /** Запасной русский текст ошибки сохранения. */
  readonly fallbackError: string;
  /** Куда вернуть фокус после успеха/`Escape` (кнопка-название/триггер). */
  readonly returnFocusRef?: RefObject<HTMLElement | null> | undefined;
}

export interface InlineRenameInputProps {
  readonly value: string;
  readonly onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onBlur: () => void;
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  readonly onCompositionStart: () => void;
  readonly onCompositionEnd: (event: CompositionEvent<HTMLInputElement>) => void;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLInputElement>) => void;
  readonly onClick: (event: ReactMouseEvent<HTMLInputElement>) => void;
  readonly readOnly: boolean;
  readonly "aria-busy": boolean | undefined;
  readonly "aria-invalid": boolean | undefined;
  readonly "aria-describedby": string | undefined;
}

export interface InlineRenameController {
  readonly editing: boolean;
  readonly pending: boolean;
  readonly value: string;
  readonly error: string | undefined;
  readonly errorId: string;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly inputProps: InlineRenameInputProps;
  readonly start: () => void;
  readonly cancel: () => void;
}

export function useInlineRename({
  title,
  validate,
  onSave,
  fallbackError,
  returnFocusRef,
}: InlineRenameOptions): InlineRenameController {
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [value, setValue] = useState(title);
  const [error, setError] = useState<string | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const errorId = useId();

  const editingRef = useRef(false);
  const pendingRef = useRef(false);
  const valueRef = useRef(title);
  const titleRef = useRef(title);
  const validateRef = useRef(validate);
  const onSaveRef = useRef(onSave);
  const fallbackRef = useRef(fallbackError);
  const composingRef = useRef(false);
  const restoreFocusRef = useRef(false);
  const mountedRef = useRef(true);

  titleRef.current = title;
  validateRef.current = validate;
  onSaveRef.current = onSave;
  fallbackRef.current = fallbackError;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Автофокус и удобное выделение текущего названия при открытии поля.
  useEffect(() => {
    if (!editing) {
      return;
    }
    const input = inputRef.current;
    if (input === null) {
      return;
    }
    input.focus();
    input.select();
  }, [editing]);

  // Возврат фокуса на кнопку-название после успеха или отмены.
  useEffect(() => {
    if (editing || !restoreFocusRef.current) {
      return;
    }
    restoreFocusRef.current = false;
    const target = returnFocusRef?.current;
    if (target && typeof target.focus === "function") {
      target.focus();
    }
  }, [editing, returnFocusRef]);

  const closeWithoutFocus = (): void => {
    editingRef.current = false;
    composingRef.current = false;
    setError(undefined);
    setEditing(false);
  };

  const closeAndRestoreFocus = (): void => {
    restoreFocusRef.current = true;
    closeWithoutFocus();
  };

  const cancel = (): void => {
    if (!editingRef.current || pendingRef.current) {
      return;
    }
    valueRef.current = titleRef.current;
    setValue(titleRef.current);
    closeAndRestoreFocus();
  };

  const start = (): void => {
    if (editingRef.current) {
      return;
    }
    composingRef.current = false;
    valueRef.current = titleRef.current;
    setValue(titleRef.current);
    setError(undefined);
    editingRef.current = true;
    setEditing(true);
  };

  const commit = async (): Promise<void> => {
    if (!editingRef.current || pendingRef.current) {
      return;
    }
    const raw = valueRef.current;
    const validation = validateRef.current(raw);
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    if (validation.value === titleRef.current.trim()) {
      closeAndRestoreFocus();
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setError(undefined);
    try {
      await onSaveRef.current(validation.value);
      pendingRef.current = false;
      if (!mountedRef.current) {
        return;
      }
      setPending(false);
      closeAndRestoreFocus();
    } catch (caught) {
      pendingRef.current = false;
      if (!mountedRef.current) {
        return;
      }
      setPending(false);
      setError(describeError(caught, fallbackRef.current));
    }
  };

  const inputProps: InlineRenameInputProps = {
    value,
    onChange: (event) => {
      if (pendingRef.current) {
        return;
      }
      const next = event.target.value;
      valueRef.current = next;
      setValue(next);
      if (error !== undefined) {
        setError(undefined);
      }
    },
    onBlur: () => {
      void commit();
    },
    onKeyDown: (event) => {
      if (event.key === "Escape") {
        if (composingRef.current) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        cancel();
        return;
      }
      if (event.key === "Enter") {
        if (
          composingRef.current ||
          (event.nativeEvent as KeyboardEvent).isComposing === true
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        void commit();
      }
    },
    onCompositionStart: () => {
      composingRef.current = true;
    },
    onCompositionEnd: (event) => {
      composingRef.current = false;
      if (pendingRef.current) {
        return;
      }
      const next = event.currentTarget.value;
      if (next !== valueRef.current) {
        valueRef.current = next;
        setValue(next);
      }
      void commit();
    },
    onPointerDown: (event) => {
      event.stopPropagation();
    },
    onClick: (event) => {
      event.stopPropagation();
    },
    readOnly: pending,
    "aria-busy": pending ? true : undefined,
    "aria-invalid": error !== undefined ? true : undefined,
    "aria-describedby": error !== undefined ? errorId : undefined,
  };

  return {
    editing,
    pending,
    value,
    error,
    errorId,
    inputRef,
    inputProps,
    start,
    cancel,
  };
}

export interface InlineRenameFieldProps {
  readonly rename: InlineRenameController;
  readonly label: string;
  readonly className?: string | undefined;
}

/**
 * Поле инлайн-переименования на месте названия: ввод и русская ошибка
 * (`role="alert"`) без кнопки «Сохранить». Разметка — только React-узлы.
 */
export function InlineRenameField({
  rename,
  label,
  className,
}: InlineRenameFieldProps): ReactNode {
  const classes = ["desk-inline-rename", className ?? ""]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <span className={classes}>
      <input
        {...rename.inputProps}
        ref={rename.inputRef}
        type="text"
        name="title"
        className="desk-field__control desk-inline-rename__input"
        aria-label={label}
        autoComplete="off"
      />
      {rename.error !== undefined ? (
        <span
          className="field__error desk-inline-rename__error"
          id={rename.errorId}
          role="alert"
        >
          {rename.error}
        </span>
      ) : null}
    </span>
  );
}
