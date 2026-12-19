import { ENTRY_ROW, EntryFace } from "./EntryFace";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type IconName } from "@/components/ui/icon";
import { bringIntoRow } from "@/lib/scroll-more";
import { cn } from "@/lib/utils";
import { TAB, TAB_ROW, TabMarker } from "@/components/ui/tabs";
import type { Task, TaskDetail } from "@/data/types";
import { relatedListsOf } from "./related-lists";
import { panelEntry, toggleReaderPanel, useReaderPanel, type ReaderPanelKind } from "./reader-panel";
import { useViewStore, type ReaderPane } from "@/state/view-store";
import { useReaderIndex } from "@/data/queries";

/** How far, in pixels, an edge of the row with more beyond it fades. */
const FADE = 32;

/**
 * The task's one row of tabs, under its title on every pane, so the title and the way between panes never leave.
 * Drawn as every row of tabs (tabs.tsx). Left, the reader's panes: History (the reports), Overview, Context, Files,
 * numbered by its deliverables once its view says them, and Stats; the one shown is marked. Every task has the same
 * panes: the row is drawn whole from the list's row, so nothing joins it as the task's reads arrive.
 * After a gap, the related lists that open beside what is shown (Task tree, Dependencies), when the task has them; one
 * open is inked, its panel standing under the row.
 * The panes come first so History and Context keep their places from task to task. The row never wraps: where it does
 * not fit (a phone), it scrolls sideways with every word kept, and brings the tab shown into view; an edge with more
 * beyond it fades, so what is out of sight is seen to be there.
 */
export const ReaderEntries = memo(function ReaderEntries({ task, detail, pane, summary = false, hideHistory, panelActive = true }: {
  task: Task; detail: TaskDetail | undefined; pane: ReaderPane; summary?: boolean; hideHistory?: boolean; panelActive?: boolean;
}) {
  const { t } = useTranslation("reader");
  const { t: ui } = useTranslation("ui");
  const history = pane === "task" && !summary;
  const overview = pane === "task" && summary;
  const row = useRef<HTMLDivElement>(null);
  const overflows = useRef(false);
  const [beyond, setBeyond] = useState({ start: false, end: false });
  const measure = (box: HTMLDivElement) => {
    const start = box.scrollLeft > 1, end = box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
    overflows.current = start || end;
    setBeyond(was => was.start === start && was.end === end ? was : { start, end });
  };
  // Clear of the fade, not only inside the row; at an end of the row there is none to clear.
  const bringShown = (box: HTMLDivElement) => {
    const shown = box.querySelector("[aria-current]");
    if (shown) bringIntoRow(box, shown, FADE);
  };
  // Again when the row or what it holds changes size (a count or a related list arriving, a phone turned), and only
  // then: a row scrolled by hand stays where it was left.
  useLayoutEffect(() => {
    const box = row.current;
    if (!box) return;
    let fitted = "";
    const observer = new ResizeObserver(() => {
      const size = `${box.clientWidth}/${box.scrollWidth}`;
      if (fitted !== size) {
        fitted = size;
        bringShown(box);
      }
      measure(box);
    });
    observer.observe(box);
    for (const child of box.children) observer.observe(child);
    const entries = new MutationObserver(records => {
      for (const { addedNodes, removedNodes } of records) {
        for (const node of removedNodes) if (node instanceof Element) observer.unobserve(node);
        for (const node of addedNodes) if (node instanceof Element) observer.observe(node);
      }
    });
    entries.observe(box, { childList: true });
    return () => { entries.disconnect(); observer.disconnect(); };
  }, []);
  const deliverableCount = detail?.deliverableCount;
  const mounted = useRef(false);
  useLayoutEffect(() => {
    const first = !mounted.current;
    mounted.current = true;
    const box = row.current;
    // ResizeObserver handles size changes before paint. If the row already fits, changing its selection needs no scroll.
    if (!box || first || !overflows.current) return;
    bringShown(box);
    measure(box);
  }, [pane, task.id]);
  const fade = `linear-gradient(to right, ${beyond.start ? `transparent, #000 ${FADE}px` : "#000"}, ${beyond.end ? `#000 calc(100% - ${FADE}px), transparent` : "#000"})`;
  return <div ref={row} data-reader-entries onScroll={event => measure(event.currentTarget)} style={beyond.start || beyond.end ? { maskImage: fade } : undefined} className={cn(TAB_ROW, ENTRY_ROW)}>
    <TabMarker current="[aria-current=page]" />
    {!hideHistory && <PaneEntry pane="task" current={history} icon="history" label={t("entries.history")}
      onSelect={() => {
        const state = useViewStore.getState();
        if (state.reader.open && state.selected === task.id) state.setReaderSummary(false);
        else state.openTask(task.id, { reader: true, pane: "task" });
      }} />}
    <PaneEntry pane="overview" current={overview} icon="sidebar" label={ui("inbox.side")}
      onSelect={() => {
        const state = useViewStore.getState();
        if (state.reader.open && state.selected === task.id) state.setReaderSummary(true);
        else {
          state.openTask(task.id, { reader: true, pane: "task" });
          useViewStore.getState().setReaderSummary(true);
        }
      }} />
    {/* The page the task's premises are written on. Upright, it stands narrower in its grid than the other marks,
        so it gives that room back to keep the same space beside its word. */}
    <PaneEntry pane="about" current={pane === "about"} icon="file" iconClassName="-mx-0.5" label={t("entries.context")}
      onSelect={() => selectReaderPane(task.id, "about")} />
    <PaneEntry pane="files" current={pane === "files"} icon="folder" label={t("entries.files")} count={deliverableCount ? t("entries.count", { count: deliverableCount }) : undefined}
      onSelect={() => selectReaderPane(task.id, "files")} />
    <PaneEntry pane="stats" current={pane === "stats"} icon="activity" label={t("entries.stats")}
      onSelect={() => selectReaderPane(task.id, "stats")} />
    <RelatedEntries task={task} pane={pane} active={panelActive} />
  </div>;
});

/**
 * The way to the task's parent and child tasks, and what it waits on. Each opens and closes the related-task
 * panel (ReaderPanel), which stands beside what the reader shows rather than over it, on any pane.
 * A task alone under its project (no parent, no children) shows no Task tree.
 */
const RelatedEntries = memo(function RelatedEntries({ task, pane, active }: { task: Task; pane: ReaderPane; active: boolean }) {
  const { t } = useTranslation("reader");
  const index = useReaderIndex(task);
  const lists = relatedListsOf(task, index);
  const family = lists.family?.entry, dependencies = lists.dependencies?.entry;
  if (!family && !dependencies) return null;
  return <>
    <span aria-hidden className="w-2 flex-none" />
    {family && <RelatedEntry task={task.id} pane={pane} active={active} kind="family" icon="family" label={t("family.entry")} count={lists.family!.count} />}
    {dependencies && <RelatedEntry task={task.id} pane={pane} active={active} kind="dependencies" icon="swap" label={t("entries.dependencies")} count={lists.dependencies!.count} />}
  </>;
});

const RelatedEntry = memo(function RelatedEntry({ task, pane, active, kind, icon, label, count }: {
  task: string; pane: ReaderPane; active: boolean; kind: ReaderPanelKind; icon: IconName; label: string; count: number;
}) {
  const { t } = useTranslation("reader");
  const open = useReaderPanel(state => active && state.kind === kind);
  return <button type="button" data-family-entry={kind === "family" ? "" : undefined} data-reader-panel-entry={kind}
    aria-haspopup="dialog" aria-expanded={open} aria-label={`${label} ${t("family.count", { count })}`} onClick={() => {
      if (!active) useViewStore.getState().openTask(task, { reader: true, pane });
      toggleReaderPanel(kind);
    }} ref={active ? panelEntry[kind] : undefined}
    className={TAB}>
    <EntryFace icon={icon} label={label} count={String(count)} />
  </button>;
});

function selectReaderPane(task: string, pane: ReaderPane) {
  const state = useViewStore.getState();
  if (state.reader.open && state.selected === task) state.setReaderPane(pane);
  else state.openTask(task, { reader: true, pane });
}

const PaneEntry = memo(function PaneEntry({ pane, current, icon, iconClassName, label, count, onSelect }: {
  pane: ReaderPane | "overview"; current: boolean; icon: IconName; iconClassName?: string; label: string; count?: string; onSelect: () => void;
}) {
  const said = [label, count].filter(Boolean).join(" ");
  return <button type="button" data-reader-entry={pane} aria-current={current ? "page" : undefined}
    aria-label={said === label ? undefined : said}
    onClick={() => { if (!current) onSelect(); }}
    className={cn(TAB, "group")}>
    <EntryFace icon={icon} iconClassName={iconClassName} label={label} count={count} />
  </button>;
});
