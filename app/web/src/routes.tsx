import type { ReactNode } from "react";
import { Navigate, useParams, type RouteObject } from "react-router-dom";
import { DeskScreen } from "./desk/DeskScreen";
import { isUuid } from "./lib/uuid";
import { LEGACY_PATHS, PATHS } from "./paths";

/**
 * Маршруты мини-приложения после cutover (specs/011-sofia-desk/plan.md §2.4,
 * T-033).
 *
 * Единственный экран — «Стол» (`DeskScreen`): канонический путь задаёт его
 * состояние (список книг `/toc`, лента `/drafts`, шторки и оверлеи), а старые
 * глубокие ссылки ведут на те же состояния или редиректом:
 * - `/books`, `/books/:bookId`, `/books/:bookId/chapters`, `/chapters` → `/toc`;
 * - `/chapters/:chapterId/dictate` → `/dictation`;
 * - `/edits`, `/desk` и неизвестные пути → `/`;
 * - id из URL проверяется guard-ом до запросов: невалидный UUID ведёт на `/`.
 */
export { FALLBACK_PATH, PATHS } from "./paths";

interface GuardProps {
  children: ReactNode;
}

function RequireUuid({
  value,
  fallback = PATHS.home,
  children,
}: GuardProps & { value: string | undefined; fallback?: string }): ReactNode {
  if (!isUuid(value)) {
    return <Navigate to={fallback} replace />;
  }
  return children;
}

function RequireChapterId({ children }: GuardProps): ReactNode {
  const { chapterId } = useParams<{ chapterId: string }>();
  return <RequireUuid value={chapterId}>{children}</RequireUuid>;
}

function RequireEditId({ children }: GuardProps): ReactNode {
  const { editId } = useParams<{ editId: string }>();
  return <RequireUuid value={editId}>{children}</RequireUuid>;
}

function RequireSheetId({ children }: GuardProps): ReactNode {
  const { textId } = useParams<{ textId: string }>();
  return <RequireUuid value={textId}>{children}</RequireUuid>;
}

export const routes: RouteObject[] = [
  { path: PATHS.home, element: <DeskScreen /> },
  { path: PATHS.toc, element: <DeskScreen /> },
  { path: PATHS.drafts, element: <DeskScreen /> },
  { path: PATHS.dictation, element: <DeskScreen /> },
  { path: PATHS.export, element: <DeskScreen /> },
  { path: PATHS.search, element: <DeskScreen /> },
  {
    path: "/chapters/:chapterId",
    element: (
      <RequireChapterId>
        <DeskScreen />
      </RequireChapterId>
    ),
  },
  {
    path: "/chapters/:chapterId/text",
    element: (
      <RequireChapterId>
        <DeskScreen />
      </RequireChapterId>
    ),
  },
  {
    path: "/chapters/:chapterId/edit",
    element: (
      <RequireChapterId>
        <DeskScreen />
      </RequireChapterId>
    ),
  },
  {
    path: "/edits/:editId",
    element: (
      <RequireEditId>
        <DeskScreen />
      </RequireEditId>
    ),
  },
  {
    path: "/sheets/:textId",
    element: (
      <RequireSheetId>
        <DeskScreen />
      </RequireSheetId>
    ),
  },
  {
    path: "/sheets/:textId/edit",
    element: (
      <RequireSheetId>
        <DeskScreen />
      </RequireSheetId>
    ),
  },
  // Прежние адреса «Книг» и «Глав» объединены в «Оглавление» «Стола».
  {
    path: LEGACY_PATHS.books,
    element: <Navigate to={PATHS.books} replace />,
  },
  {
    path: "/books/:bookId",
    element: <Navigate to={PATHS.toc} replace />,
  },
  {
    path: "/books/:bookId/chapters",
    element: <Navigate to={PATHS.toc} replace />,
  },
  { path: "/chapters", element: <Navigate to={PATHS.toc} replace /> },
  {
    path: "/chapters/:chapterId/dictate",
    element: <Navigate to={PATHS.dictation} replace />,
  },
  { path: "/edits", element: <Navigate to={PATHS.home} replace /> },
  // Переходный `/desk` после cutover ведёт на основной «Стол».
  { path: "/desk", element: <Navigate to={PATHS.home} replace /> },
  { path: "*", element: <Navigate to={PATHS.home} replace /> },
];
