import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { taskStatement } from "@alpacawork/contract/coordinator";
import type { TurnJob, TurnSeat, TurnVerdict } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron, onArrival } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { turnResources } from "@/data/turns";
import type { HistoryRow, NameEnd } from "@/domain/history-rows";
import { carriesAnswer } from "@/domain/history-turns";
import { readAnswerLabels } from "@/domain/questions";
import { tokenText } from "@/domain/tokens";
import { agentLabel, agentModelName, modelLabel, type ModelLabel } from "@/domain/agent-label";
import { AgentLabel } from "@/features/people/AgentLabel";
import { reducedMotion } from "@/lib/motion";
import { watchCut } from "@/lib/words-cut";
import { useHandOver } from "../hand-over";
import type { WorkNote, WorkRow } from "@/domain/work-rows";
import { LaneTrack, LANE_TINT, sameLanes, type Flow, type LaneInk, type RowLanes } from "../lanes";
import type { MarkdownTask } from "../MarkdownBody";
import { AgentNames } from "../feed-context";
import { forgetInnerScroll, noteExplicitScroll, readInnerScroll, rememberInnerScroll, type ReadingSurface } from "../reading-position";
import { ReportBody } from "../ReportBody";
import { meantEnding, SeatMark, seatModelLabel, SENT_BACK_INK, UseMark, useEndingWords, useTurnWords, verdictIcon, verdictTone } from "./turn-words";
import { AnswerPicks, VerdictCompletion, useVerdictDetails } from "./TurnVerdict";

export type WorkReading = { task: MarkdownTask; taskId: string; turnKey: string; onFollow: (id: string) => void; surface?: ReadingSurface };
type RowProps = {
  row: WorkRow; track: RowLanes<LaneInk>; count: number; flow: Flow; sender?: TurnSeat; receiver?: TurnSeat; home: string;
  named: boolean; namedSeats: boolean; reading: WorkReading; open?: boolean; onOpenChange?: (rowKey: string, open: boolean) => void; jump?: (id: string) => void;
};

/** What the work's rows call a seat where its role alone does not tell it from another (TurnFlow's lane names). */
export type SeatName = { label: string; family?: string; ordinal?: number };
export const SeatNames = createContext<(seat: TurnSeat) => SeatName | null>(() => null);
function useSeatName() {
  const { role } = useTurnWords();
  const named = useContext(SeatNames);
  return (seat: TurnSeat) => named(seat)?.label ?? role(seat);
}

export const seatInk = (seat: TurnSeat | undefined): LaneInk => seat?.role === "user" ? "you" : seat?.role === "coordinator" ? "coordinator" : "task";
const compact = (text: string) => text.replace(/\s+/g, " ").trim();
const mark = (icon: IconName, color: string) => <span aria-hidden className="flex size-3.5 items-center justify-center rounded-full text-lit" style={{ background: color }}><Icon name={icon} className="size-2.5" /></span>;

export const WorkDetailRow = memo(function WorkDetailRow({ row, track, count, flow, sender, receiver, home, named, namedSeats, reading, open, onOpenChange, jump }: RowProps) {
  const { t } = useTurnWords();
  const name = useSeatName();
  const dotInk = seatInk(sender);
  const verdict = row.kind === "verdict" || row.kind === "record" ? row.verdict : null;
  const badge = verdict ? mark(verdictIcon(verdict), verdictTone(verdict))
    : row.kind === "report" && row.job.report?.failure ? mark("error", "var(--error)") : null;
  const lines = <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-(--turn-track)">
    <LaneTrack row={track} count={count} flow={flow} dotInk={dotInk} mark={badge} />
  </div>;
  if (row.kind === "note") {
    const ending = row.note.of === "ending" ? row.note.job.ending : null;
    return <li data-turn-note data-turn-run={ending?.run} data-turn-piece={row.note.of === "ending" ? row.note.job.id : undefined}
      className="turn-row relative min-w-0 pl-(--turn-words)">{lines}<DetailNote at={row.at} note={row.note} seat={row.note.of === "used" ? sender : undefined} /></li>;
  }

  const readingAnchor = reading.turnKey ? `turn-row:${reading.turnKey}:${row.key}` : undefined;
  const setRowOpen = useCallback((next: boolean) => { onOpenChange?.(row.key, next); }, [onOpenChange, row.key]);
  if (row.kind === "record") return <RecordRow {...{ row: row.row, at: row.at, sender, receiver, named, namedSeats, reading, readingAnchor, verdict, jump, lines, used: row.used, open, onOpenChange: onOpenChange ? setRowOpen : undefined }} />;
  if (row.kind === "verdict") return <JudgmentRow {...{ verdict: row.verdict, at: row.at, sender, home: reading.taskId, jump, lines }} />;
  const request = row.kind === "request" ? row.request : null, report = row.kind === "report" ? row.job.report : null;
  const failed = report?.failure;
  const answer = !!request?.answers;
  const kind = t(answer ? "reportFeed.row.kind.answer" : request ? "reportFeed.row.kind.request" : "reportFeed.row.kind.report");
  const words = taskStatement(request?.words ?? report?.words ?? "", reading.taskId);
  const failure = failed && t(`history.reasons.${failed.reason}`, { defaultValue: t("history.reasons.unknown") });
  const text = compact([failure, failure !== words && words].filter(Boolean).join(" · "));
  const more = !failed && (request?.more || report?.more);
  const used = report && (row.job.skills.length > 0 || row.job.mcp.length > 0);
  const about = request?.again?.at || request?.answers?.title ? <RequestContext again={request.again?.at} answers={request.answers?.title} /> : undefined;
  return <DetailRow at={row.at} kind={kind} sender={sender} receiver={receiver} initialAgent={request?.initialAgent} receiverVisible={namedSeats} lines={lines}
    text={text} outcome={used ? <Usage job={row.job} /> : undefined}
    tone={failed ? "var(--error)" : undefined} tag={request?.again ? t("turns.redoTag") : undefined}
    addressed={{ job: request?.id ?? (row.job.requests.some(each => each.id === row.job.id) ? undefined : row.job.id), piece: row.job.id, run: report?.run, open: request ? "request" : "report" }}
    more={!!more || !!about} replacesPreview={!!more} readingAnchor={readingAnchor} readingSurface={reading.surface} open={open} onOpenChange={onOpenChange ? setRowOpen : undefined} expanded={more || about ? (close, settle, anchor) => <>
      {about}
      {more && <Whole job={row.job} part={request?.id ?? null} home={home} reading={reading} readingAnchor={anchor} close={close} say={settle} />}
    </> : undefined}
    recipient={receiver ? name(receiver) : undefined} renderText={text => <ReportBody text={text} sourceTaskId={home} parentTask={reading.task} onFollow={reading.onFollow} variant="note" />} />;
}, (a, b) => a.row.key === b.row.key && a.row.kind === b.row.kind && a.row.at === b.row.at && a.row.seat === b.row.seat && a.row.to === b.row.to
  && sameContent(a.row, b.row) && sameLanes(a.track, b.track) && a.count === b.count && a.flow === b.flow
  && a.sender === b.sender && a.receiver === b.receiver && a.home === b.home && a.named === b.named
  && a.namedSeats === b.namedSeats && a.reading === b.reading && a.open === b.open && a.onOpenChange === b.onOpenChange && a.jump === b.jump);

function sameContent(a: WorkRow, b: WorkRow) {
  if (a.kind === "request" && b.kind === "request") return a.job === b.job && a.request === b.request;
  if (a.kind === "report" && b.kind === "report") return a.job === b.job;
  if (a.kind === "record" && b.kind === "record") return a.row === b.row && a.verdict === b.verdict && a.used === b.used;
  if (a.kind === "verdict" && b.kind === "verdict") return a.verdict === b.verdict;
  if (a.kind !== "note" || b.kind !== "note") return false;
  if (a.note.of === "note" && b.note.of === "note") return a.note.note === b.note.note;
  return a.note.of !== "note" && b.note.of !== "note" && a.note.job === b.note.job;
}

type Address = { job?: string; piece?: string; run?: string; record?: string; open?: "request" | "report" };

/** The heading and its two-line preview have the same geometry before and after expansion. */
function DetailRow({ at, kind, sender, senderName, from, receiver, receiverName, initialAgent, recipient, receiverVisible, lines, text, outcome, action, tone, tag, more, named, addressed, verdict, readingAnchor, readingSurface,
  open: controlledOpen, onOpenChange, expanded, renderText, replacesPreview }: {
  at: string; kind: string; sender?: TurnSeat; /** Who said it where they have no seat here, as its record names them. */ from?: string;
  senderName?: NameEnd; receiverName?: NameEnd; receiver?: TurnSeat; recipient?: string; receiverVisible?: boolean; lines: ReactNode;
  initialAgent?: NonNullable<TurnJob["request"]>["initialAgent"];
  text: string; outcome?: ReactNode; action?: ReactNode; tone?: string; tag?: string; more?: boolean; named?: boolean; addressed?: Address; verdict?: string; readingAnchor?: string; readingSurface?: ReadingSurface;
  open?: boolean; onOpenChange?: (open: boolean) => void;
  expanded?: (close: () => void, settle: (state: string) => void, readingAnchor?: string) => ReactNode; renderText?: (text: string) => ReactNode; replacesPreview?: boolean;
}) {
  const { t, clock, role } = useTurnWords();
  const own = useContext(SeatNames);
  const names = useContext(AgentNames);
  const [localOpen, setLocalOpen] = useState(false), [cut, setCut] = useState(false), [arrival, setArrival] = useState("wait");
  const open = controlledOpen ?? localOpen;
  const setOpen = useCallback((next: boolean) => {
    if (controlledOpen !== undefined && onOpenChange) onOpenChange(next);
    else setLocalOpen(next);
  }, [controlledOpen, onOpenChange]);
  const button = useRef<HTMLButtonElement>(null);
  const canOpen = !!more || cut || (open && !!text);
  const shown = canOpen && open;
  const original = initialAgent && receiver && (initialAgent.agent !== receiver.agent ||
    initialAgent.modelId !== receiver.modelId || initialAgent.effort !== receiver.effort)
    ? { ...agentModelName(initialAgent.modelId, initialAgent.effort, initialAgent.agent), agent: initialAgent.agent } : undefined;
  // Name the recipient where a line can't identify them, including a request connected to a later attempt.
  const toShown = !!recipient && (!receiver || receiver !== sender && (receiverVisible || !!original));
  const hasTail = !!outcome || toShown;
  const previewLine = useRef<HTMLSpanElement>(null);
  const preview = useCallback((node: HTMLSpanElement | null) => {
    previewLine.current = node;
    if (node && !more && !shown) return watchCut(node, setCut);
  }, [more, shown, text, hasTail]);
  // Opened onto a body that says its first line, the line hands over as History's rows hand theirs over: it folds away
  // over the body's own step rather than going in a frame, so the rows under it only move down as it opens and up as it
  // closes. The body is taller than the line, so the two on one curve never turn the row back.
  const handsOver = shown && !!replacesPreview;
  const leaving = useHandOver(handsOver, previewLine);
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
  const labelOf = (seat: TurnSeat | undefined, recorded: NameEnd | undefined, word: string | undefined) => {
    const named = seat && own(seat);
    const model = seat && seatModelLabel(seat, named?.family);
    const shown = model ?? (recorded?.agent ? modelLabel(recorded.agent, names) : undefined);
    return { word: shown && seat ? role(seat) : word, model: shown, agent: model ? seat?.agent : recorded?.by, ordinal: shown ? named?.ordinal : undefined };
  };
  const author = labelOf(sender, senderName, sender ? own(sender)?.label ?? role(sender) : from);
  const to = original && receiver ? { word: role(receiver), model: modelLabel(original.full, [original]), agent: original.agent, ordinal: undefined }
    : labelOf(receiver, receiverName, recipient);
  const toText = [to.word, to.model?.full, to.ordinal].filter(part => part !== undefined).join(" ");
  const lead = <>
    <span className="flex h-5 min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-soft">
      <time dateTime={at || undefined} className="flex-none tabular-nums">{at && clock(at)}</time>
      <span className="flex-none" style={{ color: tone }}>{kind}</span>
      {author.word && <SeatLabel seat={sender} word={author.word} />}
      <DetailAgent {...author} />
      {tag && <span className="flex-none" style={{ color: SENT_BACK_INK }}>{tag}</span>}
      {canOpen && <span className="-mr-1.5 ml-auto flex flex-none items-center"><DisclosureChevron open={shown} /></span>}
    </span>
    {text && (!handsOver || leaving) && <span ref={preview} data-turn-preview className={`min-w-0 wrap-anywhere text-sm ${shown ? "text-ink" : "text-row-words"} ${hasTail ? "line-clamp-1" : "line-clamp-2"}`}>{text}</span>}
  </>;
  const trigger = "flex w-full min-w-0 flex-col items-stretch text-left";
  // Only a closed row that a press opens is lit when pointed at; open, its words are being read and stay on their ground.
  // Closed, a press anywhere on what is lit opens it, as on History's own rows (ReportFeed's WorkRow), but on a button or
  // a link of its own; its button stays the way in from the keyboard. Its ∨ stands out past the words' room by as much
  // as that room, under the work's head's ∨; the ground it is lit on stands out by as much again, so the ∨ keeps a little
  // room from its edge.
  const opens = canOpen && !shown;
  return <li data-opens={opens || undefined} data-row-open={shown ? "" : undefined} onClick={opens ? event => { if (!(event.target as Element).closest("button, a")) setOpen(true); } : undefined}
    className="turn-row relative -mr-1.5 min-w-0 pr-1.5 rounded-sm pl-(--turn-words) data-opens:cursor-pointer data-opens:hover:bg-(--card-hover)"
    data-turn-job={addressed?.job} data-turn-piece={addressed?.piece} data-turn-run={addressed?.run}
    data-turn-record={addressed?.record} data-report-key={addressed?.record} data-verdict={verdict}>
    {lines}
    <div className="min-w-0 pt-2.5 pr-1.5 pb-2">
      {canOpen
        ? <button ref={button} type="button" data-turn-open={addressed?.open} aria-expanded={shown} onClick={() => toggleOpen(!shown)}
          className={`${trigger} rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink`}>{lead}</button>
        : <div className={trigger}>{lead}</div>}
      {hasTail && <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-soft">
        {outcome}
        {toShown && <span data-turn-to title={toText} className="flex max-w-full flex-none items-center gap-1 whitespace-nowrap">
          {/* History's arrow, drawn: the glyph → stands below the words' middle. */}
          <Icon name="arrowRight" aria-hidden className="size-3 flex-none text-muted" /><span className="sr-only">→ </span>
          {receiver && <SeatMark role={receiver.role} />}
          <span className={to.model ? "shrink-0" : "min-w-0 truncate"}>{to.word}</span>
          <DetailAgent {...to} className="ms-0.5" />
        </span>}
      </div>}
      {recipient && !toShown && receiver !== sender && <span className="sr-only">→ {toText}</span>}
      {action}
    </div>
    {canOpen && <DisclosureBody release open={shown} swap={arrival} className="relative z-1 -ml-(--turn-words) mr-0 overflow-clip pr-0">
      {expanded ? expanded(close, setArrival, shown ? readingAnchor : undefined)
        : text && <DetailBody readingAnchor={shown ? readingAnchor : undefined} readingSurface={readingSurface}>{renderText ? renderText(text) : text}</DetailBody>}
    </DisclosureBody>}
  </li>;
}

function RequestContext({ again, answers }: { again?: string | null; answers?: string }) {
  const { t, clock } = useTurnWords();
  return <div className="pl-(--turn-words) pb-1 text-xs text-soft">
    {again && t("turns.askedAgain.of", { at: clock(again) })}{again && answers && " · "}{answers && t("turns.requestAnswer", { title: answers })}
  </div>;
}

/** Shared scrollable report/request body frame used across both the working card and History turn details. */
export function DetailBody({ readingAnchor, readingSurface = "history", restoreKey, children }: { readingAnchor?: string; readingSurface?: ReadingSurface; restoreKey?: string | number; children: ReactNode }) {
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
  return <div ref={box} data-turn-whole onScroll={readingAnchor ? handleScroll : undefined}
    className="mb-2 max-h-[70vh] overflow-y-auto rounded-md bg-lit px-3 py-2 text-sm narrow:max-h-none">
    {readingAnchor ? <div data-reading-anchor={readingAnchor} data-reading-surface={readingSurface}>{children}</div> : children}
  </div>;
}

/** Shared expanded report body for both DoneRow in the working card and WorkDetailRow in TurnFlow. */
export function TurnReportBody({ job, text, home, reading, readingAnchor, close, say }: {
  job: TurnJob; text: string; home: string; reading: WorkReading; readingAnchor?: string; close: () => void; say?: (state: string) => void;
}) {
  const noop = useCallback(() => {}, []);
  if (!job.report?.failure && job.report?.more) {
    return <Whole job={job} part={null} home={home} reading={reading} readingAnchor={readingAnchor} close={close} say={say ?? noop} />;
  }
  return <DetailBody readingAnchor={readingAnchor} readingSurface={reading.surface}>
    <ReportBody text={text} sourceTaskId={home} parentTask={reading.task} onFollow={reading.onFollow} variant="note" />
  </DetailBody>;
}

/** Each row reads just its own full request or report on demand. */
function Whole({ job, part, home, reading, readingAnchor, close, say }: {
  job: TurnJob; part: string | null; home: string; reading: WorkReading; readingAnchor?: string; close: () => void; say: (state: string) => void;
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
  // While a report's full result is still loading right after handoff from DoneRow, keep showing its known report words
  // instead of a skeleton so the text never disappears from the DOM or collapses the reading anchor.
  const previewFallback = waiting && part === null && home === reading.taskId && job.report?.words ? job.report.words : null;
  const shownText = text ?? previewFallback;
  // What it shows, said for its height (DisclosureBody's swap): the wait, the failure, or the words — by their length, as
  // the restore key tells them — so a whole result taking the place of the first line known moves the body to it.
  const said = shownText === null ? waiting ? "wait" : "failed" : `read ${shownText.length}`;
  useLayoutEffect(() => { say(said); }, [say, said]);
  return <DetailBody readingAnchor={readingAnchor} readingSurface={reading.surface} restoreKey={shownText?.length ?? 0}>
    {waiting && !previewFallback ? <RegionSkeleton shape="text" />
      : shownText === null ? <ReadFailure error={read.error} what={t("turns.unread")} retry={() => read.refetch()} />
      : <ReportBody text={shownText} sourceTaskId={home} parentTask={reading.task} onFollow={reading.onFollow} variant="note" />}
    {(shownText?.length ?? 0) > 600 && <button type="button" onClick={event => {
      const row = event.currentTarget.closest("li"), body = event.currentTarget.closest("[data-disclosure-body]");
      close();
      onArrival(body, () => {
        const area = row?.closest<HTMLElement>("[data-reader-content]");
        if (area) noteExplicitScroll(area);
        row?.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
      });
    }} className="mt-2 min-h-8 rounded-sm px-1 text-xs text-soft hover:bg-(--card-hover) hover:text-ink narrow:min-h-11">{t("turns.close")}</button>}
  </DetailBody>;
}

/** An answer's words after the labels of the choices it was read as naming. */
const withoutPicks = (words: string, picks: HistoryRow["report"]["picks"]) => readAnswerLabels(words, picks).rest;

function RecordRow({ row, at, sender, receiver, named, namedSeats, reading, readingAnchor, verdict, jump, lines, used, open, onOpenChange }: {
  row: HistoryRow; at: string; sender?: TurnSeat; receiver?: TurnSeat; named: boolean; namedSeats: boolean; reading: WorkReading; readingAnchor?: string;
  verdict: TurnVerdict | null; jump?: (id: string) => void; lines: ReactNode; used: TurnJob | null; open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  const { t, clock } = useTurnWords();
  const name = useSeatName();
  const { report } = row, answer = report.kind === "answer";
  // An end with no seat here is named as the record names it.
  const said = (end: NonNullable<HistoryRow["flow"]["to"]>) => `${t(`reportFeed.row.party.${end.role === "member" ? "member" : end.party}`)}${end.party === "child" || end.party === "other" ? ` ${end.taskId ?? ""}` : ""}`.trim();
  const { from: start, to: end } = row.flow, from = sender ? undefined : said(start);
  const senderName = "own" in row.name ? row.name.own : row.name.ends[0];
  const receiverName = "ends" in row.name ? row.name.ends[1] : undefined;
  const sameEnd = !!end && end.party === start.party && end.taskId === start.taskId && (end.role === "member") === (start.role === "member");
  const recipient = receiver ? name(receiver) : end && !sameEnd ? said(end) : undefined;
  const saidAs = carriesAnswer(row) ? "answer" : report.kind === "dialogue" ? "request" : report.kind === "report" && report.set === "done" ? "done" : report.kind;
  const original = report.note?.title ?? (answer ? report.answerText ?? report.quote ?? report.text : report.text);
  const picks = report.picks?.map(pick => pick.choice).join(" · ");
  const text = compact(taskStatement([picks, answer ? withoutPicks(original, report.picks) : original].filter(Boolean).join(" · "), reading.taskId));
  const body = report.note?.description ?? report.description;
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
  return <DetailRow at={at} kind={t(`reportFeed.row.kind.${saidAs}`)} sender={sender} senderName={senderName} from={from} receiver={receiver} receiverName={receiverName} receiverVisible={namedSeats}
    recipient={recipient} lines={lines} text={text} outcome={tail || used ? <>{tail && <span className="block truncate">{tail}</span>}{used && <Usage job={used} />}</> : undefined}
    named={named} more={more || !!extra} replacesPreview={!!body?.trimStart().startsWith(text.slice(0, 40))} readingAnchor={readingAnchor} readingSurface={reading.surface}
    open={open} onOpenChange={onOpenChange}
    verdict={verdict?.code} addressed={{ record: row.key }}
    expanded={more || extra ? (_close, _settle, anchor) => <DetailBody readingAnchor={anchor} readingSurface={reading.surface}>{renderText(more ? body! : original)}
      {options && <div className="flex flex-wrap items-baseline gap-1.5"><AnswerPicks picks={options} /></div>}
      {detail.reason && <p>{t("turns.reason")} {detail.reason}</p>}{detail.after}{completion}</DetailBody> : undefined} renderText={renderText} />;
}

function JudgmentRow({ verdict, at, sender, home, jump, lines }: {
  verdict: TurnVerdict; at: string; sender?: TurnSeat; home: string; jump?: (id: string) => void; lines: ReactNode;
}) {
  const { t } = useTurnWords();
  // A judge no seat here stands for (one of several of its Task's) is said by its Task's responsible, in words.
  const task = verdict.actorTask ?? verdict.question?.askedTo;
  const from = sender ? undefined : verdict.by === "asker" ? task && `${t("reportFeed.row.party.self")}${task === home ? "" : ` ${task}`}`
    : verdict.by && t(`reportFeed.row.party.${verdict.by === "user" ? "you" : "coordinator"}`);
  const detail = useVerdictDetails(verdict, jump);
  const reason = detail.reason ? `${t("turns.reason")} ${detail.reason}` : "";
  return <DetailRow at={at} kind={t(`turns.took.${verdict.code}`)} sender={sender} from={from || undefined} lines={lines} text={reason} outcome={detail.after}
    action={<VerdictCompletion verdict={verdict} />} tone={detail.ink} verdict={verdict.code} />;
}

/** The same rendering for both ends of a detail row, with a number when the models still need distinguishing. */
function DetailAgent({ model, agent, ordinal, className = "" }: {
  model?: ModelLabel; agent?: string | null; ordinal?: number; className?: string;
}) {
  if (!model) return null;
  return <span data-turn-model className={`flex min-w-0 items-center gap-1 text-muted ${className}`}>
    <AgentLabel label={model} agent={agent ?? undefined} mark={!!agent} />
    {ordinal !== undefined && <span className="flex-none">{ordinal}</span>}
  </span>;
}

/** A seat's mark and name, in its lane's ink. */
function SeatLabel({ seat, word }: { seat?: TurnSeat; word: string }) {
  const ink = seatInk(seat);
  return <span className="flex flex-none items-center gap-1">
    {seat && <SeatMark role={seat.role} />}<span className="font-semibold text-ink" style={{ color: ink !== "task" ? LANE_TINT[ink] : undefined }}>{word}</span>
  </span>;
}

/** `seat`: whose the note is, said before its words where nothing else on its row says so. */
function DetailNote({ at, note, seat }: { at: string; note: WorkNote; seat?: TurnSeat }) {
  const { t, clock } = useTurnWords();
  const endingWords = useEndingWords();
  const name = useSeatName();
  const ended = note.of === "ending" ? note.job.ending : null;
  let words: ReactNode;
  if (note.of === "conversation") {
    words = conversation(note.change, t);
  } else if (note.of === "used") {
    words = <Usage job={note.job} />;
  } else if (note.of === "placed") {
    const placed = note.job.placed!;
    words = <>{t("turns.placedWhy")} {t(`turns.placed.${placed.code}`)}{placed.note && t("turns.noted", { note: placed.note })}</>;
  } else if (note.of === "note") {
    const each = note.note;
    if (each.kind === "conversation") words = conversation(each.change, t);
    else if (each.kind === "responsible") words = <>{t(`turns.responsible.${each.action}`)}
      {each.placed && <> · {t(`turns.placed.${each.placed.code}`)}{each.placed.note && t("turns.noted", { note: each.placed.note })}</>}</>;
    else if (each.kind === "placed") {
      const model = each.modelId && each.effort ? agentLabel(each.modelId, each.effort, "") : each.modelId ?? "";
      words = <>{t("turns.placedFor", { model })} {t(`turns.placed.${each.code}`)}{each.note && t("turns.noted", { note: each.note })}</>;
    }
    else if (each.kind === "trigger") words = <>{t("turns.triggerOf", { fields: each.fields.map(field => t(`turns.field.${field}`, { defaultValue: field })).join(t("turns.and")) })} {t(`turns.trigger.${each.code}`)}{each.note && t("turns.noted", { note: each.note })}</>;
  }
  if (ended) words = <span className={meantEnding(ended.outcome) ? "" : "text-error"}>{endingWords(ended.outcome)}</span>;
  return <div className="flex min-w-0 items-center gap-1.5 py-1 text-xs text-soft">
    {at && <time dateTime={at} className="flex-none tabular-nums">{clock(at)}</time>}
    {seat && <SeatLabel seat={seat} word={name(seat)} />}
    <span className="min-w-0 truncate">{words}</span>
  </div>;
}


function conversation(change: TurnJob["conversation"][number]["change"], t: ReturnType<typeof useTurnWords>["t"]) {
  if (change.change === "new") return <><span className="text-conversation">{t("turns.anew")}</span>{change.because && t(`turns.because.${change.because}`)}</>;
  const fill = [change.beforeTokens, change.afterTokens].filter(tokens => typeof tokens === "number").map(tokens => tokenText(tokens)).join(" → ");
  return <><span className="text-conversation">{t("turns.compacted")}</span>{change.trigger && t(`turns.compactedBy.${change.trigger}`)}{fill && <> {t("turns.fill", { fill })}</>}</>;
}

function Usage({ job }: { job: TurnJob }) {
  const { t } = useTurnWords();
  const skills = job.skills.join(t("turns.and"));
  const mcp = job.mcp.map(each => each.calls > 1 ? `${each.name} ×${each.calls}` : each.name).join(t("turns.and"));
  // Each mark stands centred on its words' line, a small gap before them, as every other mark beside words here.
  return <span data-turn-used className="flex max-w-full min-w-0 items-center gap-1" title={[skills, mcp].filter(Boolean).join(" · ")}>
    {skills && <><UseMark kind="skill" /><span className="min-w-0 cap-truncate">{t("turns.skills")} {skills}</span></>}
    {mcp && <><UseMark kind="mcp" className={skills ? "ml-1.5" : ""} /><span className="min-w-0 cap-truncate">MCP {mcp}</span></>}
  </span>;
}
