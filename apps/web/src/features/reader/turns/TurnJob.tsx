import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { taskStatement } from "@alpacawork/contract/coordinator";
import type { TurnJob, TurnSeat, TurnVerdict } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { DisclosureBody, DisclosureChevron, onArrival } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { turnResources } from "@/data/turns";
import type { HistoryRow, NameEnd } from "@/domain/history-rows";
import { carriesAnswer } from "@/domain/history-turns";
import { answerWithoutPicks } from "@/domain/questions";
import { agentLabel, agentModelName, modelLabel } from "@/domain/agent-label";
import { AgentMark } from "@/components/ui/agent-mark";
import { AgentLabel } from "@/features/people/AgentLabel";
import { reducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { watchCut } from "@/lib/words-cut";
import { HandedLine, useHandOver } from "@/components/ui/hand-over";
import type { WorkNote, WorkRow } from "@/domain/work-rows";
import type { MarkdownTask } from "../MarkdownBody";
import { RecordPassMarks } from "@/features/automations/PassMarks";
import { AgentNames, failureWords, historyRecordHeading } from "../feed-context";
import { forgetInnerScroll, noteExplicitScroll, readInnerScroll, rememberInnerScroll, type ReadingSurface } from "../reading-position";
import { followReference } from "@/state/reader-position";
import { ReportBody } from "../ReportBody";
import { meantEnding, ResultTag, SeatMark, seatModelLabel, shortModel, Use, useEndingWords, useTurnWords, WorkingTag } from "./turn-words";
import { ConversationEvents, useConversationSummary } from "./TurnConversation";
import { AnswerPicks, VerdictCompletion, useVerdictDetails } from "./TurnVerdict";

export type WorkReading = { task: MarkdownTask; taskId: string; turnKey: string; onFollow: (id: string) => void; surface?: ReadingSurface };
type RowProps = {
  row: WorkRow; sender?: TurnSeat; receiver?: TurnSeat; home: string;
  named: boolean; reading: WorkReading; open: boolean; onOpenChange: (rowKey: string, open: boolean) => void;
  emphasized?: boolean; firstRequest: boolean; prior?: TurnSeat; judge?: TurnSeat;
  jump: (id: string, kind?: "report") => void; canJump: boolean;
};

/** Names use the participant order of the whole turn, even when it is filtered. */
export type SeatName = { label: string };
export const SeatNames = createContext<(seat: TurnSeat) => SeatName | null>(() => null);
function useSeatName() {
  const { role } = useTurnWords();
  const named = useContext(SeatNames);
  return (seat: TurnSeat) => named(seat)?.label ?? role(seat);
}

const compact = (text: string) => text.replace(/\s+/g, " ").trim();

export const WorkDetailRow = memo(function WorkDetailRow({ row, sender, receiver, home, named, reading, open, onOpenChange,
  emphasized, firstRequest, prior, judge, jump, canJump }: RowProps) {
  const { t, clock } = useTurnWords();
  const name = useSeatName();
  const setRowOpen = useCallback((next: boolean) => { onOpenChange(row.key, next); }, [onOpenChange, row.key]);
  const readingAnchor = reading.turnKey ? `turn-row:${reading.turnKey}:${row.key}` : undefined;
  const common = { rowKey: row.key, at: row.at, sender, emphasized };
  if (row.kind === "note") {
    const ending = row.note.of === "ending" ? row.note.job.ending : null;
    return <li data-flow-row={row.key} data-turn-note data-turn-run={ending?.run} data-turn-piece={row.note.of === "ending" ? row.note.job.id : undefined}
      className="turn-row relative min-w-0 pl-(--turn-words)"><DetailNote at={row.at} note={row.note} seat={sender} /></li>;
  }
  if (row.kind === "record") return <RecordRow {...common} row={row.row} {...{ receiver, named, reading, readingAnchor, open }}
    verdict={row.verdict} jump={canJump ? jump : undefined} used={row.used} onOpenChange={setRowOpen} />;
  if (row.kind === "verdict") return <JudgmentRow {...common} verdict={row.verdict} home={reading.taskId} open={open} onOpenChange={setRowOpen} jump={canJump ? jump : undefined} />;
  return <JobRow {...common} {...{ row, receiver, home, reading, open, firstRequest, prior, judge, jump, canJump, readingAnchor }}
    onOpenChange={setRowOpen} name={name} clock={clock} t={t} />;
}, (a, b) => {
  const { row: before, ...prev } = a, { row: after, ...next } = b;
  return before.key === after.key && before.at === after.at && before.seat === after.seat && before.to === after.to
    && sameContent(before, after) && (Object.keys(prev) as (keyof typeof prev)[]).every(key => prev[key] === next[key]);
});

function sameContent(a: WorkRow, b: WorkRow) {
  if (a.kind === "request" && b.kind === "request") return a.job === b.job && a.request === b.request && a.previous === b.previous && a.workingSince === b.workingSince;
  if (a.kind === "report" && b.kind === "report") return a.job === b.job && a.result?.verdict === b.result?.verdict
    && a.result?.judge === b.result?.judge && a.result?.next === b.result?.next;
  if (a.kind === "record" && b.kind === "record") return a.row === b.row && a.verdict === b.verdict && a.used === b.used;
  if (a.kind === "verdict" && b.kind === "verdict") return a.verdict === b.verdict;
  if (a.kind !== "note" || b.kind !== "note") return false;
  if (a.note.of === "note" && b.note.of === "note") return a.note.note === b.note.note;
  return a.note.of !== "note" && b.note.of !== "note" && a.note.job === b.note.job;
}

function JobRow({ row, sender, receiver, home, reading, open, onOpenChange, emphasized, firstRequest, prior, judge, jump, canJump,
  readingAnchor, name, clock, t }: Omit<RowProps, "row" | "named" | "onOpenChange"> & {
  row: Extract<WorkRow, { kind: "request" | "report" }>; onOpenChange: (open: boolean) => void;
  readingAnchor?: string; name: ReturnType<typeof useSeatName>; clock: ReturnType<typeof useTurnWords>["clock"]; t: ReturnType<typeof useTurnWords>["t"];
}) {
  const sending = row.kind === "request", request = sending ? row.request : null, report = sending ? null : row.job.report;
  const result = sending ? null : row.result, verdict = result?.verdict ?? null;
  const detail = useVerdictDetails(verdict, canJump ? jump : undefined);
  const failed = report?.failure;
  const kind = request?.answers ? t("reportFeed.row.kind.answer") : request?.again ? t("turns.flow.again")
    : request ? t("reportFeed.row.kind.request") : t("reportFeed.row.kind.report");
  const words = taskStatement(request?.words ?? report?.words ?? "", reading.taskId);
  const failure = failed && t(`history.reasons.${failed.reason}`, { defaultValue: t("history.reasons.unknown") });
  const text = compact([failure, failure !== words && words].filter(Boolean).join(" · "));
  const more = !failed && !!(request?.more || report?.more);
  const used = !sending && (row.job.skills.length > 0 || row.job.mcp.length > 0);
  const workingSince = sending ? row.workingSince : undefined;
  const assignee = sending ? receiver : sender;
  const model = assignee && seatModelLabel(assignee);
  const events = sending && request?.id === row.job.request?.id ? row.job.conversation : [];
  const summary = useConversationSummary(events);
  const judgeName = judge ? name(judge) : receiver ? name(receiver) : undefined;
  const previous = sending ? row.previous : null;
  const reason = result?.kind === "dropped" || result?.kind === "sentBack" && !result.next ? detail.reason : "";
  const handoff = previous && prior && prior.key !== row.to ? t("turns.flow.handoffFrom", { name: name(prior) }) : "";
  const tail = reason || verdict?.next?.later
    ? <span className="line-clamp-2 text-soft">{reason}{verdict?.next?.later && <>{reason && " · "}{t("turns.flow.nextTurn")}</>}</span> : null;
  const renderText = (words: string) => <ReportBody text={words} sourceTaskId={home} parentTask={reading.task} onFollow={reading.onFollow} variant="note" />;
  const hasFields = !!(workingSince || assignee || events.length > 0 || request?.answers || request?.again?.at || verdict || detail.after || used);
  const fields = hasFields ? <dl className="flow-detail-fields text-xs">
    {workingSince && <><dt>{t("turns.flow.status")}</dt><dd><WorkingTag since={workingSince} /><span className="ml-1 text-soft">{clock(workingSince)}</span></dd></>}
    {assignee && <><dt>{t("turns.flow.assignee")}</dt><dd>
      {assignee.role === "child" && assignee.task
        ? <button type="button" data-open-task={assignee.task} data-task-reference={assignee.task}
            className="inline-link focus-inset inline-flex items-center gap-1 rounded-control text-start"
            onClick={event => followReference(event.currentTarget, assignee.task!, () => reading.onFollow(assignee.task!))}>
            <SeatMark role={assignee.role} />{name(assignee)}
          </button>
        : <><SeatMark role={assignee.role} />{name(assignee)}</>}
      {model && <AgentLabel label={model} agent={assignee.agent ?? undefined} mark />}
    </dd></>}
    {events.length > 0 && <><dt>{t("turns.flow.conversation")}</dt><dd><ConversationEvents events={events} /></dd></>}
    {request?.answers && <><dt>{t("reportFeed.row.kind.answer")}</dt><dd>{t("turns.requestAnswer", { title: request.answers.title })}</dd></>}
    {request?.again?.at && <><dt>{t("turns.flow.previous")}</dt><dd>
      {previous && canJump ? <button type="button" className="inline-link focus-inset rounded-control text-start" onClick={() => jump(previous.id, "report")}>{t("turns.flow.previousReport", { at: clock(request.again!.at!) })}</button>
        : t("turns.flow.previousReport", { at: clock(request.again.at) })}</dd></>}
    {verdict && <><dt>{t("turns.flow.decision")}</dt><dd>{t(`turns.took.${verdict.code}`)}{judgeName && <> · {judgeName}</>}{verdict.at && <> · {clock(verdict.at)}</>}
      {detail.reason && <span className="basis-full text-soft">{detail.reason}</span>}<VerdictCompletion verdict={verdict} /></dd></>}
    {detail.after && <><dt>{t("turns.flow.continuation")}</dt><dd>{detail.after}</dd></>}
    {used && <><dt>{t("turns.flow.usage")}</dt><dd><Usage job={row.job} /></dd></>}
  </dl> : undefined;
  return <DetailRow rowKey={row.key} at={row.at} kind={kind} sender={sender} receiver={receiver}
    firstRequest={firstRequest} initialAgent={request?.initialAgent} recipient={receiver ? name(receiver) : undefined}
    text={text} afterRecipient={handoff} leading={result ? <ResultTag kind={result.kind} judge={judgeName} /> : workingSince ? <WorkingTag since={workingSince} /> : undefined}
    outcome={tail} action={<RecordPassMarks record={request?.id ?? report?.run} reply={!request} className="mt-1.5" />} tone={failed ? "var(--error)" : undefined} verdict={verdict?.code} emphasized={emphasized} summary={summary}
    addressed={{ job: request?.id ?? (row.job.requests.some(each => each.id === row.job.id) ? undefined : row.job.id), piece: row.job.id, run: report?.run, open: request ? "request" : "report" }}
    more={!!assignee || !!verdict || !!more} replacesPreview={!!text && (!!assignee || !!verdict || more)}
    readingAnchor={readingAnchor} readingSurface={reading.surface} open={open} onOpenChange={onOpenChange} expanded={(close, settle, anchor) =>
      more ? <Whole job={row.job} part={request?.id ?? null} home={home} reading={reading} readingAnchor={anchor} close={close} say={settle} header={fields} />
        : <DetailBody header={fields} readingAnchor={anchor} readingSurface={reading.surface}>{text && renderText(text)}</DetailBody>}
    renderText={renderText} />;
}

type Address = { job?: string; piece?: string; run?: string; record?: string; open?: "request" | "report" };

/** The heading and its two-line preview have the same geometry before and after expansion. */
function DetailRow({ rowKey, at, kind, sender, senderName, from, receiver, receiverName, initialAgent, firstRequest, recipient, text, outcome, action, tone, leading, afterRecipient, summary, emphasized, more, named, addressed, verdict, readingAnchor, readingSurface,
  open, onOpenChange, expanded, renderText, replacesPreview }: {
  rowKey: string; at: string; kind: string; sender?: TurnSeat; /** Who said it where they have no seat here, as its record names them. */ from?: string;
  senderName?: NameEnd; receiverName?: NameEnd; receiver?: TurnSeat; recipient?: string; firstRequest?: boolean;
  initialAgent?: NonNullable<TurnJob["request"]>["initialAgent"];
  text: string; outcome?: ReactNode; action?: ReactNode; tone?: string; leading?: ReactNode; afterRecipient?: string; summary?: string; emphasized?: boolean; more?: boolean; named?: boolean; addressed?: Address; verdict?: string; readingAnchor?: string; readingSurface?: ReadingSurface;
  open: boolean; onOpenChange: (open: boolean) => void;
  expanded?: (close: () => void, settle: (state: string) => void, readingAnchor?: string) => ReactNode; renderText?: (text: string) => ReactNode; replacesPreview?: boolean;
}) {
  const { clock } = useTurnWords();
  const seatName = useSeatName();
  const names = useContext(AgentNames);
  const [cut, setCut] = useState(false), [arrival, setArrival] = useState("wait");
  const setOpen = onOpenChange;
  const button = useRef<HTMLButtonElement>(null);
  const canOpen = !!more || cut || (open && !!text);
  const shown = canOpen && open;
  const original = initialAgent && receiver && (initialAgent.agent !== receiver.agent ||
    initialAgent.modelId !== receiver.modelId || initialAgent.effort !== receiver.effort)
    ? { ...agentModelName(initialAgent.modelId, initialAgent.effort, initialAgent.agent), agent: initialAgent.agent } : undefined;
  // Name the recipient where a line can't identify them, including a request connected to a later attempt.
  const toShown = !!recipient && (!receiver || receiver !== sender);
  // Opened onto a body that says its first line, the line hands over as History's rows hand theirs over.
  const handsOver = shown && !!replacesPreview;
  const hand = useHandOver(handsOver), previewLine = hand.line;
  const preview = useCallback((node: HTMLSpanElement | null) => {
    previewLine.current = node;
    if (node && !more && !shown) return watchCut(node, setCut);
  }, [more, shown, text, previewLine]);
  const openedNamed = useRef(false);
  useEffect(() => {
    if (!named) { openedNamed.current = false; return; }
    if (canOpen && !openedNamed.current) { openedNamed.current = true; setOpen(true); }
  }, [canOpen, named, setOpen]);
  const close = () => {
    const area = button.current?.closest<HTMLElement>("[data-reader-content]");
    if (area && readingAnchor) forgetInnerScroll(area, readingAnchor);
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };
  const toggleOpen = (next: boolean) => {
    if (!next) {
      const area = button.current?.closest<HTMLElement>("[data-reader-content]");
      if (area && readingAnchor) forgetInnerScroll(area, readingAnchor);
    }
    setOpen(next);
  };
  const labelOf = (seat: TurnSeat | undefined, recorded: NameEnd | undefined, word: string | undefined, showModel = false) => {
    const agent = seat ? seat.role === "member" || seat.role === "child" ? seat.agent : null : recorded?.by;
    const model = showModel && seat ? seatModelLabel(seat, seat.modelId ? shortModel(seat.modelId) : undefined)
      : !seat && recorded?.agent ? modelLabel(recorded.agent, names) : undefined;
    return <span title={model?.full ?? word} className="inline-flex min-w-0 items-center gap-1 font-medium text-ink">
      {word && <span className="min-w-0 truncate">{word}</span>}
      {model ? <AgentLabel label={model} agent={agent ?? undefined} mark={!!agent} />
        : agent && <AgentMark name={agent} model={seat?.modelId ?? undefined} />}
    </span>;
  };
  const lead = <span className="flex min-w-0 flex-1 flex-col">
    <span data-flow-first className="flex min-h-5 min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-soft">
      <time dateTime={at || undefined} className="flex-none tabular-nums">{at && clock(at)}</time>
      <span className="flex-none" style={{ color: tone }}>{kind}</span>
      {labelOf(sender, senderName, sender ? seatName(sender) : from)}
      {toShown && <span data-turn-to className="flex min-w-0 max-w-full items-center gap-1">
        <Icon name="arrowRight" className="size-3 text-soft" /><span className="sr-only">→ </span>
        {original ? <span title={original.full} className="flex min-w-0 items-center gap-1 text-ink"><span className="truncate">{recipient}</span>
          <AgentLabel label={modelLabel(original.full, [original])} agent={original.agent} mark /></span>
          : labelOf(receiver, receiverName, recipient, firstRequest)}</span>}
      {afterRecipient && <span className="min-w-0 text-soft">{afterRecipient}</span>}
      {leading}
    </span>
    {text && <HandedLine hand={hand}><span ref={preview} data-turn-preview className={`min-w-0 wrap-anywhere text-sm transition-colors duration-(--motion-fast) ease-(--ease-out) ${shown && !handsOver ? "text-ink" : "text-row-words"} line-clamp-2 narrow:line-clamp-1`}>{text}</span></HandedLine>}
    {summary && <span className="sr-only">{summary}</span>}
  </span>;
  const trigger = "flex w-full min-w-0 items-start gap-x-1.5 text-left";
  // Only a closed row that a press opens is lit when pointed at; open, its words are being read and stay on their ground.
  // Closed, a press anywhere on what is lit opens it, as on History's own rows (ReportFeed's WorkRow), but on a button or
  // a link of its own; its button stays the way in from the keyboard. Its ∨ stands out past the words' room by as much
  // as that room, under the work's head's ∨; the ground it is lit on stands out by as much again, so the ∨ keeps a little
  // room from its edge.
  const opens = canOpen && !shown;
  return <li data-flow-row={rowKey} data-flow-emphasized={emphasized || undefined} data-opens={opens || undefined} data-row-open={shown ? "" : undefined} onClick={opens ? event => { if (!(event.target as Element).closest("button, a")) setOpen(true); } : undefined}
    className="turn-row relative -mr-1.5 min-w-0 pr-1.5 rounded-control pl-(--turn-words) data-opens:cursor-pointer data-opens:hover:bg-(--hover)"
    data-turn-job={addressed?.job} data-turn-piece={addressed?.piece} data-turn-run={addressed?.run}
    data-turn-record={addressed?.record} data-report-key={addressed?.record} data-verdict={verdict}>
    <div className="min-w-0 py-2 narrow:py-3">
      {canOpen
        ? <button ref={button} type="button" data-turn-open={addressed?.open} aria-expanded={shown} onClick={() => toggleOpen(!shown)}
          className={`${trigger} rounded-control`}>{lead}
          <span className="flex h-5 shrink-0 items-center"><DisclosureChevron open={shown} /></span></button>
        : <div className={trigger}>{lead}</div>}
      {outcome && <div className="mt-0.5 min-w-0 text-xs text-soft">{outcome}</div>}
      {action}
    </div>
    {canOpen && <DisclosureBody release open={shown} takes={replacesPreview ? hand : undefined} swap={arrival} className="turn-detail-panel relative">
      {expanded ? expanded(close, setArrival, shown ? readingAnchor : undefined)
        : text && <DetailBody readingAnchor={shown ? readingAnchor : undefined} readingSurface={readingSurface}>{renderText ? renderText(text) : text}</DetailBody>}
    </DisclosureBody>}
  </li>;
}

/** The ground a report or request body is read on, under its row. */
const DETAIL_BOX = "mb-2 rounded-control bg-surface text-sm";

/** Shared scrollable report/request body frame used across both the working card and History turn details. */
export function DetailBody({ header, readingAnchor, readingSurface = "history", restoreKey, children }: {
  header?: ReactNode; readingAnchor?: string; readingSurface?: ReadingSurface; restoreKey?: string | number; children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    const area = el?.closest<HTMLElement>("[data-reader-content]");
    if (!el || !area || !readingAnchor) return;
    const saved = readInnerScroll(area, readingAnchor, readingSurface);
    if (saved !== undefined && saved > 0 && el.scrollTop !== saved) el.scrollTop = saved;
  }, [readingAnchor, readingSurface, restoreKey]);
  const handleScroll = useCallback(() => {
    const el = box.current;
    const area = el?.closest<HTMLElement>("[data-reader-content]");
    if (!el || !area || !readingAnchor) return;
    // Do not let a transient non-scrollable placeholder collapse overwrite a remembered positive scroll offset.
    if (el.scrollTop === 0 && el.scrollHeight <= el.clientHeight && (readInnerScroll(area, readingAnchor, readingSurface) ?? 0) > 0) return;
    rememberInnerScroll(area, readingAnchor, el.scrollTop, readingSurface);
  }, [readingAnchor, readingSurface]);
  const hasBody = children !== undefined && children !== null && children !== false && children !== "";
  const body = readingAnchor ? <div data-reading-anchor={readingAnchor} data-reading-surface={readingSurface}>{children}</div> : children;
  // Keep optional row metadata (`header`) outside the scrollable reading anchor so the report body starts at the same
  // offset across the live flow (`live-flow`) and History (`history`) during handoff.
  if (header) {
    if (!hasBody) return <div ref={box} data-turn-detail data-turn-whole className={cn(DETAIL_BOX, "px-3 py-2")}>{header}</div>;
    return <div data-turn-detail className={DETAIL_BOX}>
      <div data-turn-detail-meta className="px-3 pt-2">{header}</div>
      <div ref={box} data-turn-whole onScroll={readingAnchor ? handleScroll : undefined}
        className="max-h-[70vh] overflow-y-auto px-3 py-2 narrow:max-h-none">
        {body}
      </div>
    </div>;
  }
  return <div ref={box} data-turn-whole onScroll={readingAnchor ? handleScroll : undefined}
    className={cn(DETAIL_BOX, "max-h-[70vh] overflow-y-auto px-3 py-2 narrow:max-h-none")}>
    {body}
  </div>;
}

/** Each row reads just its own full request or report on demand. */
function Whole({ job, part, home, reading, readingAnchor, close, say, header }: {
  job: TurnJob; part: string | null; home: string; reading: WorkReading; readingAnchor?: string; close: () => void; say: (state: string) => void; header?: ReactNode;
}) {
  const { t } = useTurnWords();
  const root = useWorkspaceInfo(info => info.root);
  const reply = useQuery({ ...resources.runResult(root, job.report?.run ?? ""), enabled: part === null && !!job.report });
  const words = useQuery({ ...turnResources.request(root, reading.taskId, reading.turnKey, part ?? ""), enabled: part !== null });
  const source = useQuery({ ...resources.taskView(root, home), enabled: home !== reading.taskId });
  const read = part === null ? reply : words;
  const waiting = read.isPending || home !== reading.taskId && source.isPending;
  const file = reply.data?.files.find(each => each.kind === "result");
  const text = part === null ? file?.state === "present" ? file.text : null : words.data?.text ?? null;
  // While a report's full result is still loading right after handoff from live-flow, keep showing its known report words
  // instead of a skeleton so the text never disappears from the DOM or collapses the reading anchor.
  const previewFallback = waiting && part === null && home === reading.taskId && job.report?.words ? job.report.words : null;
  const shownText = text ?? previewFallback;
  // What it shows, said for its height (DisclosureBody's swap): the wait, the failure, or the words — by their length, as
  // the restore key tells them — so a whole result taking the place of the first line known moves the body to it.
  const said = shownText === null ? waiting ? "wait" : "failed" : `read ${shownText.length}`;
  useLayoutEffect(() => { say(said); }, [say, said]);
  return <DetailBody header={header} readingAnchor={readingAnchor} readingSurface={reading.surface} restoreKey={shownText?.length ?? 0}>
    {waiting && !previewFallback ? <RegionSkeleton shape="text" />
      : shownText === null ? <ReadFailure error={read.error} what={t("turns.unread")} retry={() => read.refetch()} />
      : <ReportBody text={shownText} sourceTaskId={home} parentTask={reading.task} onFollow={reading.onFollow} variant="note" />}
    {(shownText?.length ?? 0) > 600 && <Button variant="quiet" size="small" onClick={event => {
      const row = event.currentTarget.closest("li"), body = event.currentTarget.closest("[data-disclosure-body]");
      close();
      onArrival(body, () => {
        const area = row?.closest<HTMLElement>("[data-reader-content]");
        if (area) noteExplicitScroll(area);
        row?.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
      });
    }} className="mt-2 narrow:min-h-11">{t("turns.close")}</Button>}
  </DetailBody>;
}

function RecordRow({ rowKey, row, at, sender, receiver, named, reading, readingAnchor, verdict, jump, used, open, onOpenChange, emphasized }: {
  rowKey: string; row: HistoryRow; at: string; sender?: TurnSeat; receiver?: TurnSeat; named: boolean; emphasized?: boolean; reading: WorkReading; readingAnchor?: string;
  verdict: TurnVerdict | null; jump?: (id: string) => void; used: TurnJob | null; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const { t, ui, clock } = useTurnWords();
  const name = useSeatName();
  const { report } = row, answer = report.kind === "answer";
  // An end with no seat here is named as the record names it.
  const said = (end: NonNullable<HistoryRow["flow"]["to"]>) => `${t(`reportFeed.row.party.${end.role === "member" ? "member" : end.party}`)}${end.party === "child" || end.party === "other" ? ` ${end.taskId ?? ""}` : end.automationId ? ` ${end.automationId}` : ""}`.trim();
  const { from: start, to: end } = row.flow, from = sender ? undefined : said(start);
  const senderName = "own" in row.name ? row.name.own : row.name.ends[0];
  const receiverName = "ends" in row.name ? row.name.ends[1] : undefined;
  const sameEnd = !!end && end.party === start.party && end.taskId === start.taskId && (end.role === "member") === (start.role === "member");
  const recipient = receiver ? name(receiver) : end && !sameEnd ? said(end) : undefined;
  const saidAs = carriesAnswer(row) ? "answer" : report.kind === "dialogue" ? "request" : report.kind === "report" && report.set === "done" ? "done" : report.kind;
  const kind = t(`reportFeed.row.kind.${saidAs}`);
  const original = report.note?.title ?? (answer ? report.answerText ?? report.quote ?? report.text : report.text);
  const picks = report.picks?.map(pick => pick.choice).join(" · ");
  const body = report.note?.description ?? report.description;
  const names = useContext(AgentNames);
  const text = failureWords(report, names, t, ui) ?? historyRecordHeading({
    changed: report.changed, body, kind,
    title: () => compact(taskStatement([picks, answer ? answerWithoutPicks(original, report.picks) : original].filter(Boolean).join(" · "), reading.taskId)),
  }, t, ui);
  const more = !!body && body.trim() !== text;
  const detail = useVerdictDetails(verdict, jump);
  const outcome = report.kind === "question" ? row.outcome : null;
  const closure = outcome?.kind === "answered" ? t("reportFeed.row.end.answered", { who: t(`reportFeed.row.party.${outcome.who}`), at: clock(outcome.at) })
    : outcome?.kind === "closed" ? t(`reportFeed.row.end.closed.${outcome.why}`)
    : outcome?.kind === "again" || outcome?.kind === "replaced" || outcome?.kind === "resumed" ? t(`reportFeed.row.end.${outcome.kind}.question`)
    : answer && report.recipient === null ? t("turns.answerNotReceived") : null;
  const decision = verdict && t(`turns.took.${verdict.code}`);
  const tail = closure ?? decision;
  const options = report.picks?.some(pick => pick.recommended !== null) ? report.picks : null;
  const extra = detail.reason || detail.after || options;
  const completion = verdict && <VerdictCompletion verdict={verdict} />;
  const renderText = (text: string) => <ReportBody text={text} sourceTaskId={report.taskId} parentTask={reading.task} onFollow={reading.onFollow} variant="note" />;
  return <DetailRow rowKey={rowKey} at={at} kind={kind} sender={sender} senderName={senderName} from={from} receiver={receiver} receiverName={receiverName} emphasized={emphasized}
    recipient={recipient} text={text} outcome={tail || used ? <>{tail && <span className="block truncate">{tail}</span>}{used && <Usage job={used} />}</> : undefined}
    action={<RecordPassMarks record={report.id} className="mt-1.5" />} named={named} more={more || !!extra} replacesPreview={!!body?.trimStart().startsWith(text.slice(0, 40))} readingAnchor={readingAnchor} readingSurface={reading.surface}
    open={open} onOpenChange={onOpenChange}
    verdict={verdict?.code} addressed={{ record: row.key }}
    expanded={more || extra ? (_close, _settle, anchor) => <DetailBody readingAnchor={anchor} readingSurface={reading.surface}>{renderText(more ? body! : original)}
      {options && <div className="flex flex-wrap items-baseline gap-1.5"><AnswerPicks picks={options} /></div>}
      {detail.reason && <p>{t("turns.reason")} {detail.reason}</p>}{detail.after}{completion}</DetailBody> : undefined} renderText={renderText} />;
}

function JudgmentRow({ rowKey, verdict, at, sender, home, open, onOpenChange, jump, emphasized }: {
  rowKey: string; verdict: TurnVerdict; at: string; sender?: TurnSeat; home: string; open: boolean; onOpenChange: (open: boolean) => void; jump?: (id: string) => void; emphasized?: boolean;
}) {
  const { t } = useTurnWords();
  // A judge no seat here stands for (one of several of its Task's) is said by its Task's responsible, in words.
  const task = verdict.actorTask ?? verdict.question?.askedTo;
  const from = sender ? undefined : verdict.by === "asker" ? task && `${t("reportFeed.row.party.self")}${task === home ? "" : ` ${task}`}`
    : verdict.by && t(`reportFeed.row.party.${verdict.by === "user" ? "you" : "coordinator"}`);
  const detail = useVerdictDetails(verdict, jump);
  const reason = detail.reason ? `${t("turns.reason")} ${detail.reason}` : "";
  return <DetailRow rowKey={rowKey} at={at} kind={t(`turns.took.${verdict.code}`)} sender={sender} from={from || undefined} emphasized={emphasized} text={reason} outcome={detail.after}
    open={open} onOpenChange={onOpenChange} action={<VerdictCompletion verdict={verdict} />} tone={detail.ink} verdict={verdict.code} />;
}

/** `seat`: whose the note is, said before its words where nothing else on its row says so. */
function DetailNote({ at, note, seat }: { at: string; note: WorkNote; seat?: TurnSeat }) {
  const { t, clock } = useTurnWords();
  const endingWords = useEndingWords();
  const name = useSeatName();
  const ended = note.of === "ending" ? note.job.ending : null;
  let words: ReactNode;
  if (note.of === "used") {
    words = <Usage job={note.job} />;
  } else if (note.of === "placed") {
    const placed = note.job.placed!;
    words = <>{t("turns.placedWhy")} {t(`turns.placed.${placed.code}`)}{placed.note && t("turns.noted", { note: placed.note })}</>;
  } else if (note.of === "note") {
    const each = note.note;
    if (each.kind === "responsible") words = <>{t(`turns.responsible.${each.action}`)}
      {each.placed && <> · {t(`turns.placed.${each.placed.code}`)}{each.placed.note && t("turns.noted", { note: each.placed.note })}</>}</>;
    else if (each.kind === "placed") {
      const model = each.modelId && each.effort ? agentLabel(each.modelId, each.effort, "") : each.modelId ?? "";
      words = <>{t("turns.placedFor", { model })} {t(`turns.placed.${each.code}`)}{each.note && t("turns.noted", { note: each.note })}</>;
    }
    else if (each.kind === "trigger") words = <>{t("turns.triggerOf", { fields: each.fields.map(field => t(`turns.field.${field}`, { defaultValue: field })).join(t("turns.and")) })} {t(`turns.trigger.${each.code}`)}{each.note && t("turns.noted", { note: each.note })}</>;
  }
  if (ended) words = <span className={meantEnding(ended.outcome) ? "" : "text-error"}>{endingWords(ended.outcome)}</span>;
  // How it ended is read whole, its line's first beside the time: it may say what to do about it.
  return <div data-flow-first className={cn("flex min-w-0 gap-1.5 py-1 text-xs text-soft", ended ? "items-baseline" : "items-center")}>
    {at && <time dateTime={at} className="flex-none tabular-nums">{clock(at)}</time>}
    {seat && <span className="flex-none font-medium text-ink">{name(seat)}</span>}
    <span className={ended ? "min-w-0 wrap-anywhere" : "min-w-0 truncate"}>{words}</span>
  </div>;
}


function Usage({ job }: { job: TurnJob }) {
  const { t } = useTurnWords();
  const skills = job.skills.join(t("turns.and"));
  const mcp = job.mcp.map(each => each.calls > 1 ? `${each.name} ×${each.calls}` : each.name).join(t("turns.and"));
  // Each mark stands centred on its words' line, a small gap before them, as every other mark beside words here.
  return <span data-turn-used className="flex max-w-full min-w-0 items-center gap-1" title={[skills, mcp].filter(Boolean).join(" · ")}>
    {skills && <Use kind="skill" names={skills} />}
    {mcp && <Use kind="mcp" names={mcp} className={skills ? "ml-1.5" : ""} />}
  </span>;
}
