import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  ChecklistRunTally,
  ChecklistTimelineActor,
  TaskChecklistView,
} from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useWorkspaceInfo } from "@/data/queries";
import { turnResources } from "@/data/turns";
import { agentModelName, modelLabel } from "@/domain/agent-label";
import { formatClock } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { AgentLabel } from "@/features/people/AgentLabel";
import { LANE_TINT } from "../lanes";
import { keepPressedRow } from "../reading-position";
import { checklistContext, type CheckEvent, type CheckInstruction, type ResultContext } from "./checklist-timeline-context";
import { standingAt, type Try } from "./turn-checks";
import { SeatMark, UseMark, useTurnWords } from "./turn-words";

type Item = TaskChecklistView["groups"][number]["items"][number];
type Sent = Extract<CheckEvent, { kind: "ok" | "ng" }>;
type Change = Extract<CheckEvent, { kind: "reopened" | "excluded" }>;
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
const MARK_TOP = "top-[17px]";
const HEAD = "flex w-full min-w-0 flex-col gap-1 rounded-md px-2 py-2 text-left";
const PRESS = "hover:bg-row-pointed focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink";
const META = "@container/check-meta flex w-full min-w-0 items-center gap-1.5 text-xs";
const compact = (text: string) => text.replace(/\s+/g, " ").trim();

function senderActor(run: string | null, senders: Senders): ChecklistTimelineActor | null {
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
function ChecklistActor({ actor }: { actor: ChecklistTimelineActor }) {
  const { t } = useTurnWords();
  const isYou = actor.role === "user";
  const isCoordinator = actor.role === "coordinator";
  const roleWord = actor.role === "parent"
    ? `${t("reportFeed.row.party.parent")}${actor.task ? ` ${actor.task}` : ""}`
    : actor.role === "child"
      ? `${t("reportFeed.row.party.child")}${actor.task ? ` ${actor.task}` : ""}`
      : t(`reportFeed.row.party.${isYou ? "you" : actor.role === "owner" ? "self" : actor.role}`);
  const model = actorModel(actor);
  const roleColor = isYou ? LANE_TINT.you : isCoordinator ? LANE_TINT.coordinator : undefined;
  return <span className="inline-flex min-w-min flex-1 items-center gap-1">
    <span className="inline-flex flex-none items-center gap-1 whitespace-nowrap">
      <SeatMark role={actor.role} />
      <span className="font-medium text-muted" style={roleColor ? { color: roleColor } : undefined}>{roleWord}</span>
    </span>
    {model && <span className="@container/check-model min-w-0 flex-1">
      <AgentLabel data-check-model className="hidden text-muted @min-[6.5rem]/check-model:inline-grid" label={model.label} agent={model.agent} />
    </span>}
  </span>;
}

function actorModel(actor: ChecklistTimelineActor | null) {
  if (!actor?.agent || actor.role === "user" || (actor.role === "coordinator" && !actor.modelId)) return null;
  const named = agentModelName(actor.modelId ?? null, actor.effort ?? null, actor.agent);
  return { label: modelLabel(named.full, [named]), agent: actor.agent };
}

type Row =
  | { event: Sent; result: Try }
  | { event: Change; result?: undefined };

function isChange(event: CheckEvent): event is Change {
  return event.kind === "reopened" || event.kind === "excluded";
}

/** Read the context only while its checklist item is open. */
export function useChecklistTimeline(taskId: string | null, item: Item, open: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({
    ...turnResources.checklistTimeline(root, taskId ?? "", item.id, item.events.at(-1)?.seq ?? 0),
    enabled: open && !!taskId,
  });
}

export function ChecklistTimeline({
  item, all, reportAt, selected, senders, inWell, pick, timelineRead, detailBody,
}: {
  item: Item;
  all: Try[];
  reportAt?: string;
  selected: number | undefined;
  senders: Senders;
  inWell: boolean;
  pick: (seq?: number) => void;
  timelineRead: ReturnType<typeof useChecklistTimeline>;
  detailBody: (event: Sent) => ReactNode;
}) {
  const { t } = useTurnWords();
  const [newest, setNewest] = useState(true);
  const [showEarlier, setShowEarlier] = useState(false);
  const data = timelineRead.data;
  const { sources, context } = useMemo(() => checklistContext(item, all, data), [item, all, data]);
  const rows: Row[] = [
    ...all.map(result => ({ result, event: result.event })),
    ...item.events.filter(isChange).filter(event => !event.uncounted).map(event => ({ event })),
  ].sort((a, b) => Date.parse(a.event.at) - Date.parse(b.event.at) || a.event.seq - b.event.seq);
  const reset = rows.reduce((last, row, index) => row.result ? last : index, -1);
  const oldCount = !reportAt && reset >= 3 ? reset : 0;
  const beforeReset = oldCount > 0 ? rows.slice(0, oldCount) : [];
  // A selected older round must stay visible when returning from the file viewer.
  const earlierOpen = showEarlier || beforeReset.some(row => row.event.seq === selected);
  const visible = rows.slice(oldCount);
  const until = reportAt ? Date.parse(reportAt) : Infinity;
  const after = (row: Row) => Date.parse(row.event.at) > until;
  const current = standingAt(item);
  const ground = inWell ? "ring-raised text-raised" : "ring-well text-well";

  const renderRows = (group: Row[]) => {
    const ordered = newest ? [...group].reverse() : group;
    return ordered.map((row, index) => {
      const { event, result } = row;
      const run = event.run ? data?.runs[event.run] : undefined;
      const source = event.because ? sources.get(event.because) : undefined;
      const sentBy: ChecklistTimelineActor | null = senderActor(event.run, senders) ?? (run ? {
        role: run.role === "owner" ? "owner" : "member",
        agent: run.agent, modelId: run.modelId, effort: run.effort,
      } : null);
      const actor = !result && source ? source.from : sentBy;
      const around = context.get(event.seq);
      const isCurrent = event === current && (!reportAt || after(row));
      const subject = result
        ? t("turns.checklist.timeline.nthResult", { n: result.n, what: t(`turns.checklist.status.${result.event.kind}`) })
        : t(`turns.checklist.event.${event.kind}`);
      const note = result?.event.detail.note ?? (event.kind === "excluded" ? event.detail.reason : undefined);
      const expandable = result
        ? !!(event.run || event.because || note || result.event.detail.trial || result.event.detail.exitCode !== undefined)
        : !!(event.because || note);
      const open = expandable && selected === event.seq;
      const migration = result?.event.detail.via === "migration" && !expandable;
      const meta = <span className={META}>
        <TimeCell at={event.at} compactOnNarrow />
        <span className={`flex-none whitespace-nowrap font-semibold ${result ? !reportAt && event !== current && !open ? "text-row-words" : TONE[result.event.kind] : "text-row-words"}`}>{subject}</span>
        {actor && <ChecklistActor actor={actor} />}
        {isCurrent && <span className="ml-auto flex-none rounded-sm bg-lit px-1 text-soft">{t("turns.checklist.timeline.now")}</span>}
        {expandable && <span className={`flex-none text-soft ${actor || isCurrent ? "" : "ml-auto"}`}><DisclosureChevron open={open} /></span>}
      </span>;
      const excerpt = note ?? (event.kind === "reopened" ? source?.preview : undefined);
      const preview = !open && excerpt && <span className="line-clamp-2 min-w-0 wrap-anywhere text-sm text-row-words">{compact(excerpt)}</span>;
      const fullModel = actorModel(actor)?.label.full;
      const related = result ? around?.request ?? (!event.run ? source : undefined) : source;
      return <RailRow key={event.seq} first={index === 0} last={index === ordered.length - 1}
        data-check-row={result ? "result" : "event"} data-check-selected={open || undefined}
        mark={result ? <VerdictDisc kind={result.event.kind} ground={ground} />
          : <Icon name={event.kind === "excluded" ? "setAside" : "todo"} className={`size-4 rounded-full ring-2 text-muted ${inWell ? "bg-raised ring-raised" : "bg-well ring-well"}`} />}>
        <div className={`min-w-0 rounded-md border ${open ? "border-lit-line bg-row-picked" : "border-transparent"}`}>
          {expandable
            ? <button type="button" data-check-result-head={result ? "" : undefined} aria-expanded={open}
                className={`${HEAD} ${PRESS}`} onClick={press => { keepPressedRow(press.currentTarget); pick(open ? undefined : event.seq); }}>
                {meta}{preview}
              </button>
            : <div className={HEAD}>{meta}{preview}
                {migration && <span className="text-xs text-soft">{t("turns.checklist.via.migration")}</span>}
              </div>}
          {open && <div data-check-result-body={result ? "" : undefined} className="flex min-w-0 flex-col gap-2 px-2 pb-2">
            {result ? detailBody(result.event) : note && <p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{note}</p>}
            {related && <Instruction entry={related} nearby={around?.nearby} />}
            {event.because && data && !source && <span className="text-xs text-soft">{t("turns.checklist.timeline.sourceUnknown")}</span>}
            {around?.continuation !== undefined && <span className="text-xs text-soft">
              {t("turns.checklist.timeline.sameRun", { n: around.continuation })}
            </span>}
            {around && <RunFacts context={around} tally={run?.tally} />}
            {(event.run || fullModel) && <span className="wrap-anywhere text-xs text-soft" title={run?.startedAt ?? undefined}>
              {[fullModel, event.run].filter(Boolean).join(" · ")}
            </span>}
          </div>}
        </div>
      </RailRow>;
    });
  };

  const toggleEarlier = oldCount > 0 && <li key="earlier" className="ml-5">
    <button type="button" aria-expanded={earlierOpen} className={`flex min-h-8 items-center gap-1.5 rounded-md px-2 text-xs text-soft ${PRESS}`}
      onClick={press => {
        keepPressedRow(press.currentTarget);
        if (earlierOpen && beforeReset.some(row => row.event.seq === selected)) pick();
        setShowEarlier(!earlierOpen);
      }}>
      <DisclosureChevron open={earlierOpen} />{t("turns.checklist.timeline.earlier", { n: oldCount })}
    </button>
  </li>;
  const before = renderRows(visible.filter(row => !after(row)));
  const older = earlierOpen ? renderRows(beforeReset) : [];
  const later = renderRows(visible.filter(after));
  const boundary = reportAt && later.length > 0 && <li key="report-at" data-check-report-boundary
    className="my-1.5 flex items-center gap-2 border-y border-rule py-1.5 pl-5 text-xs text-soft">
    <TimeCell at={reportAt} />{t("turns.checklist.timeline.reportAt")}
  </li>;
  if (rows.length === 0 && !timelineRead.isError) return null;

  return <div data-check-timeline className="flex min-w-0 flex-col gap-1">
    <div className="flex min-w-0 items-center justify-between gap-2 text-xs">
      <span className="font-semibold text-soft">{t("turns.checklist.timeline.heading")}</span>
      {rows.length > 1 && <button type="button" data-check-order onClick={() => setNewest(value => !value)}
        className={`inline-flex min-h-8 shrink-0 items-center gap-1 rounded-sm px-1.5 text-soft ${PRESS}`}>
        {t(newest ? "turns.checklist.timeline.newestFirst" : "turns.checklist.timeline.oldestFirst")}
        <span aria-hidden>⇄</span>
      </button>}
    </div>
    {timelineRead.isError && <ReadFailure error={timelineRead.error} what={t("turns.checklist.timeline.unread")} retry={() => timelineRead.refetch()} />}
    <ol data-check-tries aria-label={t("turns.checklist.tries")} className="m-0 flex min-w-0 list-none flex-col p-0">
      {newest ? [...later, boundary, ...before, toggleEarlier, ...older] : [...older, toggleEarlier, ...before, boundary, ...later]}
    </ol>
  </div>;
}

function RailRow({ first, last, mark, children, ...attrs }: {
  first: boolean; last: boolean; mark: ReactNode; children: ReactNode;
} & Omit<React.LiHTMLAttributes<HTMLLIElement>, "children">) {
  return <li {...attrs} className="relative flex min-w-0 items-stretch gap-1.5">
    <div aria-hidden className="relative w-4 flex-none">
      {!(first && last) && <span className={`absolute left-1/2 w-px -translate-x-1/2 bg-lit-line ${first ? `${MARK_TOP} bottom-0` : last ? "top-0 h-[17px]" : "inset-y-0"}`} />}
      <span className={`absolute left-1/2 ${MARK_TOP} flex -translate-x-1/2 -translate-y-1/2`}>{mark}</span>
    </div>
    <div className="min-w-0 flex-1 pb-0.5">{children}</div>
  </li>;
}

function VerdictGlyph({ kind }: { kind: "ok" | "ng" }) {
  return <svg viewBox="0 0 12 12" aria-hidden className="size-2.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d={kind === "ok" ? "M2.5 6.25 5 8.5l4.5-5" : "M3 3l6 6M9 3 3 9"} />
  </svg>;
}

function TimeCell({ at, compactOnNarrow }: { at: string; compactOnNarrow?: boolean }) {
  const { clock } = useTurnWords();
  const full = clock(at);
  return <time dateTime={at} title={full} aria-label={full} className="flex-none whitespace-nowrap text-soft tabular-nums">
    {compactOnNarrow ? <>
      <span className="@max-[13rem]/check-meta:hidden">{full}</span>
      <span aria-hidden className="hidden @max-[13rem]/check-meta:inline">{formatClock(at)}</span>
    </> : full}
  </time>;
}

function RunFacts({ context, tally }: {
  context: ResultContext;
  tally: ChecklistRunTally | undefined;
}) {
  const { t } = useTurnWords();
  const names = (skills: readonly string[]) => skills.join(t("turns.and"));
  const skills = (state: "done" | "failed" | "unknown") => [...new Set(context.skills
    .filter(entry => state === "unknown" ? entry.state === "running" || entry.state === "unknown" : entry.state === state)
    .flatMap(entry => entry.skills))];
  const done = skills("done"), failed = skills("failed"), uncertain = skills("unknown");
  const runWide = context.continuation === undefined ? tally : undefined;
  const untimed = runWide?.skills.filter(skill => !done.includes(skill) && !failed.includes(skill) && !uncertain.includes(skill)) ?? [];
  const missing = runWide && runWide.status !== "recorded" && runWide.status !== "empty"
    ? t(`turns.checklist.timeline.tally${{ partial: "Partial", pending: "Pending", unsupported: "Unsupported", out_of_scope: "OutOfScope" }[runWide.status]}`)
    : null;
  const empty = runWide?.status === "empty" && !done.length && !failed.length && !uncertain.length
    && !runWide.stepSkillsUntimed.length;
  const compactions = context.conversation.filter(entry => entry.change === "compacted");
  const starts = context.conversation.filter(entry => entry.change === "new");
  return <>
    {(done.length || failed.length || uncertain.length || untimed.length || missing || empty || runWide?.stepSkillsUntimed.length || runWide?.priorSkills.length) ?
      <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs" data-check-tally={runWide?.status}>
        {done.length > 0 && <SkillFact label={t("turns.skills")}>{names(done)}</SkillFact>}
        {failed.length > 0 && <SkillFact label={t("turns.checklist.timeline.skillsFailed", { skills: names(failed) })} mark="error">{names(failed)}</SkillFact>}
        {uncertain.length > 0 && <SkillFact label={t("turns.checklist.timeline.skillsUnconfirmed", { skills: names(uncertain) })} mark="help">{names(uncertain)}</SkillFact>}
        {untimed.length > 0 && <SkillFact label={t("turns.checklist.timeline.tallyRecorded")} quiet>{names(untimed)}</SkillFact>}
        {!!runWide?.stepSkillsUntimed.length && <SkillFact label={t("turns.checklist.timeline.tallyUntimedSteps", { skills: names(runWide.stepSkillsUntimed) })} quiet>
          {names(runWide.stepSkillsUntimed)}
        </SkillFact>}
        {!!runWide?.priorSkills.length && <SkillFact label={t("turns.checklist.timeline.tallyPrior", { skills: names(runWide.priorSkills) })} quiet>
          {names(runWide.priorSkills)} <span className="whitespace-nowrap">· {t("turns.checklist.timeline.priorRun")}</span>
        </SkillFact>}
        {missing && <SkillFact label={missing} quiet />}
        {empty && <SkillFact label={t("turns.checklist.timeline.tallyEmpty")} quiet />}
      </div> : null}
    {starts.map(entry => <span key={entry.id} className="flex gap-1.5 text-xs text-conversation">
      <TimeCell at={entry.at} />{t("turns.anew")}{entry.because ? t(`turns.because.${entry.because}`, { defaultValue: "" }) : null}
    </span>)}
    {compactions.length > 0 && <div className="flex min-w-0 flex-col gap-0.5 text-xs">
      <span className="text-conversation">{t("turns.compacted")}{compactions.length > 1 ? ` ×${compactions.length}` : ""}</span>
      {compactions.map(entry => <span key={entry.id} className="flex flex-wrap gap-x-1.5 text-soft">
        <TimeCell at={entry.at} />
        {entry.because && t(`turns.compactedBy.${entry.because}`, { defaultValue: "" })}
        {entry.beforeTokens != null && entry.afterTokens != null && t("turns.fill", { fill: `${tokenText(entry.beforeTokens)} → ${tokenText(entry.afterTokens)}` })}
      </span>)}
    </div>}
  </>;
}

/** Show the record status directly when there are no skill names to label. */
function SkillFact({ label, mark, quiet, children }: {
  label: string; mark?: "error" | "help"; quiet?: boolean; children?: ReactNode;
}) {
  const hasNames = children != null;
  return <span className={`inline-flex min-w-0 items-start gap-1 ${quiet ? "text-soft" : "text-row-words"}`} title={hasNames ? label : undefined}>
    {hasNames && <span className="sr-only">{label} </span>}
    <span aria-hidden className={`flex-none ${quiet ? "rounded-sm border border-dashed border-rule px-px" : ""}`}>
      {mark ? <Icon name={mark} className={`size-3.5 ${mark === "error" ? "text-(--sent-back)" : "text-soft"}`} /> : <UseMark kind="skill" />}
    </span>
    <span className="min-w-0 wrap-anywhere">{children ?? label}</span>
  </span>;
}

/** The recorded instruction behind a result or the creation of the check itself. */
export function ChecklistOriginInstruction({ item, timelineRead }: { item: Item; timelineRead: ReturnType<typeof useChecklistTimeline> }) {
  const origin = item.source.kind === "catalog" ? item.source.authority : item.source;
  const id = origin?.kind === "instruction" ? origin.id : undefined;
  const entry = id && timelineRead.data?.entries.find((entry): entry is CheckInstruction => entry.kind === "instruction" && entry.sourceId === id);
  return entry ? <Instruction entry={entry} /> : null;
}

function Instruction({ entry, nearby }: { entry: CheckInstruction; nearby?: boolean }) {
  const { t } = useTurnWords();
  const root = useWorkspaceInfo(info => info.root);
  const [open, setOpen] = useState(false);
  const model = actorModel(entry.from);
  const expandable = entry.more || !!entry.userQuote || !!model || !!entry.to;
  const needsRemote = open && entry.body === null && entry.turnRef !== null;
  const remote = useQuery({
    ...turnResources.request(root, entry.turnRef?.task ?? "", entry.turnRef?.turn ?? "", entry.turnRef?.job ?? ""),
    enabled: needsRemote,
  });
  const label = nearby ? t("turns.checklist.timeline.nearbyRequest") : t(`turns.checklist.timeline.relation.${entry.relation}`);
  const preview = <>
    <span className={META}>
      <TimeCell at={entry.at} compactOnNarrow />
      <span className="min-w-0 truncate text-soft" title={label}>{label}</span>
      <ChecklistActor actor={entry.from} />
      {nearby && entry.run && <span className="shrink-0 text-soft">{entry.run}</span>}
      {expandable && <span className="shrink-0 text-soft"><DisclosureChevron open={open} /></span>}
    </span>
    {!open && <span className="line-clamp-2 min-w-0 wrap-anywhere text-sm text-row-words">
      {entry.preview || t("turns.checklist.timeline.bodyUnknown")}
    </span>}
  </>;
  return <div data-check-instruction className="w-full min-w-0 rounded-sm border-l-2 border-lit-line bg-lit/50">
    {expandable
      ? <button type="button" aria-expanded={open} className={`${HEAD} ${PRESS}`}
          onClick={press => { keepPressedRow(press.currentTarget); setOpen(!open); }}>{preview}</button>
      : <div className={HEAD}>{preview}</div>}

    {open && <div data-check-instruction-body className="space-y-1.5 px-2 pb-2 text-sm whitespace-pre-wrap wrap-anywhere text-ink">
      {entry.to && <div data-check-instruction-recipient className="flex min-w-0 items-center gap-1.5 text-xs text-soft">
        <span className="shrink-0">{t("turns.checklist.timeline.recipient")}</span>
        <ChecklistActor actor={entry.to} />
      </div>}
      {needsRemote && remote.isPending ? <RegionSkeleton shape="text" />
        : remote.isError ? <ReadFailure error={remote.error} what={t("turns.checklist.timeline.unreadBody")} retry={() => remote.refetch()} />
        : entry.body ?? remote.data?.text ?? entry.preview}
      {entry.userQuote && <blockquote className="m-0 border-l-2 border-rule pl-2 text-row-words">
        <span className="mr-1 text-xs text-soft">{t("reportFeed.row.party.you")}</span>{entry.userQuote}
      </blockquote>}
      {model && <span className="block text-xs text-soft">{model.label.full}</span>}
    </div>}
  </div>;
}
