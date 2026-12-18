import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CheckStatus, ChecklistSummary, TaskChecklistView } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import { Button, HEAD_MARK } from "@/components/ui/button";
import { rememberOpener } from "@/lib/focus-return";
import { cn } from "@/lib/utils";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TextMark } from "@/components/ui/text-mark";
import { openCheckCatalog } from "@/state/check-catalog";
import { checklistAddress } from "@/domain/viewer-target";
import { closeView } from "@/state/history-step";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { useViewStore } from "@/state/view-store";
import { useProjects } from "@/data/queries";
import { checkRegistration, followingGlobal, registrationWords } from "@/features/checks/check-registration";
import { FeedTask } from "../WaitingReportActions";
import { keepPressedRow } from "../reading-position";
import { ViewerEntryId, useViewerEntry, useViewerReading } from "../viewer/reading";
import { scrollReport } from "../scroll-report";
import { ChecklistActor, ChecklistTimeline, senderActor, timelineHasLead, useChecklistTimeline } from "./ChecklistTimeline";
import { VerdictSquare } from "../VerdictSquare";
import { ChecklistEventDeliverables, ChecklistVerdictVersions } from "./ChecklistDeliverableRefs";
import { asOf, ChecklistOf, EMPTY_CHECKLIST, resultRuns, standingAt, tries, useChecklistRead, type Try, type TurnBoundary } from "./turn-checks";
import { TurnCheckIndexList } from "./TurnChecks";
import { ResultSkills } from "./ResultSkills";
import { resultSkillNames } from "./checklist-timeline-rows";
import { useTurnWords } from "./turn-words";

type Group = TaskChecklistView["groups"][number];
type Item = Group["items"][number];
type CheckEvent = Item["events"][number];
type Sent = Extract<CheckEvent, { kind: "ok" | "ng" }>;
type Senders = TaskChecklistView["senders"];

/** An item's state in the colour the rest of the screen gives it: passed, sent back, still to check, set aside. */
export const CHECK_TONE = { ok: "text-done", ng: "text-(--sent-back)", unchecked: "text-ink", excluded: "text-muted" } as const satisfies Record<CheckStatus, string>;
/** Drawn as one family with the task states (done, to do): a ring, and what became of the check inside it. */
export const CHECK_MARK = { ok: "done", ng: "failed", unchecked: "todo", excluded: "setAside" } as const satisfies Record<CheckStatus, IconName>;
/** What is to be checked: everything but what was set aside. */
export const countChecks = (summary: ChecklistSummary) => summary.ok + summary.ng + summary.unchecked;
const ROW = "group/row flex w-full min-w-0 gap-2 text-left hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink";
/**
 * A line of a list of checks (a Task's, or the list of checks to reuse), pressed whole to unfold: each part sits on the
 * first line of the words, so a line that unfolds to its whole text keeps its marks where they were; the padding centres
 * one line in the row's height.
 */
export const CHECK_LINE = `${ROW} items-start py-[calc((--spacing(8)-1lh)/2)] text-soft narrow:py-[calc((--spacing(11)-1lh)/2)]`;
/** A mark at the head of a check's words, standing on their first line. */
export const WORDS_MARK = "mr-1 inline-flex h-lh items-center align-top";
/** Under a line of checks, what it holds when unfolded: a well, so it reads as this line's and ends before the next line starts. */
export const CHECK_WELL = "mb-2 flex flex-col gap-3 rounded-md px-3 py-2.5";

/**
 * The list of reusable checks, opened from a checklist heading: a gear at the heading's end, as the other headings open
 * what stands behind them (the coordinator's AI, the limits' order), named in its label and tooltip.
 */
export function CheckCatalogButton({ taskId, projectId, className }: { taskId: string; projectId: string; className?: string }) {
  const { t } = useTurnWords();
  const label = t("checkCatalog.open");
  return <Button type="button" variant="ghost" size="icon" data-check-catalog-open aria-label={label} title={label}
    onClick={() => openCheckCatalog({ task: taskId, project: projectId })}
    className={cn(HEAD_MARK, "text-muted hover:text-ink", className)}>
    <Icon name="settings" className="size-3.5" />
  </Button>;
}

/** The task and project whose catalog a check opens. */
const CatalogScope = createContext<{ task: string; project: string } | null>(null);
function useCatalogScope() {
  const feed = useContext(FeedTask);
  return useContext(CatalogScope) ?? (feed && { task: feed.id, project: feed.projectId });
}

/** What reading the checklist shows: its list, the failure that kept it (a list read before may stand behind it), or the wait. */
export const checklistFace = (read: ReturnType<typeof useChecklistRead>, list?: TaskChecklistView | null) =>
  list || read.data?.checklist ? "read" as const : read.errorUpdateCount ? "failed" as const : "wait" as const;

/** The checklist at History's revision, also used by the reports that show checks as of their result. */
export function TaskChecklist({ taskId, projectId, last, emptyReady = false, showBar = true, turns, hasOlderTurns, onLoadOlder, loadingOlder, children }: {
  taskId: string; projectId: string; last: string | undefined; emptyReady?: boolean; showBar?: boolean;
  children?: ReactNode | ((drawerOpen: boolean) => ReactNode);
  turns?: readonly TurnBoundary[]; hasOlderTurns?: boolean; onLoadOlder?: () => void; loadingOlder?: boolean;
}) {
  const read = useChecklistRead(taskId, last);
  const list = last === undefined
    ? (emptyReady ? EMPTY_CHECKLIST : undefined)
    : read.data?.checklist ?? (read.isError ? undefined : null);
  const barVisible = showBar && ((last !== undefined && (!list || list.groups.length > 0 || !!turns?.length)) || (emptyReady && !!turns?.length));
  const address = checklistAddress(taskId);
  const open = useViewStore(state => state.view === address);
  const drawerOpen = barVisible && open;
  return <ChecklistOf.Provider value={list}>
    {barVisible && <ChecklistBar taskId={taskId} address={address} open={open} list={list} read={read} last={last} projectId={projectId}
      turns={turns} hasOlderTurns={hasOlderTurns} onLoadOlder={onLoadOlder} loadingOlder={loadingOlder} />}
    {typeof children === "function" ? children(drawerOpen) : children}
  </ChecklistOf.Provider>;
}

function ChecklistBar({ taskId, projectId, address, open, list, read, last, turns, hasOlderTurns, onLoadOlder, loadingOlder }: {
  taskId: string; projectId: string; address: string; open: boolean; list: TaskChecklistView | null | undefined;
  read: ReturnType<typeof useChecklistRead>; last: string | undefined;
  turns?: readonly TurnBoundary[]; hasOlderTurns?: boolean; onLoadOlder?: () => void; loadingOlder?: boolean;
}) {
  const { t } = useTurnWords();
  const entry = useViewerEntry();
  const [shownEntry, setShownEntry] = useState(entry);
  // Leave the contents attached to the same history entry until the closing animation is over.
  if (open && shownEntry !== entry) setShownEntry(entry);
  const drawer = useId();
  const contents = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const body = contents.current;
    const trigger = toggle.current;
    if (open && trigger) rememberOpener(body, [trigger]);
    if (!open && body?.contains(body.ownerDocument.activeElement)) trigger?.focus({ preventScroll: true });
  }, [open]);
  useEscapeLayer(open, ESCAPE_LAYER.dialog - 1, () => {
    toggle.current?.focus({ preventScroll: true });
    closeView();
  });
  return <section>
    <button ref={toggle} type="button" data-checklist-toggle aria-expanded={open}
      aria-controls={drawer}
      className={`${ROW} min-h-9 items-center justify-between gap-2 rounded-t-md border-b border-rule bg-lit px-2.5 py-1.5 text-sm hover:bg-hover narrow:min-h-11 narrow:py-2`}
      onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        keepPressedRow(event.currentTarget);
        if (open) closeView(); else useViewStore.getState().setView(address);
      }}>
      <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap font-semibold text-ink">
        <TextMark className="text-soft"><Icon name="review" className="size-4" /></TextMark>{t("turns.checklist.heading")}
      </span>
      <span className="flex min-w-0 items-center gap-2 text-right text-xs text-soft">
        {list && <Tally summary={list.summary} />}<DisclosureChevron open={open} />
      </span>
    </button>
    <div ref={contents} id={drawer}>
      <DisclosureBody open={open} swap={checklistFace(read, list)} release>
        <div data-checklist-drawer className="mt-1 rounded-md bg-well px-3 py-1">
          <ViewerEntryId key={shownEntry ?? address} value={shownEntry}>
            <ChecklistBody taskId={taskId} projectId={projectId} list={list} read={read} last={last} turns={turns} hasOlderTurns={hasOlderTurns} onLoadOlder={onLoadOlder} loadingOlder={loadingOlder} />
          </ViewerEntryId>
        </div>
      </DisclosureBody>
    </div>
  </section>;
}

function ChecklistBody({ taskId, projectId, list: providedList, read, last, turns, hasOlderTurns, onLoadOlder, loadingOlder }: {
  taskId: string; projectId: string; list: TaskChecklistView | null | undefined; read: ReturnType<typeof useChecklistRead>; last: string | undefined;
  turns?: readonly TurnBoundary[]; hasOlderTurns?: boolean; onLoadOlder?: () => void; loadingOlder?: boolean;
}) {
  const { t } = useTurnWords();
  const list = providedList ?? read.data?.checklist;
  const face = checklistFace(read, list);
  const [focusedCheck, setFocusedCheck] = useState<{ id: string; nonce: number } | null>(null);
  const failure = <ReadFailure className="my-2" error={read.error ?? undefined} what={t("turns.checklist.unread")} retry={() => read.refetch()} />;
  const behind = last !== undefined && read.isError && read.data?.of !== last;
  const catalog = <CheckCatalogButton taskId={taskId} projectId={projectId} className="ms-auto -me-1.5" />;
  const reading = useViewerReading();
  const turnMode = !!list && !!turns?.length;
  return <CatalogScope value={{ task: taskId, project: projectId }}>
    {face === "read" ? <>{behind && failure}
      {turnMode ? <>
        <div className="flex justify-end py-1 narrow:py-1.5">{catalog}</div>
        <TurnCheckIndexList
          checklist={list}
          turns={turns!}
          mode="accordion"
          taskId={taskId}
          hasOlderTurns={hasOlderTurns}
          onLoadOlder={onLoadOlder}
          loadingOlder={loadingOlder}
          onSelectItem={itemId => setFocusedCheck(prev => ({ id: itemId, nonce: (prev?.nonce ?? 0) + 1 }))}
        />
        {focusedCheck && <ul className="m-0 mt-2 list-none border-t border-rule p-0">
          <Folders list={list!} inWell shown={item => item.id === focusedCheck.id ? { item, status: item.status } : undefined} reading={reading}
            openCheckId={focusedCheck.id} openCheckNonce={focusedCheck.nonce} />
        </ul>}
      </> : <ul className="m-0 list-none p-0"><Folders list={list!} inWell shown={item => ({ item, status: item.status })} counts={list!.groups.length > 1} headingAction={catalog} reading={reading} /></ul>}
      </>
      : <><div className="flex justify-end py-1 narrow:py-1.5">{catalog}</div>
        {face === "failed" ? failure : <RegionSkeleton shape="checklist" className="mt-2" />}</>}
  </CatalogScope>;
}

/**
 * A check as a list draws it: in the state it is drawn with, as of `at` (the record a request ended with), or as it is
 * now without it.
 */
export type Shown = { item: Item; status: CheckStatus; at?: string };
/** What is left to do first: NG, then still to check, then passed, then set aside; otherwise in the order they were added. */
export const CHECK_RANK = { ng: 0, unchecked: 1, ok: 2, excluded: 3 } as const satisfies Record<CheckStatus, number>;
const left = (row: Shown) => row.status === "ng" || row.status === "unchecked";

export function checkFolders(list: TaskChecklistView, shown: (item: Item) => Shown | undefined) {
  return list.groups.map(group => ({ group, rows: group.items.flatMap(item => shown(item) ?? []).sort((a, b) => CHECK_RANK[a.status] - CHECK_RANK[b.status]) }))
    .filter(each => each.rows.length).sort((a, b) => Number(!a.rows.some(left)) - Number(!b.rows.some(left)));
}

/**
 * Every list of checks, the Task's and a record's: the checks `shown` draws (none where it gives nothing), under their
 * folder's name. The folders holding something left to do come first, and in every folder what is left to do leads it.
 * `counts`: each folder says how many of its checks passed, as they are now; a record's list says that once, above it.
 */
export function Folders({ list, shown, counts = false, inWell = false, headingAction, reading, openCheckId, openCheckNonce }: {
  list: TaskChecklistView; shown: (item: Item) => Shown | undefined; counts?: boolean; inWell?: boolean; headingAction?: ReactNode; reading?: ReturnType<typeof useViewerReading>;
  openCheckId?: string; openCheckNonce?: number;
}) {
  const folders = checkFolders(list, shown);
  return <ChecklistVerdictVersions.Provider value={list.verdictVersions}>
    {folders.map(({ group, rows }, index) => <Folder key={group.path ?? ""} group={group} rows={rows} count={counts} senders={list.senders} inWell={inWell} headingAction={index === 0 ? headingAction : undefined} reading={reading}
      openCheckId={openCheckId} openCheckNonce={openCheckNonce} />)}
  </ChecklistVerdictVersions.Provider>;
}

/** Keep results and outstanding states together when the tally takes two lines. */
function Tally({ summary }: { summary: ChecklistSummary }) {
  const { t } = useTurnWords();
  const pair = "flex max-w-full flex-wrap items-baseline justify-end gap-x-2 gap-y-0.5";
  return <span className="flex min-w-0 flex-wrap justify-end gap-x-2 gap-y-0.5 tabular-nums">
    <span className={pair}>
      <span className="whitespace-nowrap text-ink">{t("turns.checklist.ok", { ok: summary.ok, total: countChecks(summary) })}</span>
      {summary.ng > 0 && <span className="whitespace-nowrap text-(--sent-back)">{t("turns.checklist.ng", { n: summary.ng })}</span>}
    </span>
    {(summary.unchecked > 0 || summary.excluded > 0) && <span className={pair}>
      {summary.unchecked > 0 && <span className="whitespace-nowrap text-ink">{t("turns.checklist.unchecked", { n: summary.unchecked })}</span>}
      {summary.excluded > 0 && <span className="whitespace-nowrap text-muted">{t("turns.checklist.excluded", { n: summary.excluded })}</span>}
    </span>}
  </span>;
}

function Folder({ group, rows, count, senders, inWell, headingAction, reading, openCheckId, openCheckNonce }: {
  group: Group; rows: Shown[]; count: boolean; senders: Senders; inWell: boolean; headingAction?: ReactNode; reading?: ReturnType<typeof useViewerReading>;
  openCheckId?: string; openCheckNonce?: number;
}) {
  const { t } = useTurnWords();
  return <li className="border-t border-rule first:border-t-0">
    {/* A folder is a heading under the line above it: quieter than the line, its count right beside its name. */}
    <div className="flex min-h-9 items-center gap-2 font-semibold text-soft narrow:min-h-11"><span className="min-w-0 truncate">{group.path ?? t("turns.checklist.made")}</span>
      {count && <span className="flex-none whitespace-nowrap text-xs font-normal tabular-nums">{t("turns.checklist.ok", { ok: group.summary.ok, total: countChecks(group.summary) })}</span>}{headingAction}</div>
    <ul className="m-0 list-none p-0 pb-1 pl-3">{rows.map(row => <CheckRow key={row.item.id} {...row} senders={senders} inWell={inWell} reading={reading} openCheckId={openCheckId} openCheckNonce={openCheckNonce} />)}</ul></li>;
}

/**
 * Reveal the chosen result with its comment, or the standalone result above the timeline. Use the timeline heading
 * if reopening or setting aside the check leaves no result chosen. Keep the check's name in view in either case.
 */
export function checklistOpening(well: HTMLElement) {
  return well.querySelector<HTMLElement>("[data-check-row=result][data-check-selected]")
    ?? well.querySelector<HTMLElement>("[data-check-said]")
    ?? well.querySelector<HTMLElement>("[data-check-timeline] > div")
    ?? (well.firstElementChild instanceof HTMLElement ? well.firstElementChild : undefined);
}

/**
 * One check as every list of them draws it: its mark, its words and the results it had, opened to what it holds. A
 * record draws it as it stood then (`at`): its mark, its results up to then, and opened, what set its mark then first;
 * the rest of what it holds is the check as it is. Drawn in a well (`inWell`), what it holds sits on the panel's own
 * ground so it still stands apart.
 */
function CheckRow({ item, status, at, senders, inWell, reading, openCheckId, openCheckNonce }: Shown & {
  senders: Senders; inWell: boolean; reading?: ReturnType<typeof useViewerReading>;
  openCheckId?: string; openCheckNonce?: number;
}) {
  const { t } = useTurnWords();
  const saved = reading?.initial?.checks?.[item.id];
  const [open, setOpen] = useState(saved !== undefined);
  const reveal = useRef(false);
  const focusRequest = openCheckId === item.id ? openCheckNonce : undefined;
  // Opened, it leads with what set its mark (now, or when the record ended), or with the result its reader picked until
  // it is closed again.
  const headRef = useRef<HTMLButtonElement>(null);
  const wellRef = useRef<HTMLDivElement>(null);
  const saidRef = useRef<HTMLParagraphElement>(null);
  const [picked, setPicked] = useState<number | null>(saved ?? null);
  const saveChoice = (opening: boolean, seq: number | null) => {
    if (!reading) return;
    reading.noteChecks(item.id, opening, seq);
  };
  const pick = (seq: number | null) => {
    setPicked(seq);
    saveChoice(open, seq);
  };
  useEffect(() => {
    if (focusRequest === undefined) return;
    reveal.current = true;
    setOpen(true);
  }, [focusRequest, item.id]);
  useEffect(() => {
    const head = headRef.current, well = wellRef.current;
    if (!open || !reveal.current || !head?.closest("[data-checklist-drawer]") || !well) return;
    reveal.current = false;
    return scrollReport(head, { revealThrough: checklistOpening(well) ?? well });
  }, [open]);
  const state = checkLead(item, at, picked);
  const { all, lead, current } = state;
  const scope = useCatalogScope();
  const timelineRead = useChecklistTimeline(scope?.task ?? null, item, open);
  const swap = `${timelineRead.status}:${timelineRead.data?.entries.length ?? 0}:${timelineRead.isError ? 1 : 0}:${lead?.seq ?? ""}`;
  return <li>
    {/* Its results stay where they were as the line unfolds to its whole text (CHECK_LINE). */}
    <button ref={headRef} type="button" data-check-item={item.id} aria-expanded={open} onClick={event => {
      keepPressedRow(event.currentTarget);
      reveal.current = !open;
      if (open) setPicked(null);
      setOpen(!open);
      saveChoice(!open, null);
    }} className={CHECK_LINE}>
      <CheckMark status={status} />
      <CheckOrigin source={item.source} />
      {/* Its results stand beside its words, or on a phone under them, so the words keep the line's width; the current list
          puts them under the words, where the latest round at the end reads with the run it came from. */}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-start gap-2 narrow:flex-col narrow:gap-0.5">
          <span className={`min-w-0 flex-1 ${open ? "break-words" : "line-clamp-2 break-words"} ${status === "excluded" ? "text-muted line-through" : "text-ink"}`}>{item.text}</span>
          {!current && <Runs item={item} at={at} />}
        </span>
        {current && <ResultTrail results={all} status={status} />}
      </span>
      <span className="flex h-lh flex-none items-center"><DisclosureChevron open={open} /></span></button>
    {state.standing && (state.standing.kind === "ok" || state.standing.kind === "ng") && <ChecklistEventDeliverables seq={state.standing.seq} compact />}
    {/* Unfolded, what the line holds sits in a well under it, its words in line with the line's own, so it reads as this
        line's and ends before the next line starts. A record first says the result that set its mark, whole; the current
        list says it in its timeline row. Then every result as a row to read any of them in its place, then what it asks
        and where it comes from. */}
    <DisclosureBody open={open} swap={swap} release className="mr-0 pr-0"><div ref={wellRef} data-fold-surface="" className={`${CHECK_WELL} ml-3 ${inWell ? "bg-raised" : "bg-well"}`}>
      <CheckDetailBody item={item} senders={senders} state={state} timelineRead={timelineRead} inWell={inWell}
        scope={scope} saidRef={saidRef} onPick={pick} />
    </div></DisclosureBody></li>;
}

/**
 * Where a check's lead result stands (above the timeline vs inside its timeline row) and which event is shown.
 * Decided from the item's own events before any timeline read, so a late/failed/retried read never moves it.
 */
export function checkLead(item: Item, at: string | undefined, picked: number | null) {
  const all = tries(item), until = asOf(at), standing = standingAt(item, at);
  const chosen = all.find(each => each.event.seq === picked) ?? all.find(each => each.event === standing);
  const lead = chosen?.event ?? standing;
  const current = at === undefined;
  const leadInTimeline = current && lead !== null && lead.kind !== "added" && timelineHasLead(item, all);
  const sayLead = lead !== null && !leadInTimeline;
  return { all, until, standing, chosen, lead, current, leadInTimeline, sayLead };
}

/** Shared body for a check item's details: lead verdict, timeline, pass/reason, and how/source metadata. */
export function CheckDetailBody({ item, senders, state, timelineRead, inWell, scope, saidRef, onPick, variant = "well" }: {
  item: Item; senders: Senders; state: ReturnType<typeof checkLead>;
  timelineRead: ReturnType<typeof useChecklistTimeline>; inWell: boolean;
  scope: { task: string; project: string } | null; saidRef: React.RefObject<HTMLParagraphElement | null>;
  onPick: (seq: number | null) => void; variant?: "well" | "page";
}) {
  const { t } = useTurnWords();
  const { all, until, chosen, lead, current, leadInTimeline, sayLead } = state;
  const global = globalCheck(item.source);
  const skillNames = useMemo(() => resultSkillNames(item, timelineRead.data), [item, timelineRead.data]);
  const shownSkills = lead && (lead.kind === "ok" || lead.kind === "ng") ? skillNames.get(lead.seq) ?? [] : [];
  return <>
    {sayLead && lead && <Said variant={variant} saidRef={saidRef} event={lead} n={chosen?.n} after={Date.parse(lead.at) > until} senders={senders} />}
    <ChecklistTimeline taskId={scope?.task ?? null} item={item} timelineRead={timelineRead} senders={senders} inWell={inWell} saidRef={saidRef} all={all} until={until} shown={lead} pick={onPick}
      first={!sayLead} detailBody={current ? event => <ResultBody event={event} /> : undefined}
      leadPlacement={current ? (leadInTimeline ? "timeline" : "above") : "record"} />
    {/* The pass condition stays readable whole under its own heading even when it matches the check's line. */}
    <div data-check-notes={variant} className="flex flex-col gap-3 border-t border-rule pt-3">
      <Part label={t("turns.checklist.pass")}><p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{item.pass}</p></Part>
      {item.reason && <Part label={t("turns.checklist.reasonLabel")}><p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{item.reason}</p></Part>}</div>
    {/* How it is checked and where it comes from, as small print under the rest: each named beside what it says. */}
    <dl data-check-meta={variant} className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
      {/* A check that follows a global one is checked its global way, and this project's own way under it. */}
      <dt className="text-soft">{t("turns.checklist.howLabel")}</dt>
      <dd data-check-meta-how className="m-0 flex min-w-0 flex-col text-ink"><span>{t(`turns.checklist.how.${item.how}`)}</span>
        {global && item.howText && <span data-check-meta-note className="whitespace-pre-wrap wrap-anywhere">{t("turns.checklist.howHere", { how: item.howText })}</span>}
        {global && item.command && <>{!item.howText && <span data-check-meta-note>{t("turns.checklist.howHereCommand")}</span>}
          <code data-check-code className="font-mono wrap-anywhere whitespace-pre-wrap">{item.command}</code></>}</dd>
      <CheckSourceMeta item={item} scope={scope} t={t} labelClassName="text-soft" />
    </dl>
    <ResultSkills names={shownSkills} className="border-t border-rule pt-3" />
  </>;
}

/**
 * Where a check comes from, shown in every detail view: a reused check by its number opening the list at that check,
 * the project it is registered in, or what made this task's own; then the global check it follows, when it is another.
 */
export function CheckSourceMeta({ item, scope, t, labelClassName }: {
  item: Item; scope: { task: string; project: string } | null; t: TFunction<"reader">; labelClassName?: string;
}) {
  const projects = useProjects();
  const reused = item.source.kind === "catalog" ? item.source.check : null;
  // A project check's scope waits until the current project is known; never label it as an ancestor meanwhile.
  const registration = item.source.kind === "catalog" && (item.source.project === null || scope)
    ? checkRegistration(item.source.project, scope?.project ?? null, projects) : null;
  const follows = item.source.kind === "catalog"
    ? followingGlobal(item.source.project, item.source.check, item.source.global) : undefined;
  return <>
    <dt className={labelClassName}>{t("turns.checklist.sourceLabel")}</dt>
    <dd data-check-meta-source className="m-0 flex min-w-0 flex-col items-start text-ink">
      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        {reused && scope
          ? <button type="button" data-check-source-btn onClick={() => openCheckCatalog({ ...scope, check: reused, path: item.path })}
              className="-mx-1 cursor-pointer rounded-sm px-1 text-left underline underline-offset-2 hover:bg-hover narrow:-my-3.5 narrow:py-3.5">{sourceWords(item.source, t)}</button>
          : <span>{sourceWords(item.source, t)}</span>}
        {registration && <span data-check-registration className="text-soft">{registrationWords(registration, t)}</span>}
      </span>
      {follows && <span className="text-soft">{t("turns.checklist.follows", { check: follows })}</span>}
    </dd>
  </>;
}

/** The rule beside what was said: the colour of the result it is. */
const SAID_RULE = { ok: "border-done", ng: "border-(--sent-back)" } as const;

/**
 * What a check's opened part leads with: one event, whole. A result is named by which of the item's results it was
 * ("Result 3: NG"), then when and who sent it, and in a record whether it came after the request (`after`); what was done
 * to the item itself (added, reopened, set aside) by what it was.
 */
function Said({ event, n, after, senders, saidRef, variant = "well" }: {
  saidRef: React.RefObject<HTMLParagraphElement | null>; event: CheckEvent; n: number | undefined; after: boolean; senders: Senders; variant?: "well" | "page";
}) {
  const { t, clock } = useTurnWords();
  const actor = senderActor(event.run, senders);
  const sent = event.kind === "ok" || event.kind === "ng" ? event : null;
  const what = sent ? t(`turns.checklist.status.${sent.kind}`) : t(`turns.checklist.event.${event.kind}`);
  return <div data-check-said={variant}
    className={`flex min-w-0 flex-col gap-1 border-l-2 pl-3 ${sent ? SAID_RULE[sent.kind] : "border-rule"}`}>
    <p ref={saidRef} tabIndex={-1}
      data-check-said-head
      className="checklist-destination m-0 flex flex-wrap items-baseline gap-x-2 rounded-sm focus-visible:outline-2">
      {variant === "page" && sent && <span data-check-said-icon className="inline-flex self-center"><VerdictSquare kind={sent.kind} /></span>}
      <span className={sent ? `font-semibold ${CHECK_TONE[sent.kind]}` : "text-ink"}>{sent && n ? t("turns.checklist.nth", { n, what }) : what}</span>
      <span className="text-xs text-soft tabular-nums">{clock(event.at)}</span>
      {(actor || event.run) && <span className="text-xs text-soft">{actor ? <ChecklistActor actor={actor} /> : event.run}</span>}
      {sent && sent.detail.via !== "ok" && sent.detail.via !== "ng" && <span className="text-xs text-soft">{t(`turns.checklist.via.${sent.detail.via}`)}</span>}
      {after && <span className="text-xs text-soft">{t("turns.checklist.afterThis")}</span>}</p>
    {sent && <ResultBody event={sent} via={false} />}
  </div>;
}

/**
 * What a result says beyond its verdict: how it was sent, a test's command and outcome, and what was found, whole. Said
 * once, either under the lead or in the timeline row a person chose, so a result is never read twice.
 */
export function ResultBody({ event, via = true }: { event: Sent; via?: boolean }) {
  const { t } = useTurnWords();
  const { detail } = event;
  const trial = detail.trial;
  return <>
    {via && detail.via !== "ok" && detail.via !== "ng" && <p className="m-0 text-xs text-soft">{t(`turns.checklist.via.${detail.via}`)}</p>}
    {trial && <p className="m-0 flex flex-wrap gap-x-2 text-xs text-soft"><code className="font-mono wrap-anywhere whitespace-pre-wrap text-ink">{shellCommand(trial.argv)}</code>
      <span className="whitespace-nowrap">{t("turns.checklist.exit", { code: detail.exitCode })}</span>
      <span>{trial.commit ? t("turns.checklist.commit", { commit: trial.commit.slice(0, 7) }) : t("turns.checklist.noCommit")}</span>
      <span className={trial.dirty === true ? "font-semibold text-ink" : undefined}>{t(trial.dirty === null ? "turns.checklist.dirtyUnknown" : trial.dirty ? "turns.checklist.dirty" : "turns.checklist.clean")}</span></p>}
    {!trial && detail.exitCode !== undefined && <p className="m-0 text-xs text-soft">{t("turns.checklist.exit", { code: detail.exitCode })}</p>}
    {detail.note && <p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{detail.note}</p>}
    <ChecklistEventDeliverables seq={event.seq} />
  </>;
}

/** The last results a check's line shows; every one of them is in its opened part. */
const SHOWN_RUNS = 3;
/**
 * At the end of a check's line, once it was sent back and had more than one result: each in its state's colour, in the
 * order they came, "NG ×2 → OK", so how many tries it took to pass reads without opening it. One result alone is its
 * mark's already, and passes alone ("OK ×2") would read as passing on the second try.
 */
function Runs({ item, at }: { item: Item; at?: string }) {
  const { t } = useTurnWords();
  const runs = resultRuns(item, at);
  if (runs.reduce((sum, run) => sum + run.n, 0) < 2 || !runs.some(run => run.kind === "ng")) return null;
  const cut = Math.max(0, runs.length - SHOWN_RUNS);
  return <span data-check-runs className="flex min-h-lh flex-none items-center gap-x-1 text-xs whitespace-nowrap tabular-nums">
    {cut > 0 && <span aria-hidden className="text-muted">…</span>}
    {runs.slice(cut).map((run, index) => <span key={cut + index}>
      {index + cut > 0 && <span className="text-muted"><span aria-hidden>→ </span><span className="sr-only">, </span></span>}
      <span className={CHECK_TONE[run.kind]}>{run.n > 1 ? t("turns.checklist.times", { what: t(`turns.checklist.status.${run.kind}`), n: run.n }) : t(`turns.checklist.status.${run.kind}`)}</span></span>)}</span>;
}

/** How many of a current line's earlier results stand under its words: the tail, with … for the rest. */
const SHOWN_TRAIL = 5;
/**
 * Under a current check's words, each result it had in the order they came, with how many and what the latest was at the
 * end. A single result is the line's mark already, and an item still to check or set aside is not repainted by a past
 * verdict: the line keeps the state the checklist gives it.
 */
export function ResultTrail({ results, status }: { results: Try[]; status: CheckStatus }) {
  const { t } = useTurnWords();
  const latest = results.at(-1);
  if (!latest || results.length < 2 || (status !== "ok" && status !== "ng")) return null;
  const earlier = results.slice(0, -1);
  const cut = Math.max(0, earlier.length - SHOWN_TRAIL);
  return <span data-check-trail className="flex min-h-lh min-w-0 flex-wrap items-center gap-x-1 gap-y-1 text-xs whitespace-nowrap tabular-nums">
    {cut > 0 && <span aria-hidden className="text-muted">…</span>}
    {earlier.slice(cut).map(({ event, n }) => <span key={event.seq} className="flex flex-none items-center gap-1">
      <VerdictSquare kind={event.kind} size="sm" />
      <span className="sr-only">{t("turns.checklist.timeline.nthResult", { n, what: t(`turns.checklist.status.${event.kind}`) })}</span>
      {n !== latest.n - 1 && <span aria-hidden className="w-1 border-t border-line" />}
    </span>)}
    <span className="inline-flex flex-none items-center gap-1">
      <span aria-hidden className="text-muted">→</span>
      <span data-check-latest className={`inline-flex items-center gap-1 rounded-full border border-lit-line bg-well py-0.5 ps-1 pe-2 font-semibold ${CHECK_TONE[latest.event.kind]}`}>
        <VerdictSquare kind={latest.event.kind} size="sm" />
        {t("turns.checklist.timeline.nthResult", { n: latest.n, what: t(`turns.checklist.status.${latest.event.kind}`) })}
      </span>
    </span>
  </span>;
}

/** A check's state as every list of checks draws it: its mark on the first line of the words, and its state in words for a reader. */
function CheckMark({ status }: { status: CheckStatus }) {
  const { t } = useTurnWords();
  return <><span className={`flex h-lh flex-none items-center ${CHECK_TONE[status]}`}>
    {status === "ok" || status === "ng" ? <VerdictSquare kind={status} /> : <Icon name={CHECK_MARK[status]} className="size-4" />}
  </span>
    <span className="sr-only">{t(`turns.checklist.status.${status}`)}</span></>;
}

/**
 * Where a check comes from at the head of its row: a reused check by its number in the list of checks, or a check made
 * only for this task. The visible word stays short; a screen reader hears the full meaning.
 */
export function CheckOrigin({ source }: { source: Item["source"] }) {
  const { t } = useTurnWords();
  if (source.kind === "catalog") return <span data-check-origin="catalog" className="flex h-lh flex-none items-center whitespace-nowrap">
    <span aria-hidden className="font-mono text-xs text-working tabular-nums">{source.check}</span>
    <span className="sr-only">{t("turns.checklist.source.catalog", { check: source.check })}</span>
  </span>;
  return <span data-check-origin="task" className="flex h-lh flex-none items-center whitespace-nowrap">
    <span aria-hidden className="text-xs text-soft">{t("turns.checklist.taskOnly")}</span>
    <span className="sr-only">{t("turns.checklist.made")}</span>
  </span>;
}

/** Where a check comes from, in the words a reader knows: a reused check by its number, or made in this task and from what. */
export function sourceWords(source: Item["source"], t: TFunction<"reader">) {
  switch (source.kind) {
    case "catalog": return t("turns.checklist.source.catalog", { check: source.check });
    case "none": return t("turns.checklist.source.none");
    default: return t(`turns.checklist.source.${source.kind}`);
  }
}

/** One part of an unfolded line: its name, then what it says. */
export function Part({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-1"><p className="m-0 text-soft">{label}</p>{children}</div>;
}

/** The global check an item follows: the one its project check follows, or the check itself when it was taken from the global list. */
export const globalCheck = (source: Item["source"]) =>
  source.kind !== "catalog" ? undefined : source.global?.check ?? (source.project === null ? source.check : undefined);

/** Words a shell reads as its own syntax where a command starts, so typed bare there they would not run as the test did. */
const RESERVED = new Set(["!", "[[", "]]", "{", "}", "case", "coproc", "do", "done", "elif", "else", "esac", "fi", "for", "function", "if", "in", "select", "then", "time", "until", "while"]);
/**
 * A test's command as a shell would need it typed to run the same: spaces and empty arguments keep their bounds, and a
 * command named like a reserved word or an assignment (`name=value`) is quoted so it still runs as the command.
 */
export const shellCommand = (argv: readonly string[]) => argv.map((word, at) =>
  /^[\w@%+=:,./-]+$/u.test(word) && !(at === 0 && (RESERVED.has(word) || word.includes("="))) ? word : `'${word.replaceAll("'", "'\\''")}'`).join(" ");
