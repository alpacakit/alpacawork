import { taskStatement } from '@alpacawork/contract/coordinator';
import { recordedAgent, type EndAgent, type EndAgentName } from './end-agent';
import { reportFlow, type Flow, type FlowEnd, type OpenTask, type Party, type TaskLookup } from './flow';
import { displayKind, reportTone, type Released, type ReportEvent } from './report-events';
import { firstReportLine } from './report-labels';
import { readAnswerLabels } from './questions';

/** Who a row names, in the words of the open Task: one of its six parties, or a member of the open Task by its agent. */
export type NameEnd = { party: Party | 'member'; taskId?: string; title?: string; agent?: string; /** The configured agent that ran `agent`, whose mark it wears. */ by?: string };
/**
 * `own`: a record of that end alone. Otherwise the two ends a record was between, as every row draws them: the one it
 * came from on the left, the one it went to on the right, with the arrow between them pointing right.
 */
export type RowName = { own: NameEnd } | { ends: readonly [NameEnd, NameEnd] };
/**
 * How a question or a review ended, or that it still waits: `closed` when no later record says more than the closure,
 * and `again`, `replaced` or `resumed` when the next record of that Task says why it closed.
 */
export type RowOutcome =
  | { kind: 'answered' | 'confirmed'; who: NameEnd['party']; at: string }
  | { kind: 'waiting'; on: NameEnd['party']; review: boolean }
  | { kind: 'again' | 'replaced' | 'resumed'; question: boolean }
  | { kind: 'closed'; why: Released };
/**
 * One row. `older`: the records right below it with the same words and the same body, newest first, which it stands for.
 * `sameTitle`: the row above has the same words over a different body, so what this one says is that they differ.
 * `answer`: the answer that closed its question, where it was answered.
 */
export type HistoryRow = { key: string; report: ReportEvent; flow: Flow; name: RowName;
  older: readonly ReportEvent[]; sameTitle: boolean; outcome: RowOutcome | null; asks?: string; answer?: RowAnswer };
/** The answer that closed a question, as its row draws it: the choices it named, the words it was written with, and the user's words when the Coordinator relayed them. */
export type RowAnswer = Pick<ReportEvent, 'picks' | 'answerText' | 'quote'>;

type Said = { report: ReportEvent; flow: Flow };

const sameEnd = (a: FlowEnd, b: FlowEnd) => a.party === b.party && a.taskId === b.taskId && (a.party !== 'self' || (a.role === 'member') === (b.role === 'member'));
/** An end as a row names it: its party, a member by its agent, and another Task by its ID and title as well (the open Task is the one open). */
const nameEnd = (end: FlowEnd, agent = recordedAgent(end)): NameEnd => {
  const said = agent ? { agent: agent.label, by: agent.agent } : {};
  return end.party === 'self' ? end.role === 'member' ? { party: 'member', ...said } : { party: 'self', ...said }
    : { party: end.party, ...(end.taskId === undefined ? {} : { taskId: end.taskId }), ...(end.title === undefined ? {} : { title: end.title }), ...said };
};

/**
 * The one rule for what a row says of who spoke to whom: both ends, from on the left and to on the right, the open Task's
 * responsible as "this Task", each by the agent that stood there (end-agent) when `agent` can say it.
 */
export function rowName({ from, to }: Flow, agent?: (end: FlowEnd, side: 'from' | 'to') => EndAgentName | undefined): RowName {
  const named = (end: FlowEnd, side: 'from' | 'to') => nameEnd(end, agent ? agent(end, side) : recordedAgent(end));
  return !to || sameEnd(from, to) ? { own: named(from, 'from') } : { ends: [named(from, 'from'), named(to, 'to')] };
}


/**
 * Whether a row's head names who it went to: only where that is not who its kind goes to anyway. You, the Coordinator
 * (your words) and this Task's owner (an instruction, a change, a confirmation) are where a row goes unless it says
 * otherwise, and following the rail up shows them; another Task, a member, a member's report to its owner, and the
 * AI a stopped Run's request was carried on to are named. A screen reader, which follows no rail, hears both ends.
 */
export function namesRecipient({ flow: { from, to }, report }: Pick<HistoryRow, 'flow' | 'report'>): boolean {
  if (!to || report.carriedOn) return !!to;
  if (to.party === 'you' || to.party === 'coordinator') return false;
  return to.party !== 'self' || to.role === 'member' || from.role === 'member';
}

/**
 * Whether a row's head says who it went to where its line leads to no row (nobody's row took it up), though it names
 * no recipient otherwise (namesRecipient): a report. Who a reply or a confirmation goes to its kind says; who a report
 * went back to it does not, and with no row at its line's end nothing else on the screen says it either.
 */
export function namesUnmetRecipient({ flow: { to }, report }: Pick<HistoryRow, 'flow' | 'report'>): boolean {
  return !!to && (report.kind === 'report' || report.kind === 'review');
}

/**
 * The one rule for how History and the work in it take up what a record handed over, wherever its rows are drawn: a
 * question is taken up by its answer, and a request, an answer or a confirmation by the next thing its receiver did.
 * `null`: nothing takes it up as a hand-over.
 */
export function handOverOf(report: Pick<ReportEvent, 'kind'>): 'answer' | 'receiver' | null {
  return report.kind === 'question' ? 'answer' : report.kind === 'request' || report.kind === 'answer' || report.kind === 'confirm' ? 'receiver' : null;
}
/** A hand-over nobody took and nobody will: a question let go or gone on without, an answer no Run received. */
export function handOverOpen({ report, outcome }: Pick<HistoryRow, 'report' | 'outcome'>): boolean {
  if (report.kind === 'answer') return report.recipient === null;
  return report.kind === 'question' && !!outcome && outcome.kind !== 'answered' && outcome.kind !== 'confirmed' && outcome.kind !== 'waiting';
}

/** Who a record is from and to, as a row says it: the party, its Task, and a member or the responsible by its agent. */
function sameWordEnd(a: FlowEnd | null, b: FlowEnd | null): boolean {
  if (!a || !b) return !a && !b;
  return a.party === b.party && (a.taskId ?? '') === (b.taskId ?? '') && (a.role ?? '') === (b.role ?? '')
    && (a.profileKey ?? '') === (b.profileKey ?? '') && (a.modelId ?? null) === (b.modelId ?? null) && (a.effort ?? null) === (b.effort ?? null);
}
/** Two rows say the same words: the same kind from and to the same people, about the same Task, in the same words. */
const sameWords = (a: Said, b: Said) => !!a.report.text && a.report.kind !== 'dialogue'
  && a.report.kind === b.report.kind && a.report.taskId === b.report.taskId && a.report.text === b.report.text
  && sameWordEnd(a.flow.from, b.flow.from) && sameWordEnd(a.flow.to, b.flow.to);
/**
 * Whether two values of a read say the same: equal primitives, or arrays and plain objects whose entries say the same
 * (a key whose value is undefined counts as absent, as a read's JSON has it). Compared in place, never serialized.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let at = 0; at < a.length; at++) if (!sameValue(a[at], b[at])) return false;
    return true;
  }
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter(key => left[key] !== undefined);
  if (keys.length !== Object.keys(right).filter(key => right[key] !== undefined).length) return false;
  for (const key of keys) if (!sameValue(left[key], right[key])) return false;
  return true;
}
/**
 * The one rule for when a record may stand in another's row: everything a row says of it is the same, beyond its words
 * and who it is between: the note on it, whom it asks and how that ended, the state it set as its colour says it
 * (reportTone: a stop under a done's words is not a second done), whether it was taken in, what it was written
 * after, for a request or an answer the words of yours it was passed on of (a reply tells those on its slips), and the
 * result it came back with. The fold guard compares its body first. Only its time differs, and the folded row says that.
 */
const details = ({ report }: Said) => ([report.note ?? null, report.askedTo ?? null, report.released ?? null,
  report.userQuestion ?? false, report.changed ?? null, reportTone(report), report.by ?? null, report.answers ?? null, report.kind === 'request' || report.kind === 'answer' ? report.message ?? null : null, report.quote ?? null, report.answerText ?? null,
  !!report.consumedBy?.length, report.causes?.map(cause => [cause.taskId, cause.id]) ?? null]);
/** A wait keeps its own row, as does a member's Run end that can be shown by its job. */
const settled = (report: ReportEvent) => !report.pinned && !report.question && !report.runId && !report.finish &&
  !(report.kind === 'run_end' && report.author?.kind === 'member');

/** The same record over again, one after another, is one row that says how many times. */
function foldRepeats(rows: readonly Said[]): (Said & { older: ReportEvent[]; sameTitle: boolean })[] {
  const out: (Said & { older: ReportEvent[]; sameTitle: boolean })[] = [];
  for (const row of rows) {
    const above = out.at(-1), words = !!above && sameWords(above, row);
    if (above && words && settled(row.report) && (above.report.description ?? null) === (row.report.description ?? null)
      && sameValue(details(above), details(row))) above.older.push(row.report);
    // The row says how it differs from the one above only when that is what it says: its body or its note.
    else out.push({ ...row, older: [], sameTitle: words && (above.report.description !== row.report.description
      || !sameValue(above.report.note ?? null, row.report.note ?? null)) });
  }
  return out;
}

/** Why a wait closed without its answer, from the next record of its Task: the closure alone says only that it did. */
function closedBy(report: ReportEvent, why: Released, next: ReportEvent | undefined, closing: ReportEvent | undefined): RowOutcome {
  if (why === 'stopped' || why === 'expired') return { kind: 'closed', why };
  // A Task has one wait at a time, so the next withdrawal of its Task is this one's. What came after it did not close it.
  const question = report.kind === 'question';
  if (!next || closing && next.at > closing.at) return { kind: 'closed', why };
  return next.kind === 'request' ? { kind: 'resumed', question } : { kind: next.text === report.text ? 'again' : 'replaced', question };
}

/**
 * History's rows, newest first: every record that has something to say is a row, none under another, each saying who it
 * came from or went to as seen from the open Task. Only a record repeating the one above word for word shares its row.
 * What a row cannot say by itself (how a wait ended) is read from the records after it, here and nowhere else.
 */
export function historyRows(reports: readonly ReportEvent[], open: OpenTask, taskOf: TaskLookup, agentAt?: EndAgent): HistoryRow[] {
  const flowOf = (report: ReportEvent) => reportFlow(report, open, taskOf);
  const shown: Said[] = [];
  const show = (report: ReportEvent) => shown.push({ report, flow: flowOf(report) });
  // A dialogue is one record: your words, and the Coordinator's reply as its body; the rail draws each on its own row (dialogueRows).
  for (const report of reports) if (displayKind(report) !== 'record') show(report);
  const answers = new Map<string, Said>();
  const questions = new Map<string, string>();
  // Oldest last: a later answer to a closed question is a Request, so the first answer that closed it is the oldest here.
  for (const row of shown) {
    const { report } = row;
    if (report.kind === 'question') questions.set(`${report.taskId}:${report.id}`, report.text);
    else if (report.kind === 'answer' && report.answers) answers.set(`${report.taskId}:${report.answers}`, row);
  }
  // Read newest first once: the last seen record of a Task is the nearest one after its older wait.
  // An owner's Request can resume either kind of wait; a member's Request cannot.
  const following = new Map<string, { question?: ReportEvent; review?: ReportEvent; withdrawn?: ReportEvent }>();
  const afterWait = new Map<string, { next?: ReportEvent; closing?: ReportEvent }>();
  const confirms: ReportEvent[] = [];
  for (const report of reports) {
    if (report.kind === 'confirm') confirms.push(report);
    let next = following.get(report.taskId);
    if (!next) following.set(report.taskId, next = {});
    if ((report.kind === 'question' || report.kind === 'review') && report.released)
      afterWait.set(report.key, { next: next[report.kind], closing: next.withdrawn });
    if (report.kind === 'request' && report.recipient?.role !== 'member') next.question = next.review = report;
    else if (report.kind === 'question' || report.kind === 'review' || report.kind === 'withdrawn') next[report.kind] = report;
  }
  const outcomeOf = ({ report, flow }: Said): RowOutcome | null => {
    if (report.kind !== 'question' && report.kind !== 'review') return null;
    const answer = report.kind === 'question' ? answers.get(`${report.taskId}:${report.id}`) : undefined;
    // A question asked of the person is answered by them, whoever carried their words to it (the coordinator does).
    if (answer) return { kind: 'answered', who: report.askedTo === 'user' ? 'you' : nameEnd(answer.flow.from).party, at: answer.report.at };
    if (report.released) {
      const after = afterWait.get(report.key)!;
      return closedBy(report, report.released, after.next, after.closing);
    }
    if (report.pinned) return { kind: 'waiting', on: report.userQuestion || report.kind === 'review' || !flow.to ? 'you' : nameEnd(flow.to).party, review: report.kind === 'review' };
    if (report.kind === 'review') for (let i = confirms.length - 1; i >= 0; i--) {
      const confirm = confirms[i]!;
      if (confirm.taskId === report.taskId && confirm.at >= report.at)
        return { kind: 'confirmed', who: nameEnd(flowOf(confirm).from).party, at: confirm.at };
    }
    return null;
  };
  return foldRepeats(shown).map(row => {
    const asks = row.report.kind === 'answer' && row.report.answers ? questions.get(`${row.report.taskId}:${row.report.answers}`) : undefined;
    const answer = row.report.kind === 'question' ? answers.get(`${row.report.taskId}:${row.report.id}`)?.report : undefined;
    return { key: row.report.key, report: row.report, flow: row.flow, name: rowName(row.flow, agentAt && ((end, side) => agentAt(end, row.report.at, side))), older: row.older, sameTitle: row.sameTitle,
      outcome: outcomeOf(row), ...(asks ? { asks } : {}),
      ...(answer && (answer.picks || answer.answerText !== undefined || answer.quote !== undefined) ? { answer: {
        ...(answer.picks ? { picks: answer.picks } : {}), ...(answer.answerText !== undefined ? { answerText: answer.answerText } : {}),
        ...(answer.quote !== undefined ? { quote: answer.quote } : {}) } } : {}) };
  });
}

/**
 * What ground a row stands on: yours (where you spoke), a question put to you that was answered or still waits on your
 * answer, or none. Your rows keep their ground open and closed, so opening one is no jump of its ground or the room
 * outside it. An answered question keeps its warm ground closed, and a waiting one a step deeper, so both are found
 * among the closed rows; open, both take the page's ground as any row does: warm ground marks what is to be found or
 * answered, and once open it is read rather than found, its panel on the quiet well. A question that closed without an
 * answer (withdrawn, expired, replaced by the next request) takes none: there is no answer to go back to.
 */
export type RowGround = 'plain' | 'yours' | 'question' | 'question-waiting' | 'question-open';
export function rowGround({ report, flow, outcome }: Pick<HistoryRow, 'report' | 'flow' | 'outcome'>, open: boolean): RowGround {
  if (flow.from.party === 'you') return 'yours';
  // Only a question put to you stands out; one put to another AI reads as any row.
  if (report.kind !== 'question' || report.askedTo !== 'user') return 'plain';
  if (outcome?.kind === 'waiting' && outcome.on === 'you') return open ? 'question-open' : 'question-waiting';
  return outcome?.kind === 'answered' ? (open ? 'question-open' : 'question') : 'plain';
}

/** Which row opens for each address: its own row, and the row of the repeat a record is part of. */
export const rowTargets = (rows: readonly HistoryRow[]) => {
  const targets = new Map<string, HistoryRow>();
  for (const row of rows) {
    targets.set(row.key, row);
    for (const report of row.older) targets.set(report.key, row);
  }
  return targets;
};

/** Whether two reads of a row draw the same: a page read again brings new objects of the same records, and a long History must not draw every row again. */
export function sameRow(a: HistoryRow, b: HistoryRow): boolean {
  const same = sameValue;
  const fields = (x: object, y: object) => {
    const left = x as Record<string, unknown>, right = y as Record<string, unknown>;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every(key => same(left[key], right[key]));
  };
  return a === b || a.sameTitle === b.sameTitle && a.asks === b.asks && same(a.answer, b.answer) && same(a.name, b.name) && same(a.outcome, b.outcome)
    && a.older.length === b.older.length && a.older.every((each, at) => fields(each, b.older[at]!)) && fields(a.report, b.report) && same(a.flow, b.flow);
}

/**
 * What Markdown or the reader would draw as more than the plain words: a link, code, emphasis, a table, a path, an
 * address, a character reference, or a Task's number (drawn as a way to that Task).
 */
const DRAWN = /[[\]<>*_`~|\\$&/]|www\.|[TtＴｔPpＰｐ][0-9０-９]/;
/** One line of plain words: drawn as Markdown it reads exactly as written. */
const plainLine = (text: string) => { const line = text.trim(); return !line.includes('\n') && firstReportLine(line) === line && !DRAWN.test(line); };

/**
 * The one rule for a row with nothing more to open: its closed words (`words`, as the row draws them) are everything its
 * open state would show, so opening it would only repeat them. Such a row does not open (no toggle, no chevron) as long
 * as those words are not cut where they are drawn (measured there: RecordRow). By what an open row shows:
 * - anything that only stands open makes it more: the title a repeat stands for (sameTitle), the question an answer was
 *   to (asks) and what it quoted, a note's own words, the place to answer an open question, the causes of a failure, the
 *   earlier repeats folded under it, the files an answer came with, where it leads (`leadsOn`: that it was taken in, another Task it
 *   names), and the fixed text of a closed question asked of you (`more`), which its row draws from what it was asked;
 * - with no body (a report or question that is its title alone, a change of state, a Run's end or failure, a stop
 *   carried on), the open row is the same words under the same head: nothing more;
 * - with a body (a report's, an instruction's, an answer's, the Coordinator's reply, your words to it), only when the
 *   closed words are that body whole, letter for letter, and it is one plain line: a first line, a title over its body,
 *   a preview, words whose line breaks the closed row ran together, or anything drawn as more than text (a link, a
 *   picture, an attached file, a Task's number) are more.
 */
export function closedSaysAll(row: HistoryRow, words: string, leadsOn: boolean, more = false): boolean {
  const { report } = row;
  if (more || leadsOn || row.sameTitle || row.asks || row.older.length || report.quote || report.note?.description || report.question || report.causes?.length || report.answerFiles?.files.length) return false;
  if (report.description) return words === report.description.trim() && plainLine(report.description);
  // Your words to the Coordinator are drawn whole under the head, as written. The address they open with when sent to
  // this Task (its number and title) is where they went, which the row's place already says, not more of what they say.
  const yours = report.kind === 'dialogue' ? report.text.trim() : '';
  return !yours || words === yours || words === taskStatement(yours, report.taskId);
}

/**
 * An answer as a sentence: each chosen choice's word, without the number a choice is answered with, then the person's
 * own words. Other is said by those words alone (its word is the app's, never the person's), so with Other they are its
 * first line of words, on the answers' line or below it; with chosen choices only, only their line is the sentence (what
 * follows is their reason).
 */
export function answerLine(words: string) {
  const { chosen, other, rest } = readAnswerLabels(words);
  const said = firstReportLine(other || !chosen.length ? rest : rest.split('\n')[0]!);
  return [...chosen, said].filter(Boolean).join(' ');
}
