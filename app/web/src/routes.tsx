import type { ReactNode } from "react";
import { Navigate, useLocation, type RouteObject } from "react-router-dom";
import { DeskScreen } from "./desk/DeskScreen";
import { hasInvalidDeskUuidPath } from "./desk/routeState";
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
 *
 * Все состояния «Стола» живут под одним layout-маршрутом без пути: переход
 * между ними не размонтирует `DeskScreen`, поэтому стек оверлеев, открытые
 * зоны, фокус и тосты сохраняются. Guard невалидного UUID стоит в layout-е до
 * рендера «Стола», поэтому лишних запросов нет.
 */
export { FALLBACK_PATH, PATHS } from "./paths";

/** Guard невалидного UUID из URL: отсекает путь до рендера «Стола». */
function DeskLayout({ children }: { readonly children: ReactNode }): ReactNode {
  const location = useLocation();
  if (hasInvalidDeskUuidPath(location.pathname)) {
    return <Navigate to={PATHS.home} replace />;
  }
  return children;
}

/** Канонические пути состояний «Стола» (общий layout). */
const DESK_PATHS = [
  PATHS.home,
  PATHS.toc,
  PATHS.drafts,
  PATHS.dictation,
  PATHS.export,
  PATHS.search,
  "/chapters/:chapterId",
  "/chapters/:chapterId/text",
  "/chapters/:chapterId/edit",
  "/edits/:editId",
  "/sheets/:textId",
  "/sheets/:textId/edit",
] as const;

const deskLayout: RouteObject = {
  element: (
    <DeskLayout>
      <DeskScreen />
    </DeskLayout>
  ),
  children: DESK_PATHS.map((path) => ({ path, element: null })),
};

export const routes: RouteObject[] = [
  deskLayout,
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
