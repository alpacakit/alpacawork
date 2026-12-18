import {
  analysisSendBackBuckets, type AnalysisHead, type AnalysisSendBackBucket, type AnalysisTasksReworkView,
} from '@alpacawork/contract/analysis';
import { acceptedReview, acceptedSendBackCost } from './accepted-work.js';
import { inDays } from './calendar.js';
import { DecisionSum } from './clues.js';
import { accumulatorAt, average, fraction, metricDays, metricsStart } from './daily-metrics.js';
import type { Unit } from './facts.js';
import { median, type UserQuestion } from './rules.js';
import type { Slices } from './slices.js';

class SendBackCosts {
  private tasks = 0;
  private events = 0;
  private tokens = 0;
  private aiMs = 0;
  private readonly elapsed: number[] = [];

  add(unit: Unit) {
    const review = acceptedReview(unit), cost = acceptedSendBackCost(unit);
    this.tasks++;
    this.events += review.events;
    this.tokens += cost.tokens;
    this.aiMs += cost.aiMs;
    if (cost.elapsedMs !== null) this.elapsed.push(cost.elapsedMs);
  }

  totals() {
    return { tasks: this.tasks, events: this.events, tokens: average(this.tokens, this.tasks),
      aiMs: average(this.aiMs, this.tasks), elapsedMedianMs: median(this.elapsed) };
  }
}

class SendBackCounts {
  private readonly byBucket = new Map<AnalysisSendBackBucket, SendBackCosts>();
  private readonly all = new SendBackCosts();
  private readonly multiple = new SendBackCosts();
  private readonly decisions = new DecisionSum();
  private afterAcceptance = 0;
  private accepted = 0;

  add(unit: Unit) {
    this.accepted++;
    this.decisions.add(unit.instructions);
    const review = acceptedReview(unit);
    accumulatorAt(this.byBucket, review.bucket, () => new SendBackCosts()).add(unit);
    this.afterAcceptance += review.afterAcceptance;
    if (review.events) this.all.add(unit);
    if (review.events >= 2) this.multiple.add(unit);
  }

  totals() {
    const all = this.all.totals(), multiple = this.multiple.totals();
    const empty = new SendBackCosts().totals();
    const buckets = Object.fromEntries(analysisSendBackBuckets.map(bucket =>
      [bucket, this.byBucket.get(bucket)?.totals() ?? empty])) as AnalysisTasksReworkView['sendBacks']['buckets'];
    return {
      sendBacks: { accepted: this.accepted, all, multiple, afterAcceptance: this.afterAcceptance, buckets,
        multipleTokenShare: fraction(multiple.tokens.total, all.tokens.total),
        multipleAiShare: fraction(multiple.aiMs.total, all.aiMs.total) },
      decisions: this.decisions.counts().by,
    };
  }
}

class Recommendations {
  private all = 0;
  private identified = 0;
  private matched = 0;

  add(question: UserQuestion) {
    const parts = new Map(question.parts?.items.map(item => [item.n, item]));
    question.recommends.forEach((recommended, index) => {
      if (!recommended) return;
      this.all++;
      const part = parts.get(index + 1);
      if (part?.kind === 'choice' || part?.kind === 'other') this.identified++;
      if (part?.kind === 'choice' && part.recommended) this.matched++;
    });
  }

  static sum(days: Iterable<Recommendations>) {
    let all = 0, identified = 0, matched = 0;
    for (const each of days) {
      all += each.all;
      identified += each.identified;
      matched += each.matched;
    }
    return { all: fraction(matched, all), identified: fraction(matched, identified), unidentified: all - identified };
  }
}

const QUICK_RESPONSE_MS = 30 * 60_000;

class Questions {
  readonly recommendations = new Recommendations();
  private readonly corrected = { questions: 0, tasks: 0, direct: 0, relayed: 0, unknownSource: 0, accept: 0, choose: 0 };
  private readonly replaced = { questions: 0, tasks: 0 };
  private readonly responses: number[] = [];
  private readonly quickResponses: number[] = [];
  private normal = 0;
  private open = 0;
  private withdrawn = 0;

  add({ asked, outcome }: Unit) {
    const acceptedAt = Date.parse(outcome.acceptedAt!);
    let corrected = false, replaced = false;
    for (const question of asked) {
      if (question.to === null || question.to > acceptedAt) {
        this.open++;
      } else if (question.answered) {
        if (question.correction) {
          corrected = true;
          this.corrected.questions++;
          this.corrected[question.accept ? 'accept' : 'choose']++;
          const source = question.parts?.source;
          this.corrected[source === 'user' ? 'direct' : source === 'relay' ? 'relayed' : 'unknownSource']++;
        } else {
          this.normal++;
        }
        const elapsed = Math.max(0, question.to - question.from);
        this.responses.push(elapsed);
        if (elapsed <= QUICK_RESPONSE_MS) this.quickResponses.push(elapsed);
        this.recommendations.add(question);
      } else if (question.replacedBy !== null) {
        this.replaced.questions++;
        replaced = true;
      } else {
        this.withdrawn++;
      }
    }
    if (corrected) this.corrected.tasks++;
    if (replaced) this.replaced.tasks++;
  }

  totals() {
    const { corrected, replaced, normal, open, withdrawn, responses, quickResponses } = this;
    return {
      questions: { closed: normal + corrected.questions + replaced.questions + withdrawn, open, corrected, normal, replaced, withdrawn,
        response: { count: responses.length, medianMs: median(responses), within30Minutes: quickResponses.length,
          within30MinutesMedianMs: median(quickResponses) } },
      recommendations: Recommendations.sum([this.recommendations]),
    };
  }
}

class ReworkDay extends Questions {
  accepted = 0;
  sentBackOnce = 0;
  sentBackMultiple = 0;

  override add(unit: Unit) {
    this.accepted++;
    const { events } = acceptedReview(unit);
    if (events === 1) this.sentBackOnce++;
    if (events >= 2) this.sentBackMultiple++;
    super.add(unit);
  }
}

/** Questions follow the first-accepted cohort, dated by acceptance and counted as they stood at that acceptance. */
export async function reworkMetrics(head: AnalysisHead, units: readonly { unit: Unit; day: string }[],
  slices: Slices): Promise<AnalysisTasksReworkView> {
  const period = new Questions(), sendBacks = new SendBackCounts(), daily = new Map<string, ReworkDay>();
  const make = () => new ReworkDay(), empty = make();
  const from = metricsStart({ ...head, previous: null });
  for (const { unit, day } of units) {
    if (unit.outcome.acceptedAt && day >= from && day <= head.period.to) {
      accumulatorAt(daily, day, make).add(unit);
      if (inDays(day, head.period)) {
        period.add(unit);
        sendBacks.add(unit);
      }
    }
    if (slices.due) await slices.pause();
  }
  const points: AnalysisTasksReworkView['daily'] = [];
  for (const { day, value, window } of metricDays(head.period, daily)) {
    const { accepted, sentBackOnce, sentBackMultiple } = value ?? empty;
    points.push({ day, accepted, sentBackOnce, sentBackMultiple, ...(value ?? empty).totals(),
      rolling7: Recommendations.sum(window.map(each => each.recommendations)) });
    if (slices.due) await slices.pause();
  }
  return { head, ...sendBacks.totals(), ...period.totals(), daily: points };
}
