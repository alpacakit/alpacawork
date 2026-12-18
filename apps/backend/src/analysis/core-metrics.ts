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

function acceptanceOf(unit: Unit, events: number): Acceptance {
  if (events) return 'sentBack';
  if (unit.correctedBeforeAcceptance) return 'corrected';
  return unit.asked.some(question => !question.accept) ? 'withChoiceWithoutCorrection' : 'withoutChoiceOrCorrection';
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
    const review = acceptedReview(unit), category = acceptanceOf(unit, review.events);
    this.accepted++;
    this.categories[category]++;
    if (category === 'withoutChoiceOrCorrection' && !unit.asked.length && review.submissions === 1)
      this.withoutQuestionsOneSubmission++;
    const rounds = summedRoundsOf(unit);
    this.first += rounds.first.tokens;
    this.later += rounds.later.tokens;
    this.aiMs += finishedClock(unit)!.time.ai;
    addSplit(this.waits, waits(unit));
  }

  static rolling(days: readonly CoreCounts[]) {
    let accepted = 0, clean = 0, cleanNoChoice = 0, first = 0, later = 0;
    for (const each of days) {
      accepted += each.accepted;
      clean += each.clean;
      cleanNoChoice += each.categories.withoutChoiceOrCorrection;
      first += each.first;
      later += each.later;
    }
    return {
      withoutCorrection: fraction(clean, accepted), withoutChoiceOrCorrection: fraction(cleanNoChoice, accepted),
      firstTokensPerTask: fraction(first, accepted), laterTokensPerTask: fraction(later, accepted), tokensPerTask: fraction(first + later, accepted),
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
  slices: Slices): Promise<AnalysisTasksCoreView> {
  const value = new CoreCounts(), previous = head.previous && new CoreCounts(), daily = new Map<string, CoreCounts>();
  const create = () => new CoreCounts(), empty = create(), from = metricsStart(head);
  const waits = (unit: Unit) => waitsOf(facts, unit, now);
  for (const { unit, day } of units) {
    if (day >= from && day <= head.period.to) {
      accumulatorAt(daily, day, create).add(unit, waits);
      if (inDays(day, head.period)) value.add(unit, waits);
      if (previous && inDays(day, head.previous)) previous.add(unit, waits);
    }
    if (slices.due) await slices.pause();
  }
  const points: AnalysisTasksCoreView['daily'] = [];
  for (const { day, value: one, window } of metricDays(head.period, daily)) {
    points.push({ day, ...(one ?? empty).totals(), rolling7: CoreCounts.rolling(window) });
    if (slices.due) await slices.pause();
  }
  return { head, counts: { value: value.totals(), previous: previous?.totals() ?? null }, daily: points };
}
