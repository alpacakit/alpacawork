import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { DisclosureBody, DisclosureChevron, onArrival } from "@/components/ui/disclosure";
import { useQuery } from "@tanstack/react-query";
import type { TurnJob, TurnNote, TurnSeat, TurnVerdict } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { turnResources } from "@/data/turns";
import { taskStatement } from "@alpacawork/contract/coordinator";
import { choiceWord } from "@alpacawork/contract";
import { causeReason } from "@/domain/run-labels";
import { reducedMotion } from "@/lib/motion";
import { tokenText } from "@/domain/tokens";
import { carriesAnswer, verdictsOf } from "@/domain/history-turns";
import type { HistoryRow } from "@/domain/history-rows";
import type { MarkdownTask } from "../MarkdownBody";
import { ReportBody } from "../ReportBody";
import { meantEnding, Said, SENT_BACK_INK, Uses, useEndingWords, useRowWords, useTurnWords, type Ends } from "./turn-words";
import { AnswerPicks, VerdictHead, VerdictRest } from "./TurnVerdict";

export type JobPlace = { asker: string | null; bare: boolean; rails: boolean; oldFirst: boolean; jump?: (id: string) => (() => void) | undefined;
  /** Which way its request and its report went, and each verdict on it. */
  ends: { request: Ends | null; report: Ends | null; verdict: (verdict: TurnVerdict) => Ends | null };
  /** Its verdicts said by answers that stand as rows of their own beside it. */
  told: ReadonlySet<TurnVerdict> };
type Reading = { task: MarkdownTask; taskId: string; turnKey: string; onFollow: (id: string) => void };
type Part = "report" | `request:${string}`;
const requestPart = (request: TurnJob["requests"][number]): Part => `request:${request.id}`;

/**
 * One piece of work, newest on top: how it was taken, what came back, what happened to its conversation, what was asked.
 * Each row says who did it; whoever the rows are of is left out, and no row is drawn for what was not recorded.
 * `track` and `judged` are the lines beside it; the work's own words take the rest.
 */
export const JobRow = memo(function JobRow({ job, seat, place, track, judged, reading }: { job: TurnJob; seat: TurnSeat; place: JobPlace; /** What its lines are drawn from: while it and the job are the same, so are they. */ lines: string; track: ReactNode; judged: ReactNode; reading: Reading }) {
  const { t, ui, clock } = useTurnWords();
  const words = useRowWords(), endingWords = useEndingWords();
  const { report, requests, ending } = job, { oldFirst, bare } = place, verdicts = verdictsOf(job).filter(verdict => !place.told.has(verdict));
  // Which part's words are open whole, and under which part they opened (a press between the two parts turns them in place).
  const [views, setViews] = useState<Partial<Record<Part, Part>>>({}), [opened, setOpened] = useState<Part | null>(null);
  const open = (part: Part | null) => { if (part) setViews(now => ({ ...now, [part]: part })); setOpened(part); };
  const parts: Part[] = [...report && !report.failure && report.more ? ["report" as const] : [],
    ...requests.filter(request => request.more).map(requestPart)];
  const lastRequest = oldFirst ? requests.at(-1) : requests[0];
  const last = lastRequest && !(oldFirst && (report || ending)) ? requestPart(lastRequest) : "report";
  // What is read of it stands in its place from the press on: its words, or their shape until they are read.
  const panel = (from: Part, below: boolean) => <JobWords open={opened === from} reach={!below && !bare} words={say => <Whole job={job} home={seat.task ?? reading.taskId} part={views[from] ?? from} parts={parts} reading={reading} turn={part => setViews(now => ({ ...now, [from]: part }))} close={() => open(null)} below={below} say={say} />} />;
  const press = (part: Part, body: ReactNode) => parts.includes(part) ? <button type="button" data-turn-open={part === "report" ? "report" : "request"} aria-expanded={opened === part} onClick={() => open(opened === part ? null : part)}
    className={`group/row relative -mx-1.5 flex min-w-0 flex-col rounded-sm px-1.5 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ink narrow:after:absolute narrow:after:inset-x-0 narrow:after:-inset-y-0.5 narrow:after:content-[''] ${opened === part ? "bg-hover narrow:after:-inset-y-3" : ""}`}>
    <span className="flex min-w-0 flex-col gap-0.5">{body}</span><span className="absolute top-0 right-1 flex h-5 items-center"><DisclosureChevron open={opened === part} /></span></button>
    : <span className="flex min-w-0 flex-col gap-0.5">{body}</span>;
  const reported = report && <span className="flex min-w-0 flex-col gap-1 rounded-sm">
    {press("report", <><Lead at={clock(report.at)}><span className="font-semibold text-ink">{report.failure ? <span className="text-error">{t("turns.runEnding.failed")}</span> : <Said {...words("report", place.ends.report, {}, "turns.reported.none")} />}</span></Lead>
      {report.failure && <span className="text-sm text-ink">{report.failure.cause ? causeReason(report.failure.cause, ui) : t(`history.reasons.${report.failure.reason}`, { defaultValue: t("history.reasons.unknown") })}</span>}
      {report.words && <span className="line-clamp-4 text-sm text-ink">{taskStatement(report.words, reading.taskId)}</span>}</>)}
    {parts.includes("report") && last !== "report" && panel("report", false)}
    {(job.skills.length > 0 || job.mcp.length > 0) && <span className="flex min-w-0 flex-wrap gap-x-2"><Uses skills={job.skills} mcp={job.mcp} /></span>}</span>;
  // Work with neither: its Runs used something, and said nothing of it here.
  const ended = ending && <Lead at={clock(ending.at)}><span className={meantEnding(ending.outcome) ? "text-soft" : "font-semibold text-error"}>{endingWords(ending.outcome)}</span></Lead>;
  const used = !report && !ending && !requests.length && <span className="flex gap-1.5">{job.at && <Clock at={clock(job.at)} />}<span className="flex min-w-0 flex-wrap gap-x-2"><Uses skills={job.skills} mcp={job.mcp} /></span></span>;
  const asked = (oldFirst ? requests : [...requests].reverse()).map(request => <span key={request.id}
    data-turn-job={request.id === job.id ? undefined : request.id} className="flex min-w-0 flex-col">
    {press(requestPart(request), <><Lead at={clock(request.at)}><span className="min-w-0 flex-1 tabular-nums text-soft">
      {request.answers ? t("turns.requestAnswer", { title: request.answers.title }) :
        <span className="whitespace-nowrap"><Said {...words(request.again ? "again" : "request", request.asker === job.asker ? place.ends.request : null, {}, request.again ? "turns.askedAgain.none" : "turns.asked.none")} tone={request.again ? SENT_BACK_INK : undefined} /></span>}
      {request.again?.at && <span className="whitespace-nowrap">{t("turns.askedAgain.of", { at: clock(request.again.at) })}</span>}</span></Lead>
      <span className="line-clamp-3 min-h-5 text-sm text-row-words">{request.words}</span></>)}
    {request.more && last !== requestPart(request) && panel(requestPart(request), false)}</span>);
  const placed = job.placed && (job.placed.code === "lighter" || job.placed.code === "exception") && <span className="rounded-sm bg-hover px-2 py-0.5"><span className="text-soft">{t("turns.placedWhy")} </span><span className="text-ink">{t(`turns.placed.${job.placed.code}`)}</span>{job.placed.note && <span className="text-row-words">{t("turns.noted", { note: job.placed.note })}</span>}</span>;
  const changes = job.conversation.map((each, at) => <span key={at} className="flex gap-1.5"><Clock at={clock(each.at)} /><Conversation change={each.change} by={place.asker} /></span>);
  const rows: [string, ReactNode][] = [["ended", ended], ["report", reported], ["used", used || null], ["changes", changes.length ? <span className="flex flex-col gap-1.5">{oldFirst ? changes : [...changes].reverse()}</span> : null], ["placed", placed], ["asked", asked]];
  const judge = verdicts.length > 0 && <div className={`flex w-full gap-2 ${oldFirst ? "pb-2" : ""}`}>{judged}<div data-turn-said={oldFirst ? undefined : ""} className={`flex min-w-0 flex-1 flex-col gap-2.5 text-sm ${oldFirst ? "" : "pt-1.5"}`}>
    {verdicts.map((verdict, i) => <span key={i} className="flex min-w-0 flex-col gap-1"><VerdictHead verdict={verdict} ends={place.ends.verdict(verdict)} at={verdict.at ?? undefined} />
      <VerdictRest verdict={verdict} jump={verdict.next?.job ? place.jump?.(verdict.next.job) : undefined} /></span>)}</div></div>;
  return <li data-turn-job={job.id} data-turn-run={report?.run ?? ending?.run} className="turn-row flex flex-col">
    {!oldFirst && judge}
    <div className="flex w-full flex-1 gap-2">{track}<div data-turn-said={verdicts.length && !oldFirst ? undefined : ""} className={`flex min-w-0 flex-1 flex-col gap-1.5 py-2.5 ${verdicts.length && oldFirst ? "pb-1" : ""}`}>
      {(oldFirst ? [...rows].reverse() : rows).map(([key, row]) => row && <span key={key} className="contents">{row}</span>)}</div></div>
    {oldFirst && judge}
    {parts.includes(last) && panel(last, true)}</li>;
}, (a, b) => a.job === b.job && a.seat === b.seat && a.lines === b.lines && a.reading === b.reading && sameFields(a.place, b.place));
/** Its place, but its jump only by whether there is one, and the ends it is told by, which its lines carry. */
const sameFields = (a: JobPlace, b: JobPlace) => (Object.keys({ ...a, ...b }) as (keyof JobPlace)[]).every(key => key === "ends" || (key === "jump" ? !a[key] === !b[key] : a[key] === b[key]));

const Clock = ({ at }: { at: string }) => <span className="w-9 flex-none tabular-nums text-soft">{at}</span>;
const Lead = ({ at, children }: { at: string; children: ReactNode }) => <span className="flex min-h-5 min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 pr-5"><Clock at={at} />{children}</span>;

function Conversation({ change, by }: { change: TurnJob["conversation"][number]["change"]; by: string | null }) {
  const { t, spaced } = useTurnWords();
  if (change.change === "new") return <span className="min-w-0 text-soft"><span className="text-conversation">{t("turns.anew")}</span>
    {change.because && <span className="inline-block">{change.because === "asked" && by ? t("turns.because.askedBy", { who: spaced(by) }) : t(`turns.because.${change.because}`)}</span>}</span>;
  const fill = [change.beforeTokens, change.afterTokens].filter(tokens => typeof tokens === "number").map(tokens => tokenText(tokens as number)).join(" → ");
  return <span className="min-w-0 text-soft"><span className="text-conversation">{t("turns.compacted")}</span>{change.trigger && <span className="inline-block">{t(`turns.compactedBy.${change.trigger}`)}</span>}{fill && <span className="inline-block tabular-nums"> {t("turns.fill", { fill })}</span>}</span>;
}

/** Where one part's words open: each keeps its own while the other folds. */
function JobWords({ open, reach, words }: { open: boolean; reach: boolean; words: (say: (state: string) => void) => ReactNode }) {
  const [at, setAt] = useState("wait");
  return <DisclosureBody release open={open} swap={at} className={`mr-0 overflow-clip pr-0 ${reach ? "relative z-1 -ml-(--reach)" : ""}`}>{words(setAt)}</DisclosureBody>;
}

/** A job's words whole, read when opened; the report's and the request's are one press apart in the same place. */
function Whole({ job, home, part, parts, reading, turn, close, below, say }: { job: TurnJob; home: string; part: Part; parts: readonly Part[]; reading: Reading; turn: (part: Part) => void; close: () => void; below: boolean; say: (state: string) => void }) {
  const { t, clock } = useTurnWords();
  const root = useWorkspaceInfo(info => info.root);
  const reply = useQuery({ ...resources.runResult(root, job.report?.run ?? ""), enabled: part === "report" && !!job.report });
  const requestId = part === "report" ? "" : part.slice("request:".length);
  const words = useQuery({ ...turnResources.request(root, reading.taskId, reading.turnKey, requestId), enabled: !!requestId });
  const file = reply.data?.files.find(each => each.kind === "result");
  // A child's words are drawn with its Task: the two are one wait.
  const source = useQuery({ ...resources.taskView(root, home), enabled: home !== reading.taskId });
  const read = part === "report" ? reply : words, waiting = read.isPending || home !== reading.taskId && source.isPending;
  const text = waiting ? null : part === "report" ? file?.state === "present" ? file.text : null : words.data?.text ?? null;
  // The other part's words stand, faded, until these are read: the box keeps its height.
  const last = useRef<string | null>(null);
  useLayoutEffect(() => { if (text !== null) last.current = text; say(`${part} ${waiting ? "wait" : "read"}`); }, [say, part, waiting, text]);
  const shown = waiting ? last.current : text;
  return <div className={below ? "pb-3" : "py-1"}><div data-turn-whole className="relative z-1 flex flex-col overflow-clip rounded-md bg-lit text-sm">
    <div className="flex flex-wrap items-center gap-1 border-b border-rule px-2 py-1 text-xs">{parts.map(each => <button key={each} type="button" aria-pressed={part === each} onClick={() => turn(each)} className={`min-h-7 rounded-sm px-2 narrow:min-h-11 ${part === each ? "font-semibold text-ink" : "text-soft hover:text-ink"}`}>{each === "report" ? t("turns.whole.report")
      : job.requests.length === 1 ? t("turns.whole.request") : t("turns.requestAt", { at: clock(job.requests.find(request => requestPart(request) === each)!.at) })}</button>)}
      <button type="button" aria-label={t("turns.close")} onClick={close} className="ml-auto inline-flex size-7 items-center justify-center rounded-sm text-soft hover:text-ink narrow:size-11"><Icon name="close" className="size-4" /></button></div>
    <div className="max-h-[70vh] overflow-y-auto px-4 py-2 narrow:max-h-none">{shown !== null ? <div aria-busy={waiting || undefined} className={`transition-opacity duration-(--motion-base) ${waiting ? "opacity-40" : ""}`}><ReportBody text={shown} sourceTaskId={home} parentTask={reading.task} onFollow={reading.onFollow} variant="note" /></div>
      : !waiting ? <ReadFailure error={read.error} what={t("turns.unread")} retry={() => read.refetch()} /> : <RegionSkeleton shape="text" />}</div>
    {(shown?.length ?? 0) > 600 && <button type="button" onClick={event => { const row = event.currentTarget.closest("li"); close(); onArrival(event.currentTarget.closest("[data-disclosure-body]"), () => row?.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" })); }} className="min-h-9 border-t border-rule px-4 text-left text-xs text-soft hover:bg-hover hover:text-ink narrow:min-h-11">{t("turns.close")}</button>}</div></div>;
}

/** A recorded reason that is of no one piece of work, or what happened to the owner's conversation. */
export const NoteRow = memo(function NoteRow({ note, track }: { note: TurnNote; track: ReactNode }) {
  const { t, clock } = useTurnWords();
  return <li className="turn-row flex gap-2">{track}<div data-turn-said="" className="flex min-w-0 flex-1 gap-1.5 py-2.5"><Clock at={clock(note.at)} />
    {note.kind === "conversation" ? <Conversation change={note.change} by={null} />
      : note.kind === "responsible" ? <span className="text-ink">{t(`turns.responsible.${note.action}`)}
        {note.placed && <span className="text-soft"> · {t(`turns.placed.${note.placed.code}`)}{note.placed.note && t("turns.noted", { note: note.placed.note })}</span>}</span>
      : <span className="line-clamp-2 min-w-0 flex-1"><span className="text-soft">{note.kind === "placed" ? t("turns.placedFor", { model: note.modelId ?? "" }) : t("turns.triggerOf", { fields: note.fields.map(field => t(`turns.field.${field}`, { defaultValue: field })).join(t("turns.and")) })} </span>
        <span className="text-ink">{t(note.kind === "placed" ? `turns.placed.${note.code}` : `turns.trigger.${note.code}`)}</span>{note.note && <span className="text-row-words">{t("turns.noted", { note: note.note })}</span>}</span>}</div></li>;
});

/** An answer's words after the labels of the choices it was read as naming, which its row says above them. */
const withoutPicks = (words: string, picks: HistoryRow["report"]["picks"]) => (picks ?? []).reduce((left, pick) => {
  const label = `${pick.n}-${choiceWord(pick.choice)}`;
  return left.trimStart().startsWith(label) ? left.trimStart().slice(label.length).replace(/^[。、，．.,]?\s*/, "") : left;
}, words);

/** A record of the Task between: a comment, a question to another Task, the Coordinator's words. Its whole words open under it. */
export const RecordRow = memo(function RecordRow({ row, ends, verdict, jump, named, track, reading }: { row: HistoryRow; ends: Ends | null; /** How the answer it is took a result, said here and not on that work. */ verdict?: TurnVerdict; jump?: () => void; named: boolean; track: ReactNode; reading: Reading }) {
  const { t, clock } = useTurnWords();
  const words = useRowWords();
  const [open, setOpen] = useState(named);
  useEffect(() => { if (named) setOpen(true); }, [named]);
  // The same word as its row in History says: a request that carries an answer is an answer, your words a request.
  const { report } = row, answer = report.kind === "answer", saidAs = carriesAnswer(row) ? "answer" : report.kind === "dialogue" ? "request" : report.kind === "report" && report.set === "done" ? "done" : report.kind, kind = t(`reportFeed.row.kind.${saidAs}`);
  const text = taskStatement(withoutPicks((report.note?.title ?? (answer ? report.answerText ?? report.quote ?? report.text : report.text)), report.picks).replace(/\s+/g, " ").trim(), reading.taskId), body = report.note?.description ?? report.description;
  const more = !!body && body.trim() !== text, repeats = open && !!body && body.trimStart().startsWith(text.slice(0, 40));
  const head = verdict ? <VerdictHead verdict={verdict} ends={ends} /> : <span className="text-soft"><Said {...saidAs === "answer" ? words("answer", ends, {}, `reportFeed.row.kind.answer`) : words("record", ends, { what: kind }, `reportFeed.row.kind.${saidAs}`)} /></span>;
  const outcome = report.kind === "question" ? row.outcome : null;
  const closure = outcome?.kind === "answered" ? t("reportFeed.row.end.answered", { who: t(`reportFeed.row.party.${outcome.who}`), at: clock(outcome.at) })
    : outcome?.kind === "closed" ? t(`reportFeed.row.end.closed.${outcome.why}`)
    : outcome?.kind === "again" || outcome?.kind === "replaced" || outcome?.kind === "resumed" ? t(`reportFeed.row.end.${outcome.kind}.question`) : null;
  const inside = <><Lead at={clock(report.at)}>{head}</Lead>{report.picks && <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-sm"><AnswerPicks picks={report.picks} /></span>}
    {verdict && <VerdictRest verdict={verdict} jump={jump} />}
    <DisclosureBody open={!repeats} className="mr-0 pr-0"><span className="line-clamp-3 text-sm text-row-words">{text}</span></DisclosureBody>
    {closure && <span className="text-xs text-soft">{closure}</span>}
    {answer && report.recipient === null && <span className="text-xs text-soft">{t("turns.answerNotReceived")}</span>}</>;
  return <li data-turn-record={row.key} data-report-key={row.key} className="turn-row flex flex-col"><div className="flex w-full flex-1 gap-2">{track}<div data-turn-said="" className="flex min-w-0 flex-1 flex-col py-2.5">
    {more ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="group/row relative -mx-1.5 flex min-w-0 flex-col gap-0.5 rounded-sm px-1.5 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ink">{inside}<span className="absolute top-0 right-1 flex h-5 items-center"><DisclosureChevron open={open} /></span></button> : <span className="flex min-w-0 flex-col gap-0.5">{inside}</span>}</div></div>
    {more && <DisclosureBody release open={open} className="mr-0 overflow-clip pr-0"><div className="pb-3"><div className="max-h-[70vh] overflow-y-auto rounded-md bg-lit px-4 py-2 text-sm narrow:max-h-none"><ReportBody text={body} sourceTaskId={report.taskId} parentTask={reading.task} onFollow={reading.onFollow} variant="note" /></div></div></DisclosureBody>}</li>;
});
