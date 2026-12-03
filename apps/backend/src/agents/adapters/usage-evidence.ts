import type { RunUsageEvidence, UsageObservation } from '@alpacawork/contract/usage-observations';
import type { Rejection } from './output.js';

export const MAX_USAGE_OBSERVATIONS = 20_000;

const identity = (row: Pick<UsageObservation, 'unit' | 'id' | 'parentId'>) => JSON.stringify([row.unit, row.parentId, row.id]);

/** Keep one observation per source identity, in order of first appearance. */
export class UsageEvidence {
  private readonly observations = new Map<string, UsageObservation>();
  private readonly issues = new Set<RunUsageEvidence['issues'][number]>();

  get(row: Pick<UsageObservation, 'unit' | 'id' | 'parentId'>): UsageObservation | undefined {
    return this.observations.get(identity(row));
  }

  add(row: UsageObservation): void {
    const key = identity(row), previous = this.observations.get(key);
    if (!previous && this.observations.size === MAX_USAGE_OBSERVATIONS) {
      this.issue('limit');
      return;
    }
    if (!previous?.final || row.final) this.observations.set(key, row);
  }

  issue(reason: RunUsageEvidence['issues'][number]): void {
    this.issues.add(reason);
  }

  finish(rejection: Rejection | null): RunUsageEvidence {
    if (rejection) this.issue(`output_${rejection}`);
    if (!this.observations.size && !this.issues.size) this.issue('no_observations');
    return { observations: [...this.observations.values()], issues: [...this.issues] };
  }
}
