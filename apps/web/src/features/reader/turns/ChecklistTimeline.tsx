import { useId, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import type {
  ChecklistRunTally,
  ChecklistTimelineActor,
  ChecklistTimelineEntry,
  TaskChecklistView,
} from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useWorkspaceInfo } from "@/data/queries";
import { turnResources } from "@/data/turns";
import { agentModelName, modelLabel } from "@/domain/agent-label";
import { formatClock, sameCalendarDay } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { AgentLabel } from "@/features/people/AgentLabel";
import { scrollReport } from "../scroll-report";
import { LANE_TINT } from "../lanes";
import { keepPressedRow } from "../reading-position";
import { timelineSegments, type Anchor, type Gap, type GapLine, type Work } from "./checklist-timeline-rows";
import type { CheckResult } from "./turn-checks";
import { SeatMark, Use, useTurnWords } from "./turn-words";

type Item = TaskChecklistView["groups"][number]["items"][number];
type Event = Item["events"][number];
type Sent = Extract<Event, { kind: "ok" | "ng" }>;
type Senders = TaskChecklistView["senders"];
type Instruction = Extract<ChecklistTimelineEntry, { kind: "instruction" }>;

const TONE = { ok: "text-done", ng: "text-(--sent-back)" } as const;
/** A result's mark: its verdict as a filled disc, the glyph cut out of it in the ground under the rail. */
const DISC = { ok: "bg-done", ng: "bg-(--sent-back)" } as const;
/**
 * A result as a filled disc, its verdict cut out in `ground` (the surface it stands on): the rail's mark on a timeline
 * row and the mark of a result in a checklist line are the same part.
 */
export function VerdictDisc({ kind, ground }: { kind: "ok" | "ng"; ground: string }) {
  return <span className={`flex size-4 items-center justify-center rounded-full ring-2 ${ground} ${DISC[kind]}`}>
    <VerdictGlyph kind={kind} />
  </span>;
}
/**
 * Every row of the timeline is laid out alike, as History's are: its words stand 10px inside a box (its 1px edge and 9px),
 * the box takes a ground only when it is chosen, pointed at or yours, and every row but the last keeps 4px after its box,
 * so rows stand 24px apart words to words, pointed at or not. Its first line is the 18px line of text-xs, so its mark
 * stands 19px from the row's top (MARK_TOP), centred on that line, whatever kind the row is (RailRow).
 */
const ROW_BOX = "rounded-md border px-2.5 py-[9px]";
const MARK_TOP = "top-[19px]";
/**
 * What stands at the end of a row's first line (a result's "show", a request's ⌄) is held to that line's height and
 * centred on it, taller things reaching into the box's padding: the first line keeps its 18px and its place at the top
 * however the words before it wrap, so the mark stays on it.
 */
const LINE_END = "ml-auto flex h-lh flex-none items-center self-start text-xs";
const compact = (text: string) => text.replace(/\s+/g, " ").trim();
/** Words longer than this may run past a closed line's two lines, so the line opens to them. */
const LONG_WORDS = 60;

export function senderActor(run: string | null, senders: Senders): ChecklistTimelineActor | null {
  if (!run) return null;
  const found = senders[run];
  if (!found) return null;
  return {
    role: found.role === "owner" ? "owner" : "member",
    agent: found.agent,
    modelId: found.modelId,
    effort: found.effort,
  };
}

/** Role mark + label + official agent logo & real model name kept together as one unbroken unit. */
export function ChecklistActor({ actor, quiet = false }: { actor: ChecklistTimelineActor; quiet?: boolean }) {
  const { t } = useTurnWords();
  const isYou = actor.role === "user";
  const isCoordinator = actor.role === "coordinator";
  const roleWord = actor.role === "parent"
    ? `${t("reportFeed.row.party.parent")}${actor.task ? ` ${actor.task}` : ""}`
    : actor.role === "child"
      ? `${t("reportFeed.row.party.child")}${actor.task ? ` ${actor.task}` : ""}`
      : t(`reportFeed.row.party.${isYou ? "you" : actor.role === "owner" ? "self" : actor.role}`);
  const model = !isYou && !isCoordinator && actor.agent
    ? (() => {
        const named = agentModelName(actor.modelId ?? null, actor.effort ?? null, actor.agent);
        return { label: modelLabel(named.full, [named]), agent: actor.agent };
      })()
    : null;
  const roleColor = isYou ? LANE_TINT.you : isCoordinator ? LANE_TINT.coordinator : undefined;
  return <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1 gap-y-0.5">
    <span className="inline-flex flex-none items-center gap-1 whitespace-nowrap">
      <SeatMark role={actor.role} />
      <span className={quiet ? "text-soft" : isYou ? "font-medium" : "font-medium text-muted"} style={roleColor ? { color: roleColor } : undefined}>{roleWord}</span>
    </span>
    {model && <span data-check-model className="inline-flex min-w-0 max-w-full items-center text-muted">
      <AgentLabel label={model.label} agent={model.agent} />
    </span>}
  </span>;
}

/** On-demand read of recorded context (run starts, skill reads, compactions, instructions) for an opened check item. */
export function useChecklistTimeline(taskId: string | null, item: Item, open: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({
    ...turnResources.checklistTimeline(root, taskId ?? "", item.id, item.events.at(-1)?.seq ?? 0),
    enabled: open && !!taskId,
  });
}

/**
 * Whether a current check's result belongs in its timeline from the start: two or more to compare, a reopening or
 * setting aside, or one whose Run (or a record it cites) the timeline draws around it. It reads the item's own events
 * only, so a timeline read that arrives late or fails cannot move the result out of the place chosen here.
 */
export function timelineHasLead(item: Item, results: readonly CheckResult[]) {
  return results.length >= 2
    || item.events.some(event => event.kind === "reopened" || event.kind === "excluded")
    || item.events.some(event => event.run !== null || event.because !== null || citedInstruction(event));
}

/** Whether an added check cites one of the person's instructions, which the timeline then shows. */
function citedInstruction(event: Event) {
  if (event.kind !== "added") return false;
  const source = event.detail.source;
  const authority = source.kind === "catalog" ? source.authority : source;
  return authority?.kind === "instruction";
}

/**
 * Unified inspection timeline inside an opened checklist item.
 * Renders check results immediately from `TaskChecklistView` and layers on-demand
 * recorded context (run starts, timed skill reads, run-wide tallies, conversation boundaries,
 * and linked instructions/answers) from `GET /api/task/checklist/timeline`.
 */
export function ChecklistTimeline({
  taskId,
  item,
  all,
  until,
  shown,
  senders,
  inWell,
  pick,
  saidRef,
  timelineRead,
  first = false,
  detailBody,
  leadPlacement,
}: {
  taskId: string | null;
  item: Item;
  all: CheckResult[];
  until: number;
  shown: Event | null;
  senders: Senders;
  inWell: boolean;
  pick: (seq: number) => void;
  saidRef: React.RefObject<HTMLParagraphElement | null>;
  timelineRead: ReturnType<typeof useChecklistTimeline>;
  /** The timeline leads the opened part: no rule over it. */
  first?: boolean;
  /** What a chosen result says beyond its row, where the lead is drawn here rather than said above the timeline. */
  detailBody?: (event: Sent) => React.ReactNode;
  /** Current checks show their lead once. A report also includes the timeline as it stood at the time. */
  leadPlacement: "timeline" | "above" | "record";
}) {
  const { t } = useTurnWords();
  const [order, setOrder] = useState<"desc" | "asc">("desc");
  // The folds turned from how they first stand: closed, but open where nothing stands between them (only one fold).
  const [turned, setTurned] = useState<ReadonlySet<string>>(() => new Set());

  const data = timelineRead.data;
  const timelineId = useId();
  const sources = useMemo(() => {
    const exact = new Map<string, Instruction>();
    const operations = new Map<string, Instruction[]>();
    for (const entry of data?.entries ?? []) {
      if (entry.kind !== "instruction") continue;
      if (entry.sourceId) exact.set(entry.sourceId, entry);
      if (!entry.decision) continue;
      exact.set(entry.decision.id, entry);
      const sameOperation = operations.get(entry.decision.source) ?? [];
      sameOperation.push(entry);
      operations.set(entry.decision.source, sameOperation);
    }
    return { exact, operations };
  }, [data]);

  // The lead said above is not drawn here again; what stands beside it still is.
  const drawn = useMemo(
    () => leadPlacement === "above" && shown ? all.filter(each => each.event !== shown) : all,
    [all, leadPlacement, shown],
  );

  const anchors = useMemo(() => {
    const list: Anchor[] = drawn.map(each => ({
      kind: "result", id: `res:${each.event.seq}`, at: each.event.at, item: each, after: Date.parse(each.event.at) > until,
    }));
    for (const event of item.events) {
      if (event.kind === "reopened" || event.kind === "excluded") list.push({ kind: "check_event", id: `evt:${event.seq}`, at: event.at, event });
    }
    return list;
  }, [drawn, item.events, until]);
  const segments = useMemo(() => timelineSegments(anchors, data?.entries ?? [], order), [anchors, data, order]);
  // Where each instruction is drawn: the fold it is in, and the line (a relay is drawn on the line of the words it passed on).
  const places = useMemo(() => new Map(segments.flatMap(segment => segment.kind !== "gap" ? [] : segment.lines.flatMap(line =>
    line.kind !== "said" ? [] : [line.entry, line.relayed].flatMap(entry => entry ? [[entry.id, { gap: segment.id, line: line.id }] as const] : [])))), [segments]);

  const resultCount = drawn.length;
  const gaps = segments.filter((segment): segment is Gap => segment.kind === "gap");
  const shows = leadPlacement === "timeline" || resultCount >= 2 || drawn.some(result => result.n === null)
    || gaps.length > 0 || timelineRead.isError;
  if (!shows) return null;

  const folds = (gap: Gap) => turned.has(gap.id) === (gaps.length === 1 && anchors.length === 0);
  const turn = (id: string) => setTurned(prev => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  // A reopening's source is in a fold: it is opened first, so the line is there to go to.
  const reveal = (entryId: string) => {
    const place = places.get(entryId);
    if (!place) return;
    const gap = gaps.find(each => each.id === place.gap);
    if (gap && folds(gap)) flushSync(() => turn(gap.id));
    jumpTo(document.getElementById(`${timelineId}-${place.line}`));
  };
  const sourceLink = (event: Event) => {
    if (!event.because) return null;
    const exact = sources.exact.get(event.because);
    const records = exact ? [exact] : sources.operations.get(event.because);
    return records?.map(source => {
      const relation = event.because === source.decision?.id ? "decision" : source.relation;
      return <button key={source.id} type="button" onClick={() => reveal(source.id)}
        className="-mx-1 inline-flex max-w-full flex-wrap items-center gap-1 rounded-sm px-1 underline underline-offset-2 hover:bg-row-pointed focus-visible:outline-2">
        <span>{t("turns.checklist.timeline.source")} · {t(`turns.checklist.timeline.relation.${relation}`)}</span>
        {records.length > 1 && <span>{source.decision?.task}</span>}
        <TimeCell at={source.at} /><ChecklistActor actor={source.from} quiet />
      </button>;
    });
  };

  const countText = [
    resultCount > 0 ? t("turns.checklist.timeline.countResults", { count: resultCount }) : null,
    ...tallyWords(t, gaps.reduce((sum, gap) => sum + gap.said, 0), new Set(gaps.flatMap(gapRuns)).size),
  ].filter(Boolean).join(" · ");
  // The disc's ring and the glyph cut out of it take the same ground, so the rail stops at the disc.
  const discGround = inWell ? "ring-raised text-raised" : "ring-well text-well";

  return <div data-check-timeline className={`flex min-w-0 flex-col gap-1.5 ${first ? "" : "border-t border-rule pt-2.5"}`}>
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span className="font-semibold text-soft">{t("turns.checklist.timeline.heading")}</span>
      {countText && <span className="text-soft tabular-nums">{countText}</span>}
      <button type="button" data-check-order onClick={() => setOrder(prev => prev === "desc" ? "asc" : "desc")}
        className="ml-auto inline-flex min-h-7 items-center gap-1 rounded-sm px-1.5 text-xs text-soft hover:bg-row-pointed hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-9">
        <span>{t(order === "desc" ? "turns.checklist.timeline.newestFirst" : "turns.checklist.timeline.oldestFirst")}</span>
        <span aria-hidden>⇄</span>
      </button>
    </div>

    {timelineRead.isError && <ReadFailure error={timelineRead.error} what={t("turns.checklist.timeline.unread")} retry={() => timelineRead.refetch()} />}

    <ol data-check-tries aria-label={t("turns.checklist.tries")} className="m-0 flex min-w-0 list-none flex-col p-0">
      {segments.map((segment, index) => {
        const place: RailPlace = segments.length === 1 ? "single" : index === 0 ? "first" : index === segments.length - 1 ? "last" : "middle";

        if (segment.kind === "gap") {
          return <GapRow key={segment.id} gap={segment} place={place} open={!folds(segment)} turn={() => turn(segment.id)}
            hasAnchors={anchors.length > 0} taskId={taskId} lineId={id => `${timelineId}-${id}`} />;
        }

        if (segment.kind === "result") {
          const { event, n, boundary } = segment.item;
          const chosen = event === shown;
          const what = t(`turns.checklist.status.${event.kind}`);
          const ignored = event.uncounted ? t(`turns.checklist.uncounted.${event.uncounted}`) : null;
          const label = n === null ? what : t("turns.checklist.timeline.nthResult", { n, what });
          const source = chosen && sourceLink(event);
          const actor = senderActor(event.run, senders) ?? (event.run && data?.runs[event.run]
            ? {
                role: data.runs[event.run]!.role === "owner" ? "owner" as const : "member" as const,
                agent: data.runs[event.run]!.agent,
                modelId: data.runs[event.run]!.modelId,
                effort: data.runs[event.run]!.effort,
              }
            : null);
          const runContext = event.run ? data?.runs[event.run] : undefined;
          const notePreview = event.detail.note ? compact(event.detail.note) : null;
          // Where the lead is drawn here, the chosen result says all of it once: the rest keep a line to pick from.
          const full = chosen ? detailBody : undefined;
          return <RailRow key={segment.id} place={place} data-check-row="result" data-check-selected={chosen ? "true" : undefined}
            mark={<VerdictDisc kind={event.kind} ground={discGround} />}>
              {/* The words of the result stand beside the button, not inside it: they are read in place and can be
                  selected and copied, while the button alone picks the round. */}
              {/* A result stands on a ground of its own, so the rounds read apart from the folds and changes between
                  them; the one shown is edged and a step deeper. */}
              <div className={`group/tlrow flex min-w-0 flex-col rounded-md border ${
                chosen ? "border-lit-line bg-row-picked" : "border-transparent bg-row-hover hover:bg-row-picked"
              }`}>
                <button
                  type="button"
                  data-check-result-head
                  aria-pressed={chosen}
                  aria-label={[n === null ? label : t("turns.checklist.nth", { n, what }), ignored,
                    segment.after ? t("turns.checklist.afterThis") : null].filter(Boolean).join(" · ")}
                  title={segment.after ? t("turns.checklist.afterThis") : undefined}
                  onClick={press => {
                    if (chosen) {
                      jumpTo(saidRef.current ?? press.currentTarget);
                      return;
                    }
                    keepPressedRow(press.currentTarget);
                    pick(event.seq);
                  }}
                  className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2.5 py-[9px] text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink"
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                      <ResultMeta at={event.at} kind={event.kind} label={label} actor={actor} run={event.run} after={segment.after} />
                      {boundary && <span className="text-soft">{t(`turns.checklist.boundary.${boundary}`)}</span>}
                      {ignored && <span className="text-soft">{ignored}</span>}
                    </span>
                    {/* The one shown says so by its edge and its words opened; the rest offer to show theirs. */}
                    {!chosen && <span className={LINE_END}><span className="px-1 py-0.5 text-xs text-soft underline underline-offset-2 whitespace-nowrap group-hover/tlrow:text-ink">
                      {t("turns.checklist.timeline.show")}
                    </span></span>}
                  </span>
                  {/* The one shown keeps two lines and its Run's skills, the rest a line to pick from. In a record its
                      words are said whole just above, so it does not say them again. */}
                  {!full && notePreview && !(chosen && leadPlacement === "record") && <span className={`min-w-0 text-sm text-row-words ${chosen ? "line-clamp-2 wrap-anywhere" : "truncate"}`}>{notePreview}</span>}
                  {!full && chosen && runContext && <RunSkills tally={runContext.tally} />}
                </button>
                {full && <div data-check-result-body className="flex flex-col gap-1 px-2.5 pb-2">
                  {full(event)}
                  {runContext && <RunSkills tally={runContext.tally} />}
                </div>}
                {source && <div className="px-2.5 pb-2 text-xs text-soft">{source}</div>}
              </div>
          </RailRow>;
        }

        const event = segment.event;
        const actor = senderActor(event.run, senders);
        return <RailRow key={segment.id} place={place} data-check-row="event" mark={<FactMark />}>
          <div className={`flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 border-transparent text-xs text-soft ${ROW_BOX}`}>
            <TimeCell at={event.at} />
            <span className="text-row-words">{t(`turns.checklist.event.${event.kind}`)}</span>
            {actor ? <ChecklistActor actor={actor} quiet /> : event.run && <span>{event.run}</span>}
            {sourceLink(event)}
          </div>
        </RailRow>;
      })}
    </ol>
  </div>;
}

/** The Runs a fold tells of, each once. */
const gapRuns = (gap: Gap) => gap.lines.flatMap(line => line.kind === "work" ? [line.work.run] : line.work.map(work => work.run));

/** "3 messages · 2 runs": what a fold (or the whole timeline) holds, leaving out what it has none of. */
function tallyWords(t: ReturnType<typeof useTurnWords>["t"], said: number, runs: number) {
  return [
    said > 0 ? t("turns.checklist.timeline.countSaid", { count: said }) : null,
    runs > 0 ? t("turns.checklist.timeline.countRuns", { count: runs }) : null,
  ];
}

type RailPlace = "single" | "first" | "middle" | "last";
/** Where the rail runs in a row's column: from the first row's mark down, through the rows between, to the last row's mark. */
const RAIL: Record<Exclude<RailPlace, "single">, string> = {
  first: `${MARK_TOP} bottom-0`,
  middle: "inset-y-0",
  last: "top-0 h-[19px]",
};

/**
 * One row of the timeline: its mark on the rail, centred on its first line (MARK_TOP), and what it says. The 4px after
 * a row is room in the row itself (its words' column), so the rail's column stretches over it and the rail runs on
 * unbroken from one row into the next.
 */
function RailRow({ place, mark, className = "", children, ...attrs }: {
  place: RailPlace; mark: React.ReactNode; children: React.ReactNode;
} & Omit<React.LiHTMLAttributes<HTMLLIElement>, "children">) {
  return <li {...attrs} className={`relative flex min-w-0 items-stretch gap-2 ${className}`}>
    <div aria-hidden className="relative w-5 flex-none">
      {place !== "single" && <span className={`absolute left-1/2 w-px -translate-x-1/2 bg-lit-line ${RAIL[place]}`} />}
      <span className={`absolute left-1/2 ${MARK_TOP} z-1 flex -translate-x-1/2 -translate-y-1/2`}>{mark}</span>
    </div>
    <div className={`min-w-0 flex-1 ${place === "first" || place === "middle" ? "pb-1" : ""}`}>{children}</div>
  </li>;
}

/** The mark of a row that tells what happened around the results (a reopening, a Run's start, a skill read). */
function FactMark() {
  return <span className="size-1.5 rounded-full bg-muted" />;
}

function jumpTo(target: HTMLElement | null) {
  if (!target) return;
  target.focus({ preventScroll: true });
  if (target.closest("[data-reader-content]")) scrollReport(target, "start");
  else target.scrollIntoView({ block: "start" });
}

/** The verdict's glyph alone (a tick or a cross), drawn heavy enough to read cut out of a 16px disc. */
function VerdictGlyph({ kind }: { kind: "ok" | "ng" }) {
  return <svg viewBox="0 0 12 12" aria-hidden className="size-2.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d={kind === "ok" ? "M2.5 6.25 5 8.5l4.5-5" : "M3 3l6 6M9 3 3 9"} />
  </svg>;
}

function TimeCell({ at }: { at: string }) {
  const { clock } = useTurnWords();
  return <time dateTime={at} className="flex-none text-soft tabular-nums">{clock(at)}</time>;
}

function ResultMeta({ at, kind, label, actor, run, after }: {
  at: string; kind: "ok" | "ng"; label: string; actor: ChecklistTimelineActor | null; run: string | null; after: boolean;
}) {
  const { t } = useTurnWords();
  return <>
    <TimeCell at={at} />
    <span className={`flex-none font-semibold whitespace-nowrap ${TONE[kind]}`}>{label}</span>
    {actor ? <ChecklistActor actor={actor} /> : run && <span className="text-soft">{run}</span>}
    {/* A phone keeps the line to when, which and who; the Run ID is for a wider look. */}
    {run && actor && <span className="text-soft tabular-nums narrow:hidden">{run}</span>}
    {after && <span className="rounded-sm border border-dashed border-line px-1 text-soft whitespace-nowrap">{t("turns.checklist.afterThis")}</span>}
  </>;
}

/**
 * The skills the Run that gave a result read, said as the work's details say them. Where its record cannot name them,
 * the line says why instead: none were read, the record is not in yet, or this AI's record does not tell. The skills
 * read earlier in the same conversation follow, as the Run may still have them in mind.
 */
function RunSkills({ tally }: { tally: ChecklistRunTally }) {
  const { t } = useTurnWords();
  const comma = t("turns.and");
  // Read in this Run: by its whole record, and by its steps where they keep no time.
  const names = [...new Set([...tally.skills, ...tally.stepSkillsUntimed])].join(comma);
  // Part of the record read with no skill in it says no more than that.
  const said = tally.status === "pending" ? t("turns.checklist.timeline.skillsPending")
    : tally.status === "unsupported" || tally.status === "out_of_scope" ? t("turns.checklist.timeline.skillsUntracked")
    : tally.status === "partial" ? t("turns.checklist.timeline.skillsNoneInPart")
    : t("turns.checklist.timeline.skillsNone");
  return <span data-check-tally={tally.status} className="flex min-w-0 flex-col gap-0.5 text-xs">
    <Use kind="skill" flow="hang" names={names || undefined} said={said}
      then={tally.status === "partial" && names ? t("turns.checklist.timeline.skillsPartial") : undefined} />
    {tally.priorSkills.length > 0 && <span className="ps-4.5 text-soft">{t("turns.checklist.timeline.skillsEarlier", { skills: tally.priorSkills.join(comma) })}</span>}
  </span>;
}

/**
 * What happened between two anchors, folded into one row: when, before which result, and how much was said and run.
 * Opened, it lists it in the timeline's order, one line for each thing said (with the work it set off) and for each
 * Run's work nothing said there set off.
 */
function GapRow({ gap, place, open, turn, hasAnchors, taskId, lineId }: {
  gap: Gap; place: RailPlace; open: boolean; turn: () => void; hasAnchors: boolean; taskId: string | null; lineId: (id: string) => string;
}) {
  const { t, clock } = useTurnWords();
  const next = gap.next;
  const label = next === null ? t(hasAnchors ? "turns.checklist.timeline.gapAfter" : "turns.checklist.timeline.gapAll")
    : next.kind === "result" ? next.item.n === null ? t("turns.checklist.timeline.gapBeforeResult")
      : t("turns.checklist.timeline.gapBefore", { n: next.item.n })
    : t("turns.checklist.timeline.gapBeforeEvent", { what: t(`turns.checklist.event.${next.event.kind}`) });
  const times = gap.lines.map(line => Date.parse(line.at)).sort((a, b) => a - b);
  const first = times[0]!, last = times.at(-1)!;
  // Within one day the end is the clock alone: "Yesterday 16:36–22:36".
  const from = clock(new Date(first).toISOString());
  const end = sameCalendarDay(first, last) ? formatClock(new Date(last).toISOString()) : clock(new Date(last).toISOString());
  const to = end === from || end === formatClock(new Date(first).toISOString()) ? null : end;
  const tally = tallyWords(t, gap.said, new Set(gapRuns(gap)).size).filter(Boolean).join(" · ");
  return <RailRow place={place} data-check-row="gap" data-open={open} mark={<FactMark />}>
    <div className="min-w-0">
      <button type="button" aria-expanded={open} onClick={press => { keepPressedRow(press.currentTarget); turn(); }}
        className="group/gap flex w-full min-w-0 items-center gap-2 rounded-md border border-transparent px-2.5 py-[9px] text-left text-xs text-soft hover:bg-row-pointed focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink">
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span className="tabular-nums">{to ? `${from}–${to}` : from}</span>
          <span className="font-medium text-row-words group-hover/gap:text-ink">{label}</span>
          {tally && <span className="tabular-nums">{tally}</span>}
        </span>
        <span className={LINE_END}><DisclosureChevron open={open} /></span>
      </button>
      <DisclosureBody open={open} className="mr-0 pr-0">
        <ul data-check-gap-lines className="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0 pb-1">
          {gap.lines.map(line => line.kind === "said"
            ? <SaidLine key={line.id} id={lineId(line.id)} taskId={taskId} line={line} />
            : <li key={line.id} data-check-row="work" className="px-2.5 py-1 text-xs"><WorkLine work={line.work} at={line.at} /></li>)}
        </ul>
      </DisclosureBody>
    </div>
  </RailRow>;
}

/**
 * Something said, on one line with what it was (an instruction, a request, an answer), who said it to whom and its
 * first words; a person's words the coordinator passed on name both hops. The work it set off follows, a line a Run.
 */
function SaidLine({ id, taskId, line }: { id: string; taskId: string | null; line: Extract<GapLine, { kind: "said" }> }) {
  const { t, reason } = useTurnWords();
  const root = useWorkspaceInfo(info => info.root);
  const [open, setOpen] = useState(false);
  const { entry, relayed } = line;
  const taken = entry.decision?.taken;
  const why = taken && reason(taken.cause ? [[taken.cause, 1]] : [], taken.aspects.map(aspect => [aspect, 1]), []);
  const isUser = entry.from.role === "user";
  // Closed, its words keep to a line or two: a longer one opens to all of it.
  const expandable = entry.more || (entry.body !== null && entry.body.length > entry.preview.length) || entry.preview.length > LONG_WORDS;
  const needsRemote = open && entry.body === null && entry.turnRef !== null && !!taskId;

  const remoteBody = useQuery({
    ...turnResources.request(root, entry.turnRef?.task ?? "", entry.turnRef?.turn ?? "", entry.turnRef?.job ?? ""),
    enabled: needsRemote,
  });

  const fullText = entry.body ?? remoteBody.data?.text ?? null;
  // Passed on, it is told as said to whom it reached: the coordinator's hop is how every person's words go.
  const to = relayed?.to ?? entry.to;

  const meta = <span className="flex w-full min-w-0 items-center gap-2">
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
      <TimeCell at={entry.at} />
      <span className="flex-none text-soft">{t(`turns.checklist.timeline.relation.${entry.relation}`)}</span>
      <ChecklistActor actor={entry.from} />
      {to && <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1 text-soft">
        <Icon name="arrowRight" aria-hidden className="size-3 flex-none text-muted" />
        <span className="sr-only">→ </span>
        <ChecklistActor actor={to} quiet />
      </span>}
    </span>
    {expandable && <span className={LINE_END}><DisclosureChevron open={open} /></span>}
  </span>;

  const decision = taken && <span className="flex min-w-0 flex-col gap-0.5 text-xs text-soft">
    <span className="text-row-words">{t(`turns.took.${taken.code}`)}</span>
    {why && <span>{why}</span>}
    {entry.relation !== "decision" && taken.note && <span className="wrap-anywhere">{taken.note}</span>}
  </span>;
  const words = isUser ? "font-medium text-ink" : "text-row-words";
  const previewNode = !open && entry.preview
    ? <span className={`min-w-0 wrap-anywhere text-sm ${isUser ? "line-clamp-2" : "truncate"} ${words}`}>{entry.preview}</span>
    : null;

  // As in History, only a closed line a press opens answers the pointer; open, it keeps its ground.
  const opens = expandable && !open;
  const boxTone = isUser
    ? opens ? "bg-you-ground hover:bg-you-hover" : "bg-you-ground"
    : opens ? "bg-transparent hover:bg-row-pointed" : "bg-transparent";

  return <li id={id} tabIndex={-1} data-check-row={isUser ? "user" : "instruction"} data-yours={isUser ? "true" : undefined}
    className={`checklist-destination min-w-0 rounded-md ${boxTone}`}>
      {expandable
        ? <button type="button" aria-expanded={open} onClick={press => { keepPressedRow(press.currentTarget); setOpen(prev => !prev); }}
            className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink">
            {meta}
            {decision}
            {previewNode}
          </button>
        : <div className="flex w-full min-w-0 flex-col gap-0.5 px-2.5 py-1.5">
            {meta}
            {decision}
            {entry.relation !== "decision" && !entry.preview && entry.body === null && <span className="text-xs text-soft">{t("turns.checklist.timeline.bodyUnknown")}</span>}
            {entry.preview && <span className={`min-w-0 wrap-anywhere text-sm ${words}`}>{entry.preview}</span>}
          </div>}
      {expandable && <DisclosureBody open={open} swap={needsRemote && remoteBody.isPending ? "loading" : remoteBody.isError ? "error" : "ready"} className="mr-0 pr-0">
        <div className="px-2.5 pb-2">
          <div data-check-instruction-body className="max-h-72 overflow-y-auto rounded-md bg-lit px-3 py-2 text-sm whitespace-pre-wrap wrap-anywhere text-ink">
            {needsRemote && remoteBody.isPending ? <RegionSkeleton shape="text" />
              : remoteBody.isError ? <ReadFailure error={remoteBody.error} what={t("turns.checklist.timeline.unreadBody")} retry={() => remoteBody.refetch()} />
              : fullText ?? entry.preview}
          </div>
        </div>
      </DisclosureBody>}
      {entry.userQuote && (open || !expandable) && <blockquote className="mx-2.5 mb-2 border-l-2 border-rule pl-2 text-sm whitespace-pre-wrap wrap-anywhere">
        <span className="mr-1 text-xs text-soft">{t("reportFeed.row.party.you")}</span>{entry.userQuote}
      </blockquote>}
      {line.work.length > 0 && <div className="mx-2.5 mb-1.5 flex min-w-0 flex-col gap-0.5 border-l border-rule pl-2 text-xs">
        {line.work.map(work => <WorkLine key={work.run} work={work} said />)}
      </div>}
  </li>;
}

/**
 * One Run's work on one line: who ran it, whether it started here, the skills it read and its conversations' turns. Under
 * the line of what set it off (`said`), that line already names who it was said to.
 */
function WorkLine({ work, at, said = false }: { work: Work; at?: string; said?: boolean }) {
  const { t } = useTurnWords();
  const compacted = work.conversations.filter(each => each.change === "compacted");
  const anew = work.conversations.filter(each => each.change === "new");
  const once = compacted.length === 1 ? compacted[0]! : null;
  const fill = once ? [once.beforeTokens, once.afterTokens].filter((n): n is number => typeof n === "number").map(n => tokenText(n)).join(" → ") : "";
  const parts: React.ReactNode[] = [];
  if (work.started) parts.push(t("turns.checklist.timeline.runStart"));
  if (work.skills.length > 0) parts.push(<Use kind="skill" flow="line" names={work.skills.join(t("turns.and"))} />);
  if (compacted.length > 0) parts.push(<><span className="text-conversation">{t("turns.compacted")}</span>
    {once ? <>{once.because ? t(`turns.compactedBy.${once.because}`, { defaultValue: "" }) : null}{fill ? <> {t("turns.fill", { fill })}</> : null}</> : ` ×${compacted.length}`}</>);
  if (anew.length > 0) parts.push(<><span className="text-conversation">{t("turns.anew")}</span>{anew.length > 1 ? ` ×${anew.length}` : null}</>);
  // Words in a line of text, not boxes: wrapped, a part goes on where the last left off.
  return <span data-check-work className="min-w-0 wrap-anywhere text-soft">
    {at && <><TimeCell at={at} /> </>}
    {!said && <><ChecklistActor actor={work.actor} quiet /> </>}
    <span className="tabular-nums">{work.run}</span>
    {parts.map((part, index) => <span key={index}> · {part}</span>)}
  </span>;
}
