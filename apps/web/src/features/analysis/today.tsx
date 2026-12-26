import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { api } from "@/data/resources";
import { useWorkspaceInfo } from "@/data/queries";
import { useWorkspaceStore, type WorkspaceData } from "@/data/workspace-store";
import { cn } from "@/lib/utils";
import type { UnitList } from "./contract";
import { analysisCodecsModule } from "./codecs-lazy";

export const LIST_PAGE = 100;
export const FRESH_AFTER_MS = 4000;

export const analysisRoute = (name: string, input: Record<string, string | null | undefined>) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) if (value !== null && value !== undefined && value !== "") query.set(key, value);
  return `${commandRoute(`analysis/${name}`)}?${query}`;
};

/**
 * An answer and whether it was read for what is chosen now (the project, the span, the look, the step of time, the
 * breakdown, the face). One that is not stands dimmed and out of reach (`Shown`), so nothing on screen opens what it
 * does not show.
 */
export type Answer<T> = { data: T; current: boolean };

/** Whether another choice's answers are on their way to replace everything drawn inside (`Swap`). */
export const Waiting = createContext(false);

/** Dimmed only once the wait is long enough to be felt, and drawn at once in full when the answer comes: a short wait changes nothing but the answer. One within another dims once. */
export function Shown({ current: own, className, children }: { current: boolean; className?: string; children: ReactNode }) {
  const current = !useContext(Waiting) && own;
  return <div inert={!current} data-answer={current ? "current" : "other"}
    className={cn(!current && "opacity-60 in-data-[answer=other]:opacity-100 transition-opacity delay-(--motion-base) duration-(--motion-base)", className)}>{children}</div>;
}

const revisionChanged = (next: WorkspaceData, before: WorkspaceData) => next.info.rev !== before.info.rev;
const marksChanged = (next: WorkspaceData, before: WorkspaceData) => next.finishedMarksVersion !== before.finishedMarksVersion;

/** Coalesce publications for a read and let a failed read recover on the next workspace update. */
export function usePublicationRefresh(queryKey: readonly unknown[], changed: (next: WorkspaceData, before: WorkspaceData) => boolean) {
  const client = useQueryClient();
  const workspace = useWorkspaceStore();
  useEffect(() => {
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const stop = workspace.subscribe((next, before) => {
      if (waiting !== undefined) return;
      if (!changed(next, before) && (!revisionChanged(next, before) || client.getQueryState(queryKey)?.status !== "error")) return;
      waiting = setTimeout(() => {
        waiting = undefined;
        void client.invalidateQueries({ queryKey });
      }, FRESH_AFTER_MS);
    });
    return () => { stop(); clearTimeout(waiting); };
  }, [client, workspace, queryKey, changed]);
}

/**
 * The marks of a reading, in the order they finished (a list comes the last first), only once every page of it is read:
 * until then the last whole reading stands (or none), so a count of a part is never shown as the day's. It stands as an
 * answer for what it was read for (`asked`): for another project it is not current (`Answer`).
 */
export function useCompleteMarks(pages: UnitList[] | undefined, whole: boolean, asked: string): Answer<{ total: number; rows: UnitList["rows"] }> | null {
  const last = useRef<{ asked: string; data: { total: number; rows: UnitList["rows"] } } | null>(null);
  if (pages && whole) {
    const rows = pages.flatMap(page => page.rows).reverse();
    if (last.current?.asked !== asked || last.current.data.rows.length !== rows.length || last.current.data.rows.some((row, at) => row !== rows[at]))
      last.current = { asked, data: { total: pages[0]!.total, rows } };
  }
  const kept = last.current;
  return useMemo(() => kept && { data: kept.data, current: kept.asked === asked }, [kept, asked]);
}

/**
 * Today's finished tasks, for their marks beside Done on the list of tasks: every page of them, read again when the
 * server says the marks may have changed. Each reading keeps the marks' version it was asked at, so one drawn anew is
 * read again only when that version moved while it was off screen.
 */
export function useTodayFinished(project: string | null) {
  const root = useWorkspaceInfo(info => info.root);
  const workspace = useWorkspaceStore();
  const input = useMemo(() => ({ project, period: "today", set: "finished", limit: String(LIST_PAGE) }), [project]);
  const queryKey = useMemo(() => ["analysis", root, "list", input, "marks"] as const, [root, input]);
  usePublicationRefresh(queryKey, marksChanged);
  const query = useInfiniteQuery({ queryKey, initialPageParam: null as string | null,
    queryFn: async ({ signal, pageParam }) => {
      const marks = workspace.getState().finishedMarksVersion;
      const page = await api.request(
        analysisRoute("list", { ...input, cursor: pageParam }),
        analysisCodecsModule.load().then(mod => mod.analysisUnitListSchema),
        signal,
      );
      return { ...page, marks };
    },
    staleTime: query => query.state.data?.pages[0]?.marks === workspace.getState().finishedMarksVersion ? Infinity : 0,
    getNextPageParam: page => page.cursor, retry: false });
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  // The next page is asked for once each: a page that failed is not asked again until the workspace changes.
  useEffect(() => { if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage(); },
    [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  return useCompleteMarks(query.data?.pages, !hasNextPage, JSON.stringify([root, input]));
}
