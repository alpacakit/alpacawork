import { standAt } from "@/lib/scroll-away";
import { cn } from "@/lib/utils";
import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { CheckStatus, TaskChecklistView } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { DisclosureBody, DisclosureChevron, MoreLine, onArrival, WidgetDisclosure } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { NewDot, readInk, UnreadWord } from "@/components/ui/new-mark";
import { HeldWords } from "@/components/ui/skeleton";
import { CapCentred, TextMark } from "@/components/ui/text-mark";
import { runModelLabel } from "@/domain/agent-label";
import { AgentLabel } from "@/features/people/AgentLabel";
import { useNarrow } from "@/state/view-store";
import { FeedTurnKey, useFeedChosenStore } from "../feed-chosen";
import { keepPressedRow } from "../reading-position";
import { RowLight } from "../RowLight";
import { checkShares, ShareBar } from "../ShareBar";
import { VerdictSquare } from "../VerdictSquare";
import { CheckFolderTag, CheckOrigin } from "./Checklist";
import { CARD_DISCLOSURE_ROW, CARD_PRESS, CardEnd } from "./LiveWork";
import { TURN_HEADER_END, TurnHeaderLine } from "./TurnHeaderLine";
import { TURN_SUMMARY_ROW, TurnRowHead } from "./TurnRowHead";
import {
  buildTurnCheckIndex,
  divided,
  selectInitialEntries,
  senderNow,
  standingAt,
  turnHeadSpan,
  useTurnChecks,
  type CheckSender,
  type IndexedTurn,
  type TurnBoundary,
  type TurnCheckEntry,
  type TurnChecks,
} from "./turn-checks";
import { turnLight, useCheckPlayback, type Turn } from "./check-playback";
import { useTurnWords } from "./turn-words";
import { useLineMove } from "@/lib/motion";
import { BELT_STEP, useRowBelt } from "@/lib/row-belt";
import { CHECK_ID, CHECK_REASON, CHECK_TITLE, countedAs, lookOf } from "@/components/ui/check-look";
import { CheckMark } from "@/components/ui/check-mark";

type Item = TaskChecklistView["groups"][number]["items"][number];
/** Opens a check on its state now, or as it stood after the event a row ends on (`seq`) when the item has moved on since, as in a past turn. */
type OpenCheck = (itemId: string, seq?: number) => void;
/** Whether a check is unread, for a list that says it; in History every check is in the full ink. */
type Unread = (itemId: string) => boolean;
/** Whether a turn's row ends where the check stands now: an older turn's row is not what is unread. */
const standsNow = (entry: TurnCheckEntry) => entry.latestSeq === standingAt(entry.item)?.seq;
/** Why the result a check stands on sent it back. */
const reasonOf = (event: ReturnType<typeof standingAt>) => event?.kind === "ng" ? event.detail.note : undefined;
/** A check open beside the list, as of the result it is read at; without one, as it stands now. */
export const openCheckKey = (itemId: string, seq?: number) => `${itemId}:${seq ?? ""}`;
/** Whether what is open is this check at the result its row ends on (`seq`): opened without one, it is read as it stands now. */
const rowOpen = (item: Item, seq: number | undefined, open: string | undefined) => open !== undefined
  && (open === openCheckKey(item.id, seq) || (open === openCheckKey(item.id) && seq === standingAt(item)?.seq));
const entryUnread = (entry: TurnCheckEntry, unread: Unread | undefined) => !!unread?.(entry.item.id) && standsNow(entry);
const turnUnread = ({ checks }: IndexedTurn, unread: Unread | undefined) => [...checks.target, ...checks.added].some(entry => entryUnread(entry, unread));
/** What a list's checks count as (`countedAs`); `ngAgain`, whether all that is being checked is NGs looked at again, which no count of its own says. */
type Counts = { ok: number; ng: number; checking: number; unchecked: number; ngAgain: boolean };

const countStatus = (entries: readonly TurnCheckEntry[]): Counts => {
  const counts = { ok: 0, ng: 0, checking: 0, unchecked: 0 };
  for (const entry of entries) counts[countedAs(entry.status, entry.checking)]++;
  return { ...counts, ngAgain: counts.checking === 0 && entries.some(entry => entry.status === "ng" && !!entry.checking) };
};
const countsOf = (checks: TurnChecks): Counts => countStatus([...checks.target, ...checks.added]);

function originSummary(checks: TurnChecks, t: ReturnType<typeof useTurnWords>["t"]) {
  const parts: string[] = [];
  if (checks.targetCount > 0) {
    const allOk = checks.target.every(entry => entry.status === "ok");
    parts.push(t(allOk ? "turns.checklist.turnView.resolved" : "turns.checklist.turnView.toResolve", { n: checks.targetCount }));
  }
  if (checks.addedCount > 0) parts.push(t("turns.checklist.turnView.newCount", { n: checks.addedCount }));
  return parts.join(" · ");
}

const countWords = (counts: Counts) => `${counts.ok} ${counts.ng} ${counts.checking} ${counts.unchecked} ${counts.ngAgain}`;
type CompactCounts = "viewport" | "list";
function TurnCounts({ counts, compact }: { counts: Counts; compact?: CompactCounts }) {
  const { t } = useTurnWords();
  const line = useRef<HTMLSpanElement>(null);
  useLineMove(line, countWords(counts));
  const value = (label: string, count: number) => compact ? (
    <>
      <span className={compact === "list" ? "@max-[380px]/turns:sr-only" : "narrow:sr-only"}>{label}</span>
      <span aria-hidden="true" className={compact === "list" ? "hidden @max-[380px]/turns:inline" : "hidden narrow:inline"}>{count}</span>
    </>
  ) : <span>{label}</span>;
  return (
    <span ref={line} data-turn-check-counts className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums">
      {counts.ok > 0 && (
        <span className="inline-flex items-center gap-1 whitespace-nowrap text-done">
          <TextMark><VerdictSquare kind="ok" size="sm" /></TextMark>
          {value(t("turns.checklist.turn.ok", { n: counts.ok }), counts.ok)}
        </span>
      )}
      {counts.ng > 0 && (
        <span className="inline-flex items-center gap-1 whitespace-nowrap text-(--sent-back)">
          <TextMark><VerdictSquare kind="ng" size="sm" /></TextMark>
          {value(t("turns.checklist.ng", { n: counts.ng }), counts.ng)}
          {counts.ngAgain && <CapCentred data-line-part><CheckMark named look="checking" className="size-3" /></CapCentred>}
        </span>
      )}
      {counts.checking > 0 && (
        <span className="inline-flex items-center gap-1 whitespace-nowrap text-working">
          <TextMark><CheckMark look="checking" className="size-3" /></TextMark>
          {value(t("turns.checklist.checking", { n: counts.checking }), counts.checking)}
        </span>
      )}
      {counts.unchecked > 0 && (
        <span className="inline-flex items-center gap-1 whitespace-nowrap text-soft">
          <TextMark><Icon name="todo" className="size-3" /></TextMark>
          {value(t("turns.checklist.unchecked", { n: counts.unchecked }), counts.unchecked)}
        </span>
      )}
    </span>
  );
}

const PROGRESS_TONES = { ok: "bg-done", ng: "bg-(--sent-back)", checking: "bg-working-part", unchecked: "bg-todo opacity-35" };
function TurnProgress({ counts, short }: { counts: Counts; short: boolean }) {
  return <ShareBar data-turn-check-progress parts={checkShares(counts)} tones={PROGRESS_TONES} className={`h-1 flex-none gap-0.5 ${short ? "w-10" : "w-14"}`} />;
}

/** How long checks took; `null` says that no time was recorded. */
function CheckTook({ ms, className }: { ms: number | null; className: string }) {
  const { t, ui, length } = useTurnWords();
  return <span data-check-took title={t("turns.checklist.took")}
    className={`flex-none whitespace-nowrap text-xs tabular-nums ${ms === null ? "text-muted" : className}`}>{ms === null ? ui("inbox.widgets.noRecord") : length(ms)}</span>;
}

function TurnCheckBand({ counts, tookMs = null, origin, heading, end, compact, showCounts = true }: {
  counts: Counts;
  /** The turn's check time, beside its progress; null shows none. */
  tookMs?: number | null;
  origin?: string;
  heading?: ReactNode;
  end?: ReactNode;
  compact?: CompactCounts;
  showCounts?: boolean;
}) {
  const { t } = useTurnWords();
  const empty = counts.ok + counts.ng + counts.checking + counts.unchecked === 0;
  return (
    <TurnHeaderLine end={(!empty || tookMs !== null || end) && <>
      {!empty && <TurnProgress counts={counts} short={tookMs !== null} />}
      {tookMs !== null && <CheckTook ms={tookMs} className="font-medium text-ink" />}
      {end}
    </>}>
      {heading}
      {empty ? (
        <span data-turn-check-empty className="text-xs font-normal text-soft">{t("turns.checklist.turnView.noneInTurn")}</span>
      ) : (
        <>
          {showCounts && <TurnCounts counts={counts} compact={compact} />}
          {origin && <span className="min-w-0 text-xs break-words text-soft tabular-nums">{origin}</span>}
        </>
      )}
    </TurnHeaderLine>
  );
}

function useTransitionTag(entry: TurnCheckEntry) {
  const { t } = useTurnWords();
  if (entry.status === "ok" && (entry.beforeStatus === "ng" || entry.hadNgInSpan)) {
    const n = entry.ngTotalByEnd;
    return { label: n > 1 ? t("turns.checklist.turnView.tagNgTimesOk", { n }) : t("turns.checklist.turnView.tagNgOk"), tone: "ok" as const };
  }
  if (entry.status === "ng" && entry.ngTotalByEnd > 1 && entry.result) {
    return { label: t("turns.checklist.turnView.tagNgNth", { n: entry.result.n }), tone: "ng" as const };
  }
  if (entry.originKind === "reopened" && entry.status !== "ok") {
    return { label: t("turns.checklist.turnView.tagRecheck"), tone: "recheck" as const };
  }
  return null;
}

const TAG_TONE = { ok: "ok-tint", ng: "ng-tint", recheck: "neutral-tint" } as const;

function turnHeading(number: number, total: number, t: ReturnType<typeof useTurnWords>["t"]) {
  return t("turns.checklist.turnView.turnLabel", { n: number, k: total });
}

/** The verdicts that have just changed, and the checks as they were when they took their places (`useCheckPlayback`). */
type Played = { turn: Turn; placed: TurnChecks };
/** A turn's checks as they are shown now: a verdict that arrives is played (`useCheckPlayback`), and all said of the turn is counted from what is played. */
function usePlayedChecks(checks: TurnChecks): { checks: TurnChecks; played: Played } {
  const latest = useMemo(() => [...checks.target, ...checks.added].map(entry => ({ key: entry.item.id, verdict: `${entry.status}:${entry.latestSeq}`, checking: entry.checking, entry })), [checks]);
  const { rows, placed, turn } = useCheckPlayback(latest);
  return useMemo(() => {
    const of = (shown: typeof rows): TurnChecks => {
      const from = (origin: TurnCheckEntry["origin"]) => shown.flatMap(({ entry }) => entry.origin === origin ? [entry] : []);
      return { ...checks, ...divided(from("target"), from("added")) };
    };
    return { checks: of(rows), played: { turn, placed: of(placed) } };
  }, [checks, rows, placed, turn]);
}

function CheckItemRow({
  id,
  text,
  status,
  source,
  path,
  tag,
  sender,
  checking,
  tookMs,
  light,
  belt,
  unread,
  reason,
  current,
  onSelect,
}: {
  id: string;
  text: string;
  status: CheckStatus;
  source: Item["source"];
  path: Item["path"];
  tag?: ReturnType<typeof useTransitionTag>;
  sender?: CheckSender | null;
  /** The Run checking it now. */
  checking?: string;
  /** How long its results took; null says none was recorded, undefined shows nothing. */
  tookMs?: number | null;
  /** Its verdict has just changed. */
  light?: ReturnType<typeof turnLight>;
  /** One of the rows that trade places as a belt (`TurnCheckRows`), under a line of its own unless it stands first. */
  belt?: "first" | "following";
  /** Undefined where the list does not say it. */
  unread?: boolean;
  /** What failed, where the list says it. */
  reason?: string;
  /** Its details are open beside the list. */
  current?: boolean;
  onSelect: () => void;
}) {
  const { t } = useTurnWords();
  const look = lookOf(status, checking);
  return (
    <li data-belt-row={belt ? id : undefined} className={belt && cn(BELT_LINE, belt === "first" && "before:border-transparent")}>
      <button
        type="button"
        data-turn-check-row={id}
        aria-current={current || undefined}
        title={t("turns.checklist.turnView.openCheck", { id })}
        onClick={onSelect}
        className={cn("group/row grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 px-2 py-3 text-left row-lit row-apart active:[--row-ground:var(--press)] aria-[current=true]:[--row-ground:var(--tint)]")}
      >
        {light && <RowLight key={light.startedAt} {...light} className="row-ground-layer" />}
        <span className="flex items-center self-start text-xs">
          <CapCentred className="min-h-lh">
            <CheckMark look={look} square="sm" className="size-3.5" />
          </CapCentred>
          <span className="sr-only">{t(`turns.checklist.status.${look}`)}</span>
        </span>
        <span className="col-start-2 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
          <span className="inline-flex flex-none items-center gap-x-1.5 whitespace-nowrap">
            <span className={CHECK_ID}>{id}</span>
            <span aria-hidden="true" className="text-soft">·</span>
            <CheckOrigin source={source} />
          </span>
          {/* Short of room, the folder gives way first; then the name of the AI takes a line of its own. */}
          {path && <span className="flex max-w-max min-w-8 grow basis-8"><CheckFolderTag path={path} /></span>}
          {/* A tag may come and go while its row is watched, so it is no taller than the line and the row keeps its height. */}
          {tag && (
            <Tag data-turn-check-tag={tag.tone} tone={TAG_TONE[tag.tone]} className="min-h-0 text-micro">
              {tag.label}
            </Tag>
          )}
          {sender && (
            <AgentLabel
              data-turn-check-sender
              label={runModelLabel(sender)}
              agent={sender.agent}
              className="ms-auto min-w-0 shrink text-xs text-soft"
            />
          )}
        </span>
        <span className="col-start-2 flex min-w-0 items-baseline gap-x-2">
          <span className={`${CHECK_TITLE} flex-1 ${unread === undefined ? "text-ink" : readInk(unread)}`}>{unread && <UnreadWord />}{text}</span>
          {tookMs !== undefined && <CheckTook ms={tookMs} className="text-soft" />}
        </span>
        {/* The list's own ground lies under the reason's, so an open row's colour does not show through it. */}
        {reason && <span className="col-start-2 mt-0.5 min-w-0 rounded-control bg-surface text-xs text-ink">
          <span className="block rounded-control bg-verdict-ng-wash px-2 py-1.5">
            <span data-turn-check-reason className={cn(CHECK_REASON, "line-clamp-2")}>{reason}</span></span></span>}
      </button>
    </li>
  );
}

function TurnEntryRow({
  entry,
  showTook = false,
  showReason = false,
  openCheck,
  turn,
  first,
  unread,
  onSelectItem,
}: {
  entry: TurnCheckEntry;
  showTook?: boolean;
  showReason?: boolean;
  openCheck?: string;
  turn?: Turn;
  first: boolean;
  unread?: Unread;
  onSelectItem: OpenCheck;
}) {
  const { t } = useTurnWords();
  // The ring takes the NG square's place, so the row says NG in its tag.
  const transition = useTransitionTag(entry);
  const tag = entry.checking && entry.status === "ng" && transition?.tone !== "ng" ? { label: t("turns.checklist.status.ng"), tone: "ng" as const } : transition;
  return (
    <CheckItemRow
      id={entry.item.id}
      text={entry.item.text}
      status={entry.status}
      source={entry.item.source}
      path={entry.item.path}
      tag={tag ?? undefined}
      sender={entry.sender}
      checking={entry.checking}
      tookMs={showTook ? entry.tookMs : undefined}
      light={turnLight(turn, entry.item.id)}
      belt={first ? "first" : "following"}
      unread={unread && entryUnread(entry, unread)}
      reason={showReason ? reasonOf(entry.result?.event ?? null) : undefined}
      current={rowOpen(entry.item, entry.latestSeq, openCheck)}
      onSelect={() => onSelectItem(entry.item.id, standsNow(entry) ? undefined : entry.latestSeq)}
    />
  );
}

function TurnSectionHead({ label, entries }: { label: string; entries: readonly TurnCheckEntry[] }) {
  return (
    <div data-turn-check-section className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-2 pt-2 pb-0.5 text-xs font-semibold text-soft">
      <span className="min-w-0">{label}</span>
      <TurnCounts counts={countStatus(entries)} compact="list" />
    </div>
  );
}

/**
 * One section's rows. Folded they are `short`, the others behind "n more". Each check stands once: what the two have in
 * common stays as it is, and a representative OK past it keeps its row while the hidden ones before and after it unfold
 * around it. As verdicts come in, the rows trade places as one belt.
 */
function TurnCheckRows({ short, all, expanded, turn, row }: {
  short: readonly TurnCheckEntry[]; all: readonly TurnCheckEntry[]; expanded: boolean; turn?: Turn; row: (entry: TurnCheckEntry, first: boolean) => ReactNode;
}) {
  const belt = useRef<HTMLDivElement>(null);
  const order = all.map(entry => entry.item.id);
  useRowBelt(belt, order, expanded ? "all" : "short", turn?.at);
  const top = (expanded ? all : short)[0];
  let kept = 0;
  while (kept < short.length && short[kept] === all[kept]) kept++;
  const rep = short[kept], repAt = rep ? all.indexOf(rep, kept) : all.length;
  const rows = (entries: readonly TurnCheckEntry[]) => entries.length > 0 && <ul className="m-0 flex list-none flex-col p-0">{entries.map(entry => row(entry, entry === top))}</ul>;
  const others = (entries: readonly TurnCheckEntry[]) => entries.length > 0 && <DisclosureBody open={expanded} release>{rows(entries)}</DisclosureBody>;
  return (
    <DisclosureBody open swap={`${order.join()}@${turn?.at ?? 0}`} swapStep={BELT_STEP}>
      <div ref={belt} className="relative isolate">
        {rows(all.slice(0, kept))}
        {others(all.slice(kept, repAt))}
        {rep && rows([rep])}
        {others(all.slice(repAt + 1))}
      </div>
    </DisclosureBody>
  );
}

/** The common two-section list: targets then added, each NG → unchecked → OK, with one more toggle. */
export function TurnCheckList({
  checks,
  cap,
  onSelectItem,
  played,
  unread,
  showTook = false,
  showReasons = false,
  openCheck,
}: {
  checks: TurnChecks;
  cap: number;
  /** Say on each check how long it took. */
  showTook?: boolean;
  /** Say under each check sent back what failed. */
  showReasons?: boolean;
  /** The check open beside the list (`openCheckKey`). */
  openCheck?: string;
  onSelectItem: OpenCheck;
  /** Where the list plays the verdicts that arrive. */
  played?: Played;
  unread?: Unread;
}) {
  const { t } = useTurnWords();
  const [expanded, setExpanded] = useState(false);
  const { turn, placed = checks } = played ?? {};
  const initial = useMemo(() => {
    const now = new Map([...checks.target, ...checks.added].map(entry => [entry.item.id, entry]));
    const { target, added, hiddenCount } = selectInitialEntries(placed, cap), shownNow = (entries: TurnCheckEntry[]) => entries.map(({ item }) => now.get(item.id)!);
    return { target: shownNow(target), added: shownNow(added), hiddenCount };
  }, [checks, placed, cap]);
  const both = checks.target.length > 0 && checks.added.length > 0;
  if (checks.total === 0) return null;
  const shown = new Set([...initial.target, ...initial.added]);
  const hidesUnread = !expanded && [...checks.target, ...checks.added].some(entry => !shown.has(entry) && entryUnread(entry, unread));
  const toggle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    keepPressedRow(event.currentTarget);
    setExpanded(open => !open);
  };
  const list = (short: readonly TurnCheckEntry[], all: readonly TurnCheckEntry[]) => <TurnCheckRows short={short} all={all} expanded={expanded} turn={turn} row={(entry, first) => (
    <TurnEntryRow
      key={entry.item.id}
      entry={entry}
      showTook={showTook}
      showReason={showReasons}
      openCheck={openCheck}
      turn={turn}
      first={first}
      unread={unread}
      onSelectItem={onSelectItem}
    />
  )} />;
  return (
    <div data-turn-check-list>
      {both ? (
        <>
          <TurnSectionHead label={t("turns.checklist.turnView.targetSection", { n: checks.targetCount })} entries={checks.target} />
          {list(initial.target, checks.target)}
          <TurnSectionHead label={t("turns.checklist.turnView.addedSection", { n: checks.addedCount })} entries={checks.added} />
          {list(initial.added, checks.added)}
        </>
      ) : checks.target.length ? list(initial.target, checks.target) : list(initial.added, checks.added)}
      {checks.total > cap && (
        <div className="px-2"><MoreLine data-turn-check-more open={expanded} fresh={hidesUnread} onClick={toggle}
          label={expanded
            ? t("turns.checklist.turnView.collapse")
            : t("turns.checklist.turnView.showMore", { n: initial.hiddenCount > 0 ? initial.hiddenCount : checks.total - Math.min(checks.total, cap) })} /></div>
      )}
    </div>
  );
}

// The line over each row of a check list, a part of the row, so that it goes where the row goes. The first one's is clear:
// it fades as the row comes to stand there. A row's ground reaches past its words by its padding (px-2); the line runs
// only as far as the words, as the card's other lines inside its bands do.
const BELT_LINE = "before:mx-2 before:block before:border-t before:border-line before:transition-colors before:duration-(--motion-sweep)";
// A check list in a card: its rows pad themselves 8, so the list stands that much short of the card's line.
const CARD_CHECK_LIST = "px-card pb-2 [--card-hang:--spacing(2)]";

function TurnHeader({
  open,
  onToggle,
  title,
  counts,
  origin,
  footerRow = false,
  quietTitle = false,
  showCounts = true,
  done = false,
  dataToggle,
  turnKey,
}: {
  open: boolean;
  onToggle?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  title: ReactNode;
  counts: Counts;
  origin?: string;
  footerRow?: boolean;
  quietTitle?: boolean;
  showCounts?: boolean;
  done?: boolean;
  dataToggle: string;
  turnKey: string | null;
}) {
  const heading = quietTitle
    ? <span data-done={done || undefined} className="history-footer-title">{title}</span>
    : <span className={`text-xs font-semibold text-ink ${footerRow ? "" : "min-w-0 break-words text-balance"}`}>{title}</span>;
  const content = <TurnCheckBand
    counts={counts}
    origin={origin}
    heading={heading}
    end={onToggle && (footerRow
      ? <span className={TURN_HEADER_END}><DisclosureChevron open={open} /></span>
      : <CardEnd open={open} />)}
    compact={footerRow ? undefined : "viewport"}
    showCounts={showCounts}
  />;
  const baseClass = `${CARD_DISCLOSURE_ROW} stack-row py-2`;
  if (!onToggle) {
    return (
      <div
        data-turn-check-static={dataToggle}
        data-turn-check-for={turnKey ?? undefined}
        className={baseClass}
      >
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-turn-check-toggle={dataToggle}
      data-turn-check-for={turnKey ?? undefined}
      aria-expanded={open}
      onClick={onToggle}
      className={`${baseClass} ${CARD_PRESS}`}
    >
      {content}
    </button>
  );
}

function useTurnCheckFold(defaultOpen: boolean, workingKey?: string | null) {
  const sectionKey = useContext(FeedTurnKey);
  const turnKey = workingKey === undefined ? sectionKey : workingKey;
  const store = useFeedChosenStore();
  const open = useSyncExternalStore(store.subscribe,
    () => (turnKey ? store.turnChecksOpen(turnKey) : undefined) ?? defaultOpen);
  const onToggle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (!turnKey) return;
    keepPressedRow(event.currentTarget);
    store.setTurnChecksOpen(turnKey, !open);
  };
  return { open, onToggle, turnKey };
}

/**
 * Shared disclosure shell for turn-check bands in History: owns the single rule that a 0-check turn renders
 * statically with no toggle button and no empty disclosure body, and every non-empty turn folds through one
 * `DisclosureBody` with no out-of-band duplicate rows.
 */
function TurnCheckDisclosure({
  checks,
  open,
  onToggle,
  turnKey,
  title,
  origin,
  footerRow = false,
  quietTitle = false,
  showCounts = true,
  done = false,
  live = false,
  dataToggle,
  children,
}: {
  checks: TurnChecks;
  open: boolean;
  onToggle: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  turnKey: string | null;
  title: ReactNode;
  origin?: string;
  footerRow?: boolean;
  quietTitle?: boolean;
  showCounts?: boolean;
  done?: boolean;
  /** Its counts change while it is looked at: where they take another line, what is below glides. */
  live?: boolean;
  dataToggle: string;
  children: ReactNode;
}) {
  const empty = checks.total === 0;
  const counts = countsOf(checks);
  const header = (
    <TurnHeader
      open={!empty && open}
      onToggle={empty ? undefined : onToggle}
      turnKey={turnKey}
      title={title}
      counts={counts}
      origin={origin}
      footerRow={footerRow}
      quietTitle={quietTitle}
      showCounts={showCounts}
      done={done}
      dataToggle={dataToggle}
    />
  );
  return (
    <>
      {live ? <DisclosureBody open swap={`${countWords(counts)} ${origin}`}>{header}</DisclosureBody> : header}
      {!empty && <DisclosureBody open={open}>{children}</DisclosureBody>}
    </>
  );
}

type WorkingChecks = { turnKey: string | null; turnNumber: number | null; onSelectItem: OpenCheck; inTray?: boolean };

/**
 * The checks of the live working turn: expanded on a computer, folded on a phone (with counts and progress in the
 * header band). Shown in the same slot with a static empty header when the turn has zero checks.
 */
export function WorkingTurnChecks({ from, to = null, ...props }: WorkingChecks & { from: string | null; to?: string | null }) {
  const { checks } = useTurnChecks(from ? turnHeadSpan({ from, to }) : null);
  if (!checks || props.turnNumber === null) return null;
  // Another turn's checks are no change of these.
  return <PlayedWorkingChecks key={checks.from} {...props} latest={checks} />;
}

function PlayedWorkingChecks({ turnKey, turnNumber, latest, onSelectItem, inTray = false }: WorkingChecks & { latest: TurnChecks }) {
  const narrow = useNarrow();
  const { checks, played } = usePlayedChecks(latest);
  const fold = useTurnCheckFold(!narrow, turnKey);
  const { t } = useTurnWords();
  return (
    <div data-working-turn-checks data-moving-row="checks" className={inTray ? "stack-group" : "stack-group border-t border-line"}>
      <TurnCheckDisclosure
        checks={checks}
        {...fold}
        title={t("turns.checklist.turnView.workingLabel", { n: turnNumber! })}
        origin={originSummary(checks, t)}
        footerRow={inTray}
        live
        dataToggle="working"
      >
        <div className={CARD_CHECK_LIST}>
          <TurnCheckList checks={checks} cap={narrow ? 4 : 6} onSelectItem={onSelectItem} played={played} />
        </div>
      </TurnCheckDisclosure>
    </div>
  );
}

/**
 * A waiting review's checks: rendered flat inside the turn card's footer tray (expanded by default: three compact rows
 * on a phone, six on a computer), using a green all-OK heading only when every check in the turn passed; otherwise
 * showing actual counts and an inline progress pill (or a static empty row when the turn has zero checks).
 */
export function ReviewDoneTurnChecks({ checks, onSelectItem, inTray = false }: { checks: TurnChecks; onSelectItem: OpenCheck; inTray?: boolean }) {
  const narrow = useNarrow();
  const { t } = useTurnWords();
  const fold = useTurnCheckFold(true);
  const label = t("turns.checklist.turnView.checksLabel", { count: checks.total });
  const empty = checks.total === 0;
  const allOk = !empty && checks.ng.length === 0 && checks.unchecked.length === 0;
  return (
    <div data-review-turn-checks data-turn-check-all-ok={allOk || undefined} className={inTray ? "stack-group" : "stack-group border-t border-line"}>
      <TurnCheckDisclosure
        checks={checks}
        {...fold}
        title={allOk
          ? <><VerdictSquare kind="ok" size="sm" />{label}</>
          : label}
        origin={originSummary(checks, t)}
        footerRow
        quietTitle
        showCounts={!allOk}
        done={allOk}
        dataToggle="review"
      >
        <div className={CARD_CHECK_LIST}>
          <TurnCheckList checks={checks} cap={narrow ? 3 : 6} onSelectItem={onSelectItem} />
        </div>
      </TurnCheckDisclosure>
    </div>
  );
}

/** A waiting question's compact checks band inside the footer tray, folded until pressed so its choices stay in view. */
export function QuestionTurnChecks({ checks, onSelectItem, inTray = false }: { checks: TurnChecks; onSelectItem: OpenCheck; inTray?: boolean }) {
  const narrow = useNarrow();
  const { t } = useTurnWords();
  const fold = useTurnCheckFold(false);
  return (
    <div data-question-turn-checks className={inTray ? "stack-group" : "stack-group border-t border-line"}>
      <TurnCheckDisclosure
        checks={checks}
        {...fold}
        title={t("turns.checklist.turnView.checksLabel", { count: checks.total })}
        origin={originSummary(checks, t)}
        footerRow
        quietTitle
        dataToggle="question"
      >
        <div className={CARD_CHECK_LIST}>
          <TurnCheckList checks={checks} cap={narrow ? 4 : 6} onSelectItem={onSelectItem} />
        </div>
      </TurnCheckDisclosure>
    </div>
  );
}

/**
 * A turn's checks footer, placed beside the record's header button (never inside it) so its own press opens
 * the turn's checks without nesting buttons. Shown statically when the turn has zero checks.
 */
export function PastTurnCheckFooter({
  checks,
  turnNumber,
  onSelectItem,
  embedded = false,
  inTray = false,
}: {
  checks: TurnChecks;
  turnNumber?: number;
  onSelectItem: OpenCheck;
  embedded?: boolean;
  inTray?: boolean;
}) {
  const { t } = useTurnWords();
  const fold = useTurnCheckFold(false);
  return (
    <div data-turn-check-footer className={inTray ? "stack-group" : "stack-group border-t border-line"}>
      {/* Inside a result row (`embedded`), the heading uses the quiet footer weight to match embedded TurnWork;
          on a resultless turn (`!embedded`), it keeps semibold ink to match the standalone WorkRow header above it. */}
      <TurnCheckDisclosure
        checks={checks}
        {...fold}
        title={turnNumber === undefined
          ? t("turns.checklist.turnView.checksLabel", { count: checks.total })
          : turnHeading(turnNumber, checks.total, t)}
        origin={originSummary(checks, t)}
        footerRow
        quietTitle={embedded}
        dataToggle="past"
      >
        {inTray ? (
          <div className={CARD_CHECK_LIST}>
            <TurnCheckList checks={checks} cap={6} onSelectItem={onSelectItem} />
          </div>
        ) : (
          <div className="px-card pt-1 pb-2">
            <div className="frame-control-1 bg-well">
              <TurnCheckList checks={checks} cap={6} onSelectItem={onSelectItem} />
            </div>
          </div>
        )}
      </TurnCheckDisclosure>
    </div>
  );
}

const TURN_INDEX_ACTION = "focus-inset flex min-h-8 w-full items-center gap-2 rounded-control px-2 py-1 text-xs text-soft enabled:hover:bg-hover enabled:hover:text-ink enabled:active:bg-press narrow:min-h-11";
// Positioned, so that the rows' words for a screen reader are cut off with them and a folded turn leaves no room to scroll.
const TURN_INDEX_DETAILS = "relative pb-3";

/** An open turn's head stays while its checks scroll: they pass under a line as long as the ones between them. */
const TURN_HEAD_STAYS = "stick-top z-1 bg-surface after:absolute after:inset-x-2 after:bottom-0 after:h-px after:bg-line after:content-['']";

/** Says a turn's head's height on its row (--turn-head), so that a check focused from under the head comes out below it. */
function measureTurnHead(head: HTMLElement | null) {
  const turn = head?.closest<HTMLElement>("[data-turn-index-row]");
  if (!head || !turn) return;
  const sizes = new ResizeObserver(() => turn.style.setProperty("--turn-head", `${head.offsetHeight}px`));
  sizes.observe(head);
  return () => sizes.disconnect();
}

/** Folded while its head stays over its rows, a turn is brought to where the head stands, so the head is not lost above. */
function foldFromHead(head: HTMLElement) {
  const turn = head.closest("[data-turn-index-row]"), area = head.closest<HTMLElement>("[data-widget-page]");
  const at = head.closest("[data-turn-row-head]")?.getBoundingClientRect().top;
  if (!turn || !area || at === undefined || turn.getBoundingClientRect().top >= at) return;
  standAt(area, turn, at);
  // Its rows gone, the list may end here, where a phone's header comes back over it.
  onArrival(turn, () => standAt(area, turn, turn.getBoundingClientRect().top));
}

function EarlierChecks({
  items,
  senders,
  unread,
  showReasons,
  openCheck,
  onSelectItem,
}: {
  items: readonly Item[];
  senders?: TaskChecklistView["senders"];
  unread?: Unread;
  showReasons: boolean;
  openCheck?: string;
  onSelectItem: OpenCheck;
}) {
  const { t } = useTurnWords();
  if (!items.length) return null;
  return (
    <div data-turn-check-earlier>
      <WidgetDisclosure label={t("turns.checklist.turnView.earlier")} count={items.length} fresh={unread && items.some(({ id }) => unread(id))}>
        <ul className={`my-0 flex list-none flex-col divide-y divide-line ${TURN_INDEX_DETAILS}`}>
          {items.map(item => (
            <CheckItemRow
              key={item.id}
              id={item.id}
              text={item.text}
              status={item.status}
              source={item.source}
              path={item.path}
              checking={item.checking}
              sender={senderNow(standingAt(item), item.checking, senders)}
              unread={unread?.(item.id)}
              reason={showReasons ? reasonOf(standingAt(item)) : undefined}
              current={rowOpen(item, standingAt(item)?.seq, openCheck)}
              onSelect={() => onSelectItem(item.id)}
            />
          ))}
        </ul>
      </WidgetDisclosure>
    </div>
  );
}

function TurnSummaryRow({ row, says, focused, beside, fold }: {
  row: IndexedTurn;
  /** The turn's time the row says: when it began, or how long its checks took. */
  says: "began" | "took";
  focused?: boolean;
  /** Leaves its first line's end to a button that stands over it. */
  beside: boolean;
  /** Its checks fold under the row; a turn that checked nothing has none. */
  fold?: {
    open: boolean;
    /** Folded over an unread check. */
    unread: boolean;
    onToggle: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  };
}) {
  const { t } = useTurnWords();
  const title = row.title || (row.live ? "" : t("turns.checklist.turnView.noReport"));
  const end = fold && (
    <>
      {fold.unread && <span className="flex flex-none items-center"><NewDot aria-hidden="true" /><UnreadWord /></span>}
      <span className={TURN_HEADER_END}><DisclosureChevron open={fold.open} /></span>
    </>
  );
  const content = (
    <>
      <TurnRowHead number={row.number} live={row.live} at={says === "began" ? row.from : null} title={title} quiet={!row.title} beside={beside} />
      <TurnCheckBand counts={countsOf(row.checks)} tookMs={says === "took" ? row.checks.tookMs : null} origin={originSummary(row.checks, t)} end={end} compact="list" />
    </>
  );
  const here = { "data-turn-focused": focused || undefined, "aria-current": focused ? "location" as const : undefined };
  if (!fold) {
    return (
      <div data-turn-accordion-static={row.key} {...here} className={`${TURN_SUMMARY_ROW} data-[turn-focused]:bg-tint`}>
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-turn-accordion-toggle={row.key}
      {...here}
      aria-expanded={fold.open}
      onClick={fold.onToggle}
      className={`${TURN_SUMMARY_ROW} hover:bg-hover active:bg-press data-[turn-focused]:bg-tint data-[turn-focused]:active:bg-press focus-inset narrow:min-h-11`}
    >
      {content}
    </button>
  );
}

/**
 * Goes to the turn in History. It stands over the end of the turn row's first line, as a button cannot hold another. On a
 * phone, where the button is larger, it reaches past the end so that its icon stays over the fold's chevron.
 */
function TurnJump({ onClick }: { onClick: () => void }) {
  const { t } = useTurnWords();
  const label = t("turns.checklist.turnView.showInHistory");
  return (
    <Button type="button" variant="quiet" size="icon" data-turn-jump aria-label={label} title={label} onClick={onClick}
      className="focus-inset absolute end-0 top-1.5 narrow:-end-1 narrow:top-1">
      <Icon name="history" className="size-4" />
    </Button>
  );
}

/** A turn of the list, whose checks are shown as they are played. */
function PlayedTurn({ latest, children }: { latest: IndexedTurn; children: (row: IndexedTurn, played: Played) => ReactNode }) {
  const { checks, played } = usePlayedChecks(latest.checks);
  return children({ ...latest, checks }, played);
}

type TurnFolds = { taskId: string | undefined; /** None until a turn to open on is there. */ open: ReadonlySet<string> | null; asked: number | null };

/** What the `tab` keeps outside itself: it is unmounted while another tab, or a check opened from it, is read. */
export type TurnOpening = {
  /** A press that asked for the list: opened on one turn, or on the newest with checks. The same turn can be asked for again. */
  asked: { turnKey?: string; nonce: number } | null;
  onShown: (nonce: number) => void;
  /** The turns that stood open when the list was last read. */
  kept?: readonly string[];
  onFolds: (open: string[]) => void;
};

/**
 * Turn-by-turn checks, each turn's folded under its row. The `tab` is about the turns: it opens on one, shows all of its
 * checks, and goes to a turn in History. The phone's `overview` starts folded and says how long the checks took.
 */
export function TurnCheckIndexList({
  checklist,
  turns,
  mode,
  taskId,
  initialVisibleTurns,
  hasOlderTurns = false,
  onLoadOlder,
  loadingOlder = false,
  unread,
  onSelectItem,
  onJumpTurn,
  focusedTurn,
  openCheck,
  opening,
}: {
  checklist: TaskChecklistView | null | undefined;
  turns: readonly TurnBoundary[];
  mode: "tab" | "overview";
  taskId?: string;
  initialVisibleTurns?: number;
  hasOlderTurns?: boolean;
  onLoadOlder?: () => void;
  loadingOlder?: boolean;
  unread?: Unread;
  onSelectItem: OpenCheck;
  onJumpTurn?: (turnKey: string) => void;
  focusedTurn?: string;
  /** The check open beside the list (`openCheckKey`). */
  openCheck?: string;
  opening?: TurnOpening;
}) {
  const { t } = useTurnWords();
  const list = useRef<HTMLDivElement>(null);
  const index = useMemo(() => checklist ? buildTurnCheckIndex(checklist, turns) : null, [checklist, turns]);
  const visible = index?.turns ?? [];
  const asked = opening?.asked ?? null;
  const newest = visible.find(row => row.checks.total > 0)?.key;
  const [folds, setFolds] = useState<TurnFolds>(() => ({ taskId, open: opening?.kept ? new Set(opening.kept) : null, asked: null }));
  let next = folds.taskId === taskId ? folds : { taskId, open: null, asked: null };
  if (mode === "tab" && (!next.open || (asked && asked.nonce !== next.asked))) {
    // Opened only when asked: a turn that comes in while the list is read stays folded and moves nothing.
    const turn = asked ? asked.turnKey ?? newest : focusedTurn ?? newest;
    if (turn) next = { taskId, open: new Set([...(next.open ?? []), turn]), asked: asked?.nonce ?? null };
  }
  if (next !== folds) setFolds(next);
  const open = next.open;

  const onFolds = opening?.onFolds;
  useEffect(() => { if (open) onFolds?.([...open]); }, [open, onFolds]);

  // The turn the list opens on comes into view with its checks, once per press. Its History button only marks a row, which stays put.
  const target = asked ? asked.turnKey ?? newest : focusedTurn;
  const waiting = !index || (!!target && !visible.some(row => row.key === target));
  const placed = useRef(!!opening?.kept);
  const nonce = asked?.nonce, onShown = opening?.onShown;
  // Not a layout effect: a phone's panel measures its head in one of its own, and the room at the list's end depends on it.
  useEffect(() => {
    if (waiting || (nonce === undefined && placed.current)) return;
    if (target) list.current?.querySelector(`[data-turn-index-row="${CSS.escape(target)}"]`)?.scrollIntoView?.({ block: "nearest" });
    placed.current = true;
    if (nonce !== undefined) onShown?.(nonce);
  }, [target, waiting, nonce, onShown]);

  if (!index || (!visible.length && !index.earlier.length && !hasOlderTurns)) return null;
  const toggleTurn = (key: string, event: ReactMouseEvent<HTMLButtonElement>) => {
    keepPressedRow(event.currentTarget);
    if (next.open?.has(key)) foldFromHead(event.currentTarget);
    setFolds(current => {
      const turned = new Set(current.open);
      if (!turned.delete(key)) turned.add(key);
      return { ...current, open: turned };
    });
  };
  const rest = initialVisibleTurns === undefined ? [] : visible.slice(initialVisibleTurns);
  const foldOlder = rest.length > 0;
  const renderRow = (latest: IndexedTurn) => <PlayedTurn key={latest.key} latest={latest}>{(row, played) => {
    const open = !!next.open?.has(row.key);
    return (
      <li data-turn-index-row={row.key} data-motion-key={row.key} data-motion-row="">
        <div ref={mode === "tab" && open ? measureTurnHead : undefined} data-turn-row-head data-panel-sticky={mode === "tab" && open ? "" : undefined} className={cn("py-1", mode === "tab" && open ? TURN_HEAD_STAYS : "relative")}>
          <TurnSummaryRow row={row} says={mode === "tab" ? "began" : "took"} focused={focusedTurn === row.key} beside={!!onJumpTurn}
            fold={row.checks.total > 0 ? { open, unread: !open && turnUnread(row, unread), onToggle: event => toggleTurn(row.key, event) } : undefined} />
          {onJumpTurn && <TurnJump onClick={() => onJumpTurn(row.key)} />}
        </div>
        {row.checks.total > 0 && (
          <DisclosureBody open={open}>
            <div className={cn(TURN_INDEX_DETAILS, mode === "tab" && "[&_[data-turn-check-row]]:scroll-mt-[calc(var(--turn-head,0px)+--spacing(1))]")}>
              <TurnCheckList checks={row.checks} cap={mode === "tab" ? Infinity : 6} onSelectItem={onSelectItem} unread={unread}
                showTook={mode === "overview" && row.checks.tookMs !== null} showReasons={mode === "tab"} openCheck={openCheck} played={played} />
            </div>
          </DisclosureBody>
        )}
      </li>
    );
  }}</PlayedTurn>;
  const renderRows = (rows: readonly IndexedTurn[]) => rows.length > 0 && (
    <ul data-turn-index-list className="my-0 list-none p-0">{rows.map(renderRow)}</ul>
  );
  // What stands under the rows moves down with them. Outside the fold, older turns come in under it, which moves nothing:
  // it takes the last turn's name, so it is placed anew under them.
  const footer = (
    <div data-motion-key={foldOlder ? "foot" : `foot:${visible.at(-1)?.key ?? ""}`}>
      {hasOlderTurns && onLoadOlder && (
        <div className="turn-index-footer py-1">
          <button
            type="button"
            data-load-older-turns
            disabled={loadingOlder}
            onClick={onLoadOlder}
            className={`${TURN_INDEX_ACTION} justify-center disabled:opacity-60`}
          >
            {t("turns.checklist.turnView.loadOlder")}
          </button>
        </div>
      )}
      {index.earlier.length > 0 && <EarlierChecks key={taskId} items={index.earlier} senders={checklist?.senders} unread={unread} showReasons={mode === "tab"} openCheck={openCheck} onSelectItem={onSelectItem} />}
    </div>
  );
  return (
    <div ref={list} data-turn-check-index={mode} data-turn-check-task={taskId} className="@container/turns">
      {renderRows(foldOlder ? visible.slice(0, initialVisibleTurns) : visible)}
      {foldOlder ? (
        <div data-motion-key="older">
          <WidgetDisclosure
            key={taskId}
            data-turn-older-toggle
            label={t("turns.checklist.turnView.olderTurns")}
            count={hasOlderTurns ? `${rest.length}+` : rest.length}
            fresh={unread && (rest.some(row => turnUnread(row, unread)) || index.earlier.some(({ id }) => unread(id)))}
          >
            {renderRows(rest)}
            {footer}
          </WidgetDisclosure>
        </div>
      ) : footer}
    </div>
  );
}

/** A folded count still being read: what a request's count says when it passed one check. */
function useHeldCount() {
  const { t } = useTurnWords();
  return `${t("turns.checklist.title")} ${t("turns.checklist.turn.ok", { n: 1 })}`;
}

/** The line while the checklist is read, opened: a pale block where the count will stand. */
export function HeldCheckFold({ inTray = false }: { inTray?: boolean }) {
  return <div data-turn-check-held className={inTray ? undefined : "border-t border-line"}>
    <p className={`${CARD_DISCLOSURE_ROW} m-0 py-2 text-xs`}><HeldWords words={useHeldCount()} shown /></p>
  </div>;
}
