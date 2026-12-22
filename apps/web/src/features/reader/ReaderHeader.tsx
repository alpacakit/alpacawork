import { memo, useLayoutEffect, useRef, type ReactNode, type Ref, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Button, HEAD_MARK, HEAD_MARK_GAP } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { useWorked } from "@/components/ui/copy-button";
import { TaskId } from "@/components/ui/task-id";
import { ProjectTile } from "@/components/ui/project-tile";
import { useMarksTasks, useProjectMarks } from "@/data/project-marks";
import { useTaskIndex, useWorkspaceInfo, useWorkspaceWritable } from "@/data/queries";
import { useViewAncestors } from "@/data/view-ancestors";
import type { Task } from "@/data/types";
import { pathTo } from "@/domain/tasks";
import { listNeighbours, useListNavigation, type ListNavigation } from "@/features/tree/list-navigation";
import { closeReaderStep } from "@/state/history-step";
import type { ReaderMode } from "./Reader";
import { navigate, readerNow } from "@/lib/history";
import { useSheetControl } from "./TaskSheet";
import { cn } from "@/lib/utils";
import { useTaskCardOn } from "@/features/coordinator/TaskCard";
import { taskInDraft } from "@/features/coordinator/editor/draft";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { openInboxOverview } from "@/features/inbox/state";

/**
 * The reader's head: one head for whatever the reader shows, which gives it nothing of its own.
 * Row 1, left to right: the path down to this task in IDs,
 * its id and its insert mark (InsertButton), the pager of the gathered, and at the top-right corner the frame's own buttons, Expand and ×
 * (`FrameButtons`). The head writes no title: the reports keep theirs in the text. A report's links open its files.
 * In a shared tab row a quiet Overview button opens the task's one shared overview tab unless that tab is already
 * visible beside it. No footer row: Esc and × close the reader.
 *
 * What the path says depends on what fits, by one rule, at any width, text size or ID's length, so moving between
 * tasks never changes the head's height. The nav is one line tall and lays out in reverse, from the right of what it holds:
 * this ID and its insert mark first, then the parent, the older ancestors (under a 600px head never) and last the project's
 * square. The clip and `useClipInert` hide steps that wrap and remove them from the tab order.
 */
export const ReaderHeader = memo(function ReaderHeader({ ref, task, mode, onFollow, inDeskTab = false }: {
  ref?: Ref<HTMLElement>; task: Task; mode: ReaderMode; onFollow: (id: string) => void; inDeskTab?: boolean }) {
  const { t } = useTranslation("reader");
  const { t: ui } = useTranslation("ui");
  const overviewShown = useVisibleTaskTab(task.id, ref => ref.kind === "task-overview" ? true : undefined).value;
  const index = useTaskIndex();
  const sheet = useSheetControl();
  const path = useRef<HTMLElement>(null);
  useClipInert(path);
  // The opened view names every ancestor, finished ones too; until it is held, the list's rows name those it lists.
  const root = useWorkspaceInfo((info) => info.root);
  const heads = useViewAncestors(root, task.id);
  const ancestors: Pick<Task, "id" | "title">[] = heads ?? pathTo(task.id, index).slice(0, -1);
  const parentId = ancestors.at(-1)?.id;
  return (
    // On a phone's sheet the header moves the sheet as its grip does.
    <header ref={ref} {...sheet?.grip} className={`${readerHeadBox(mode)} @container/reader border-transparent data-scrolled:border-rule`}>
      <div data-reader-head-row className={`-ml-1 flex min-w-0 items-start -mr-3 narrow:ml-0 pr-3 text-xs whitespace-nowrap text-muted ${HEAD_MARK_GAP}`}>
        <div data-reader-head-flow className={`flex min-w-0 flex-1 items-center overflow-x-clip @max-[480px]/reader:flex-wrap ${HEAD_MARK_GAP} ${HEAD_ROW}`}>
          <nav ref={path} data-reader-path aria-label={t("readerHeader.path")} className="flex h-head min-w-min flex-[1_1_0%] flex-row-reverse flex-wrap content-start items-center justify-end gap-x-0.5 gap-y-2 overflow-clip [overflow-clip-margin:0.25rem] narrow:h-11 narrow:gap-x-0">
            <PathProject task={task} />
            {ancestors.map((ancestor, at) => (
              <span key={ancestor.id} style={{ order: ancestors.length - at }} className={`flex flex-none items-center gap-0.5 narrow:gap-0 ${ancestor.id === parentId ? "" : "@max-[600px]/reader:hidden"}`}>
                <PathStep task={ancestor} onFollow={onFollow} />
                <Icon name="right" data-reader-path-separator className="mx-1 w-2.5 flex-none" />
              </span>
            ))}
            {/* On a phone the insert mark's 6px reach past its face (HEAD_MARK) stays inside the path's clip. */}
            <div className={`flex flex-none items-center gap-0.5 narrow:mr-1.5 narrow:gap-0 ${HEAD_ROW}`}>
              <TaskId id={task.id} data-reader-task-id aria-current="page" className="flex-none px-1 text-xs font-medium tabular-nums text-ink narrow:px-0" />
              <InsertButton id={task.id} onInsert={() => taskInDraft(task)} />
            </div>
          </nav>
        </div>
        {!inDeskTab && <>
          <span data-reader-actions className={`flex flex-none items-center ${HEAD_ROW}`}><ListPager id={task.id} /></span>
          <FrameButtons />
        </>}
        {inDeskTab && !overviewShown && (
          <Button type="button" variant="quiet" data-reader-overview-button onClick={() => openInboxOverview(task.id)}
            className={`flex-none gap-1 text-xs ${HEAD_ROW}`}>
            <Icon name="info" className="size-3.5" />
            {ui("inbox.side")}
          </Button>
        )}
      </div>
    </header>
  );
});

/**
 * Puts a task's or automation's label in the input, and the input comes up with focus right after it. It says it
 * worked where it was pressed: the mark turns to ✓ for a moment, as a copy mark does. The mark is the one the empty
 * list's examples go into the input with (`enter`). Where the workspace takes no writes it is not offered, as the
 * input's own # is not.
 */
export function InsertButton({ id, disabled = false, onInsert }: { id: string; disabled?: boolean; onInsert: () => boolean }) {
  const { t } = useTranslation("reader");
  const writable = useWorkspaceWritable();
  const [put, press] = useWorked(onInsert);
  const name = t(put ? "readerHeader.inserted" : "readerHeader.insert", { id });
  return <Button variant="quiet" size="icon" disabled={!writable || disabled} data-insert={put ? "done" : ""} aria-label={name} title={name} className={`text-muted hover:text-ink ${HEAD_MARK}`}
    onClick={press}>
    {put ? <Icon key="check" name="check" className="size-3.5 animate-pop" /> : <Icon key="enter" name="enter" className="size-3.5" />}
  </Button>;
}

/**
 * What the path's clip hides is out of reach, so Tab never stops on an ancestor no one sees. Whether a step went to
 * the hidden line changes with the head's width, the text's size and the IDs, so changed steps or sizes recheck it.
 */
function useClipInert(path: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const nav = path.current;
    if (!nav) return;
    let steps: HTMLElement[] = [];
    const mark = () => {
      const bottom = nav.getBoundingClientRect().bottom;
      const hidden = steps.map(step => step.getBoundingClientRect().top >= bottom);
      for (const [at, step] of steps.entries()) if (step.inert !== hidden[at]) step.inert = hidden[at]!;
    };
    const observer = new ResizeObserver(mark);
    const watch = () => {
      const next = [...nav.children] as HTMLElement[];
      if (next.length === steps.length && next.every((step, at) => step === steps[at])) return;
      observer.disconnect();
      steps = next;
      observer.observe(nav);
      for (const step of steps) observer.observe(step);
    };
    // A subscribed child (such as the project mark) can commit without rerendering this header.
    const children = new MutationObserver(watch);
    children.observe(nav, { childList: true });
    watch();
    // Every new observation delivers its size after layout, before paint. Read the positions then
    // so mounting or switching the reader does not synchronously lay out the whole page for its path.
    return () => { children.disconnect(); observer.disconnect(); };
  }, [path]);
}

/**
 * The project the task is in, when the view holds more than one project: its square only, its name and ID said on
 * hover and to a reader. It stands before the first ID as on a list's row, at that row's distance
 * (8px on a phone, on a computer 6px with the ID's own padding); the › is for going down from task to task.
 */
function PathProject({ task }: { task: Task }) {
  const shows = useMarksTasks();
  const mark = useProjectMarks().get(task.projectId);
  if (!shows || !mark || task.kind === "project") return null;
  return <ProjectTile name={mark.name} color={mark.color} size={18} label={`${mark.name} ${mark.id}`} className="order-last ml-1 narrow:ml-0 narrow:mr-2" />;
}

/**
 * The head's box, the reader's and the one standing while a task is looked up. On a computer its row is a head's row
 * (`min-h-head`, the app bar's 32px controls at the browser's own text size, growing with the text as the bar does)
 * and stands on the bar's head line, beside the bar (styles.css, Head line): a window keeps its head's room over the
 * row (`pt-head-room`, under the window's margin from the screen's top, `readerBox`), and the full screen, which starts
 * at the screen's top, comes down to the line (`pt-head`), so Expand moves nothing in the row. The path keeps the row's
 * height too. The list steps and frame buttons stay on that line; the path and Back give them room. Under the
 * row is the lower half of the 44px it had (6px), so the title keeps its place under the path. On a phone's sheet the
 * row is 44px under the grip, which the sheet's own finger holds. The row clips only across, so a focused button's
 * ring shows whole. The reader's mode picks the box, not a style sheet's selector on it: a still copy keeps the marks
 * style sheets select on (lib/motion.ts), and a copy is no reader.
 */
export const HEAD_ROW = "min-h-head narrow:min-h-11";
export const readerHeadBox = (mode: ReaderMode) => `reader-header flex-none border-b px-4 narrow:px-3 ${{
  sheet: "", embedded: "pt-head-room pb-1.5" }[mode]}`;

export const FrameButtons = memo(function FrameButtons() {
  const { t } = useTranslation("reader");
  const sheet = useSheetControl();
  return <span data-reader-frame-buttons className={`flex flex-none items-center ${HEAD_MARK_GAP} ${HEAD_ROW}`}>
    {sheet && <FrameButton data-reader-grow icon={sheet.whole ? "minimize" : "maximize"}
      label={t(sheet.whole ? "sheet.toShare" : "sheet.toWhole")} pressed={sheet.whole} onPress={sheet.toggleWhole} />}
    <FrameButton data-reader-frame-close icon="close" label={t("readerHeader.close")} title={t("readerHeader.closeShort")} onPress={closeReaderStep} />
  </span>;
});

export function FrameButton({ icon, label, title = label, pressed, disabled, onPress, ...data }: { icon: IconName; label: string; title?: string; pressed?: boolean; disabled?: boolean; onPress: () => void; [data: `data-${string}`]: unknown }) {
  // Every one is the head's 32px circle (HEAD_MARK). The last, ×, ends its circle on the title's right edge, clear of
  // the window's round corner, as a related list's × ends on its rows' edge.
  return <Button variant="ghost" size="icon" {...data} disabled={disabled} aria-pressed={pressed} aria-label={label} title={title} onClick={onPress}
    className={HEAD_MARK}><Icon name={icon} /></Button>;
}

/**
 * An ancestor is its id (no title, at any width), and a reader hears its title. Resting a pointer on it shows the
 * shared task card (useTaskCardOn), but a press on any screen follows it at once: the path is for going there, so
 * a finger is not stopped at the card the way a task's ID in a text is. Its box hugs that id, with the current ID's padding, so the › after it stands as far from it as from
 * the next ID. A finger's 44px runs on from the id over its ›: it may stand first in the row, whose clip would cut anything
 * left of it.
 */
function PathStep({ task, onFollow }: { task: Pick<Task, "id" | "title">; onFollow: (id: string) => void }) {
  const { anchor, trigger, card } = useTaskCardOn<HTMLButtonElement>(task.id, () => onFollow(task.id), { opens: true });
  return <><Button ref={anchor} variant="ghost" aria-label={`${task.id} ${task.title}`} className="relative min-h-6 flex-none justify-start px-1 text-xs tabular-nums text-muted after:absolute after:inset-y-0 after:left-0 after:w-[max(100%+0.5rem,2.75rem)] after:content-[''] hover:bg-transparent hover:underline narrow:min-h-11 narrow:px-0"
    {...trigger}>{task.id}</Button>{card}</>;
}

/** The current list's ordinary row-opening action, in its displayed order. */
export function ListPager({ id, labels, navigation }: { id: string; labels?: { previous: string; next: string }; navigation?: ListNavigation }) {
  const { t } = useTranslation("reader");
  const current = useListNavigation();
  const list = navigation ?? current;
  const { at, previous, next } = listNeighbours(list.ids, id);
  return <span data-list-pager data-gathered-pager={list.total !== undefined && at >= 0 ? "" : undefined} className={`flex flex-none items-center text-xs tabular-nums text-muted ${HEAD_MARK_GAP}`}>
    {list.total !== undefined && at >= 0 && <span data-list-position className="px-1 @max-[600px]/reader:hidden">{t("gathered.position", { current: at + 1, total: list.total })}</span>}
    <FrameButton data-list-previous data-opens-task={previous} icon={labels ? "left" : "up"} label={labels?.previous ?? t("readerHeader.previous")} disabled={!previous}
      onPress={() => { if (previous) list.open(previous); }} />
    <FrameButton data-list-next data-opens-task={next} icon={labels ? "right" : "down"} label={labels?.next ?? t("readerHeader.next")} disabled={at < 0 || !next && !list.loadNext}
      onPress={() => {
        if (next) list.open(next);
        else if (at >= 0 && list.loadNext) {
          // A late page may move only the reader and list from which it was requested.
          const from = readerNow();
          void list.loadNext().then(next => {
            if (next) navigate(() => list.open(next), from);
          });
        }
      }} />
  </span>;
}
