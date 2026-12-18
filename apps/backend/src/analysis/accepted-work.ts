import { isReviewMark, runUsageTokens, totalTokenCounters } from '@alpacawork/contract';
import type { AnalysisSendBackBucket, AnalysisSendBackFrequency } from '@alpacawork/contract/analysis';
import type { Unit } from './facts.js';
import { aiTimeAfter, sendBack } from './rules.js';

const acceptedReviews = new WeakMap<Unit, ReturnType<typeof readAcceptedReview>>();

/** Submission and send-back history of the analysis unit's own result, ending at its first acceptance. */
export function acceptedReview(unit: Unit) {
  let review = acceptedReviews.get(unit);
  if (!review) {
    review = readAcceptedReview(unit);
    acceptedReviews.set(unit, review);
  }
  return review;
}

function readAcceptedReview({ log, outcome }: Unit) {
  let submissions = 0, afterAcceptance = 0;
  const sendBacks: Unit['log'][number][] = [];
  let firstBack: number | null = null, resubmitted = false;
  for (let index = 0; index < log.length; index++) {
    const entry = log[index]!;
    if (index >= outcome.acceptedIndex) {
      if (index > outcome.acceptedIndex && sendBack(entry)) afterAcceptance++;
      continue;
    }
    if (isReviewMark(entry)) {
      submissions++;
      resubmitted = true;
    } else if (sendBack(entry)) {
      sendBacks.push(entry);
      firstBack ??= Date.parse(entry.at);
      resubmitted = false;
    }
  }
  const events = sendBacks.length;
  let bucket: AnalysisSendBackBucket;
  if (!events) bucket = submissions === 0 ? 'noSubmission' : submissions === 1 ? 'oneSubmission' : 'multipleSubmissions';
  else if (!resubmitted) bucket = 'noResubmission';
  else bucket = events === 1 ? 'once' : events === 2 ? 'twice' : 'threeOrMore';
  return { submissions, events, sendBacks, afterAcceptance, firstBack, bucket };
}

export function sendBackFrequency(events: number): AnalysisSendBackFrequency {
  return events === 0 ? 'zero' : events === 1 ? 'one' : 'multiple';
}

const costs = new WeakMap<Unit, ReturnType<typeof readSendBackCost>>();

/** Cost from the first explicit send-back up to the first acceptance. */
export function acceptedSendBackCost(unit: Unit) {
  let cost = costs.get(unit);
  if (!cost) {
    cost = readSendBackCost(unit);
    costs.set(unit, cost);
  }
  return cost;
}

function readSendBackCost(unit: Unit) {
  const { firstBack } = acceptedReview(unit);
  const to = Date.parse(unit.outcome.acceptedAt!);
  if (firstBack === null) return { tokens: 0, aiMs: 0, elapsedMs: null };
  const from = Date.parse(unit.outcome.requestedAt), after = Math.max(from, firstBack);
  let tokens = 0;
  for (const run of unit.launches) {
    if (run.started < after || run.started >= to) continue;
    const usage = runUsageTokens(run);
    if (usage) tokens += totalTokenCounters(usage);
  }
  const aiMs = aiTimeAfter(unit.log, unit.ownQuestions, unit.childQuestions, unit.launches, from, to, after);
  return { tokens, aiMs, elapsedMs: Math.max(0, to - after) };
}
