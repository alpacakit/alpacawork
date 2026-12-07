import { useId, useMemo, useState } from "react";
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
import { tokenText } from "@/domain/tokens";
import { AgentLabel } from "@/features/people/AgentLabel";
import { scrollReport } from "../scroll-report";
import { LANE_TINT } from "../lanes";
import { keepPressedRow } from "../reading-position";
import type { Try } from "./turn-checks";
import { SeatMark, UseMark, useTurnWords } from "./turn-words";

type Item = TaskChecklistView["groups"][number]["items"][number];
type Event = Item["events"][number];
type Sent = Extract<Event, { kind: "ok" | "ng" }>;
type Senders = TaskChecklistView["senders"];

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

type TimelineRow =
  | { kind: "result"; id: string; at: string; rank: number; item: Try; after: boolean }
  | { kind: "check_event"; id: string; at: string; rank: number; event: Exclude<Event, { kind: "ok" | "ng" }> }
  | { kind: "entry"; id: string; at: string; rank: number; entry: ChecklistTimelineEntry };

const ENTRY_RANK: Record<ChecklistTimelineEntry["kind"], number> = {
  instruction: 10,
  run_start: 20,
  conversation: 30,
  skill_read: 40,
};

function compareRows(a: TimelineRow, b: TimelineRow, order: "desc" | "asc") {
  const time = Date.parse(a.at) - Date.parse(b.at);
  if (time !== 0) return order === "desc" ? -time : time;
  const rank = a.rank - b.rank;
  if (rank !== 0) return order === "desc" ? -rank : rank;
  return order === "desc" ? b.id.localeCompare(a.id) : a.id.localeCompare(b.id);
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
 * Whether an opened record's timeline says anything: two or more results to compare, a reopening or setting aside, a
 * recorded instruction or run, or a failed read to show.
 */
export function timelineIsShown(item: Item, results: readonly Try[], data: { entries: readonly unknown[] } | undefined, failed: boolean) {
  return results.length >= 2
    || item.events.some(event => event.kind === "reopened" || event.kind === "excluded")
    || (data?.entries.length ?? 0) > 0 || failed;
}

/**
 * Whether a current check's result belongs in its timeline from the start: two or more to compare, a reopening or
 * setting aside, or one whose Run (or a record it cites) the timeline draws around it. It reads the item's own events
 * only, so a timeline read that arrives late or fails cannot move the result out of the place chosen here.
 */
export function timelineHasLead(item: Item, results: readonly Try[]) {
  return results.length >= 2
    || item.events.some(event => event.kind === "reopened" || event.kind === "excluded")
    || results.some(({ event }) => event.run !== null)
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
  leadHere = false,
  leadAbove = false,
}: {
  taskId: string | null;
  item: Item;
  all: Try[];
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
  /** The current list puts its lead here, decided from the item's own events before any read: draw it even alone. */
  leadHere?: boolean;
  /** The current list says its lead above: draw only what is beside it, never the lead's own row again. */
  leadAbove?: boolean;
}) {
  const { t } = useTurnWords();
  const [order, setOrder] = useState<"desc" | "asc">("desc");

  const data = timelineRead.data;
  const timelineId = useId();
  const sources = useMemo(() => new Map(data?.entries.flatMap(entry =>
    entry.kind === "instruction" && entry.sourceId ? [[entry.sourceId, entry] as const] : [])), [data]);

  // The lead said above is not drawn here again; what stands beside it still is.
  const drawn = useMemo(() => leadAbove && shown ? all.filter(each => each.event !== shown) : all, [all, leadAbove, shown]);

  const rows = useMemo(() => {
    const list: TimelineRow[] = [];
    for (const each of drawn) {
      list.push({
        kind: "result",
        id: `res:${each.event.seq}`,
        at: each.event.at,
        rank: 60 + each.event.seq / 1_000_000,
        item: each,
        after: Date.parse(each.event.at) > until,
      });
    }
    for (const event of item.events) {
      if (event.kind === "reopened" || event.kind === "excluded") {
        list.push({
          kind: "check_event",
          id: `evt:${event.seq}`,
          at: event.at,
          rank: 50 + event.seq / 1_000_000,
          event,
        });
      }
    }
    if (data) {
      for (const entry of data.entries) {
        list.push({
          kind: "entry",
          id: entry.id,
          at: entry.at,
          rank: ENTRY_RANK[entry.kind],
          entry,
        });
      }
    }
    return list.sort((a, b) => compareRows(a, b, order));
  }, [drawn, item.events, data, until, order]);

  const resultCount = drawn.length;
  const extraCount = rows.length - resultCount;
  const shows = leadHere
    || (leadAbove ? extraCount > 0 || timelineRead.isError : timelineIsShown(item, all, data, timelineRead.isError));
  if (!shows) return null;

  const countText = resultCount === 0
    ? extraCount > 0 ? t("turns.checklist.timeline.eventsOnly", { n: extraCount }) : null
    : extraCount > 0
      ? t("turns.checklist.timeline.counts", { results: resultCount, events: extraCount })
      : t("turns.checklist.timeline.resultsOnly", { results: resultCount });
  const railGround = inWell ? "bg-raised" : "bg-well";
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
      {rows.map((row, index) => {
        const place: RailPlace = rows.length === 1 ? "single" : index === 0 ? "first" : index === rows.length - 1 ? "last" : "middle";

        if (row.kind === "result") {
          const { event, n } = row.item;
          const chosen = event === shown;
          const what = t(`turns.checklist.status.${event.kind}`);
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
          // Where the lead is drawn here, the chosen result says all of it once: the rest keep a preview to pick from.
          const full = chosen ? detailBody : undefined;
          return <RailRow key={row.id} place={place} data-check-row="result" data-check-selected={chosen ? "true" : undefined}
            mark={<VerdictDisc kind={event.kind} ground={discGround} />}>
              {/* The words of the result stand beside the button, not inside it: they are read in place and can be
                  selected and copied, while the button alone picks the round. */}
              <div className={`group/tlrow flex min-w-0 flex-col rounded-md border ${
                chosen ? "border-lit-line bg-row-picked" : "border-transparent hover:bg-row-pointed"
              }`}>
                <button
                  type="button"
                  data-check-result-head
                  aria-pressed={chosen}
                  aria-label={`${t("turns.checklist.nth", { n, what })}${row.after ? ` (${t("turns.checklist.afterThis")})` : ""}`}
                  title={row.after ? t("turns.checklist.afterThis") : undefined}
                  onClick={press => {
                    if (chosen) {
                      jumpTo(saidRef.current ?? press.currentTarget);
                      return;
                    }
                    keepPressedRow(press.currentTarget);
                    pick(event.seq);
                  }}
                  className="flex w-full min-w-0 flex-col gap-1 rounded-md px-2.5 py-[9px] text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink"
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                      <ResultMeta at={event.at} n={n} kind={event.kind} what={what} actor={actor} run={event.run} after={row.after} />
                    </span>
                    <span className={LINE_END}><span className="grid items-center justify-items-end">
                      <span data-check-showing={chosen || undefined} aria-hidden={!chosen}
                        className={`col-start-1 row-start-1 rounded-full border border-line ${railGround} px-2 py-0.5 text-xs font-medium text-ink whitespace-nowrap ${chosen ? "" : "invisible"}`}>
                        {t("turns.checklist.timeline.showing")}
                      </span>
                      <span aria-hidden={chosen} className={`col-start-1 row-start-1 px-1 py-0.5 text-xs text-soft underline underline-offset-2 whitespace-nowrap group-hover/tlrow:text-ink ${chosen ? "invisible" : ""}`}>
                        {t("turns.checklist.timeline.show")}
                      </span>
                    </span></span>
                  </span>
                  {!full && notePreview && <span className="min-w-0 line-clamp-2 wrap-anywhere text-sm text-row-words">{notePreview}</span>}
                  {!full && runContext && <RunTallyNote tally={runContext.tally} />}
                </button>
                {full && <div data-check-result-body className="flex flex-col gap-1 px-2.5 pb-2">
                  {full(event)}
                  {runContext && <RunTallyNote tally={runContext.tally} />}
                </div>}
              </div>
          </RailRow>;
        }

        if (row.kind === "check_event") {
          const event = row.event;
          const actor = senderActor(event.run, senders);
          const source = event.because && sources.get(event.because);
          return <RailRow key={row.id} place={place} data-check-row="event" mark={<FactMark />}>
            <div className={`flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 border-transparent text-xs text-soft ${ROW_BOX}`}>
              <TimeCell at={event.at} />
              <span className="text-row-words">{t(`turns.checklist.event.${event.kind}`)}</span>
              {actor && <ChecklistActor actor={actor} quiet />}
              {source && <button type="button" onClick={() => jumpTo(document.getElementById(`${timelineId}-${source.id}`))}
                className="-mx-1 inline-flex max-w-full flex-wrap items-center gap-1 rounded-sm px-1 underline underline-offset-2 hover:bg-row-pointed focus-visible:outline-2">
                <span>{t("turns.checklist.timeline.source")} · {t(`turns.checklist.timeline.relation.${source.relation}`)}</span>
                <TimeCell at={source.at} /><ChecklistActor actor={source.from} quiet />
              </button>}
              {event.because && data && !source && <span>{t("turns.checklist.timeline.sourceUnknown")}</span>}
            </div>
          </RailRow>;
        }

        const entry = row.entry;
        if (entry.kind === "instruction") {
          return <InstructionRow id={`${timelineId}-${entry.id}`} key={row.id} taskId={taskId} entry={entry} place={place} />;
        }

        return <FactRow key={row.id} entry={entry} place={place} />;
      })}
    </ol>
  </div>;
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
  if (target.closest("[data-checklist-scroll], [data-reader-content]")) scrollReport(target, "start");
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

function ResultMeta({ at, n, kind, what, actor, run, after }: {
  at: string; n: number; kind: "ok" | "ng"; what: string; actor: ChecklistTimelineActor | null; run: string | null; after: boolean;
}) {
  const { t } = useTurnWords();
  return <>
    <TimeCell at={at} />
    <span className={`flex-none font-semibold whitespace-nowrap ${TONE[kind]}`}>{t("turns.checklist.timeline.nthResult", { n, what })}</span>
    {actor ? <ChecklistActor actor={actor} /> : run && <span className="text-soft">{run}</span>}
    {run && actor && <span className="text-soft tabular-nums">{run}</span>}
    {after && <span className="rounded-sm border border-dashed border-line px-1 text-soft whitespace-nowrap">{t("turns.checklist.afterThis")}</span>}
  </>;
}

function RunTallyNote({ tally }: { tally: ChecklistRunTally }) {
  const { t } = useTurnWords();
  const comma = t("turns.and");
  const skillsText = tally.skills.join(comma);
  const priorText = tally.priorSkills.length > 0 ? t("turns.checklist.timeline.tallyPrior", { skills: tally.priorSkills.join(comma) }) : null;
  const untimedText = tally.stepSkillsUntimed.length > 0 ? t("turns.checklist.timeline.tallyUntimedSteps", { skills: tally.stepSkillsUntimed.join(comma) }) : null;

  let main: React.ReactNode;
  switch (tally.status) {
    case "recorded":
      main = <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1">
        <UseMark kind="skill" />
        <span className="text-row-words">{skillsText}</span>
        <span className="text-soft">({t("turns.checklist.timeline.tallyRecorded")})</span>
      </span>;
      break;
    case "partial":
      main = <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1">
        <UseMark kind="skill" />
        {skillsText && <span className="text-row-words">{skillsText}</span>}
        <span className="text-soft">({t("turns.checklist.timeline.tallyPartial")})</span>
      </span>;
      break;
    case "empty":
      main = <span className="text-soft">{t("turns.checklist.timeline.tallyEmpty")}</span>;
      break;
    case "out_of_scope":
      main = <span className="text-soft">{t("turns.checklist.timeline.tallyOutOfScope")}</span>;
      break;
    case "pending":
      main = <span className="text-soft">{t("turns.checklist.timeline.tallyPending")}</span>;
      break;
    case "unsupported":
      main = <span className="text-soft">{t("turns.checklist.timeline.tallyUnsupported")}</span>;
      break;
  }

  return <span data-check-tally={tally.status} className="flex min-w-0 flex-col gap-0.5 text-xs">
    {main}
    {untimedText && <span className="text-soft">{untimedText}</span>}
    {priorText && <span className="text-soft">{priorText}</span>}
  </span>;
}

function InstructionRow({
  id,
  taskId,
  entry,
  place,
}: {
  taskId: string | null;
  id: string;
  entry: Extract<ChecklistTimelineEntry, { kind: "instruction" }>;
  place: RailPlace;
}) {
  const { t } = useTurnWords();
  const root = useWorkspaceInfo(info => info.root);
  const [open, setOpen] = useState(false);
  const isUser = entry.from.role === "user";
  const expandable = entry.more || (entry.body !== null && entry.body.length > entry.preview.length);
  const needsRemote = open && entry.body === null && entry.turnRef !== null && !!taskId;

  const remoteBody = useQuery({
    ...turnResources.request(root, entry.turnRef?.task ?? "", entry.turnRef?.turn ?? "", entry.turnRef?.job ?? ""),
    enabled: needsRemote,
  });

  const fullText = entry.body ?? remoteBody.data?.text ?? null;
  const kindLabel = t(`turns.checklist.timeline.relation.${entry.relation}`);

  const meta = <span className="flex w-full min-w-0 items-center gap-2">
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
      <TimeCell at={entry.at} />
      <span className="flex-none text-soft">{kindLabel}</span>
      <ChecklistActor actor={entry.from} />
      {entry.to && <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1 text-soft">
        <Icon name="arrowRight" aria-hidden className="size-3 flex-none text-muted" />
        <span className="sr-only">→ </span>
        <ChecklistActor actor={entry.to} quiet />
      </span>}
      {entry.run && <span className="text-soft tabular-nums">{entry.run}</span>}
    </span>
    {expandable && <span className={LINE_END}><DisclosureChevron open={open} /></span>}
  </span>;

  const previewNode = !open && entry.preview
    ? <span className={`min-w-0 line-clamp-2 wrap-anywhere text-sm ${isUser ? "font-medium text-ink" : "text-row-words"}`}>{entry.preview}</span>
    : null;

  // As in History, only a closed row a press opens answers the pointer; open, it keeps its ground.
  const opens = expandable && !open;
  const boxTone = isUser
    ? opens ? "bg-you-ground hover:bg-you-hover" : "bg-you-ground"
    : opens ? "bg-transparent hover:bg-row-pointed" : "bg-transparent";

  return <RailRow id={id} tabIndex={-1} place={place} data-check-row={isUser ? "user" : "instruction"} data-yours={isUser ? "true" : undefined} className="checklist-destination"
    mark={isUser ? <span className="size-2 rounded-full" style={{ background: LANE_TINT.you }} /> : <FactMark />}>
      <div className={`min-w-0 rounded-md border border-transparent ${boxTone}`}>
        {expandable
          ? <button type="button" aria-expanded={open} onClick={press => { keepPressedRow(press.currentTarget); setOpen(prev => !prev); }}
              className="flex w-full min-w-0 flex-col gap-1 rounded-md px-2.5 py-[9px] text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink">
              {meta}
              {previewNode}
            </button>
          : <div className="flex w-full min-w-0 flex-col gap-1 px-2.5 py-[9px]">
              {meta}
              {!entry.preview && entry.body === null && <span className="text-xs text-soft">{t("turns.checklist.timeline.bodyUnknown")}</span>}
              {entry.preview && <span className={`min-w-0 wrap-anywhere text-sm ${isUser ? "font-medium text-ink" : "text-row-words"}`}>{entry.preview}</span>}
            </div>}
        {entry.userQuote && <blockquote className="mx-2.5 mb-2 border-l-2 border-rule pl-2 text-sm whitespace-pre-wrap wrap-anywhere">
          <span className="mr-1 text-xs text-soft">{t("reportFeed.row.party.you")}</span>{entry.userQuote}
        </blockquote>}
        {expandable && <DisclosureBody open={open} swap={needsRemote && remoteBody.isPending ? "loading" : remoteBody.isError ? "error" : "ready"} className="mr-0 pr-0">
          <div className="px-2.5 pb-2">
            <div data-check-instruction-body className="max-h-72 overflow-y-auto rounded-md bg-lit px-3 py-2 text-sm whitespace-pre-wrap wrap-anywhere text-ink">
              {needsRemote && remoteBody.isPending ? <RegionSkeleton shape="text" />
                : remoteBody.isError ? <ReadFailure error={remoteBody.error} what={t("turns.checklist.timeline.unreadBody")} retry={() => remoteBody.refetch()} />
                : fullText ?? entry.preview}
            </div>
          </div>
        </DisclosureBody>}
      </div>
  </RailRow>;
}

function FactRow({
  entry,
  place,
}: {
  entry: Exclude<ChecklistTimelineEntry, { kind: "instruction" }>;
  place: RailPlace;
}) {
  const { t } = useTurnWords();
  let content: React.ReactNode;
  if (entry.kind === "run_start") {
    content = <>
      <span className="flex-none">{t("turns.checklist.timeline.runStart")}</span>
      <ChecklistActor actor={entry.actor} quiet />
    </>;
  } else if (entry.kind === "skill_read") {
    const names = entry.skills.join(t("turns.and"));
    content = <>
      <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
        <UseMark kind="skill" />
        <span className="flex-none">{t("turns.checklist.timeline.skillRead")}</span>
        <span className="text-row-words">{names}</span>
        <span className="text-soft">({t("turns.checklist.timeline.stepTime")})</span>
      </span>
      <ChecklistActor actor={entry.actor} quiet />
    </>;
  } else {
    const fill = [entry.beforeTokens, entry.afterTokens]
      .filter((n): n is number => typeof n === "number")
      .map(n => tokenText(n))
      .join(" → ");
    const label = entry.change === "new"
      ? <><span className="text-conversation">{t("turns.anew")}</span>{entry.because ? t(`turns.because.${entry.because}`, { defaultValue: "" }) : null}</>
      : <><span className="text-conversation">{t("turns.compacted")}</span>{entry.because ? t(`turns.compactedBy.${entry.because}`, { defaultValue: "" }) : null}{fill ? <> {t("turns.fill", { fill })}</> : null}</>;
    content = <>
      <span>{label}</span>
      <ChecklistActor actor={entry.actor} quiet />
    </>;
  }

  return <RailRow place={place} data-check-row={entry.kind} mark={<FactMark />}>
    <div className={`flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 border-transparent text-xs text-soft ${ROW_BOX}`}>
      <TimeCell at={entry.at} />
      {content}
      <span className="tabular-nums">{entry.run}</span>
    </div>
  </RailRow>;
}
