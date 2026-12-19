/**
 * What a unit shows about its three axes beyond its counts: where the user was while it waited for them, how the user
 * answered its questions, which questions an instruction replaced, and what the user's later instructions were.
 */
import { ASPECTS, CAUSES, DECISION_CODES, type TakenReason } from '@alpacawork/raw';
import type { AnalysisAcceptedTotals } from '@alpacawork/contract/analysis';
import { finishedClock, type AnalysisFacts, type Unit } from './facts.js';
import { addSplit, emptySplit, splitWaits, type Activity, type WaitSplit } from './presence.js';
import { AnswerItemSum, questionResults } from './question-metrics.js';
import { clocks } from './rules.js';

type Clues = Pick<AnalysisAcceptedTotals, 'waits' | 'answerItems' | 'decisions' | 'questionsReplaced'>;
class Decisions {
  private readonly taken = new Map<string, number>();
  private readonly causes = new Map<string, number>();
  private readonly aspects = new Map<string, number>();
  add(decision: TakenReason) {
    const add = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
    add(this.taken, decision.code);
    if (decision.cause) add(this.causes, decision.cause);
    for (const aspect of decision.aspects) add(this.aspects, aspect);
  }
  counts() {
    const rows = <K extends string>(codes: readonly K[], counts: Map<string, number>) => codes
      .map(kind => ({ kind, count: counts.get(kind) ?? 0 })).filter(row => row.count > 0).sort((a, b) => b.count - a.count);
    return { taken: rows(DECISION_CODES, this.taken), causes: rows(CAUSES, this.causes), aspects: rows(ASPECTS, this.aspects) };
  }
}

/** Counts based on recorded decisions, with unclassified instructions kept separately. */
export class CluesSum {
  readonly waits = emptySplit();
  private readonly answerItems = new AnswerItemSum();
  private readonly decisions = new DecisionSum();
  private questionsReplaced = 0;

  add(unit: Unit, waits: WaitSplit) {
    addSplit(this.waits, waits);
    for (const { kind, question } of questionResults(unit)) {
      if (kind === 'replaced') this.questionsReplaced++;
      if (kind === 'corrected' || kind === 'normal') this.answerItems.add(question);
    }
    this.decisions.add(unit.instructions);
  }

  clues(): Clues {
    return { waits: { ...this.waits }, answerItems: this.answerItems.counts(),
      questionsReplaced: this.questionsReplaced, decisions: this.decisions.counts() };
  }
}

/** The accepted task views count the same recorded decisions and unclassified instructions. */
export class DecisionSum {
  private readonly all = new Decisions();
  private readonly by = { user: new Decisions(), ai: new Decisions() };
  private total = 0;
  private unclassifiedInstructions = 0;

  /** With `only`, count only that side's decisions; without it, count every side and the total. */
  constructor(private readonly only?: 'user' | 'ai') {}

  add(instructions: Unit['instructions']) {
    if (!this.only) {
      this.total += instructions.decisions.length;
      this.unclassifiedInstructions += instructions.unclassifiedInstructions;
    }
    for (const { by, taken } of instructions.decisions) {
      if (this.only && by !== this.only) continue;
      if (!this.only) this.all.add(taken);
      this.by[by].add(taken);
    }
  }

  /** One side's counts, for the views that return just the user's or just the AI's decisions. */
  side(side: 'user' | 'ai') {
    return this.by[side].counts();
  }

  counts(): Clues['decisions'] {
    return { total: this.total, unclassifiedInstructions: this.unclassifiedInstructions, ...this.all.counts(),
      by: { user: this.by.user.counts(), ai: this.by.ai.counts() } };
  }
}

/**
 * Each unit's waits split by where the user was, kept per line of the user's actions (a new line when an action or a
 * message changes) and per unit (a unit counted again is a new one). A split that still moves with the time of the read
 * (a wait still open, or one ended within 30 minutes of the last action) is made again at each read.
 */
const splits = new WeakMap<() => readonly Activity[], WeakMap<Unit, WaitSplit>>();
export function waitsOfResult(facts: AnalysisFacts, unit: Unit, now: number): { split: WaitSplit; settled: boolean } {
  let kept = splits.get(facts.activity);
  if (!kept) splits.set(facts.activity, kept = new WeakMap());
  const found = kept.get(unit);
  if (found) return { split: found, settled: true };
  const ended = unit.outcome.finishedAt ?? unit.outcome.doneAt;
  const from = Date.parse(unit.outcome.requestedAt), to = ended ? Date.parse(ended) : now;
  const clock = finishedClock(unit);
  const waits = (clock ?? clocks(unit.log, unit.ownQuestions, unit.childQuestions, unit.launches, from, to, now)).waits;
  const id = unit.node.id;
  const result = splitWaits(waits, facts.activity(), task => task === id || facts.rootOf.get(task) === id, now);
  const settled = Boolean(clock && result.settled);
  if (settled) kept.set(unit, result.split);
  return { split: result.split, settled };
}
export type WaitsOf = (unit: Unit) => WaitSplit;

export function waitsOf(facts: AnalysisFacts, unit: Unit, now: number): WaitSplit {
  return waitsOfResult(facts, unit, now).split;
}
