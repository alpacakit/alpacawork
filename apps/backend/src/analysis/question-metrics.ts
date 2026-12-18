import type { AnalysisAcceptedTotals } from '@alpacawork/contract/analysis';
import { fraction } from './daily-metrics.js';
import type { Unit } from './facts.js';
import type { UserQuestion } from './rules.js';

type QuestionResult = { question: UserQuestion } & (
  { kind: 'open' } |
  { kind: 'corrected' | 'normal' | 'replaced' | 'withdrawn'; closedAt: number }
);

/** A question's result at first acceptance. For a unit still without acceptance, use its recorded outcome. */
export function* questionResults({ asked, outcome }: Unit): IterableIterator<QuestionResult> {
  const cutoff = outcome.acceptedAt === null ? Infinity : Date.parse(outcome.acceptedAt);
  for (const question of asked) {
    const closedAt = question.to;
    if (closedAt === null || closedAt > cutoff) {
      yield { question, kind: 'open' };
    } else if (question.answered) {
      yield { question, closedAt, kind: question.correction ? 'corrected' : 'normal' };
    } else {
      yield { question, closedAt, kind: question.replacedBy === null ? 'withdrawn' : 'replaced' };
    }
  }
}

export const hasAnswer = (kind: QuestionResult['kind']) => kind === 'normal' || kind === 'corrected';

function recommendationOf(item: NonNullable<UserQuestion['parts']>['items'][number]) {
  if (item.kind === 'choice') return item.recommended ? 'matched' : 'different';
  return item.kind === 'other' ? 'different' : 'unidentified';
}

export function* recommendationsOf({ parts, recommends }: UserQuestion) {
  for (const item of parts?.items ?? []) {
    if (recommends[item.n - 1]) yield recommendationOf(item);
  }
}

/** Count recommendations only for recorded answer items. Unmatched and stop answers remain unidentified. */
export class AnswerItemSum {
  private readonly items: AnalysisAcceptedTotals['answerItems'] = {
    total: 0, choice: 0, recommended: 0, recommendable: 0, other: 0, stop: 0, unmatched: 0,
  };
  private identified = 0;

  add({ parts, recommends }: UserQuestion) {
    if (!parts) return;
    for (const item of parts.items) {
      this.items.total++;
      this.items[item.kind]++;
      if (!recommends[item.n - 1]) continue;
      this.items.recommendable++;
      const result = recommendationOf(item);
      if (result !== 'unidentified') this.identified++;
      if (result === 'matched') this.items.recommended++;
    }
  }

  counts() {
    return { ...this.items };
  }

  static recommendationRates(sums: Iterable<AnswerItemSum>) {
    let all = 0, identified = 0, matched = 0;
    for (const { items, identified: resolved } of sums) {
      all += items.recommendable;
      identified += resolved;
      matched += items.recommended;
    }
    return { all: fraction(matched, all), identified: fraction(matched, identified), unidentified: all - identified };
  }
}
