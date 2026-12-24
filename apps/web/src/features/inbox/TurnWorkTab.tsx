import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { useComposedRefs } from "radix-ui/internal";
import type { TurnHead } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { Popup } from "@/components/ui/popup";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useHeldHistoryMarks, usePeopleStatusFor, useReaderPeople, useReaderTask, useTaskDetail, useWorkspaceInfo } from "@/data/queries";
import { useOfflineShown } from "@/data/reach";
import { turnResources, useKeptUp } from "@/data/turns";
import type { TaskDetail } from "@/data/types";
import { AgentNames } from "@/features/reader/feed-context";
import { COLUMN } from "@/features/reader/reading-column";
import { TurnWordsScope } from "@/features/reader/turns/task-facts";
import { collectTurnHeads, turnBoundaries, useTaskTurnIndex, type TurnBoundary } from "@/features/reader/turns/turn-checks";
import { TURN_SUMMARY_ROW, TurnRowHead } from "@/features/reader/turns/TurnRowHead";
import { TurnTag } from "@/features/reader/turns/TurnTag";
import { EVERYONE, held, TurnWorkDetails, useTurnWork, useTurnWorkAbsence } from "@/features/reader/turns/TurnWork";
import { useHistoryRows, useStableRowTask } from "@/features/reader/use-history-rows";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { FeedTask } from "@/features/reader/WaitingReportActions";
import { TaskPeople } from "@/features/reader/working-context";
import type { HistoryRow } from "@/domain/history-rows";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { openTaskLink } from "@/state/bootstrap";
import { showWorkOfTurn } from "./state";
import { inboxTip } from "./ui/tooltip";

/**
 * The turns somebody worked in, newest first, and the one shown: the one picked, or the newest. One picked that no
 * longer stands (its records went to another turn) is `gone` once no older turn is left to look in: the newest shows.
 */
export function pickWorkTurn(turns: readonly TurnBoundary[], picked: string | undefined, looking: boolean) {
  const found = picked ? turns.findIndex(turn => turn.key === picked) : 0;
  const at = found >= 0 ? found : looking ? -1 : 0;
  return { shown: turns[at], newer: turns[at - 1], older: at < 0 ? undefined : turns[at + 1], gone: found < 0 && !looking };
}

/** The work of a task's turns, one at a time: what History folds under "Work details", for the turn picked in the bar above it. */
export function TurnWorkTab({ taskId, turnKey }: { taskId: string; turnKey?: string }) {
  const { t } = useTranslation("reader");
  const { detail, query: task, retry: readTask } = useTaskDetail(useReaderTask(taskId));
  const index = useTaskTurnIndex(taskId, true, turnKey);
  const { heads, turns } = useMemo(() => {
    const pages = index.data?.pages ?? [], heads = collectTurnHeads(pages);
    return { heads, turns: turnBoundaries(taskId, pages).filter(turn => heads.get(turn.key)!.seats > 0) };
  }, [index.data, taskId]);
  const root = useWorkspaceInfo(info => info.root), version = useHeldHistoryMarks(root, taskId).history;
  // A read that failed, or one from before the latest record, does not settle that a turn is gone.
  const looking = !index.isError && (index.hasNextPage || index.isFetching || index.data?.pages[0]?.of !== version);
  const { shown, newer, older, gone } = pickWorkTurn(turns, turnKey, looking);
  // Let go of a turn that is gone, so the next read of the turns does not look for it again.
  const letGo = gone && !index.isError;
  useEffect(() => { if (letGo) showWorkOfTurn(taskId); }, [letGo, taskId]);
  // The turn before the oldest one held is read ahead, so its button is ready to press.
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = index;
  const readOn = !!index.data && !older && hasNextPage && !isFetching && !isFetchNextPageError;
  useEffect(() => { if (readOn) void fetchNextPage(); }, [readOn, fetchNextPage]);

  const reading = useViewerReading(), { note } = reading;
  const [openRows, setOpenRows] = useState<Record<string, string[]>>(() => reading.initial?.workRows ?? {});
  const openRow = useCallback((turn: string, row: string, open: boolean) => {
    const others = (openRows[turn] ?? []).filter(key => key !== row);
    const next = { ...openRows, [turn]: open ? [...others, row] : others };
    setOpenRows(next);
    note({ workRows: next });
  }, [openRows, note]);
  const area = useRef<HTMLDivElement>(null);
  const scroller = useComposedRefs<HTMLDivElement>(useViewerScroll(reading), measureScrollGutter, area);
  // The newest turn is not held by its key, so the tab goes on to the next one when it comes.
  const show = useCallback((key: string) => {
    note({ scroll: 0 });
    if (area.current) area.current.scrollTop = 0;
    showWorkOfTurn(taskId, key === turns[0]?.key ? undefined : key);
  }, [note, taskId, turns]);

  const head = shown && heads.get(shown.key);
  return <TurnWordsScope>
    <div data-app-content="work" className="flex min-h-0 flex-1 flex-col">
      {shown && <TurnBar turns={turns} shown={shown} newer={newer} older={older} onShow={show}
        hasOlder={hasNextPage} loadingOlder={index.isFetchingNextPage} onLoadOlder={() => void fetchNextPage()} />}
      <div ref={scroller} data-sheet-scroll data-widget-page="work" data-reader-content className="min-h-0 flex-1 overflow-auto scroll-gutter">
        <div data-reading-column="" className={COLUMN.body}>
          {shown && head && detail ? <WorkOfTurn key={shown.key} task={detail} turnKey={shown.key} head={head} openRows={openRows[shown.key] ?? NO_OPEN_ROWS} onRowOpenChange={openRow} />
            : index.isError ? <Unread error={index.error} retry={() => index.isFetchNextPageError ? fetchNextPage() : index.refetch()} />
            : shown && task.isError ? <Unread error={task.error} retry={readTask} />
            : shown || looking ? <RegionSkeleton shape="turnWork" rows={2} />
            : <Message tone="empty" title={t("turns.nothing")} />}
        </div>
      </div>
    </div>
  </TurnWordsScope>;
}

/** A button that cannot be pressed for now, but keeps the focus it was pressed with. */
const RESTING = "aria-disabled:cursor-default aria-disabled:opacity-38 aria-disabled:hover:bg-transparent aria-disabled:active:bg-transparent";

function TurnBar({ turns, shown, newer, older, onShow, hasOlder, loadingOlder, onLoadOlder }: {
  turns: readonly TurnBoundary[]; shown: TurnBoundary; newer?: TurnBoundary; older?: TurnBoundary; onShow: (key: string) => void;
  hasOlder: boolean; loadingOlder: boolean; onLoadOlder: () => void;
}) {
  const { t } = useTranslation("reader");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null), readFrom = useRef<number | null>(null);
  // The button that reads older turns goes with the last of them: the focus it held goes on to the first turn it brought.
  useLayoutEffect(() => {
    if (hasOlder || readFrom.current === null) return;
    if (document.activeElement === document.body) list.current?.querySelectorAll<HTMLElement>("[data-work-turn-row]")[readFrom.current]?.focus();
    readFrom.current = null;
  }, [hasOlder]);
  const step = (turn: TurnBoundary | undefined, icon: "left" | "right", label: string) =>
    <Button type="button" variant="quiet" size="icon" data-work-step={icon} className={cn("flex-none", RESTING)} aria-disabled={!turn || undefined} aria-label={label} {...inboxTip(label)}
      onClick={() => turn && onShow(turn.key)}><Icon name={icon} className="size-4" /></Button>;
  return <div data-inbox-subbar data-work-turn={shown.key} className="flex flex-none items-center gap-1">
    {step(older, "left", t("turns.workTab.previous"))}
    <button ref={button} type="button" data-work-turn-pick aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
      className="focus-inset touch-target-y flex h-(--control) min-w-0 flex-1 items-center gap-2 rounded-control px-2 text-left hover:bg-hover active:bg-press">
      <TurnTag n={shown.number} />
      <span title={shown.title} className="min-w-0 truncate text-sm font-medium text-ink">{shown.title}</span>
      <Icon name="down" className="size-3 flex-none text-muted" />
    </button>
    {step(newer, "right", t("turns.workTab.next"))}
    {open && <Popup open onOpenChange={setOpen} label={t("turns.workTab.pick")} anchorRef={button} pad="menu" className="w-96 max-h-[60dvh]">
      <div ref={list}>{turns.map(turn => <button key={turn.key} type="button" data-work-turn-row={turn.key} data-popup-focus={turn === shown ? "" : undefined}
        aria-current={turn === shown || undefined} onClick={() => { setOpen(false); onShow(turn.key); }}
        className={cn(TURN_SUMMARY_ROW, "focus-inset hover:bg-hover active:bg-press aria-current:bg-tint narrow:min-h-11")}>
        <TurnRowHead number={turn.number} live={turn.live} at={turn.from} title={turn.title} />
      </button>)}</div>
      {hasOlder && <Button type="button" variant="quiet" className={cn("w-full", RESTING)} aria-disabled={loadingOlder || undefined}
        onClick={() => { if (!loadingOlder) { readFrom.current = turns.length; onLoadOlder(); } }}>
        {t("turns.checklist.turnView.loadOlder")}
      </Button>}
    </Popup>}
  </div>;
}

/** Why what is read here is not: out of reach, this device does not hold it; otherwise the read failed, and can be asked again. */
function Unread({ error, retry }: { error: unknown; retry: () => unknown }) {
  const { t } = useTranslation("reader");
  return useOfflineShown() ? <ReadNote kind="absent" /> : <ReadFailure error={error} what={t("turns.workUnread")} retry={retry} />;
}

const NO_ROWS: readonly HistoryRow[] = [], NO_OPEN_ROWS: readonly string[] = [];
const stay = () => {};
/** One turn's work, open: its records are read by the turn, so a turn far below what History holds has all of them. */
function WorkOfTurn({ task, turnKey, head: listed, openRows, onRowOpenChange }: {
  task: TaskDetail; turnKey: string; head: TurnHead; openRows: readonly string[]; onRowOpenChange: (turn: string, row: string, open: boolean) => void;
}) {
  const root = useWorkspaceInfo(info => info.root);
  const version = useHeldHistoryMarks(root, task.id).history;
  const records = useQuery({ ...turnResources.records(root, task.id, turnKey, version ?? ""), enabled: version !== undefined });
  useKeptUp(records, records.data?.of, version, version !== undefined);
  const page = records.data?.page;
  const pages = useMemo(() => page && [page], [page]);
  const people = useReaderPeople(task.id), status = usePeopleStatusFor(task.id);
  const { turns, agentNames } = useHistoryRows(task, people, pages);
  const turn = turns.find(each => each.key === turnKey);
  const rowStates = useMemo(() => new Map(openRows.map(row => [row, true])), [openRows]);
  const box = useRef<HTMLDivElement>(null);
  const live = page?.live?.key === turnKey ? page.live.work : undefined;
  const reading = useTurnWork({ turnKey, head: turn?.head ?? listed, records: turn?.work ?? NO_ROWS, open: EVERYONE, rowStates, onRowOpenChange,
    named: null, setOpen: stay, task: useStableRowTask(task), onFollow: openTaskLink }, box, false, live);
  const absence = useTurnWorkAbsence(reading);
  const unread = records.isError && <Unread error={records.error} retry={() => records.refetch()} />;
  return <FeedTask.Provider value={task}><TaskPeople.Provider value={status}><AgentNames.Provider value={agentNames}>
    <div ref={box} data-turn-work={turnKey} onClickCapture={held} className="@container text-xs">
      {!reading.work ? absence ?? (unread || <RegionSkeleton shape="turnWork" rows={listed.seats} />)
        : page || unread ? <>{unread}<TurnWorkDetails reading={reading} seats /></>
        : <RegionSkeleton shape="turnWork" rows={listed.seats} />}
    </div>
  </AgentNames.Provider></TaskPeople.Provider></FeedTask.Provider>;
}
