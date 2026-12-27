import { countUse } from '@/features/telemetry/count';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ElementType, type ReactNode } from "react";
import { isFinished } from "@alpacawork/contract/branch";
import { useTranslation } from "react-i18next";
import { useInfiniteQuery } from "@tanstack/react-query";
import { DisclosureBody, TreeDisclosureChevron } from "@/components/ui/disclosure";
import { TaskIcon } from "@/components/ui/state-label";
import { TaskId } from "@/components/ui/task-id";
import { useTaskLook } from "@/components/ui/tone";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useReadState, useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { useConnection } from "@/data/connection";
import { useOutOfReach } from "@/data/reach";
import type { Task } from "@/data/types";
import { childrenOf, type TaskIndex } from "@/domain/tasks";
import { cn } from "@/lib/utils";
import { ScrollEdgeBox, syncScrolled, useScrollEdgeDivider } from "@/lib/scroll-edge";
import { branchOpen, FAMILY_INDENT_CAP, FAMILY_LEVEL_CAP, familyShape, finishedChildren, hasChildren, openOn, shownChildren, wayTo, type FamilyShape } from "./family";
import { useOrderWord } from "./StartOrder";

/** How far a level stands in from the one above. */
const STEP = 12;

/**
 * How far the list has to scroll to bring the row being read into sight, 0 when it is in sight: the root's row stays
 * stuck at the list's top (`data-family-head`), and what has scrolled under it is out of sight.
 */
function toSight(box: HTMLElement, here: HTMLElement) {
  const head = box.querySelector("[data-family-head]");
  if (head?.contains(here)) return 0;
  const row = here.getBoundingClientRect(), view = box.getBoundingClientRect();
  const top = head?.getBoundingClientRect().bottom ?? view.top;
  return row.top < top ? row.top - top : row.bottom > view.bottom ? row.bottom - view.bottom : 0;
}

/**
 * The family as a tree. Each row is a branch's fold mark on the left (only where there are children), the task's
 * state icon, and its title; no counts. The task being read is tinted and said to be shown. The tree remembers, by its
 * root, what the person opened and how far they scrolled (family.ts); each time the task read changes, the way to it
 * is open and the row is brought into view. Its root row stays at the top with a line under it only while rows have
 * gone under it.
 *
 * Its rows are the side column's rows, reaching --hang past the words of the pane it stands in. In the phone's task
 * details (`phone`) a row is a finger's, and the tree scrolls with the sheet instead of keeping a scroll of its own, so
 * its root row moves with it. The card folds the tree, so its root has no fold of its own and stands on the line of the
 * other cards' rows.
 */
export function FamilyTree({ root, current, index, onPick, phone }: {
  root: Task; current: string; index: TaskIndex; onPick: (id: string) => void; phone?: boolean;
}) {
  const { t } = useTranslation("reader");
  const [shape] = useState<FamilyShape>(() => {
    const remembered = familyShape(root.id);
    openOn(remembered, current, index);
    return remembered;
  });
  const [, redraw] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const focusNext = useRef<string | null>(null);
  // Going back to where the list was, until it is there or the person moves it themselves (a wheel, a touch, a press, a
  // key on it). Until then a change of its scroll is the list's own (given back, or held to its height as rows come and
  // go), and the remembered position is kept.
  const restoring = useRef(true);
  const takeOver = () => { restoring.current = false; };
  // The task read changes while the tree stays shown (picked here, Back, a link): the same rule as opening applies (the
  // way to it opens, the way to the one before stays open), and its row is brought just into view if it is not; the list
  // does not jump to it.
  useEffect(() => { syncScrolled(list.current); }, [root.id, current]);
  const seen = useRef(current);
  if (seen.current !== current) { openOn(shape, current, index); seen.current = current; }
  useEffect(() => {
    const box = list.current, here = box?.querySelector<HTMLElement>("[data-family-here]");
    if (restoring.current || !box || !here) return;   // still being placed: placing brings it into view
    box.scrollTop += toSight(box, here);
    const top = box.scrollTop;
    shape.position.scroll = top;
    syncScrolled(box, top);
  }, [current, shape]);

  // Opened: once the surface has put the list on the screen (a sheet comes up after this draws), the list goes back to
  // where it was. Its branches' finished children may still be coming (their pages are read again once the cache let
  // them go), so it keeps going back as the content grows, until it gets there or nothing is coming any more. Then the
  // task being read is brought into view if it is not there. The focus goes to it as soon as the list is placed.
  useEffect(() => {
    let frame = 0, tries = 0, watch: ResizeObserver | null = null;
    const settle = () => {
      const box = list.current;
      if (!box || !restoring.current) return;
      box.scrollTop = shape.position.scroll;
      // Short of it while children are still coming: wait for them (their rows growing the list settle it again).
      if (box.scrollTop !== shape.position.scroll && box.querySelector("[data-family-loading]") !== null) return;
      finish(box);
    };
    const finish = (box: HTMLDivElement) => {
      if (!restoring.current) return;
      restoring.current = false;
      watch?.disconnect();
      const here = box.querySelector<HTMLElement>("[data-family-here]");
      if (here && toSight(box, here) !== 0) {
        const row = here.getBoundingClientRect(), view = box.getBoundingClientRect();
        box.scrollTop += row.top - view.top - (view.height - row.height) / 2;
      }
      const top = box.scrollTop;
      shape.position.scroll = top;
      syncScrolled(box, top);
    };
    const place = () => {
      const box = list.current;
      if (!box) return;
      // Wait to be on the page, then a few frames more for a height (a page without layout never gets one).
      if ((!box.isConnected || box.clientHeight === 0 && tries < 30) && tries < 300) {
        tries++;
        frame = requestAnimationFrame(place);
        return;
      }
      if (typeof ResizeObserver !== "undefined" && box.firstElementChild) {
        watch = new ResizeObserver(settle);
        watch.observe(box.firstElementChild);
      }
      settle();
    };
    frame = requestAnimationFrame(place);
    return () => { cancelAnimationFrame(frame); watch?.disconnect(); };
  }, [shape]);
  // After "N more", the first task that appeared takes the focus: the button pressed is gone.
  useEffect(() => {
    if (!focusNext.current) return;
    list.current?.querySelector<HTMLElement>(`[data-family-row="${focusNext.current}"] [data-family-go]`)?.focus({ preventScroll: true });
    focusNext.current = null;
  });

  const way = useMemo(() => wayTo(current, index), [current, index]);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  const handlePick = useCallback((id: string) => {
    countUse('tree.go');
    pickRef.current(id);
  }, []);
  const wayRef = useRef(way);
  wayRef.current = way;
  const handleToggle = useCallback((id: string) => {
    countUse('tree.fold');
    shape.folds.set(id, !branchOpen(shape, id, wayRef.current));
    redraw((n) => n + 1);
  }, [shape]);
  const showRest = (parent: string) => {
    const before = new Set<string>();
    for (const task of shownChildren(shape, parent, index, way).shown) before.add(task.id);
    shape.more.add(parent);
    focusNext.current = childrenOf(parent, index).find((task) => !before.has(task.id))?.id ?? null;
    redraw((n) => n + 1);
  };

  /** How many levels a row stands in from the line its tree starts on. */
  const levelsIn = (depth: number) => Math.max(0, Math.min(depth, FAMILY_INDENT_CAP) - 1);

  /** The children of `parent`, at `depth`. */
  const level = (parent: Task, depth: number) => {
    const { shown, rest } = shownChildren(shape, parent.id, index, way);
    const finished = finishedChildren(parent.id, index), indent = levelsIn(depth) * STEP;
    return <ul>
      {shown.map((child) => branch(child, depth))}
      {finished.count > 0 && <FinishedOf parent={parent.id} joined={finished.coming === 0}
        rows={finishedRows(finished.coming, shown.length, rest, shape.more.has(parent.id))} indent={indent} />}
      {rest > 0 && <li data-motion-key={`more:${parent.id}`}>
        <button type="button" onClick={() => { countUse('tree.more'); showRest(parent.id); }}
          style={{ paddingLeft: `calc(${indent}px + var(--lead) + 2px)` }}
          className="focus-inset flex h-(--family-row) w-full items-center rounded-control text-left text-base text-muted hover:bg-hover active:bg-press">
          {t("family.more", { count: rest })}
        </button>
      </li>}
    </ul>;
  };

  const branch = (task: Task, depth: number): ReactNode => {
    const indent = levelsIn(depth), top = task.id === root.id;
    const kids = hasChildren(task.id, index), open = kids && (top || branchOpen(shape, task.id, way));
    const foldState: FoldState = top ? "top" : !kids ? "none" : open ? "open" : "closed";
    const row = <FamilyRow task={task} depth={depth} here={task.id === current} indent={indent * STEP}
      foldState={foldState} onToggle={handleToggle} onPick={handlePick} />;
    return <li key={task.id} data-motion-key={task.id} className="relative">
      {Array.from({ length: indent }, (_, level) =>
        <span key={level} aria-hidden="true" className="pointer-events-none absolute inset-y-0 z-1 w-px bg-line" style={{ left: `calc(${level * STEP}px + var(--lead) / 2)` }} />)}
      {task.id !== root.id ? row : <FamilyHead phone={phone}>{row}</FamilyHead>}
      {kids && <DisclosureBody open={open} release><Level draw={() => level(task, depth + 1)} /></DisclosureBody>}
    </li>;
  };

  return <div data-family-panel className={cn("@container/tree -mx-(--hang) min-w-0", phone
    ? "[--family-gap:--spacing(2)] [--family-row:var(--header-h)] [--lead:--spacing(8)]"
    : "[--family-gap:--spacing(2)] [--family-row:var(--layout-row-h)] [--lead:--spacing(7.5)]")}>
    {/* scroll-pt: a row the keyboard's focus comes to stops under the root's row, not behind it. */}
    <ScrollEdgeBox ref={list} onWheel={takeOver} onTouchMove={takeOver} onPointerDown={takeOver} onKeyDown={takeOver}
      onScrollTop={(top) => { if (!restoring.current) shape.position.scroll = top; }}
      className={cn("isolate", !phone && "max-h-(--layout-tree-max-h) scroll-pt-9 overflow-auto overscroll-contain")}>
      <ul aria-label={t("family.tree", { title: root.title })}>{branch(root, 0)}</ul>
    </ScrollEdgeBox>
  </div>;
}

/** A branch's rows, made only while the branch is drawn. */
const Level = ({ draw }: { draw: () => ReactNode }) => draw();

/** The root row stays at the top of the scrolling tree, ruled off from rows that pass under it. */
function FamilyHead({ phone, children }: { phone?: boolean; children: ReactNode }) {
  const divider = useScrollEdgeDivider();
  return <div data-family-head className={cn("z-3 flex items-center bg-surface", phone ? "relative" : "sticky top-0", divider)}>{children}</div>;
}

/** `top`: the tree's first row, which the tree's own fold stands for. */
type FoldState = "none" | "open" | "closed" | "top";

/** One task's row: the fold mark, then the state icon, the task's ID and its title, which open the task. The ID is never cut: a long title gives way. */
const FamilyRow = memo(function FamilyRow({ task, depth, here, indent, foldState, onToggle, onPick }: {
  task: Task; depth: number; here: boolean; indent: number;
  foldState: FoldState; onToggle: (id: string) => void; onPick: (id: string) => void;
}) {
  const { t } = useTranslation("reader");
  const { word } = useTaskLook(task);
  const order = useOrderWord(task);
  const finished = isFinished(task.state);
  const deep = depth > FAMILY_INDENT_CAP;
  const open = foldState === "open";
  const Go: ElementType = here ? "div" : "button";
  const name = t("family.rowName", { id: task.id, title: task.title, state: word }) + (here ? t("family.rowHere") : "")
    + (deep ? t("family.rowDeep", { count: depth }) : "");
  // The row's layers, bottom up: the pointer's tint (drawn by [data-family-go]::before at -z-1 inside the row's z-0
  // stacking context, so it spans the whole row without :has() and stays below the z-1 branch lines), then the branch
  // lines (z-1, in the tree above).
  // A row has a row's corners. The shown task stands on the tint, over the branch lines (z-2), in its heavier words and
  // with "here": no ring to draw the eye from the rest.
  return <div data-family-row={task.id} data-family-here={here || undefined} style={{ paddingLeft: indent }}
    className={cn("relative flex min-w-0 flex-1 items-center rounded-control", here ? "z-2 bg-tint" : "z-0")}>
    {foldState === "open" || foldState === "closed"
      ? <button type="button" data-family-fold aria-expanded={open} onClick={() => onToggle(task.id)}
          aria-label={t(open ? "family.fold" : "family.unfold", { title: task.title })}
          className="lead focus-inset h-(--family-row) rounded-control text-muted hover:text-ink">
          <TreeDisclosureChevron open={open} />
        </button>
      : foldState === "none" && <span aria-hidden="true" className="lead" />}
    {/* The task shown is already open, so its row is not a press. */}
    <Go {...here ? { role: "group", "aria-current": "page" } : { type: "button", onClick: () => onPick(task.id) }} data-family-go aria-label={name} title={task.title}
      className={cn("focus-inset flex h-(--family-row) min-w-0 flex-1 items-center gap-(--family-gap) rounded-control pr-3 text-left text-base",
        foldState === "top" ? "pl-(--hang)" : "pl-0.5",
        !here && "before:pointer-events-none before:absolute before:inset-0 before:-z-1 before:rounded-control before:content-[''] hover:before:bg-hover active:before:bg-press")}>
      <TaskIcon task={task} className="size-4 flex-none" />
      <TaskId id={task.id} className="min-w-(--layout-id-min) flex-none text-xs tabular-nums text-soft" />
      <span className={cn("min-w-0 flex-1 truncate", finished && "text-muted", here && "font-semibold")}>{task.title}</span>
      {order && <span data-family-order className="flex-none text-xs tabular-nums text-muted">{order.shown}</span>}
      {deep && <span aria-hidden="true" className="flex-none text-xs text-muted tabular-nums">{t("family.deep", { count: depth })}</span>}
      {/* A narrow column or screen: the word leaves, so that the title keeps its room; the row's tint still says which. */}
      {here && <span aria-hidden="true" className="flex-none text-xs text-muted max-[359px]:hidden @max-[240px]/tree:hidden">{t("family.here")}</span>}
    </Go>
  </div>;
});

/**
 * The rows a branch's finished children add once read (shownChildren): all of them when its rest is shown, else theirs up
 * to the level's cap, and the line for the rest when they first pass it. None when the level is full and that line stands.
 */
const finishedRows = (count: number, shown: number, rest: number, all: boolean) => {
  if (all) return count;
  const after = shown + rest + count;
  return Math.min(after, FAMILY_LEVEL_CAP) - shown + (after > FAMILY_LEVEL_CAP && rest === 0 ? 1 : 0);
};
/**
 * A branch's finished children: the live index holds only the work still going, so an open branch reads its finished
 * children's pages, as the list's tree does (`resources.finished`); they join the index as they come and take their
 * places in ID order. A branch is small, so all its pages are read at once. Until the rows the server counts under the
 * branch (`joined`) are in the list, the branch is marked as still coming, for the list's way back to where it was.
 */
const FinishedOf = memo(function FinishedOf({ parent, joined, rows, indent }: { parent: string; joined: boolean; /** As many as will come in at this level. */ rows: number; indent: number }) {
  const workspace = useWorkspaceInfo((info) => info.root);
  const options = resources.finished(workspace, parent);
  const page = useInfiniteQuery(options);
  const read = useReadState(options.queryKey);
  const offline = useConnection((state) => state.offline), unreachable = useOutOfReach();
  const { hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = page;
  useEffect(() => {
    if (read.assessment.project && !offline && hasNextPage && !isFetching && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage({ cancelRefetch: false });
  }, [read.assessment.project, offline, hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  if (unreachable) return read.assessment.display ? null : <li><ReadNote kind="absent" /></li>;
  if (read.error) return <li>
    <ReadFailure error={read.error} retry={read.retry} />
  </li>;
  // A row still being read stands as the row that takes its place, so the tree keeps its height when they arrive.
  if (read.fetching || offline && !read.assessment.display) return rows ? <li data-family-loading style={{ paddingLeft: indent }}
    className="**:data-skeleton-row:my-0 **:data-skeleton-row:h-(--family-row) **:data-skeleton-row:gap-(--family-gap) **:data-skeleton-row:pl-[calc(var(--lead)+2px)]">
    <RegionSkeleton shape="familyRows" rows={rows} />
  </li> : <li data-family-loading hidden />;
  // Read, but its rows not yet in the list (they join the index a moment after): still coming, without a mark to see.
  return joined ? null : <li data-family-loading hidden />;
});
