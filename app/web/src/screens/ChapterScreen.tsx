import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { Link, useLocation, useMatch, useNavigate, useParams } from "react-router-dom";
import type {
  ApiChapterText,
  ChapterStructure,
  ChapterTextResponse,
  EditPreviewResponse,
  EditUndoResponse,
} from "@contracts";
import { ApiError } from "../api/client";
import type { MoveDirection } from "../api/chapters";
import {
  useBooksApi,
  useChaptersApi,
  useEditsApi,
  useSessionApi,
} from "../api/context";
import { dictationTextsQueryKey } from "../api/dictation-texts";
import { EDITS_AUDIO_PATH } from "../api/edits";
import { queryKeys } from "../api/query";
import type { SessionInfo } from "../api/session";
import {
  audioUploader,
  type AudioUploader,
  type UploadHandle,
  type UploadRequestOptions,
} from "../api/upload";
import {
  ActionSheet,
  BottomSheet,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Icon,
  InlineConfirm,
  Loading,
  Screen,
  SegmentedTabs,
  TabsPanel,
  Toast,
  Waveform,
  useTmaLayout,
  type ActionSheetItem,
} from "../components";
import { EditSheet } from "../components/EditSheet";
import { putActivatedBook } from "../lib/books-cache";
import {
  forgetAppliedEdit,
  forgetEditChapter,
  readAppliedEdit,
  readEditChapter,
  rememberAppliedEdit,
  rememberEditChapter,
} from "../lib/edit-chapter";
import { useLongPress } from "../lib/use-long-press";
import { describeError, isNotFound } from "../lib/errors";
import { splitParagraphs } from "../lib/paragraphs";
import { newIdempotencyKey } from "../lib/uuid";
import {
  EDIT_INSTRUCTION_MAX_LENGTH,
  validateEditInstruction,
} from "../lib/validation";
import { wordsLabel } from "../lib/words";
import {
  createVoiceRecorder,
  formatRecordingTime,
  MAX_RECORDING_SEC,
  RecordingError,
  WARNING_RECORDING_SEC,
  type RecordedClip,
  type VoiceRecorder,
} from "../media/recorder";
import { exportFromChapter, PATHS } from "../paths";
import { useTelegram } from "../telegram/context";

const LOAD_FAILED_MESSAGE = "Не удалось загрузить главу. Попробуйте ещё раз.";
const UNDO_FAILED_MESSAGE = "Не удалось отменить правку. Попробуйте ещё раз.";
const RENAME_CHAPTER_FAILED_MESSAGE =
  "Не удалось переименовать главу. Попробуйте ещё раз.";
const MOVE_CHAPTER_FAILED_MESSAGE =
  "Не удалось переставить главу. Попробуйте ещё раз.";
const DELETE_CHAPTER_FAILED_MESSAGE =
  "Не удалось удалить главу. Попробуйте ещё раз.";
const NOT_FOUND_MESSAGE = "Не найдено.";
const PARAGRAPH_HINT = "Нажмите на абзац, чтобы поправить текст";
const CHAPTER_SCREEN_TITLE = "Глава";

/**
 * Понятные автору сообщения для трёх отказов `/api/edits/undo` (T-015):
 * глава изменилась после правки, отменять нечего, нет активной главы. Тексты
 * повторяют смысл конверта API (`chapter_changed`, `nothing_to_undo`,
 * `no_active_chapter`), но объясняют следующий шаг.
 */
const CHAPTER_CHANGED_MESSAGE =
  "Глава изменилась после правки. Отмена невозможна — текст остался прежним.";
const NOTHING_TO_UNDO_MESSAGE = "Нечего отменять: применённых правок нет.";
const NO_ACTIVE_CHAPTER_MESSAGE =
  "Сначала выберите главу, затем повторите отмену.";

/**
 * Экран «Глава» (specs/003-tma/plan.md §5.1, specs/009-tma-prototype-redesign
 * plan §7.1): основной экран TMA на `/` для активной главы из сессии и экран
 * явной главы на `/chapters/:chapterId`.
 *
 * `GET /api/chapters/:chapterId` отдаёт книгу главы, её полный текст и объём.
 * Без параметра маршрута экран берёт активную главу из `GET /api/session`;
 * если активной книги/главы нет — объясняет это и ведёт в «Оглавление».
 * Владелец не передаётся из UI: сервер берёт его из проверенного `initData`, а
 * чужой/несуществующий id даёт одинаковый `404` — экран показывает
 * «Не найдено.» без названий и id.
 *
 * В покое видны ровно элементы макета (010/T-005): мета «Позиция N · X слов»
 * и ссылка «Все главы →», освещённая карточка `lamp-active` с названием и
 * абзацами, футер `theme-footer` из трёх действий — «Диктовать», «Правка» и
 * «Экспорт». Видимого экранного `Header`, кнопки «Правка главы» и четвёртой
 * кнопки отмены нет; возврат на `/chapters/:chapterId` идёт через Telegram
 * BackButton и координатор оболочки.
 *
 * Текст разбивается на абзацы тем же правилом, что серверный
 * `splitParagraphs` (`lib/paragraphs.ts`). Каждый абзац — доступная кнопка
 * (`role="button"`, `tabIndex=0`, `Enter`/`Space`), тап открывает правку этого
 * абзаца `/chapters/:id/edit?paragraph=N`; нижняя «Правка» открывает свободную
 * правку по всей главе. «Диктовать» ведёт на экран диктовки, «Экспорт» — на
 * `/export` с предвыбором книги и главы.
 *
 * Долгий тап/контекстное меню заголовка (и `Enter`/`Space`/`Shift+F10` для
 * доступности) открывают шторку действий главы: «Переименовать», «Удалить» с
 * подтверждением `InlineConfirm`, «Выше»/«Ниже» и «Отменить последнюю правку»
 * (только когда в этой вкладке правку применили). Отмена сохраняет прежнюю
 * семантику (T-015): перед ней книга главы делается активной (если не активна),
 * затем активной становится глава из URL — сервер ищет правку в активной главе
 * активной книги. Ответы обновляют кэши `chapter`/`structure`, а
 * `chapter_changed`/`nothing_to_undo`/`no_active_chapter` показываются русским
 * текстом без потери уже прочитанного текста.
 */
export interface ChapterScreenProps {
  /** Порт записи для шторки «Правка главы» (подменяется в e2e и тестах). */
  editRecorder?: VoiceRecorder | undefined;
  /** Загрузчик аудио шторки «Правка главы» (подменяется в e2e и тестах). */
  editUploader?: AudioUploader | undefined;
}

/** 0-based абзац из `?paragraph=N`; всё, кроме целого ≥ 0, — свободная правка. */
function parseParagraphIndex(search: string): number | undefined {
  const raw = new URLSearchParams(search).get("paragraph");
  if (raw === null || !/^\d+$/u.test(raw)) {
    return undefined;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

/** Заголовок шторки «Правка главы» / «Правка абзаца N» (область — в заголовке). */
function editSheetTitle(paragraphIndex: number | undefined): string {
  return paragraphIndex === undefined
    ? "Правка главы"
    : `Правка абзаца ${paragraphIndex + 1}`;
}

/** Уведомление о применённой правке, переданное навигацией после закрытия шторки. */
function readAppliedNotice(state: unknown): string | null {
  if (typeof state !== "object" || state === null || !("editNotice" in state)) {
    return null;
  }
  const value = (state as { editNotice?: unknown }).editNotice;
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Запасной признак применённой правки в состоянии перехода (`apply` кладёт его
 * в `navigate`): если `sessionStorage` недоступен, отмена последней правки всё
 * равно доступна до ухода с экрана главы.
 */
function readEditAppliedState(state: unknown): boolean {
  if (typeof state !== "object" || state === null || !("editApplied" in state)) {
    return false;
  }
  return (state as { editApplied?: unknown }).editApplied === true;
}

/**
 * Возврат экрана через координатор оболочки без видимой кнопки: на явном
 * маршруте `/chapters/:chapterId` Telegram BackButton ведёт в «Оглавление»,
 * на основном `/` скрыт. Вне `AppLayout` (компонентные тесты) используется
 * `TelegramContext` напрямую — поведение то же, что было у `Header`.
 */
function useChapterBackTarget(backTo: string | null): void {
  const telegram = useTelegram();
  const layout = useTmaLayout();
  const navigate = useNavigate();

  useEffect(() => {
    if (backTo === null) {
      if (layout) {
        layout.setScreenBackVisible(false);
        return () => {
          layout.setScreenBackVisible(false);
        };
      }
      telegram.showBackButton(false);
      return;
    }
    if (layout) {
      const unregister = layout.registerScreenBack(() => {
        navigate(backTo);
      });
      layout.setScreenBackVisible(true);
      return () => {
        unregister();
        layout.setScreenBackVisible(false);
      };
    }
    telegram.showBackButton(true);
    const unsubscribe = telegram.onBackButton(() => {
      navigate(backTo);
    });
    return () => {
      unsubscribe();
      telegram.showBackButton(false);
    };
  }, [layout, telegram, backTo, navigate]);
}

/** Структура книги из ответа переименования/перестановки — в кэши 009. */
function putChapterStructure(
  queryClient: QueryClient,
  structure: ChapterStructure,
  chapterId: string,
): void {
  queryClient.setQueryData<ChapterStructure>(
    queryKeys.structure(structure.book.id),
    structure,
  );
  const summary = structure.chapters.find((entry) => entry.id === chapterId);
  if (!summary) {
    return;
  }
  queryClient.setQueryData<ChapterTextResponse>(
    queryKeys.chapter(chapterId),
    (previous) =>
      previous
        ? {
            ...previous,
            chapter: {
              ...previous.chapter,
              title: summary.title,
              position: summary.position,
              wordCount: summary.wordCount,
            },
          }
        : previous,
  );
  queryClient.setQueryData<SessionInfo>(queryKeys.session, (current) =>
    current && current.activeChapter?.id === chapterId
      ? {
          ...current,
          activeChapter: {
            ...current.activeChapter,
            title: summary.title,
            position: summary.position,
          },
        }
      : current,
  );
}

/**
 * Кэши после удаления главы (как в «Оглавлении», T-005 спеки 008): глава
 * убирается из `chapter`, структура книги, список книг, сессия и черновики
 * перечитываются.
 */
function refreshAfterChapterDelete(
  queryClient: QueryClient,
  bookId: string | undefined,
  chapterId: string,
): void {
  queryClient.removeQueries({ queryKey: queryKeys.chapter(chapterId) });
  if (bookId !== undefined) {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.structure(bookId),
    });
  }
  void queryClient.invalidateQueries({ queryKey: queryKeys.books });
  void queryClient.invalidateQueries({ queryKey: queryKeys.session });
  void queryClient.invalidateQueries({ queryKey: dictationTextsQueryKey });
}

export function ChapterScreen(props: ChapterScreenProps = {}): ReactNode {
  const { chapterId } = useParams<{ chapterId?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const editMatch = useMatch("/chapters/:chapterId/edit");
  const previewMatch = useMatch("/edits/:editId");
  const editChapterId = editMatch?.params.chapterId;
  const previewEditId = previewMatch?.params.editId;
  const paragraphIndex = parseParagraphIndex(location.search);
  const [sheetNotice, setSheetNotice] = useState<string | null>(() =>
    readAppliedNotice(location.state),
  );

  useEffect(() => {
    const next = readAppliedNotice(location.state);
    if (next !== null) {
      setSheetNotice(next);
    }
  }, [location.state]);

  const background =
    editChapterId !== undefined ? (
      <ChapterReader chapterId={editChapterId} mode="explicit" />
    ) : previewEditId !== undefined ? (
      <ChapterHome />
    ) : chapterId !== undefined ? (
      <ChapterReader chapterId={chapterId} mode="explicit" />
    ) : (
      <ChapterHome />
    );

  const sheet =
    editChapterId !== undefined ? (
      <EditSheet
        key={`edit-${editChapterId}-${paragraphIndex ?? "all"}`}
        title={editSheetTitle(paragraphIndex)}
        onClose={() => {
          navigate(PATHS.chapter(editChapterId));
        }}
      >
        <EditInstructionStep
          chapterId={editChapterId}
          paragraphIndex={paragraphIndex}
          recorder={props.editRecorder}
          uploader={props.editUploader}
        />
      </EditSheet>
    ) : previewEditId !== undefined ? (
      <EditSheet
        key={`preview-${previewEditId}`}
        title={editSheetTitle(
          readEditScope(previewEditId)?.paragraphIndex ?? undefined,
        )}
        onClose={() => {
          const hint = readEditChapter(previewEditId);
          navigate(hint ? PATHS.chapter(hint) : PATHS.home);
        }}
      >
        <EditPreviewStep editId={previewEditId} />
      </EditSheet>
    ) : null;

  return (
    <>
      {background}
      {sheet}
      <Toast
        message={sheetNotice ?? undefined}
        onClose={() => {
          setSheetNotice(null);
        }}
      />
    </>
  );
}

/** Рамка экрана для состояний, где данных главы ещё нет. */
function ChapterFrame({ children }: { children: ReactNode }): ReactNode {
  useChapterBackTarget(null);
  return (
    <Screen labelledBy="chapter-title">
      <h1 className="visually-hidden" id="chapter-title">
        {CHAPTER_SCREEN_TITLE}
      </h1>
      {children}
    </Screen>
  );
}

/**
 * Основной маршрут `/`: активная глава и книга из `GET /api/session`. Пока
 * сессия не ответила — скелетон; ошибка — русский текст с «Повторить»; нет
 * активной книги/главы — пустое состояние со ссылкой в «Оглавление».
 */
function ChapterHome(): ReactNode {
  const sessionApi = useSessionApi();
  const sessionQuery = useQuery({
    queryKey: queryKeys.session,
    queryFn: ({ signal }) => sessionApi.info({ signal }),
  });

  if (sessionQuery.isPending) {
    return (
      <ChapterFrame>
        <Loading label="Загрузка главы…" />
      </ChapterFrame>
    );
  }

  if (sessionQuery.isError) {
    if (isNotFound(sessionQuery.error)) {
      return (
        <ChapterFrame>
          <ErrorState
            title="Не найдено."
            message="Активная глава не найдена среди ваших глав."
          />
        </ChapterFrame>
      );
    }
    return (
      <ChapterFrame>
        <ErrorState
          message={describeError(sessionQuery.error, LOAD_FAILED_MESSAGE)}
          onRetry={() => {
            void sessionQuery.refetch();
          }}
        />
      </ChapterFrame>
    );
  }

  const activeBook = sessionQuery.data?.activeBook ?? null;
  const activeChapter = sessionQuery.data?.activeChapter ?? null;

  if (!activeBook || !activeChapter) {
    return (
      <ChapterFrame>
        <EmptyState
          title="Глава не выбрана"
          description="Активная глава пока не выбрана. Откройте «Оглавление» и выберите книгу или главу — текст появится здесь."
          action={
            <Link className="button button--secondary" to={PATHS.books}>
              Оглавление
            </Link>
          }
        />
      </ChapterFrame>
    );
  }

  return <ChapterReader chapterId={activeChapter.id} mode="home" />;
}

interface ChapterReaderProps {
  chapterId: string;
  /** `explicit` — глава открыта по id из URL и возвращает к главам книги. */
  mode: "home" | "explicit";
}

/** Текст одной главы: запрос, абзацы, действия главы и возврат к главам книги. */
function ChapterReader({ chapterId, mode }: ChapterReaderProps): ReactNode {
  const booksApi = useBooksApi();
  const api = useChaptersApi();
  const editsApi = useEditsApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSheetOpen, setActionSheetOpen] = useState(false);
  const [actionsRequested, setActionsRequested] = useState(false);
  const [undoAvailable, setUndoAvailable] = useState<boolean>(
    () => readEditAppliedState(location.state) || readAppliedEdit(chapterId),
  );
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | undefined>(undefined);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const actionMenuTriggerRef = useRef<HTMLElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameSubmittingRef = useRef(false);
  const deletingRef = useRef(false);

  useChapterBackTarget(mode === "explicit" ? PATHS.toc : null);

  const chapterQuery = useQuery({
    queryKey: queryKeys.chapter(chapterId),
    queryFn: ({ signal }) => api.text(chapterId, { signal }),
  });

  const data: ChapterTextResponse | undefined = chapterQuery.data;
  const bookId = data?.book.id;
  const notFound = chapterQuery.isError && isNotFound(chapterQuery.error);

  // Признак применённой правки: из sessionStorage, а при недоступном
  // хранилище — из состояния перехода (его передаёт `apply`). После отмены,
  // `nothing_to_undo`/`chapter_changed` и удаления метка снимается.
  useEffect(() => {
    const fromState = readEditAppliedState(location.state);
    if (fromState) {
      rememberAppliedEdit(chapterId);
    }
    setUndoAvailable(fromState || readAppliedEdit(chapterId));
  }, [chapterId, location.state]);

  // Границы перестановки для шторки действий: структура запрашивается только
  // при открытии шторки, поэтому экран в покое остаётся с одним GET главы.
  const structureQuery = useQuery({
    queryKey: queryKeys.structure(bookId ?? ""),
    queryFn: ({ signal }) => api.structure(bookId ?? "", { signal }),
    enabled: actionsRequested && bookId !== undefined,
  });
  const orderedChapters = structureQuery.data
    ? [...structureQuery.data.chapters].sort(
        (left, right) => left.position - right.position,
      )
    : undefined;
  const currentIndex =
    orderedChapters?.findIndex((entry) => entry.id === chapterId) ?? -1;
  const isFirstChapter = orderedChapters
    ? currentIndex <= 0
    : (data?.chapter.position ?? 0) === 0;
  const isLastChapter = orderedChapters
    ? currentIndex < 0 || currentIndex >= orderedChapters.length - 1
    : false;

  /**
   * Отмена последней правки. `/api/edits/undo` работает с активной главой
   * активной книги, поэтому сначала делаем активной книгу главы из URL, а потом
   * саму главу — одной активации главы мало, если открыта глава неактивной
   * книги: сервер искал бы главу в другой книге. Структура из ответа активации
   * сразу идёт в кэш, чтобы список глав показал новый выбор без второго запроса.
   */
  const undoMutation = useMutation({
    mutationFn: async (): Promise<EditUndoResponse> => {
      if (!data) {
        return editsApi.undo();
      }
      if (!data.book.isActive) {
        const activatedBook = await booksApi.activate(data.book.id);
        putActivatedBook(queryClient, activatedBook);
      }
      if (data.activeChapterId !== data.chapter.id) {
        const activated = await api.activate(data.chapter.id);
        queryClient.setQueryData(
          queryKeys.structure(activated.structure.book.id),
          activated.structure,
        );
      }
      return editsApi.undo();
    },
    onSuccess: (response) => {
      putChapterAfterUndo(queryClient, response.chapter, data?.book.id);
      // Любой сохранённый предпросмотр правки этой главы устарел: решение уже
      // принято на сервере, и возврат «назад» не должен показывать активные
      // кнопки по кэшу.
      queryClient.removeQueries({ queryKey: ["edit"] });
      forgetAppliedEdit(chapterId);
      setUndoAvailable(false);
      setActionError(null);
      setNotice(
        `Правка отменена. В главе снова ${wordsLabel(response.chapter.wordCount)}.`,
      );
    },
    onError: (failure: unknown) => {
      if (
        failure instanceof ApiError &&
        (failure.code === "nothing_to_undo" ||
          failure.code === "chapter_changed")
      ) {
        forgetAppliedEdit(chapterId);
        setUndoAvailable(false);
      }
      setNotice(null);
      setActionError(describeUndoError(failure));
    },
    onSettled: () => {
      setActionSheetOpen(false);
    },
  });

  const moveMutation = useMutation({
    mutationFn: (direction: MoveDirection) => api.move(chapterId, direction),
    onSuccess: (response) => {
      putChapterStructure(queryClient, response.structure, chapterId);
      setActionError(null);
    },
    onError: (failure: unknown) => {
      setActionError(describeError(failure, MOVE_CHAPTER_FAILED_MESSAGE));
    },
    onSettled: () => {
      setActionSheetOpen(false);
    },
  });

  const renameMutation = useMutation({
    mutationFn: (title: string) => api.rename(chapterId, title),
    onSuccess: (response) => {
      renameSubmittingRef.current = false;
      putChapterStructure(queryClient, response.structure, chapterId);
      setRenameOpen(false);
      setRenameValue("");
      setRenameError(undefined);
      setActionError(null);
    },
    onError: (failure: unknown) => {
      renameSubmittingRef.current = false;
      setRenameError(describeError(failure, RENAME_CHAPTER_FAILED_MESSAGE));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.remove(chapterId),
    onSuccess: () => {
      forgetAppliedEdit(chapterId);
      setUndoAvailable(false);
      setDeleteOpen(false);
      setDeleteError(null);
      refreshAfterChapterDelete(queryClient, bookId, chapterId);
      navigate(PATHS.toc);
    },
    onError: (failure: unknown) => {
      if (isNotFound(failure)) {
        forgetAppliedEdit(chapterId);
        setUndoAvailable(false);
        setDeleteOpen(false);
        setDeleteError(null);
        setActionError(NOT_FOUND_MESSAGE);
        refreshAfterChapterDelete(queryClient, bookId, chapterId);
        return;
      }
      setDeleteError(describeError(failure, DELETE_CHAPTER_FAILED_MESSAGE));
    },
    onSettled: () => {
      deletingRef.current = false;
    },
  });

  const actionsPending = undoMutation.isPending || moveMutation.isPending;

  const openActionSheet = useCallback((trigger: HTMLElement | null) => {
    actionMenuTriggerRef.current = trigger;
    setActionsRequested(true);
    setActionError(null);
    setActionSheetOpen(true);
  }, []);

  const closeActionSheet = useCallback(() => {
    if (actionsPending) {
      return;
    }
    setActionSheetOpen(false);
  }, [actionsPending]);

  const closeRenameSheet = useCallback((): void => {
    if (renameMutation.isPending || renameSubmittingRef.current) {
      return;
    }
    setRenameOpen(false);
    setRenameError(undefined);
    setRenameValue("");
  }, [renameMutation.isPending]);

  const handleRenameSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      if (renameMutation.isPending || renameSubmittingRef.current) {
        return;
      }
      renameSubmittingRef.current = true;
      setRenameError(undefined);
      renameMutation.mutate(renameValue);
    },
    [renameMutation, renameValue],
  );

  const closeDeleteSheet = useCallback((): void => {
    if (deleteMutation.isPending || deletingRef.current) {
      return;
    }
    setDeleteOpen(false);
    setDeleteError(null);
  }, [deleteMutation.isPending]);

  const handleConfirmDelete = useCallback((): void => {
    if (deleteMutation.isPending || deletingRef.current) {
      return;
    }
    deletingRef.current = true;
    setDeleteError(null);
    setActionError(null);
    deleteMutation.mutate();
  }, [deleteMutation]);

  const startMove = useCallback(
    (direction: MoveDirection): void => {
      if (moveMutation.isPending || undoMutation.isPending) {
        return;
      }
      setNotice(null);
      setActionError(null);
      moveMutation.mutate(direction);
    },
    [moveMutation, undoMutation.isPending],
  );

  const startUndo = useCallback((): void => {
    if (undoMutation.isPending || moveMutation.isPending) {
      return;
    }
    setNotice(null);
    setActionError(null);
    undoMutation.mutate();
  }, [moveMutation.isPending, undoMutation]);

  const actionItems: ActionSheetItem[] = [
    {
      id: "rename",
      label: "Переименовать",
      onSelect: () => {
        setActionSheetOpen(false);
        setRenameValue(data?.chapter.title ?? "");
        setRenameError(undefined);
        setRenameOpen(true);
      },
    },
    {
      id: "delete",
      label: "Удалить",
      tone: "danger",
      onSelect: () => {
        setActionSheetOpen(false);
        setDeleteError(null);
        setDeleteOpen(true);
      },
    },
    {
      id: "move-up",
      label: "Выше",
      disabled: isFirstChapter,
      onSelect: () => {
        startMove("up");
      },
    },
    {
      id: "move-down",
      label: "Ниже",
      disabled: isLastChapter,
      onSelect: () => {
        startMove("down");
      },
    },
    ...(undoAvailable
      ? [
          {
            id: "undo",
            label: "Отменить последнюю правку",
            pending: undoMutation.isPending,
            onSelect: startUndo,
          },
        ]
      : []),
  ];

  return (
    <>
      <Screen labelledBy="chapter-title">
        <h1 className="visually-hidden" id="chapter-title">
          {CHAPTER_SCREEN_TITLE}
        </h1>

        {chapterQuery.isPending ? <Loading label="Загрузка главы…" /> : null}

        {notFound ? (
          <ErrorState
            title="Не найдено."
            message="Глава не найдена среди ваших глав."
          />
        ) : null}

        {chapterQuery.isError && !notFound ? (
          <ErrorState
            message={describeError(chapterQuery.error, LOAD_FAILED_MESSAGE)}
            onRetry={() => {
              void chapterQuery.refetch();
            }}
          />
        ) : null}

        {chapterQuery.isSuccess && data ? (
          <ChapterTextView
            bookId={data.book.id}
            chapter={data.chapter}
            onOpenParagraph={(paragraphIndex) => {
              navigate(PATHS.editParagraph(data.chapter.id, paragraphIndex));
            }}
            onOpenActions={openActionSheet}
          />
        ) : null}

        <Toast
          message={notice ?? undefined}
          onClose={() => {
            setNotice(null);
          }}
        />
        <Toast
          tone="error"
          message={actionError ?? undefined}
          onClose={() => {
            setActionError(null);
          }}
        />
      </Screen>

      {data ? (
        <>
          <ActionSheet
            open={actionSheetOpen}
            title={data.chapter.title}
            items={actionItems}
            onClose={closeActionSheet}
            pending={actionsPending}
            returnFocusRef={actionMenuTriggerRef}
          />
          <BottomSheet
            open={renameOpen}
            title="Переименовать главу"
            onClose={closeRenameSheet}
            initialFocusRef={renameInputRef}
          >
            {renameOpen ? (
              <form
                className="chapter-actions__form"
                onSubmit={handleRenameSubmit}
                noValidate
                aria-label="Переименовать главу"
              >
                <Field
                  label="Новое название главы"
                  name="title"
                  value={renameValue}
                  onChange={(value) => {
                    setRenameValue(value);
                    setRenameError(undefined);
                  }}
                  placeholder="Например, «Глава 1. Начало»"
                  error={renameError}
                  disabled={renameMutation.isPending}
                  inputRef={renameInputRef}
                />
                <div className="chapter-actions__actions">
                  <Button
                    type="submit"
                    loading={renameMutation.isPending}
                    disabled={renameMutation.isPending}
                  >
                    Сохранить
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={renameMutation.isPending}
                    onClick={closeRenameSheet}
                  >
                    Отмена
                  </Button>
                </div>
              </form>
            ) : null}
          </BottomSheet>
          <BottomSheet
            open={deleteOpen}
            title="Удалить главу"
            onClose={closeDeleteSheet}
          >
            {deleteOpen ? (
              <>
                {deleteError !== null ? (
                  <p
                    className="chapter-actions__error"
                    role="alert"
                  >
                    {deleteError}
                  </p>
                ) : null}
                <InlineConfirm
                  ariaLabel={`Удаление главы «${data.chapter.title}»`}
                  pending={deleteMutation.isPending}
                  onConfirm={handleConfirmDelete}
                  onCancel={closeDeleteSheet}
                />
              </>
            ) : null}
          </BottomSheet>
        </>
      ) : null}
    </>
  );
}

interface ChapterTextViewProps {
  /** Книга главы: нужна ссылкам «Все главы →» и «Экспорт». */
  bookId: string;
  chapter: ChapterTextResponse["chapter"];
  onOpenParagraph: (paragraphIndex: number) => void;
  onOpenActions: (trigger: HTMLElement | null) => void;
}

/** Разметка прочитанной главы по прототипу: мета, карточка с абзацами, футер. */
function ChapterTextView({
  bookId,
  chapter,
  onOpenParagraph,
  onOpenActions,
}: ChapterTextViewProps): ReactNode {
  // Долгий тап/контекстное меню/клавиатура на заголовке открывают шторку
  // действий главы: видимого триггера в покое нет.
  const { triggerProps } = useLongPress({ onOpen: onOpenActions });
  // Абзацы разбиваются тем же правилом, что на сервере: индекс в
  // `?paragraph=N` совпадает с 0-основанным индексом валидации области правки.
  const paragraphs = splitParagraphs(chapter.text);
  const hasText = paragraphs.length > 0;

  return (
    <>
      <div className="chapter-view__top">
        <p className="chapter-view__meta theme-desk-ink-2">
          {`Позиция ${chapter.position + 1} · ${wordsLabel(chapter.wordCount)}`}
        </p>
        <Link
          className="chapter-view__all theme-desk-ink-2"
          to={PATHS.chapters(bookId)}
        >
          Все главы →
        </Link>
      </div>
      <article
        className="chapter-view lamp-active"
        aria-labelledby="chapter-heading"
      >
        <div className="chapter-view__head">
          <h2
            className="chapter-view__title theme-paper-ink long-press-target"
            id="chapter-heading"
            tabIndex={0}
            {...triggerProps}
          >
            {chapter.title}
          </h2>
        </div>
        {hasText ? (
          <>
            {/* `white-space: pre-wrap` (components.css) сохраняет переводы
                строк рукописи; высота блока не ограничена — длинный текст
                читается прокруткой страницы и не обрезается. Пустые строки
                между абзацами остаются в текстовом содержимом контейнера. */}
            <div className="chapter-view__text">
              {paragraphs.map((paragraph, index) => (
                <Fragment key={`${index}-${paragraph}`}>
                  {index > 0 ? "\n\n" : null}
                  <p
                    className="chapter-view__paragraph theme-paper-ink"
                    role="button"
                    tabIndex={0}
                    data-paragraph-index={index}
                    onClick={() => {
                      onOpenParagraph(index);
                    }}
                    onKeyDown={(event) => {
                      handleParagraphKeyDown(event, index, onOpenParagraph);
                    }}
                  >
                    {paragraph}
                  </p>
                </Fragment>
              ))}
            </div>
            <p className="chapter-view__hint theme-paper-ink-2">
              {PARAGRAPH_HINT}
            </p>
          </>
        ) : (
          <EmptyState
            title="Глава пока пустая"
            description="Текст появится здесь, когда вы запишете первую диктовку."
          />
        )}
      </article>
      <footer className="chapter-view__actions theme-footer">
        <Link
          className="button button--primary record-lit chapter-view__dictate"
          to={PATHS.dictation}
        >
          <Icon name="mic" />
          <span>Диктовать</span>
        </Link>
        <Link
          className="button button--secondary theme-desk-btn chapter-view__edit"
          to={PATHS.edit(chapter.id)}
        >
          <Icon name="auto_fix_high" />
          <span>Правка</span>
        </Link>
        {/* Открывает экран экспорта с предвыбором этой книги и главы (T-016):
            файл уйдёт в чат бота, активная глава при этом не меняется. */}
        <Link
          className="button button--secondary theme-desk-btn chapter-view__export"
          to={exportFromChapter(bookId, chapter.id)}
          aria-label="Экспорт"
        >
          <Icon name="ios_share" />
        </Link>
      </footer>
    </>
  );
}

/** `Enter`/`Space` активируют абзац так же, как тап. */
function handleParagraphKeyDown(
  event: KeyboardEvent<HTMLParagraphElement>,
  paragraphIndex: number,
  onOpenParagraph: (paragraphIndex: number) => void,
): void {
  if (
    event.key === "Enter" ||
    event.key === " " ||
    event.key === "Spacebar"
  ) {
    event.preventDefault();
    onOpenParagraph(paragraphIndex);
  }
}

/**
 * Текст и объём после отмены правки: ответ `/api/edits/undo` содержит главу
 * целиком, поэтому экран «Глава» и структура книги обновляются без второго
 * `GET`.
 */
function putChapterAfterUndo(
  queryClient: QueryClient,
  chapter: ApiChapterText,
  bookId: string | undefined,
): void {
  queryClient.setQueryData<ChapterTextResponse>(
    queryKeys.chapter(chapter.id),
    (previous) => (previous ? { ...previous, chapter } : previous),
  );

  if (!bookId) {
    return;
  }
  const structure = queryClient.getQueryData<ChapterStructure>(
    queryKeys.structure(bookId),
  );
  if (!structure) {
    return;
  }
  const previousWords =
    structure.chapters.find((entry) => entry.id === chapter.id)?.wordCount ??
    chapter.wordCount;
  queryClient.setQueryData<ChapterStructure>(queryKeys.structure(bookId), {
    ...structure,
    chapters: structure.chapters.map((entry) =>
      entry.id === chapter.id ? { ...entry, wordCount: chapter.wordCount } : entry,
    ),
    totalWords: Math.max(0, structure.totalWords + chapter.wordCount - previousWords),
  });
}

/**
 * Русский текст отказа отмены. Три доменных исхода (`chapter_changed`,
 * `nothing_to_undo`, `no_active_chapter`) получают собственную формулировку,
 * остальные ошибки показывают сообщение API или запасной текст экрана.
 */
function describeUndoError(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "chapter_changed":
        return CHAPTER_CHANGED_MESSAGE;
      case "nothing_to_undo":
        return NOTHING_TO_UNDO_MESSAGE;
      case "no_active_chapter":
        return NO_ACTIVE_CHAPTER_MESSAGE;
      default:
        break;
    }
  }
  return describeError(error, UNDO_FAILED_MESSAGE);
}

const ACTIVATE_FAILED_MESSAGE = "Не удалось выбрать главу. Попробуйте ещё раз.";
const VOICE_FAILED_MESSAGE = "Не удалось отправить запись. Попробуйте ещё раз.";
const TEXT_FAILED_MESSAGE = "Не удалось отправить инструкцию. Попробуйте ещё раз.";
const BUSY_MESSAGE = "Дождитесь окончания обработки.";
const WARNING_MESSAGE = "До лимита 10 минут осталось 30 секунд.";
const LIMIT_MESSAGE = "Достигнут лимит записи — 10 минут. Запись остановлена.";
const RECORDING_CANCELLED_MESSAGE = "Запись отменена.";
const SENDING_MESSAGE = "Готовлю правку…";
const UNAVAILABLE_MESSAGE =
  "Запись голоса недоступна. Опишите правку текстом — так тоже работает.";
const EDIT_INSTRUCTION_DESCRIPTION =
  "Скажите, что изменить: «сократи первый абзац» или «переставь финал в начало».";
const EDIT_TEXT_PLACEHOLDER = "Опишите правку текстом…";
const PREVIEW_LOAD_FAILED_MESSAGE =
  "Не удалось загрузить предпросмотр. Попробуйте ещё раз.";
const APPLY_FAILED_MESSAGE = "Не удалось применить правку. Попробуйте ещё раз.";
const REJECT_FAILED_MESSAGE = "Не удалось отменить правку. Попробуйте ещё раз.";
const STALE_MESSAGE =
  "Глава изменилась после предпросмотра. Постройте правку заново.";
const ALREADY_DECIDED_MESSAGE = "Решение по правке уже принято.";
/** Уведомление после применения: его показывает экран «Глава». */
const EDIT_APPLIED_NOTICE = "Правка применена.";

type EditMode = "voice" | "text";
type SendingKind = "audio" | "text";

/** Записанная инструкция вместе с измеренной длительностью для заголовка API. */
interface PendingClip {
  clip: RecordedClip;
  durationSec: number;
}

const SCOPE_KEY_PREFIX = "sofia.edit.scope.";

interface StoredScope {
  paragraphIndex: number | null;
}

function scopeStorage(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Запоминает область правки рядом с `editId`: после перезагрузки `/edits/:id`
 * кнопка «Назад» возвращает к шагу инструкции с тем же абзацем. Это только
 * подсказка навигации — серверную область проверяет API.
 */
function rememberEditScope(
  editId: string,
  paragraphIndex: number | undefined,
): void {
  const scope: StoredScope = {
    paragraphIndex: paragraphIndex === undefined ? null : paragraphIndex,
  };
  try {
    scopeStorage()?.setItem(`${SCOPE_KEY_PREFIX}${editId}`, JSON.stringify(scope));
  } catch {
    // Хранилище может быть запрещено — навигация просто вернёт к главе.
  }
}

function readEditScope(editId: string): StoredScope | null {
  try {
    const raw = scopeStorage()?.getItem(`${SCOPE_KEY_PREFIX}${editId}`);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("paragraphIndex" in parsed)
    ) {
      return null;
    }
    const value = (parsed as { paragraphIndex?: unknown }).paragraphIndex;
    if (value === null) {
      return { paragraphIndex: null };
    }
    if (
      typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0
    ) {
      return { paragraphIndex: value };
    }
    return null;
  } catch {
    return null;
  }
}

function forgetEditScope(editId: string): void {
  try {
    scopeStorage()?.removeItem(`${SCOPE_KEY_PREFIX}${editId}`);
  } catch {
    // Удаление подсказки не влияет на результат правки.
  }
}

interface EditInstructionStepProps {
  chapterId: string;
  paragraphIndex?: number | undefined;
  recorder?: VoiceRecorder | undefined;
  uploader?: AudioUploader | undefined;
}

/** Шаг 1: активация главы, вкладки «Голосом»/«Текстом» и отправка инструкции. */
function EditInstructionStep({
  chapterId,
  paragraphIndex,
  recorder: recorderProp,
  uploader: uploaderProp,
}: EditInstructionStepProps): ReactNode {
  const booksApi = useBooksApi();
  const chaptersApi = useChaptersApi();
  const editsApi = useEditsApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const recorder = useMemo(
    () => recorderProp ?? createVoiceRecorder(),
    [recorderProp],
  );
  const uploader = uploaderProp ?? audioUploader;

  const [mode, setMode] = useState<EditMode>("voice");
  const [isRecording, setIsRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [sending, setSending] = useState<SendingKind | null>(null);
  const [progress, setProgress] = useState(0);
  const [text, setText] = useState("");
  const [textError, setTextError] = useState<string | null>(null);
  const [textServerError, setTextServerError] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [limitReached, setLimitReached] = useState(false);
  const [unavailable, setUnavailable] = useState<string | null>(() =>
    recorder.supported ? null : UNAVAILABLE_MESSAGE,
  );
  const [activationError, setActivationError] = useState<unknown>(null);
  const [activationLoading, setActivationLoading] = useState(false);
  const [activated, setActivated] = useState(false);
  const textErrorId = useId();

  const startedAtRef = useRef(0);
  const startingRef = useRef(false);
  const stoppingRef = useRef(false);
  const busyRef = useRef(false);
  const clipRef = useRef<PendingClip | null>(null);
  const audioKeyRef = useRef<string | null>(null);
  const textKeyRef = useRef<string | null>(null);
  const uploadHandleRef = useRef<UploadHandle<unknown> | null>(null);
  const textAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const activationRequestedRef = useRef(false);
  const activationLoadingRef = useRef(false);

  const chapterQuery = useQuery({
    queryKey: queryKeys.chapter(chapterId),
    queryFn: ({ signal }) => chaptersApi.text(chapterId, { signal }),
  });

  const runActivation = useCallback(async (): Promise<void> => {
    const data = chapterQuery.data;
    if (!data || activationLoadingRef.current) {
      return;
    }
    activationLoadingRef.current = true;
    setActivationLoading(true);
    setActivationError(null);
    try {
      if (!data.book.isActive) {
        const activatedBook = await booksApi.activate(data.book.id);
        putActivatedBook(queryClient, activatedBook);
      }
      const response = await chaptersApi.activate(chapterId);
      queryClient.setQueryData(
        queryKeys.structure(response.structure.book.id),
        response.structure,
      );
      setActivated(true);
    } catch (failure) {
      setActivationError(failure);
    } finally {
      activationLoadingRef.current = false;
      setActivationLoading(false);
    }
  }, [chapterQuery.data, booksApi, chaptersApi, chapterId, queryClient]);

  // Главу из URL делаем активной один раз после чтения.
  useEffect(() => {
    if (!chapterQuery.isSuccess || activationRequestedRef.current) {
      return;
    }
    activationRequestedRef.current = true;
    void runActivation();
  }, [chapterQuery.isSuccess, runActivation]);

  // Закрытие шторки не оставляет запись и загрузку: дорожки микрофона
  // освобождаются, XHR и текстовая инструкция обрываются.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recorder.cancel();
      uploadHandleRef.current?.abort();
      uploadHandleRef.current = null;
      textAbortRef.current?.abort();
      textAbortRef.current = null;
    };
  }, [recorder]);

  useEffect(() => {
    if (!isRecording) {
      return;
    }
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAtRef.current) / 1000);
      setElapsedSec(Math.max(0, elapsed));
    }, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [isRecording]);

  const failRequest = useCallback(
    (failure: unknown, kind: SendingKind): void => {
      if (!mountedRef.current) {
        return;
      }
      if (isAborted(failure)) {
        clipRef.current = null;
        audioKeyRef.current = null;
        setVoiceError(null);
        setNotice(RECORDING_CANCELLED_MESSAGE);
        return;
      }
      // Устаревший номер абзаца: глава изменилась — обновляем её, не теряя
      // введённую инструкцию и тот же ключ попытки.
      if (
        failure instanceof ApiError &&
        failure.status === 400 &&
        failure.code === "invalid_paragraph"
      ) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.chapter(chapterId),
        });
      }
      const message = describeEditError(
        failure,
        kind === "audio" ? VOICE_FAILED_MESSAGE : TEXT_FAILED_MESSAGE,
      );
      if (kind === "audio") {
        setVoiceError(message);
      } else {
        setTextServerError(message);
      }
    },
    [chapterId, queryClient],
  );

  const openPreview = useCallback(
    (editId: string): void => {
      rememberEditChapter(editId, chapterId);
      rememberEditScope(editId, paragraphIndex);
      navigate(PATHS.editPreview(editId));
    },
    [chapterId, paragraphIndex, navigate],
  );

  const sendClip = useCallback(
    (pending: PendingClip): void => {
      if (busyRef.current) {
        return;
      }
      busyRef.current = true;
      const key = audioKeyRef.current ?? newIdempotencyKey();
      audioKeyRef.current = key;
      setSending("audio");
      setProgress(0);
      setVoiceError(null);
      setNotice(null);

      const request: UploadRequestOptions = {
        path: EDITS_AUDIO_PATH,
        audio: pending.clip.blob,
        contentType: pending.clip.contentType,
        durationSec: pending.durationSec,
        idempotencyKey: key,
        ...(paragraphIndex === undefined ? {} : { paragraphIndex }),
        onProgress: (next) => {
          setProgress(next.percent);
        },
      };
      const handle = uploader.upload<EditPreviewResponse>(request);
      uploadHandleRef.current = handle;

      handle.promise.then(
        (response) => {
          uploadHandleRef.current = null;
          busyRef.current = false;
          if (!mountedRef.current) {
            return;
          }
          setSending(null);
          setProgress(0);
          clipRef.current = null;
          audioKeyRef.current = null;
          openPreview(response.editId);
        },
        (failure: unknown) => {
          uploadHandleRef.current = null;
          busyRef.current = false;
          if (!mountedRef.current) {
            return;
          }
          setSending(null);
          setProgress(0);
          failRequest(failure, "audio");
        },
      );
    },
    [uploader, paragraphIndex, openPreview, failRequest],
  );

  const stopRecording = useCallback(async (): Promise<void> => {
    if (stoppingRef.current) {
      return;
    }
    stoppingRef.current = true;
    const measured = Math.floor((Date.now() - startedAtRef.current) / 1000);
    const durationSec = Math.min(MAX_RECORDING_SEC, Math.max(1, measured));
    setIsRecording(false);
    setElapsedSec(0);

    let clip: RecordedClip;
    try {
      clip = await recorder.stop();
    } catch (failure) {
      setVoiceError(
        failure instanceof RecordingError ? failure.message : VOICE_FAILED_MESSAGE,
      );
      return;
    }
    if (busyRef.current) {
      return;
    }
    const pending: PendingClip = { clip, durationSec };
    clipRef.current = pending;
    sendClip(pending);
  }, [recorder, sendClip]);

  const startRecording = useCallback(async (): Promise<void> => {
    if (busyRef.current || startingRef.current) {
      return;
    }
    startingRef.current = true;
    stoppingRef.current = false;
    setVoiceError(null);
    setNotice(null);
    setLimitReached(false);
    clipRef.current = null;
    audioKeyRef.current = null;
    setProgress(0);

    if (!recorder.supported) {
      startingRef.current = false;
      setUnavailable(UNAVAILABLE_MESSAGE);
      return;
    }

    setStarting(true);
    try {
      await recorder.start();
    } catch (failure) {
      setUnavailable(
        failure instanceof RecordingError ? failure.message : UNAVAILABLE_MESSAGE,
      );
      startingRef.current = false;
      setStarting(false);
      return;
    }
    startingRef.current = false;
    setStarting(false);
    setUnavailable(null);
    startedAtRef.current = Date.now();
    setElapsedSec(0);
    setIsRecording(true);
  }, [recorder]);

  useEffect(() => {
    if (!isRecording) {
      return;
    }
    if (elapsedSec >= MAX_RECORDING_SEC) {
      setLimitReached(true);
      void stopRecording();
    }
  }, [isRecording, elapsedSec, stopRecording]);

  const cancelRecording = useCallback((): void => {
    recorder.cancel();
    setIsRecording(false);
    setElapsedSec(0);
    clipRef.current = null;
    audioKeyRef.current = null;
    setVoiceError(null);
    setNotice(RECORDING_CANCELLED_MESSAGE);
  }, [recorder]);

  const submitText = useCallback(async (): Promise<void> => {
    if (busyRef.current) {
      return;
    }
    const validation = validateEditInstruction(text);
    if (!validation.ok) {
      setTextError(validation.error);
      return;
    }
    setTextError(null);
    busyRef.current = true;
    const key = textKeyRef.current ?? newIdempotencyKey();
    textKeyRef.current = key;
    const controller = new AbortController();
    textAbortRef.current = controller;
    setSending("text");
    setTextServerError(null);
    setNotice(null);
    try {
      const response = await editsApi.proposeText(validation.value, key, {
        signal: controller.signal,
        ...(paragraphIndex === undefined ? {} : { paragraphIndex }),
      });
      textKeyRef.current = null;
      if (mountedRef.current) {
        openPreview(response.editId);
      }
    } catch (failure) {
      if (!mountedRef.current) {
        return;
      }
      failRequest(failure, "text");
    } finally {
      if (textAbortRef.current === controller) {
        textAbortRef.current = null;
      }
      busyRef.current = false;
      if (mountedRef.current) {
        setSending(null);
      }
    }
  }, [text, editsApi, paragraphIndex, openPreview, failRequest]);

  const data: ChapterTextResponse | undefined = chapterQuery.data;
  const notFound = chapterQuery.isError && isNotFound(chapterQuery.error);
  const activationNotFound =
    activationError !== null && isNotFound(activationError);
  const ready = data !== undefined && activated;
  const busy = sending !== null || starting || isRecording;
  const canRetryVoice = voiceError !== null && clipRef.current !== null;
  const canRetryText = textServerError !== null && text.trim() !== "";

  const retryVoice = useCallback((): void => {
    const pending = clipRef.current;
    if (pending) {
      sendClip(pending);
    }
  }, [sendClip]);

  const retryText = useCallback((): void => {
    void submitText();
  }, [submitText]);

  // Переключение вкладки не теряет ни текст, ни запись, ни ошибки: панели
  // остаются в DOM, а состояние каждого способа живёт отдельно.
  const switchMode = useCallback((next: EditMode): void => {
    setMode(next);
  }, []);

  return (
    <>
      {chapterQuery.isPending ? <Loading label="Загрузка главы…" /> : null}

      {notFound ? (
        <ErrorState
          title="Не найдено."
          message="Глава не найдена среди ваших глав."
        />
      ) : null}

      {chapterQuery.isError && !notFound ? (
        <ErrorState
          message={describeError(chapterQuery.error, LOAD_FAILED_MESSAGE)}
          onRetry={() => {
            void chapterQuery.refetch();
          }}
        />
      ) : null}

      {chapterQuery.isSuccess && !activated && activationError === null ? (
        <Loading label="Выбираю главу…" />
      ) : null}

      {activationNotFound ? (
        <ErrorState
          title="Не найдено."
          message="Глава не найдена среди ваших глав."
        />
      ) : null}

      {activationError !== null && !activationNotFound ? (
        <ErrorState
          message={describeError(activationError, ACTIVATE_FAILED_MESSAGE)}
          onRetry={() => {
            void runActivation();
          }}
        />
      ) : null}

      {data && ready ? (
        <>
          <SegmentedTabs
            items={[
              { id: "voice", label: "Голосом" },
              { id: "text", label: "Текстом" },
            ]}
            value={mode}
            onChange={(next) => {
              switchMode(next === "text" ? "text" : "voice");
            }}
            ariaLabel="Способ инструкции"
          >
            <TabsPanel tabId="voice" className="edit__panel">
              <p className="edit__desc theme-paper-ink-2">
                {EDIT_INSTRUCTION_DESCRIPTION}
              </p>

              {unavailable ? (
                <p className="edit__hint" role="status">
                  {unavailable}
                </p>
              ) : null}

              <Waveform
                active={isRecording}
                className="edit-sheet__waveform"
              />

              {isRecording ? (
                <p
                  className="edit__timer"
                  role="timer"
                  aria-live="off"
                  aria-label="Длительность записи"
                >
                  {formatRecordingTime(elapsedSec)}
                </p>
              ) : null}

              {isRecording ? (
                <>
                  <Button
                    variant="primary"
                    fullWidth
                    onClick={() => void stopRecording()}
                  >
                    Остановить и отправить
                  </Button>
                  <Button
                    variant="secondary"
                    fullWidth
                    onClick={cancelRecording}
                  >
                    Отменить запись
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  fullWidth
                  loading={starting}
                  disabled={busy || sending !== null || unavailable !== null}
                  onClick={() => void startRecording()}
                >
                  Начать запись
                </Button>
              )}

              {isRecording && elapsedSec >= WARNING_RECORDING_SEC ? (
                <p className="edit__hint" role="status">
                  {WARNING_MESSAGE}
                </p>
              ) : null}

              {limitReached ? (
                <p className="edit__hint" role="status">
                  {LIMIT_MESSAGE}
                </p>
              ) : null}

              {notice !== null ? (
                <p className="edit__hint" role="status">
                  {notice}
                </p>
              ) : null}

              {voiceError !== null ? (
                <ErrorState
                  title="Не удалось построить правку"
                  message={voiceError}
                  {...(canRetryVoice
                    ? { onRetry: retryVoice, retryLabel: "Повторить" }
                    : {})}
                />
              ) : null}
            </TabsPanel>

            <TabsPanel tabId="text" className="edit__panel">
              <textarea
                className="field__control theme-paper-input edit__textarea"
                aria-label="Что изменить в главе"
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setTextError(null);
                  setTextServerError(null);
                  // Инструкция изменилась — это новая попытка, а не повтор.
                  textKeyRef.current = null;
                }}
                placeholder={EDIT_TEXT_PLACEHOLDER}
                rows={3}
                maxLength={EDIT_INSTRUCTION_MAX_LENGTH}
                disabled={sending !== null}
                aria-invalid={textError ? true : undefined}
                aria-describedby={textError ? textErrorId : undefined}
              />
              {textError ? (
                <p className="field__error" id={textErrorId} role="alert">
                  {textError}
                </p>
              ) : null}
              <Button
                variant="primary"
                fullWidth
                className="record-lit"
                loading={sending === "text"}
                disabled={busy || sending !== null}
                onClick={() => void submitText()}
              >
                <Icon name="auto_fix_high" />
                Составить план
              </Button>

              {textServerError !== null ? (
                <ErrorState
                  title="Не удалось построить правку"
                  message={textServerError}
                  {...(canRetryText
                    ? { onRetry: retryText, retryLabel: "Повторить" }
                    : {})}
                />
              ) : null}
            </TabsPanel>
          </SegmentedTabs>

          {sending !== null ? (
            <div className="edit__sending">
              <Loading label={SENDING_MESSAGE} />
              {sending === "audio" && progress > 0 ? (
                <p className="edit__hint" role="status">
                  {`Загружено ${progress}%`}
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}

interface EditPreviewStepProps {
  editId: string;
}

interface ActionFailure {
  action: "apply" | "reject";
  message: string;
}

/** Шаг 2: предпросмотр `summary` и фрагмента «ДО»/«ПОСЛЕ», решение и отказ. */
function EditPreviewStep({ editId }: EditPreviewStepProps): ReactNode {
  const editsApi = useEditsApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [chapterId] = useState<string | null>(() => readEditChapter(editId));
  const [scope] = useState<StoredScope | null>(() => readEditScope(editId));
  const [actionFailure, setActionFailure] = useState<ActionFailure | null>(null);

  const previewQuery = useQuery({
    queryKey: queryKeys.edit(editId),
    queryFn: ({ signal }) => editsApi.preview(editId, { signal }),
  });

  const applyMutation = useMutation({
    mutationFn: () => editsApi.apply(editId),
    onSuccess: (response) => {
      forgetEditChapter(editId);
      forgetEditScope(editId);
      queryClient.removeQueries({ queryKey: queryKeys.edit(editId) });
      putAppliedChapter(queryClient, response.chapter);
      rememberAppliedEdit(response.chapter.id);
      navigate(PATHS.chapter(response.chapter.id), {
        state: { editNotice: EDIT_APPLIED_NOTICE, editApplied: true },
      });
    },
    onError: (failure: unknown) => {
      setActionFailure({
        action: "apply",
        message: describeDecisionError(failure, APPLY_FAILED_MESSAGE),
      });
    },
  });

  const rejectMutation = useMutation({
    mutationFn: () => editsApi.reject(editId),
    onSuccess: () => {
      const paragraphIndex = scope?.paragraphIndex ?? null;
      const target = chapterId
        ? paragraphIndex !== null
          ? PATHS.editParagraph(chapterId, paragraphIndex)
          : PATHS.edit(chapterId)
        : PATHS.books;
      forgetEditChapter(editId);
      forgetEditScope(editId);
      queryClient.removeQueries({ queryKey: queryKeys.edit(editId) });
      navigate(target);
    },
    onError: (failure: unknown) => {
      setActionFailure({
        action: "reject",
        message: describeDecisionError(failure, REJECT_FAILED_MESSAGE),
      });
    },
  });

  const data: EditPreviewResponse | undefined = previewQuery.data;
  const notFound = previewQuery.isError && isNotFound(previewQuery.error);

  useEffect(() => {
    if (notFound) {
      forgetEditChapter(editId);
      forgetEditScope(editId);
    }
  }, [editId, notFound]);

  const busy = applyMutation.isPending || rejectMutation.isPending;

  const runApply = useCallback((): void => {
    setActionFailure(null);
    applyMutation.mutate();
  }, [applyMutation]);

  const runReject = useCallback((): void => {
    setActionFailure(null);
    rejectMutation.mutate();
  }, [rejectMutation]);

  const retryAction = useCallback((): void => {
    if (actionFailure?.action === "reject") {
      runReject();
    } else {
      runApply();
    }
  }, [actionFailure, runApply, runReject]);

  const paragraphIndex = scope?.paragraphIndex ?? null;
  const rebuildPath = chapterId
    ? paragraphIndex !== null
      ? PATHS.editParagraph(chapterId, paragraphIndex)
      : PATHS.edit(chapterId)
    : PATHS.books;
  const rebuildLabel = chapterId
    ? "Построить правку заново"
    : "Открыть книги";

  return (
    <>
      {previewQuery.isPending ? (
        <Loading label="Загружаю предпросмотр…" />
      ) : null}

      {notFound ? (
        <ErrorState
          title="Не найдено."
          message="Правка не найдена среди ваших правок."
        />
      ) : null}

      {previewQuery.isError && !notFound ? (
        <ErrorState
          message={describeError(previewQuery.error, PREVIEW_LOAD_FAILED_MESSAGE)}
          onRetry={() => {
            void previewQuery.refetch();
          }}
        />
      ) : null}

      {data ? (
        <>
          <div className="edit-preview">
            <p className="edit-preview__summary theme-paper-ink-2">
              {`Абзац ${data.fragment.paragraphIndex + 1} · ${data.summary}`}
            </p>
            <div className="edit-preview__fragment">
              <div className="edit-preview__fragment-part edit-preview__fragment-part--before theme-paper-btn">
                <span className="edit-preview__fragment-title theme-paper-ink-2">
                  ДО
                </span>
                <p className="edit-preview__fragment-text theme-paper-ink">
                  {data.fragment.before}
                </p>
              </div>
              <div className="edit-preview__fragment-part edit-preview__fragment-part--after theme-diff-after">
                <span className="edit-preview__fragment-title theme-status-success">
                  ПОСЛЕ
                </span>
                <p className="edit-preview__fragment-text theme-paper-ink">
                  {data.fragment.after}
                </p>
              </div>
            </div>
          </div>

          <div className="edit-preview__actions">
            <Button
              variant="secondary"
              fullWidth
              className="theme-paper-btn"
              loading={rejectMutation.isPending}
              disabled={busy}
              onClick={runReject}
            >
              Назад
            </Button>
            <Button
              variant="primary"
              fullWidth
              className="record-lit"
              loading={applyMutation.isPending}
              disabled={busy}
              onClick={runApply}
            >
              Применить
            </Button>
          </div>

          {actionFailure !== null ? (
            <>
              <ErrorState
                title="Не удалось завершить правку"
                message={actionFailure.message}
                onRetry={retryAction}
                retryLabel="Повторить"
              />
              <p className="edit-preview__hint">
                <Link className="button button--secondary" to={rebuildPath}>
                  {rebuildLabel}
                </Link>
              </p>
            </>
          ) : null}
        </>
      ) : null}
    </>
  );
}

/** `409 busy` показывает «Дождитесь окончания»; остальное — русский текст API. */
function describeEditError(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.status === 409 && error.code === "busy") {
    return BUSY_MESSAGE;
  }
  return describeError(error, fallback);
}

function isAborted(error: unknown): boolean {
  return error instanceof ApiError && error.code === "aborted";
}

/** Русские подсказки для решений, которые уже нельзя принять. */
function describeDecisionError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === "edit_stale") {
      return STALE_MESSAGE;
    }
    if (error.code === "edit_already_decided") {
      return ALREADY_DECIDED_MESSAGE;
    }
  }
  return describeError(error, fallback);
}

/**
 * Кладёт главу из ответа применения в кэш: экран «Глава» показывает новый текст
 * и объём без второго `GET`, а структура книги — новый объём главы.
 */
function putAppliedChapter(queryClient: QueryClient, chapter: ApiChapterText): void {
  queryClient.setQueryData<ChapterTextResponse>(
    queryKeys.chapter(chapter.id),
    (previous) => (previous ? { ...previous, chapter } : previous),
  );

  queryClient.setQueriesData<ChapterStructure>(
    { queryKey: ["structure"] },
    (previous) => {
      if (!previous) {
        return previous;
      }
      const existing = previous.chapters.find((entry) => entry.id === chapter.id);
      if (!existing) {
        return previous;
      }
      return {
        ...previous,
        chapters: previous.chapters.map((entry) =>
          entry.id === chapter.id ? { ...entry, wordCount: chapter.wordCount } : entry,
        ),
        totalWords: Math.max(
          0,
          previous.totalWords + chapter.wordCount - existing.wordCount,
        ),
      };
    },
  );
}

