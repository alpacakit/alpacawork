import { controlSchemaState, openControlDatabase } from '@alpacawork/db';
import { countUnpublishedStops, inspectUpdateRuns } from '../runs/execution-control.js';
import { plannedSwitchNeedsNoRuns } from './switch.js';
import type { NpmCandidate } from './npm-records.js';

export function updateRequiresNoRuns(workspace: string, facts: NpmCandidate['facts'], current: string): boolean {
  const connection = openControlDatabase(workspace, { busyTimeoutMs: 1000 }, true);
  try {
    return plannedSwitchNeedsNoRuns(controlSchemaState(connection), facts, current);
  } finally { connection.close(); }
}

export function readUpdateRuns(workspace: string, requiresNoRuns = true) {
  const connection = openControlDatabase(workspace, { busyTimeoutMs: 1000 }, true);
  try {
    return requiresNoRuns ? inspectUpdateRuns({ root: workspace, connection })
      : { sequence: 0, runs: 0, stops: countUnpublishedStops(connection) };
  }
  finally { connection.close(); }
}
