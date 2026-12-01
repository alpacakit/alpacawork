import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { createHash } from 'node:crypto';
import type { AnalysisTurnDetail, AnalysisTurnInput, AnalysisTurnView } from '@alpacawork/contract/analysis';
import { compareHistoryEvents, type TurnVerdict } from '@alpacawork/contract';
import type { HistoryTurnRecords, TurnRun } from '../receiver/history-turn-records.js';
import type { RunTallyCache } from '../receiver/history-turn-tallies.js';
import { readTurnUses, runModel, turnInputs, turnLaunch, turnSummary } from '../receiver/history-turn-work.js';
import { reportWords } from '../receiver/history-turn-words.js';
import { jsonBytes, PAGE_ROWS_BYTES, pageBytes, pageOf } from './paging.js';
import { turnUsage } from './turn-reads.js';
import { askText, askWords, excerpt, requestText, turnAsk, turnAsker } from './turn-words.js';

const maxWords = 200;
const cut = (text: string | null) => text === null ? null : excerpt(text, maxWords).words;
const verdictWords = (verdict: TurnVerdict | null) => verdict && { ...verdict, note: cut(verdict.note) };

type Sections = Pick<AnalysisTurnDetail, 'asks' | 'jobs' | 'seats' | 'notes' | 'working'>;
type Entry = { [K in keyof Sections]: { section: K; row: Sections[K][number] } }[keyof Sections];

/** A seat or job can contain many Runs or tools; keep all of them by paging oversized lists under the same ID. */
function* splitRow<Row extends object, Key extends keyof Row>(row: Row, lists: readonly Key[]) {
  const rowBudget = PAGE_ROWS_BYTES / 2;
  if (jsonBytes(row) <= rowBudget) { yield row; return; }

  const head = { ...row };
  for (const key of lists) head[key] = [] as Row[Key];
  yield head;

  const continuation = { ...head, continuation: true as const };
  for (const key of lists) {
    let chunk: unknown[] = [];
    const budget = rowBudget - jsonBytes(continuation);
    let remaining = budget;
    for (const value of row[key] as readonly unknown[]) {
      const size = jsonBytes(value) + 1;
      if (size > remaining && chunk.length) {
        yield { ...continuation, [key]: chunk };
        chunk = [];
        remaining = budget;
      }
      chunk.push(value);
      remaining -= size;
    }
    if (chunk.length) yield { ...continuation, [key]: chunk };
  }
}

function sectionPage(entries: Entry[], selection: readonly unknown[], input: AnalysisTurnInput) {
  const withinBytes = pageBytes((entry: Entry) => entry.row);
  let jobsLeft = input.limit ?? 50;
  const page = pageOf(entries, selection, input.cursor, entries.length, {
    fits: entry => (entry.section !== 'jobs' || jobsLeft-- > 0) && withinBytes(entry),
    invalidCursor: 'The turn has changed or this cursor belongs to another turn. Start again without a cursor.',
    requireFit: true,
  });
  const sections: Sections = { asks: [], jobs: [], seats: [], notes: [], working: [] };
  for (const entry of page.rows) {
    switch (entry.section) {
      case 'asks': sections.asks.push(entry.row); break;
      case 'jobs': sections.jobs.push(entry.row); break;
      case 'seats': sections.seats.push(entry.row); break;
      case 'notes': sections.notes.push(entry.row); break;
      case 'working': sections.working.push(entry.row); break;
    }
  }
  return { ...sections, cursor: page.cursor };
}

export async function readAnalysisTurn(index: HistoryTurnRecords, input: AnalysisTurnInput, generation: string,
  cache: RunTallyCache, models: ReadonlyMap<string, string>): Promise<AnalysisTurnView> {
  const turn = index.turns.get(input.turn);
  if (!turn) throw new Problem(PROBLEM_CODE.notFound, 'Turn does not exist on this task');
  const { boundary, merged } = turn;
  if (input.job) {
    const job = index.jobs.get(input.job);
    if (job?.turn === input.turn && job.request) return requestText(job.request.author.kind, job.request.body);
    const ask = boundary.asks.find(event => event.id === input.job);
    if (ask) return askText(ask);
    throw new Problem(PROBLEM_CODE.notFound, 'Job has no request on this turn');
  }

  const key = input.turn, task = input.task;
  const historyVersion = turnSummary(index, task, key, generation)!.head.version;
  const inputs = turnInputs(index, task, key, historyVersion, false)!;
  // Seats keep the launch identity used by History. Reported names only label analysis output.
  const modelOf = (run: TurnRun) => models.get(run.id) ?? runModel(run);
  const runModels = new Map<string, string | null>(), seatModels = new Map<string, string | null>();
  for (const { row, runs, representative } of inputs.seats.values()) {
    for (const run of runs) runModels.set(run.id, modelOf(run));
    const named = runs.find(run => models.has(run.id)) ?? representative;
    seatModels.set(row.key, named ? modelOf(named) : row.modelId);
  }
  const version = createHash('sha256').update(JSON.stringify([historyVersion, [...runModels], [...seatModels]])).digest('base64url');
  const now = Date.now(), usage = turnUsage(inputs.facts.runs.map(turnLaunch), now);
  const coordinator = turnUsage(turn.coordinator.map(turnLaunch), now);
  const result = boundary.result, by = turnAsker(turnAsk(boundary));
  const reply = result && reportWords(result.kind === 'dialogue' ? result.summary : result.title || result.summary,
    result.kind !== 'dialogue' && !!result.summary && result.summary !== result.title);
  const head = { from: boundary.from, resultAt: result?.at ?? null, by, merged };
  const { work } = inputs, uses = await readTurnUses(inputs, cache, index.records, false);
  const entries: Entry[] = [];
  for (const ask of [...boundary.asks].sort(compareHistoryEvents)) {
    const { words, more } = askWords(ask);
    entries.push({ section: 'asks', row: { id: ask.id, at: ask.at, by: turnAsker(ask), ...excerpt(words, maxWords, more) } });
  }
  for (const { ms: _ms, tokens: _tokens, ...seat } of work.seats) {
    const detail = { ...seat, ...uses.seat(seat.key), modelId: seatModels.get(seat.key) ?? null, aim: cut(seat.aim), title: cut(seat.title),
      usage: turnUsage(inputs.seats.get(seat.key)!.runs.map(turnLaunch), now) };
    for (const row of splitRow(detail, ['skills', 'mcp'])) entries.push({ section: 'seats', row });
  }
  for (const { runs, request, report, placed, placement: _placement, ...job } of work.jobs) {
    const detail = { ...job, ...uses.job(job.id), verdict: verdictWords(job.verdict),
      assignments: runs.map(run => ({ run, link: index.links.get(run) ?? null, modelId: runModels.get(run) ?? null })),
      request: request && { ...request, ...excerpt(request.words, maxWords, request.more) },
      report: report && { ...report, ...excerpt(report.words, maxWords, report.more) },
      placed: placed && { ...placed, note: cut(placed.note) } };
    for (const row of splitRow(detail, ['assignments', 'skills', 'mcp', 'conversation'])) entries.push({ section: 'jobs', row });
  }
  for (const note of work.notes)
    entries.push({ section: 'notes', row: note.kind === 'conversation' ? note : { ...note, note: cut(note.note) } });
  for (const row of work.working) entries.push({ section: 'working', row });
  return {
    task, turn: key, version, head, wall: work.ms, toResult: work.toResult, usage, coordinator, total: work.jobs.length,
    result: result && reply ? { at: result.at, run: result.runId ?? null, ...excerpt(reply.words, maxWords, reply.more) } : null,
    verdict: verdictWords(work.verdict), next: work.next,
    ...sectionPage(entries, ['turn', task, key, version], input),
  };
}
