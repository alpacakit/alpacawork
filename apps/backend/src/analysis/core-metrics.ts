import type { AnalysisHead, AnalysisTasksCoreView } from '@alpacawork/contract/analysis';
import { acceptedReview } from './accepted-work.js';
import { inDays } from './calendar.js';
import { waitsOf, type WaitsOf } from './clues.js';
import { accumulatorAt, average, fraction, metricDays, metricsStart } from './daily-metrics.js';
import { finishedClock, summedRoundsOf, type AnalysisFacts, type Unit } from './facts.js';
import { addSplit, emptySplit } from './presence.js';
import type { Slices } from './slices.js';

type DatedUnit = { unit: Unit; day: string };
type Acceptance = 'withoutChoiceOrCorrection' | 'withChoiceWithoutCorrection' | 'corrected' | 'sentBack';

export function acceptanceOf(unit: Unit): Acceptance {
  if (acceptedReview(unit).events) return 'sentBack';
  if (unit.correctedBeforeAcceptance) return 'corrected';
  return unit.asked.some(question => !question.accept) ? 'withChoiceWithoutCorrection' : 'withoutChoiceOrCorrection';
}

export function withoutCorrection(category: Acceptance) {
  return category === 'withoutChoiceOrCorrection' || category === 'withChoiceWithoutCorrection';
}

export const withoutQuestionsOneSubmission = (unit: Unit) =>
  acceptanceOf(unit) === 'withoutChoiceOrCorrection' && !unit.asked.length && acceptedReview(unit).submissions === 1;

export function coreTokens(unit: Unit) {
  const rounds = summedRoundsOf(unit);
  return { firstTokens: rounds.first.tokens, laterTokens: rounds.later.tokens };
}

export function coreAiMs(unit: Unit) {
  return finishedClock(unit)!.time.ai;
}

export function coreCost(unit: Unit, waits: WaitsOf) {
  return { ...coreTokens(unit), aiMs: coreAiMs(unit), waits: waits(unit) };
}

class CoreCounts {
  private readonly categories: Record<Acceptance, number> = {
    withoutChoiceOrCorrection: 0, withChoiceWithoutCorrection: 0, corrected: 0, sentBack: 0,
  };
  private accepted = 0;
  private stopped = 0;
  private withoutQuestionsOneSubmission = 0;
  private first = 0;
  private later = 0;
  private aiMs = 0;
  private readonly waits = emptySplit();

  add(unit: Unit, waits: WaitsOf) {
    if (!unit.outcome.acceptedAt) {
      if (unit.outcome.stoppedAt) this.stopped++;
      return;
    }
    const category = acceptanceOf(unit);
    this.accepted++;
    this.categories[category]++;
    if (withoutQuestionsOneSubmission(unit))
      this.withoutQuestionsOneSubmission++;
    const cost = coreCost(unit, waits);
    this.first += cost.firstTokens;
    this.later += cost.laterTokens;
    this.aiMs += cost.aiMs;
    addSplit(this.waits, cost.waits);
  }

  addDay(day: CoreCounts) {
    this.accepted += day.accepted;
    this.stopped += day.stopped;
    for (const category of Object.keys(day.categories) as Acceptance[]) {
      this.categories[category] += day.categories[category];
    }
    this.withoutQuestionsOneSubmission += day.withoutQuestionsOneSubmission;
    this.first += day.first;
    this.later += day.later;
    this.aiMs += day.aiMs;
    addSplit(this.waits, day.waits);
  }

  static rolling(days: readonly CoreCounts[]) {
    let accepted = 0, clean = 0, cleanNoChoice = 0, first = 0, later = 0, aiMs = 0, waitMs = 0;
    for (const each of days) {
      accepted += each.accepted;
      clean += each.clean;
      cleanNoChoice += each.categories.withoutChoiceOrCorrection;
      first += each.first;
      later += each.later;
      aiMs += each.aiMs;
      waitMs += each.waits.thisTask;
    }
    return {
      withoutCorrection: fraction(clean, accepted), withoutChoiceOrCorrection: fraction(cleanNoChoice, accepted),
      firstTokensPerTask: fraction(first, accepted), laterTokensPerTask: fraction(later, accepted), tokensPerTask: fraction(first + later, accepted),
      aiMsPerTask: fraction(aiMs, accepted), thisTaskWaitMsPerTask: fraction(waitMs, accepted),
    };
  }

  private get clean() { return this.categories.withoutChoiceOrCorrection + this.categories.withChoiceWithoutCorrection; }

  totals() {
    const { accepted, stopped, withoutQuestionsOneSubmission, first, later, aiMs, waits } = this;
    return {
      accepted, stopped, ...this.categories, withoutQuestionsOneSubmission,
      withoutCorrectionRate: fraction(this.clean, accepted),
      withoutChoiceOrCorrectionRate: fraction(this.categories.withoutChoiceOrCorrection, accepted),
      tokens: { first: average(first, accepted), later: average(later, accepted), total: average(first + later, accepted) },
      time: { aiMs: average(aiMs, accepted), thisTaskWaitMs: average(waits.thisTask, accepted),
        awayWaitMs: waits.away, otherTasksWaitMs: waits.otherTasks },
    };
  }
}

export async function coreMetrics(head: AnalysisHead, units: readonly DatedUnit[], facts: AnalysisFacts, now: number,
  slices: Slices): Promise<Omit<AnalysisTasksCoreView, 'activeWork'>> {
  const value = new CoreCounts(), previous = head.previous && new CoreCounts(), daily = new Map<string, CoreCounts>();
  const create = () => new CoreCounts(), empty = create(), from = metricsStart(head);
  const waits = (unit: Unit) => waitsOf(facts, unit, now);
  for (const { unit, day } of units) {
    if (day >= from && day <= head.period.to) {
      accumulatorAt(daily, day, create).add(unit, waits);
    }
    if (slices.due) await slices.pause();
  }
  for (const [day, counts] of daily) {
    if (inDays(day, head.period)) value.addDay(counts);
    if (previous && inDays(day, head.previous)) previous.addDay(counts);
    if (slices.due) await slices.pause();
  }
  const points: AnalysisTasksCoreView['daily'] = [];
  for (const { day, value: one, window } of metricDays(head.period, daily)) {
    points.push({ day, ...(one ?? empty).totals(), rolling7: CoreCounts.rolling(window) });
    if (slices.due) await slices.pause();
  }
  return { head, counts: { value: value.totals(), previous: previous?.totals() ?? null }, daily: points };
}
