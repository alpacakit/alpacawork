import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { CheckStatus, TaskChecklistView } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { HeldWords } from "@/components/ui/skeleton";
import { CapCentred, TextMark } from "@/components/ui/text-mark";
import { runModelLabel } from "@/domain/agent-label";
import { WidgetDisclosure } from "@/features/inbox/WidgetDisclosure";
import { AgentLabel } from "@/features/people/AgentLabel";
import { useNarrow } from "@/state/view-store";
import { FeedTurnKey, useFeedChosenStore } from "../feed-chosen";
import { keepPressedRow } from "../reading-position";
import { lightRow } from "../scroll-report";
import { VerdictSquare } from "../VerdictSquare";
import { CHECK_MARK, CHECK_TONE, CheckOrigin } from "./Checklist";
import { CARD_DISCLOSURE_ROW, CARD_PRESS, CardEnd } from "./LiveWork";
import { TURN_HEADER_END, TurnHeaderLine } from "./TurnHeaderLine";
import { TurnTag } from "./TurnTag";
import {
  ChecklistOf,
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
import { useTurnWords } from "./turn-words";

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

type CompactCounts = "viewport" | "list";
function TurnCounts({ counts, compact }: { counts: Counts; compact?: CompactCounts }) {
  const { t } = useTurnWords();
  const value = (label: string, count: number) => compact ? (
    <>
      <span className={compact === "list" ? "@max-[380px]/turns:sr-only" : "narrow:sr-only"}>{label}</span>
      <span aria-hidden="true" className={compact === "list" ? "hidden @max-[380px]/turns:inline" : "hidden narrow:inline"}>{count}</span>
    </>
  ) : <span>{label}</span>;
  return (
    <span data-turn-check-counts className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums">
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

function TurnProgress({ counts }: { counts: Counts }) {
  const total = counts.ok + counts.ng + counts.unchecked;
  const width = (n: number) => `${(n / total) * 100}%`;
  return (
    <span
      data-turn-check-progress
      aria-hidden="true"
      className="flex h-1 w-14 flex-none overflow-hidden rounded-full bg-line"
    >
      {total > 0 && counts.ok > 0 && <span className="bg-done transition-[width] duration-(--motion-base)" style={{ width: width(counts.ok) }} />}
      {total > 0 && counts.ng > 0 && <span className="bg-(--sent-back) transition-[width] duration-(--motion-base)" style={{ width: width(counts.ng) }} />}
      {total > 0 && counts.unchecked > 0 && <span className="bg-todo opacity-35 transition-[width] duration-(--motion-base)" style={{ width: width(counts.unchecked) }} />}
    </span>
  );
}

function TurnCheckBand({ counts, origin, heading, end, compact, showCounts = true }: {
  counts: Counts;
  origin?: string;
  heading?: ReactNode;
  end?: ReactNode;
  compact?: CompactCounts;
  showCounts?: boolean;
}) {
  const { t } = useTurnWords();
  const empty = counts.ok + counts.ng + counts.unchecked === 0;
  return (
    <TurnHeaderLine end={!empty ? <><TurnProgress counts={counts} />{end}</> : end}>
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

const TAG_TONE = {
  ok: "border-verdict-ok-line bg-verdict-ok-wash text-done",
  ng: "border-verdict-ng-line bg-verdict-ng-wash text-(--sent-back)",
  recheck: "border-line bg-well text-soft",
} as const;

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
  freshSeq,
  onSelect,
}: {
  id: string;
  text: string;
  status: CheckStatus;
  source: Item["source"];
  tag?: ReturnType<typeof useTransitionTag>;
  sender?: CheckSender | null;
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
        className="group/row grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1 rounded-sm px-2 py-2.5 text-left hover:bg-(--card-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink"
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
              <span
                data-turn-check-tag={tag.tone}
                className={`inline-flex items-center whitespace-nowrap rounded-full border px-1.5 py-0.5 text-micro font-semibold tabular-nums ${TAG_TONE[tag.tone]}`}
              >
                {tag.label}
              </span>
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
        <span className="col-start-2 min-w-0 break-words text-sm text-ink">{text}</span>
      </button>
    </li>
  );
}

function TurnEntryRow({
  entry,
  freshSeq,
  onSelectItem,
}: {
  entry: TurnCheckEntry;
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
      freshSeq={freshSeq}
      onSelect={() => onSelectItem(entry.item.id, entry.latestSeq !== standingAt(entry.item)?.seq ? entry.latestSeq : undefined)}
    />
  );
}

function TurnSectionHead({ label, entries }: { label: string; entries: readonly TurnCheckEntry[] }) {
  return (
    <div data-turn-check-section className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-1.5 pt-2 pb-0.5 text-xs font-semibold text-soft">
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
}: {
  checks: TurnChecks;
  cap: number;
  onSelectItem: OpenCheck;
  fresh?: ReadonlyMap<string, number>;
}) {
  const { t } = useTurnWords();
  const [expanded, setExpanded] = useState(false);
  const initial = useMemo(() => selectInitialEntries(checks, cap), [checks, cap]);
  const target = expanded ? checks.target : initial.target;
  const added = expanded ? checks.added : initial.added;
  const both = checks.target.length > 0 && checks.added.length > 0;
  if (checks.total === 0) return null;
  const toggle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    keepPressedRow(event.currentTarget);
    setExpanded(open => !open);
  };
  const list = (entries: readonly TurnCheckEntry[]) => (
    <ul className="m-0 flex list-none flex-col divide-y divide-rule p-0">
      {entries.map(entry => (
        <TurnEntryRow
          key={entry.item.id}
          entry={entry}
          freshSeq={fresh?.get(entry.item.id)}
          onSelectItem={onSelectItem}
        />
      ))}
    </ul>
  );
  return (
    <div data-turn-check-list>
      {both ? (
        <>
          <TurnSectionHead label={t("turns.checklist.turnView.targetSection", { n: checks.targetCount })} entries={checks.target} />
          {list(target)}
          <TurnSectionHead label={t("turns.checklist.turnView.addedSection", { n: checks.addedCount })} entries={checks.added} />
          {list(added)}
        </>
      ) : list(checks.target.length ? target : added)}
      {checks.total > cap && (
        <button
          type="button"
          data-turn-check-more
          aria-expanded={expanded}
          onClick={toggle}
          className="flex min-h-8 w-full items-center justify-between gap-2 rounded-sm px-1.5 py-1 text-left text-xs text-soft hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11"
        >
          <span>
            {expanded
              ? t("turns.checklist.turnView.collapse")
              : t("turns.checklist.turnView.showMore", { n: initial.hiddenCount > 0 ? initial.hiddenCount : checks.total - Math.min(checks.total, cap) })}
          </span>
          <DisclosureChevron open={expanded} />
        </button>
      )}
    </div>
  );
}

const FOOTER_PRESS = "hover:bg-(--card-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink";
const CARD_CHECK_INSET = "px-2.5 pb-2 narrow:px-1.5";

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
  const baseClass = footerRow ? "history-footer-head" : `${CARD_DISCLOSURE_ROW} py-2`;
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
      className={`${baseClass} ${footerRow ? FOOTER_PRESS : CARD_PRESS}`}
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
      {footerRow ? <div className="history-footer-band">{header}</div> : header}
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
    <div data-working-turn-checks className="border-t border-rule">
      <TurnCheckDisclosure
        checks={checks}
        {...fold}
        title={t("turns.checklist.turnView.workingLabel", { n: turnNumber })}
        origin={originSummary(checks, t)}
        dataToggle="working"
        beforeBody={ngPreview.length > 0 ? (
          <ul data-turn-check-preview className={`m-0 flex list-none flex-col divide-y divide-rule ${CARD_CHECK_INSET}`}>
            {ngPreview.map(entry => (
              <TurnEntryRow key={entry.item.id} entry={entry} freshSeq={fresh.get(entry.item.id)} onSelectItem={onSelectItem} />
            ))}
          </ul>
        ) : undefined}
      >
        <div className={CARD_CHECK_INSET}>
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
    <div data-review-turn-checks data-turn-check-all-ok={allOk || undefined} className={inTray ? undefined : "border-t border-rule"}>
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
        <div className="-mx-1.5 pb-1.5">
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
    <div data-question-turn-checks className={inTray ? undefined : "border-t border-rule"}>
      <TurnCheckDisclosure
        checks={checks}
        {...fold}
        title={t("turns.checklist.turnView.checksLabel", { count: checks.total })}
        origin={originSummary(checks, t)}
        footerRow
        quietTitle
        dataToggle="question"
      >
        <div className="-mx-1.5 pb-1.5">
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
    <div data-turn-check-footer className={inTray ? undefined : "border-t border-rule"}>
      {/* The header's hover ground bleeds 4px past the row's words; the bleed is this wrapper's, since the header's own
          width is its container's, so its ⌄ ends where every History row's ⌄ does. Inside a result row (`embedded`),
          the heading uses the quiet footer weight to match embedded TurnWork; on a resultless turn (`!embedded`), it
          keeps semibold ink to match the standalone WorkRow header above it. */}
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
          <div className="-mx-1.5 pb-1.5">
            <TurnCheckList checks={checks} cap={6} onSelectItem={onSelectItem} />
          </div>
        ) : (
          <div className="pt-1 pb-2">
            <div className="rounded-md bg-well px-1.5 py-1">
              <TurnCheckList checks={checks} cap={6} onSelectItem={onSelectItem} />
            </div>
          </div>
        )}
      </TurnCheckDisclosure>
    </div>
  );
}

const TURN_INDEX_ACTION = "flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-soft enabled:hover:bg-hover enabled:hover:text-ink enabled:active:bg-press focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11";
const TURN_INDEX_DETAILS = "px-0.5 pb-2.5";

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
      <WidgetDisclosure label={t("turns.checklist.turnView.earlier", { n: items.length })}>
        <ul className={`m-0 flex list-none flex-col divide-y divide-rule ${TURN_INDEX_DETAILS}`}>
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

export const TURN_SUMMARY_ROW = "flex w-full min-w-0 flex-col gap-1.5 rounded-md px-2 py-2.5 text-left";

/**
 * The head every turn row in the overview shares: the turn's tag, the live mark, the time the turn began, and the
 * report's title. Checks and deliverables both start their turn rows with it, so a turn reads the same in each.
 */
export function TurnRowHead({ number, live, at, title, quiet = false, lines = 2 }: {
  /** The turn's tag, or the words that stand in its place for what belongs to no numbered turn yet. */
  number: number | string;
  live: boolean;
  at: string | null;
  title: string;
  /** The title stands in for a missing report. */
  quiet?: boolean;
  lines?: 1 | 2;
}) {
  const { t, clock } = useTurnWords();
  return (
    <>
      <span data-turn-summary-meta className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
        {typeof number === "number" ? <TurnTag n={number} /> : <span data-turn-head-words className="font-medium text-soft">{number}</span>}
        {live && (
          <span className="inline-flex items-center gap-1 font-medium text-working">
            <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-working" />
            {t("turns.checklist.turnView.currentTurn")}
          </span>
        )}
        {at && <time dateTime={at} className="ms-auto whitespace-nowrap text-soft tabular-nums">{clock(at)}</time>}
      </span>
      {title && (
        <span className={`${lines === 1 ? "line-clamp-1" : "line-clamp-2"} w-full break-words text-sm ${quiet ? "text-soft" : "font-medium text-ink"}`}>{title}</span>
      )}
    </>
  );
}

function TurnSummaryRow({ row, onClick, focused, open, accordionJump }: {
  row: IndexedTurn;
  onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  focused?: boolean;
  open?: boolean;
  accordionJump?: boolean;
}) {
  const { t } = useTurnWords();
  const title = row.title || (row.live ? "" : t("turns.checklist.turnView.noReport"));
  const end = onClick && (
    <span className={TURN_HEADER_END}>
      {open === undefined ? <Icon name="right" className="size-3 text-muted" /> : <DisclosureChevron open={open} />}
    </span>
  );
  const content = (
    <>
      <TurnRowHead number={row.number} live={row.live} at={row.from} title={title} quiet={!row.title} />
      <TurnCheckBand counts={countsOf(row.checks)} origin={originSummary(row.checks, t)} end={end} compact="list" />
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
      data-turn-index-row={open === undefined && !accordionJump ? row.key : undefined}
      data-turn-accordion-toggle={open !== undefined ? row.key : undefined}
      data-turn-accordion-jump={accordionJump ? row.key : undefined}
      data-turn-focused={focused || undefined}
      aria-current={focused ? "location" : undefined}
      aria-expanded={open}
      onClick={onClick}
      className={`${TURN_SUMMARY_ROW} hover:bg-hover active:bg-press data-[turn-focused]:bg-row-picked data-[turn-focused]:active:bg-press focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11`}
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
    return <TurnSummaryRow row={row} onClick={onJump} accordionJump={!!onJump} />;
  }
  return (
    <>
      <TurnSummaryRow row={row} onClick={onToggle} open={open} />
      <DisclosureBody open={open}>
        <div className={TURN_INDEX_DETAILS}>
          <TurnCheckList checks={row.checks} cap={6} onSelectItem={onSelectItem} />
        </div>
      </DisclosureBody>
    </>
  );
}

/**
 * Turn-by-turn checks for the overview pane and the turn list tab:
 * `index` draws one summary row per turn (jumping to the turn in History); `accordion` expands each turn in place,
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
    <ul data-turn-index-list className="m-0 list-none p-0">
      {rows.map(row => (
        <li key={row.key} data-turn-index-row={mode === "accordion" ? row.key : undefined} className="py-1">
          {mode === "index" ? (
            <TurnSummaryRow row={row} focused={focusedTurn === row.key} onClick={() => onJumpTurn?.(row.key)} />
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
            disabled={loadingOlder}
            onClick={onLoadOlder}
            className={`${TURN_INDEX_ACTION} justify-center disabled:opacity-60`}
          >
            {t("turns.checklist.turnView.loadOlder")}
          </button>
        </div>
      )}
      {index.earlier.length > 0 && <EarlierChecks key={taskId} items={index.earlier} senders={checklist?.senders} onSelectItem={onSelectItem} />}
    </>
  );
  return (
    <div data-turn-check-index={mode} data-turn-check-task={taskId} className="@container/turns">
      {renderRows(foldOlder ? visible.slice(0, initialVisibleTurns) : visible)}
      {foldOlder ? (
        <WidgetDisclosure
          key={taskId}
          data-turn-older-toggle
          label={hasOlderTurns
            ? t("turns.checklist.turnView.olderTurnsMore", { n: rest.length })
            : t("turns.checklist.turnView.olderTurns", { n: rest.length })}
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
  return inTray
    ? <div data-turn-check-held className="history-footer-band"><p className="history-footer-head m-0"><HeldWords words={useHeldCount()} shown /></p></div>
    : <div data-turn-check-held className="mt-3"><p className="m-0 flex min-h-8 w-full items-center text-xs narrow:min-h-11"><HeldWords words={useHeldCount()} shown /></p></div>;
}

/** The count's room beside the figures while the checklist is read: unseen, so the line breaks where it will. */
export function HeldCheckCount() {
  return <span data-turn-check-held className="flex-none"><HeldWords words={useHeldCount()} /></span>;
}
