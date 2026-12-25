/** How two groups of work are compared: whether a difference is beyond chance, and what work cost for its size. */
import type { AnalysisCostTag, AnalysisQualityTag } from '@alpacawork/contract/analysis-compare';
import { ANALYSIS_WORK_SIZES, type AnalysisWorkSize } from '@alpacawork/contract/analysis-place';
import { fisherP } from './change-results.js';
import { median, SHARE_MINIMUM } from './rules.js';

export type Costed = { cost: number | null; size: AnalysisWorkSize | null };
const SMALL_MOST = 5, MEDIUM_MOST = 14;
export const workSize = (checks: number): AnalysisWorkSize =>
  checks <= SMALL_MOST ? 'small' : checks <= MEDIUM_MOST ? 'medium' : 'large';

/** Whether `good` of `count` differs from the base's share beyond chance. */
export function qualityTag(base: { good: number; count: number }, other: { good: number; count: number }): AnalysisQualityTag {
  if (base.count < SHARE_MINIMUM || other.count < SHARE_MINIMUM) return 'few';
  if (fisherP(base.good, base.count, other.good, other.count) >= 0.05) return 'unclear';
  return other.good / other.count > base.good / base.count ? 'better' : 'worse';
}

const costsOf = (work: readonly Costed[], size: AnalysisWorkSize) =>
  work.flatMap(each => each.size === size && each.cost !== null ? [each.cost] : []);
/** The fewest of one size on each side, and the least spread of the summed ranks, for the normal approximation to hold. */
const SIZE_MINIMUM = 5, VARIANCE_MINIMUM = 20, Z_95 = 1.96;

/** Whether work costs more or less than the base's, comparing ranks only among work of the same size. */
export function costTag(base: readonly Costed[], other: readonly Costed[]): AnalysisCostTag {
  const priced = (work: readonly Costed[]) => work.filter(each => each.cost !== null).length;
  if (priced(base) < SHARE_MINIMUM || priced(other) < SHARE_MINIMUM) return 'few';
  let above = 0, variance = 0;
  for (const size of ANALYSIS_WORK_SIZES) {
    const a = costsOf(base, size), b = costsOf(other, size);
    if (a.length < SIZE_MINIMUM || b.length < SIZE_MINIMUM) continue;
    let won = 0;
    for (const y of b) for (const x of a) won += y > x ? 1 : y === x ? 0.5 : 0;
    above += won - a.length * b.length / 2;
    variance += a.length * b.length * (a.length + b.length + 1) / 12;
  }
  if (variance < VARIANCE_MINIMUM) return 'few';
  const z = above / Math.sqrt(variance);
  return z > Z_95 ? 'higher' : z < -Z_95 ? 'lower' : 'unclear';
}

/** The median cost of each size, which one piece of work's cost is read against. */
export function sizeMedians(work: readonly Costed[]) {
  return new Map(ANALYSIS_WORK_SIZES.map(size => [size, median(costsOf(work, size))]));
}

export function relativeCost(work: readonly Costed[], medians: ReturnType<typeof sizeMedians>) {
  const ratios = work.flatMap(({ size, cost }) => {
    const usual = size && medians.get(size);
    return usual && cost !== null ? [cost / usual] : [];
  });
  return { relativeCost: median(ratios), sized: ratios.length };
}
