import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { CheckStatus, TaskChecklistView } from "@alpacawork/contract";
import { Tag } from "@/components/ui/tag";
import { DisclosureBody, DisclosureChevron, MoreLine, WidgetDisclosure } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { HeldWords } from "@/components/ui/skeleton";
import { CapCentred, TextMark } from "@/components/ui/text-mark";
import { runModelLabel } from "@/domain/agent-label";
import { AgentLabel } from "@/features/people/AgentLabel";
import { useNarrow } from "@/state/view-store";
import { useFeedClock } from "../feed-context";
import { FeedTurnKey, useFeedChosenStore } from "../feed-chosen";
import { keepPressedRow } from "../reading-position";
import { lightRow } from "../scroll-report";
import { VerdictSquare } from "../VerdictSquare";
import { CheckOrigin } from "./Checklist";
import { CARD_DISCLOSURE_ROW, CARD_PRESS, CardEnd } from "./LiveWork";
import { TURN_HEADER_END, TurnHeaderLine } from "./TurnHeaderLine";
import { useOlderTurnsFocus } from "./older-focus";
import { LiveTurnMark, TURN_SUMMARY_ROW, TurnRowHead, useTurnRowTitle } from "./TurnRowHead";
import {
  buildTurnCheckIndex,
  selectInitialEntries,
  senderForEvent,
  standingAt,
  turnHeadSpan,
  useTurnChecks,
  type CheckSender,
  type IndexedTurn,
  type TurnBoundary,
  type TurnCheckEntry,
  type TurnChecks,
} from "./turn-checks";
import { TurnTag } from "./TurnTag";
import { useTurnWords } from "./turn-words";
import { CHECK_TONE, CHECK_MARK } from "@/components/ui/check-look";

type Item = TaskChecklistView["groups"][number]["items"][number];
/** Opens a check on its state now, or as it stood after the event a row ends on (`seq`) when the item has moved on since, as in a past turn. */
type OpenCheck = (itemId: string, seq?: number) => void;
type Counts = { ok: number; ng: number; unchecked: number };

const countStatus = (entries: readonly TurnCheckEntry[]): Counts => {
  const counts = { ok: 0, ng: 0, unchecked: 0 };
  for (const entry of entries) counts[entry.status]++;
  return counts;
};
const countsOf = (checks: TurnChecks): Counts => ({ ok: checks.ok.length, ng: checks.ng.length, unchecked: checks.unchecked.length });

function originSummary(checks: TurnChecks, t: ReturnType<typeof useTurnWords>["t"]) {
  const parts: string[] = [];
  if (checks.targetCount > 0) {
    const allOk = checks.target.every(entry => entry.status === "ok");
    parts.push(t(allOk ? "turns.checklist.turnView.resolved" : "turns.checklist.turnView.toResolve", { n: checks.targetCount }));
  }
  if (checks.addedCount > 0) parts.push(t("turns.checklist.turnView.newCount", { n: checks.addedCount }));
  return parts.join(" · ");
}

type CompactCounts = "viewport" | "list" | "columns";
/** Where only the number is said: on a phone, in a tight list, or until the turn list has room for its reports and the words. */
const COUNT_WORDS = {
  viewport: ["narrow:sr-only", "hidden narrow:inline"],
  list: ["@max-[380px]/turns:sr-only", "hidden @max-[380px]/turns:inline"],
  columns: ["@max-5xl/turns:sr-only", "hidden @max-5xl/turns:inline"],
} as const satisfies Record<CompactCounts, readonly [string, string]>;
function TurnCounts({ counts, compact }: { counts: Counts; compact?: CompactCounts }) {
  const { t } = useTurnWords();
  const value = (label: string, count: number) => compact ? (
    <>
      <span className={COUNT_WORDS[compact][0]}>{label}</span>
      <span aria-hidden="true" className={COUNT_WORDS[compact][1]}>{count}</span>
    </>
  ) : <span>{label}</span>;
  // In the turn list's columns each count keeps its own, so one that is zero leaves its place empty.
  const place = (column: string) => compact === "columns" ? column : "";
  return (
    <span data-turn-check-counts className={`inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums ${place("@3xl/turns:contents")}`}>
      {counts.ok > 0 && (
        <span title={compact && t("turns.checklist.turn.ok", { n: counts.ok })} className={`inline-flex items-center gap-1 whitespace-nowrap text-done ${place("@3xl/turns:col-start-3 @3xl/turns:row-start-1")}`}>
          <TextMark><VerdictSquare kind="ok" size="sm" /></TextMark>
          {value(t("turns.checklist.turn.ok", { n: counts.ok }), counts.ok)}
        </span>
      )}
      {counts.ng > 0 && (
        <span title={compact && t("turns.checklist.ng", { n: counts.ng })} className={`inline-flex items-center gap-1 whitespace-nowrap text-(--sent-back) ${place("@3xl/turns:col-start-4 @3xl/turns:row-start-1")}`}>
          <TextMark><VerdictSquare kind="ng" size="sm" /></TextMark>
          {value(t("turns.checklist.ng", { n: counts.ng }), counts.ng)}
        </span>
      )}
      {counts.unchecked > 0 && (
        <span title={compact && t("turns.checklist.unchecked", { n: counts.unchecked })} className={`inline-flex items-center gap-1 whitespace-nowrap text-soft ${place("@3xl/turns:col-start-5 @3xl/turns:row-start-1")}`}>
          <TextMark><Icon name="todo" className="size-3" /></TextMark>
          {value(t("turns.checklist.unchecked", { n: counts.unchecked }), counts.unchecked)}
        </span>
      )}
    </span>
  );
}

function TurnProgress({ counts, short }: { counts: Counts; short: boolean }) {
  const total = counts.ok + counts.ng + counts.unchecked;
  const width = (n: number) => `${(n / total) * 100}%`;
  return (
    <span
      data-turn-check-progress
      aria-hidden="true"
      className={`flex h-1 flex-none overflow-hidden rounded-full bg-line ${short ? "w-10" : "w-14"}`}
    >
      {total > 0 && counts.ok > 0 && <span className="bg-done transition-[width] duration-(--motion-base)" style={{ width: width(counts.ok) }} />}
      {total > 0 && counts.ng > 0 && <span className="bg-(--sent-back) transition-[width] duration-(--motion-base)" style={{ width: width(counts.ng) }} />}
      {total > 0 && counts.unchecked > 0 && <span className="bg-todo opacity-35 transition-[width] duration-(--motion-base)" style={{ width: width(counts.unchecked) }} />}
    </span>
  );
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
  const empty = counts.ok + counts.ng + counts.unchecked === 0;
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

function CheckItemRow({
  id,
  text,
  status,
  source,
  tag,
  sender,
  tookMs,
  freshSeq,
  onSelect,
}: {
  id: string;
  text: string;
  status: CheckStatus;
  source: Item["source"];
  tag?: ReturnType<typeof useTransitionTag>;
  sender?: CheckSender | null;
  /** How long its results took; null says none was recorded, undefined shows nothing. */
  tookMs?: number | null;
  freshSeq?: number;
  onSelect: () => void;
}) {
  const { t } = useTurnWords();
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (freshSeq === undefined || !ref.current) return;
    if (typeof ref.current.animate === "function") lightRow(ref.current);
  }, [freshSeq]);
  const fresh = freshSeq !== undefined;
  return (
    <li>
      <button
        ref={ref}
        type="button"
        data-turn-check-row={id}
        data-turn-check-fresh={fresh || undefined}
        data-turn-check-fresh-seq={freshSeq}
        title={t("turns.checklist.turnView.openCheck", { id })}
        onClick={onSelect}
        className="group/row focus-inset grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 rounded-inner px-2 py-2 text-left hover:bg-(--hover)"
      >
        <span className={`flex items-center self-start text-xs ${CHECK_TONE[status]}`}>
          <CapCentred className="min-h-lh">
            {status === "ok" || status === "ng"
              ? <VerdictSquare kind={status} size="sm" />
              : <Icon name={CHECK_MARK[status]} className="size-3.5" />}
          </CapCentred>
          <span className="sr-only">{t(`turns.checklist.status.${status}`)}</span>
        </span>
        <span className="col-start-2 flex min-w-0 flex-nowrap items-center gap-x-2">
          <span className="inline-flex flex-none items-center gap-x-1.5 whitespace-nowrap text-xs">
            <span className="font-mono text-soft tabular-nums">{id}</span>
            <span aria-hidden="true" className="text-soft">·</span>
            <CheckOrigin source={source} />
            {tag && (
              <Tag data-turn-check-tag={tag.tone} tone={TAG_TONE[tag.tone]} className="text-micro">
                {tag.label}
              </Tag>
            )}
          </span>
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
          <span className="min-w-0 flex-1 break-words text-sm text-ink">{text}</span>
          {tookMs !== undefined && <CheckTook ms={tookMs} className="text-soft" />}
        </span>
      </button>
    </li>
  );
}

function TurnEntryRow({
  entry,
  showTook = false,
  freshSeq,
  onSelectItem,
}: {
  entry: TurnCheckEntry;
  showTook?: boolean;
  freshSeq?: number;
  onSelectItem: OpenCheck;
}) {
  const tag = useTransitionTag(entry);
  return (
    <CheckItemRow
      id={entry.item.id}
      text={entry.item.text}
      status={entry.status}
      source={entry.item.source}
      tag={tag ?? undefined}
      sender={entry.sender}
      tookMs={showTook ? entry.tookMs : undefined}
      freshSeq={freshSeq}
      onSelect={() => onSelectItem(entry.item.id, entry.latestSeq !== standingAt(entry.item)?.seq ? entry.latestSeq : undefined)}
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

/** The common two-section list: targets then added, each NG → unchecked → OK, with one more toggle. */
export function TurnCheckList({
  checks,
  cap,
  onSelectItem,
  fresh,
  showTook = false,
}: {
  checks: TurnChecks;
  cap: number;
  /** Say on each check how long it took. */
  showTook?: boolean;
  onSelectItem: OpenCheck;
  fresh?: ReadonlyMap<string, number>;
}) {
  const { t } = useTurnWords();
  const [expanded, setExpanded] = useState(false);
  const initial = useMemo(() => selectInitialEntries(checks, cap), [checks, cap]);
  const both = checks.target.length > 0 && checks.added.length > 0;
  if (checks.total === 0) return null;
  const toggle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    keepPressedRow(event.currentTarget);
    setExpanded(open => !open);
  };
  const rows = (entries: readonly TurnCheckEntry[], follows: boolean) => entries.length > 0 && (
    <ul className={`${follows ? CHECK_ROWS_FOLLOWING : CHECK_ROWS} p-0`}>
      {entries.map(entry => (
        <TurnEntryRow
          key={entry.item.id}
          entry={entry}
          showTook={showTook}
          freshSeq={fresh?.get(entry.item.id)}
          onSelectItem={onSelectItem}
        />
      ))}
    </ul>
  );
  // The rows both lengths begin with stay; past them the short list's own rows fold away as the rest unfold.
  const list = (short: readonly TurnCheckEntry[], all: readonly TurnCheckEntry[]) => {
    let kept = 0;
    while (kept < short.length && short[kept] === all[kept]) kept++;
    return <>
      {rows(short.slice(0, kept), false)}
      <DisclosureBody open={!expanded} release>{rows(short.slice(kept), kept > 0)}</DisclosureBody>
      <DisclosureBody open={expanded} release>{rows(all.slice(kept), kept > 0)}</DisclosureBody>
    </>;
  };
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
        <div className="px-2"><MoreLine data-turn-check-more open={expanded} onClick={toggle}
          label={expanded
            ? t("turns.checklist.turnView.collapse")
            : t("turns.checklist.turnView.showMore", { n: initial.hiddenCount > 0 ? initial.hiddenCount : checks.total - Math.min(checks.total, cap) })} /></div>
      )}
    </div>
  );
}

// A check list's rows, a line between them. A row's ground reaches past its words by its padding (px-2); the line runs
// only as far as the words, as the card's other lines inside its bands do.
const CHECK_ROWS = "m-0 flex list-none flex-col [&>li+li]:before:mx-2 [&>li+li]:before:block [&>li+li]:before:border-t [&>li+li]:before:border-line";
// Rows going on from a list above draw the line over their first one too.
const CHECK_ROWS_FOLLOWING = "m-0 flex list-none flex-col [&>li]:before:mx-2 [&>li]:before:block [&>li]:before:border-t [&>li]:before:border-line";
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
      className={`${baseClass} ${CARD_PRESS} active:bg-press`}
    >
      {content}
    </button>
  );
}

/**
 * Checks whose counted verdict event (`latestSeq`) advanced during live updates are briefly highlighted;
 * the first paint is never highlighted, each item's timer survives unchanged refetches, and back-to-back
 * verdicts on the same item advance the sequence number so the highlight fires again.
 */
function useFreshChecks(checks: TurnChecks | null): ReadonlyMap<string, number> {
  const previous = useRef<{ from: string; values: Map<string, number> } | null>(null);
  const timers = useRef<Map<string, number>>(new Map());
  const [fresh, setFresh] = useState<ReadonlyMap<string, number>>(() => new Map());

  const clearAllTimers = useCallback(() => {
    for (const timer of timers.current.values()) window.clearTimeout(timer);
    timers.current.clear();
  }, []);

  useEffect(() => clearAllTimers, [clearAllTimers]);

  useEffect(() => {
    const currentFrom = checks?.from ?? null;
    if (currentFrom === null) {
      previous.current = null;
      clearAllTimers();
      setFresh(current => (current.size ? new Map() : current));
      return;
    }
    const next = new Map<string, number>((checks?.active ?? []).map(entry => [entry.item.id, entry.latestSeq]));
    const before = previous.current;
    previous.current = { from: currentFrom, values: next };
    if (!before || before.from !== currentFrom) {
      clearAllTimers();
      setFresh(current => (current.size ? new Map() : current));
      return;
    }
    const changed: Array<[string, number]> = [];
    for (const [id, seq] of next) if (before.values.get(id) !== seq) changed.push([id, seq]);
    if (!changed.length) return;
    setFresh(current => {
      const merged = new Map(current);
      for (const [id, seq] of changed) merged.set(id, seq);
      return merged;
    });
    for (const [id, seq] of changed) {
      const prior = timers.current.get(id);
      if (prior !== undefined) window.clearTimeout(prior);
      const timer = window.setTimeout(() => {
        timers.current.delete(id);
        setFresh(current => {
          if (current.get(id) !== seq) return current;
          const rest = new Map(current);
          rest.delete(id);
          return rest;
        });
      }, 2000);
      timers.current.set(id, timer);
    }
  }, [checks, clearAllTimers]);

  return fresh;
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
 * statically with no toggle button, no preview, and no empty disclosure body.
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
  dataToggle,
  beforeBody,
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
  dataToggle: string;
  beforeBody?: ReactNode;
  children: ReactNode;
}) {
  const empty = checks.total === 0;
  const header = (
    <TurnHeader
      open={!empty && open}
      onToggle={empty ? undefined : onToggle}
      turnKey={turnKey}
      title={title}
      counts={countsOf(checks)}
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
      {header}
      {!empty && beforeBody}
      {!empty && <DisclosureBody open={open}>{children}</DisclosureBody>}
    </>
  );
}

/**
 * The checks of the live working turn: expanded on a computer, folded on a phone with up to two NG checks shown
 * right below the band. Shown in the same slot with a static empty header when the turn has zero checks.
 */
export function WorkingTurnChecks({
  turnKey,
  turnNumber,
  from,
  to = null,
  onSelectItem,
}: {
  turnKey: string | null;
  turnNumber: number | null;
  from: string | null;
  to?: string | null;
  onSelectItem: OpenCheck;
}) {
  const narrow = useNarrow();
  const { checks } = useTurnChecks(from ? turnHeadSpan({ from, to }) : null);
  const fresh = useFreshChecks(checks);
  const fold = useTurnCheckFold(!narrow, turnKey);
  const { open } = fold;
  const { t } = useTurnWords();
  if (!checks || turnNumber === null) return null;
  const ngPreview = !open ? checks.ng.slice(0, 2) : [];
  return (
    <div data-working-turn-checks className="border-t border-line">
      <TurnCheckDisclosure
        checks={checks}
        {...fold}
        title={t("turns.checklist.turnView.workingLabel", { n: turnNumber })}
        origin={originSummary(checks, t)}
        dataToggle="working"
        beforeBody={ngPreview.length > 0 ? (
          <ul data-turn-check-preview className={`${CHECK_ROWS} ${CARD_CHECK_LIST}`}>
            {ngPreview.map(entry => (
              <TurnEntryRow key={entry.item.id} entry={entry} freshSeq={fresh.get(entry.item.id)} onSelectItem={onSelectItem} />
            ))}
          </ul>
        ) : undefined}
      >
        <div className={CARD_CHECK_LIST}>
          <TurnCheckList checks={checks} cap={narrow ? 4 : 6} onSelectItem={onSelectItem} fresh={fresh} />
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
const TURN_INDEX_DETAILS = "px-0.5 pb-2";

function EarlierChecks({
  items,
  senders,
  onSelectItem,
}: {
  items: readonly Item[];
  senders?: TaskChecklistView["senders"];
  onSelectItem: OpenCheck;
}) {
  const { t } = useTurnWords();
  if (!items.length) return null;
  return (
    <div data-turn-check-earlier>
      <WidgetDisclosure label={t("turns.checklist.turnView.earlier")} count={items.length}>
        <ul className={`my-0 flex list-none flex-col divide-y divide-line ${TURN_INDEX_DETAILS}`}>
          {items.map(item => (
            <CheckItemRow
              key={item.id}
              id={item.id}
              text={item.text}
              status={item.status}
              source={item.source}
              sender={senderForEvent(standingAt(item), senders)}
              onSelect={() => onSelectItem(item.id)}
            />
          ))}
        </ul>
      </WidgetDisclosure>
    </div>
  );
}

/** The turn list's columns where it has room: turn, report, passed, failed, unchecked, what they came from, time, mark. */
const TURN_LIST = "@3xl/turns:grid @3xl/turns:grid-cols-[auto_minmax(0,1fr)_repeat(6,auto)] @3xl/turns:gap-x-3";
const TURN_LIST_ITEM = "py-0.5 @3xl/turns:col-span-full @3xl/turns:grid @3xl/turns:grid-cols-subgrid";

/**
 * A turn in the turn list tab: one line whose parts share columns with the other rows (TURN_LIST), or its report over
 * its figures where the tab is tight; what the checks came from waits for the room.
 */
function TurnListRow({ row, focused, onClick }: { row: IndexedTurn; focused: boolean; onClick: () => void }) {
  const { t } = useTurnWords();
  const clock = useFeedClock(true);
  const title = useTurnRowTitle()(row.title, row.live);
  const origin = originSummary(row.checks, t);
  return (
    <button
      type="button"
      data-turn-index-row={row.key}
      data-turn-focused={focused || undefined}
      aria-current={focused ? "location" : undefined}
      onClick={onClick}
      className="focus-inset flex w-full min-w-0 flex-col gap-y-1 rounded-control px-2 py-2 text-left hover:bg-hover active:bg-press data-[turn-focused]:bg-tint data-[turn-focused]:active:bg-press narrow:min-h-11 @3xl/turns:col-span-full @3xl/turns:grid @3xl/turns:grid-cols-subgrid @3xl/turns:items-center"
    >
      <span className="order-1 flex w-full min-w-0 items-baseline gap-2 text-sm @3xl/turns:col-start-2 @3xl/turns:row-start-1">
        {row.live && <LiveTurnMark className="flex-none" />}
        {title && <span title={title} className={`line-clamp-2 min-w-0 break-words @3xl/turns:line-clamp-1 ${row.title ? "font-medium text-ink" : "text-soft"}`}>{title}</span>}
      </span>
      <span className="order-2 flex w-full min-w-0 items-center gap-x-2 text-xs text-soft tabular-nums @3xl/turns:contents">
        <span className="flex-none @3xl/turns:col-start-1 @3xl/turns:row-start-1"><TurnTag n={row.number} /></span>
        {row.checks.total === 0
          ? <span data-turn-check-empty className="min-w-0 truncate @3xl/turns:col-span-4 @3xl/turns:col-start-3 @3xl/turns:row-start-1">{t("turns.checklist.turnView.noneInTurn")}</span>
          : <TurnCounts counts={countsOf(row.checks)} compact="columns" />}
        {origin && <span className="hidden min-w-0 truncate @md/turns:block @3xl/turns:col-start-6 @3xl/turns:row-start-1 @3xl/turns:whitespace-nowrap">{origin}</span>}
        {row.from && <time dateTime={row.from} className="ms-auto flex-none whitespace-nowrap @3xl/turns:col-start-7 @3xl/turns:row-start-1 @3xl/turns:text-right">{clock(row.from)}</time>}
      </span>
      <Icon name="right" className="hidden size-3 text-muted @3xl/turns:col-start-8 @3xl/turns:row-start-1 @3xl/turns:block" />
    </button>
  );
}

function TurnSummaryRow({ row, onClick, open }: {
  row: IndexedTurn;
  onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  open?: boolean;
}) {
  const { t } = useTurnWords();
  const title = useTurnRowTitle()(row.title, row.live);
  const end = onClick && (
    <span className={TURN_HEADER_END}>
      {open === undefined ? <Icon name="right" className="size-3 text-muted" /> : <DisclosureChevron open={open} />}
    </span>
  );
  const content = (
    <>
      <TurnRowHead number={row.number} live={row.live} at={null} title={title} quiet={!row.title} />
      <TurnCheckBand counts={countsOf(row.checks)} tookMs={row.checks.tookMs} origin={originSummary(row.checks, t)} end={end} compact="list" />
    </>
  );
  if (!onClick) {
    return (
      <div data-turn-accordion-static={row.key} className={TURN_SUMMARY_ROW}>
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-turn-accordion-toggle={open !== undefined ? row.key : undefined}
      data-turn-accordion-jump={open === undefined ? row.key : undefined}
      aria-expanded={open}
      onClick={onClick}
      className={`${TURN_SUMMARY_ROW} hover:bg-hover active:bg-press focus-inset narrow:min-h-11`}
    >
      {content}
    </button>
  );
}

function AccordionTurnRow({ row, open, onToggle, onJump, onSelectItem }: {
  row: IndexedTurn;
  open: boolean;
  onToggle: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onJump?: () => void;
  onSelectItem: OpenCheck;
}) {
  if (row.checks.total === 0) {
    return <TurnSummaryRow row={row} onClick={onJump} />;
  }
  return (
    <>
      <TurnSummaryRow row={row} onClick={onToggle} open={open} />
      <DisclosureBody open={open}>
        <div className={TURN_INDEX_DETAILS}>
          <TurnCheckList checks={row.checks} cap={6} onSelectItem={onSelectItem} showTook={row.checks.tookMs !== null} />
        </div>
      </DisclosureBody>
    </>
  );
}

/**
 * Turn-by-turn checks for the overview pane and the turn list tab:
 * `index` lists one turn a row, in columns where it has room (jumping to the turn in History); `accordion` expands each turn in place,
 * calling `onJumpTurn` (if provided) when opening a turn or clicking a zero-check turn.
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
  onSelectItem,
  onJumpTurn,
  focusedTurn,
}: {
  checklist: TaskChecklistView | null | undefined;
  turns: readonly TurnBoundary[];
  mode: "index" | "accordion";
  taskId?: string;
  initialVisibleTurns?: number;
  hasOlderTurns?: boolean;
  onLoadOlder?: () => void;
  loadingOlder?: boolean;
  onSelectItem: OpenCheck;
  onJumpTurn?: (turnKey: string) => void;
  focusedTurn?: string | null;
}) {
  const { t } = useTurnWords();
  const index = useMemo(() => checklist ? buildTurnCheckIndex(checklist, turns) : null, [checklist, turns]);
  const visible = index?.turns ?? [];
  const list = useRef<HTMLDivElement>(null);
  const readingOlder = useOlderTurnsFocus(list, mode === "index" ? "[data-turn-index-row]" : "[data-turn-index-row] > button", hasOlderTurns);
  const [openState, setOpenState] = useState<{ taskId: string | undefined; keys: ReadonlySet<string> }>(() => ({
    taskId,
    keys: new Set(),
  }));
  if (openState.taskId !== taskId) {
    setOpenState({ taskId, keys: new Set() });
  }
  if (!index || (!visible.length && !index.earlier.length && !hasOlderTurns)) return null;
  const toggleTurn = (key: string, event: ReactMouseEvent<HTMLButtonElement>) => {
    keepPressedRow(event.currentTarget);
    const opening = !openState.keys.has(key);
    setOpenState(current => {
      const next = new Set(current.keys);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { ...current, keys: next };
    });
    if (opening) onJumpTurn?.(key);
  };
  const rest = initialVisibleTurns === undefined ? [] : visible.slice(initialVisibleTurns);
  const foldOlder = rest.length > 0;
  const renderRows = (rows: readonly IndexedTurn[]) => rows.length > 0 && (
    <ul data-turn-index-list className={`my-0 list-none p-0 ${mode === "index" ? TURN_LIST : ""}`}>
      {rows.map(row => (
        <li key={row.key} data-turn-index-row={mode === "accordion" ? row.key : undefined} className={mode === "index" ? TURN_LIST_ITEM : "py-1"}>
          {mode === "index" ? (
            <TurnListRow row={row} focused={focusedTurn === row.key} onClick={() => onJumpTurn?.(row.key)} />
          ) : (
            <AccordionTurnRow
              row={row}
              open={openState.keys.has(row.key)}
              onToggle={event => toggleTurn(row.key, event)}
              onJump={onJumpTurn ? () => onJumpTurn(row.key) : undefined}
              onSelectItem={onSelectItem}
            />
          )}
        </li>
      ))}
    </ul>
  );
  const footer = (
    <>
      {hasOlderTurns && onLoadOlder && (
        <div className="turn-index-footer py-1">
          <button
            type="button"
            data-load-older-turns
            // Not `disabled`, which would drop the keyboard's place while the turns are read.
            aria-disabled={loadingOlder || undefined}
            onClick={() => { if (!loadingOlder) { readingOlder(); onLoadOlder(); } }}
            className={`${TURN_INDEX_ACTION} justify-center aria-disabled:pointer-events-none aria-disabled:opacity-60`}
          >
            {t("turns.checklist.turnView.loadOlder")}
          </button>
        </div>
      )}
      {index.earlier.length > 0 && <EarlierChecks key={taskId} items={index.earlier} senders={checklist?.senders} onSelectItem={onSelectItem} />}
    </>
  );
  return (
    <div ref={list} data-turn-check-index={mode} data-turn-check-task={taskId} className="@container/turns">
      {renderRows(foldOlder ? visible.slice(0, initialVisibleTurns) : visible)}
      {foldOlder ? (
        <WidgetDisclosure
          key={taskId}
          data-turn-older-toggle
          label={t("turns.checklist.turnView.olderTurns")}
          count={hasOlderTurns ? `${rest.length}+` : rest.length}
        >
          {renderRows(rest)}
          {footer}
        </WidgetDisclosure>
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
