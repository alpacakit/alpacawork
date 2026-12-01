import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { AnalysisTurnInput, AnalysisTurnView } from '@alpacawork/contract/analysis';
import type { TurnVerdict } from '@alpacawork/contract';
import type { HistoryTurnRecords } from '../receiver/history-turn-records.js';
import type { RunTallyCache } from '../receiver/history-turn-tallies.js';
import { readTurnUses, turnInputs, turnLaunch, turnSummary } from '../receiver/history-turn-work.js';
import { reportWords } from '../receiver/history-turn-words.js';
import { pageOf } from './paging.js';
import { turnUsage } from './turn-reads.js';
import { askText, askWords, excerpt, turnAsk, turnAsker } from './turn-words.js';

const maxWords = 200;
const cut = (text: string | null) => text === null ? null : excerpt(text, maxWords).words;
const verdictWords = (verdict: TurnVerdict | null) => verdict && { ...verdict, note: cut(verdict.note) };

export async function readAnalysisTurn(index: HistoryTurnRecords, input: AnalysisTurnInput, generation: string,
  cache: RunTallyCache, models: ReadonlyMap<string, string>): Promise<AnalysisTurnView> {
  const turn = index.turns.get(input.turn);
  if (!turn) throw new Problem(PROBLEM_CODE.notFound, 'Turn does not exist on this task');
  const { boundary, merged } = turn;
  if (input.job) {
    const job = index.jobs.get(input.job);
    if (job?.turn === input.turn && job.request) return { source: 'request', text: job.request.body };
    const ask = boundary.asks.find(event => event.id === input.job);
    if (ask) return askText(ask);
    throw new Problem(PROBLEM_CODE.notFound, 'Job has no request on this turn');
  }

  const key = input.turn, task = input.task;
  const version = turnSummary(index, task, key, generation, models)!.head.version;
  const inputs = turnInputs(index, task, key, version, models, false)!;
  const page = pageOf(inputs.work.jobs, ['turn', task, key, version], input.cursor, input.limit ?? 50);
  inputs.work.jobs = page.rows;
  const now = Date.now(), usage = turnUsage(inputs.facts.runs.map(turnLaunch), now);
  const coordinator = turnUsage(turn.coordinator.map(turnLaunch), now);
  const assignments = new Map(page.rows.map(job => [job.id, job.runs.flatMap(run => {
    const link = index.links.get(run);
    return link ? [{ run, link }] : [];
  })]));
  const ask = turnAsk(boundary), result = boundary.result;
  const askPreview = ask && askWords(ask), reply = result && reportWords(result.kind === 'dialogue' ? result.summary : result.title || result.summary,
    result.kind !== 'dialogue' && !!result.summary && result.summary !== result.title);
  const head = { from: boundary.from, resultAt: result?.at ?? null, by: turnAsker(ask), merged };
  const { work } = inputs, uses = await readTurnUses(inputs, cache, index.records, false);
  return {
    ...work, task, turn: key, head, usage, coordinator, total: page.total, cursor: page.cursor,
    request: ask && askPreview ? { id: ask.id, at: ask.at, ...excerpt(askPreview.words, maxWords, askPreview.more) } : null,
    result: result && reply ? { at: result.at, run: result.runId ?? null, ...excerpt(reply.words, maxWords, reply.more) } : null,
    verdict: verdictWords(work.verdict),
    seats: work.seats.map(seat => ({ ...seat, ...uses.seat(seat.key), aim: cut(seat.aim), title: cut(seat.title),
      usage: turnUsage(inputs.seats.get(seat.key)!.runs.map(turnLaunch), now) })),
    notes: work.notes.map(note => note.kind === 'conversation' ? note : { ...note, note: cut(note.note) }),
    jobs: work.jobs.map(job => {
      const { request, report, placed } = job;
      const runs = assignments.get(job.id)!;
      return { ...job, ...uses.job(job.id), link: runs[0]?.link ?? null, assignments: runs, verdict: verdictWords(job.verdict),
        request: request && { ...request, ...excerpt(request.words, maxWords, request.more) },
        report: report && { ...report, ...excerpt(report.words, maxWords, report.more) },
        placed: placed && { ...placed, note: cut(placed.note) } };
    }),
  };
}
