import type { AnalysisFacts, TaskNode, Unit } from './facts.js';
import type { Slices } from './slices.js';

export type AcceptedUnit = { unit: Unit; at: number };
export type AcceptedTask = { node: TaskNode; accepted: AcceptedUnit };

/** The Runs that worked on it, from its request to its acceptance. */
export function acceptedLaunches({ unit, at }: AcceptedUnit) {
  const from = Date.parse(unit.outcome.requestedAt);
  return unit.launches.filter(run => run.started >= from && run.started <= at);
}

export async function acceptedMembers(units: readonly AcceptedUnit[], facts: AnalysisFacts, slices: Slices) {
  const tasks: AcceptedTask[] = [];
  for (const accepted of units) {
    for (const task of accepted.unit.taskIds) {
      const node = facts.nodes.get(task)!;
      if (Date.parse(node.created) <= accepted.at) tasks.push({ node, accepted });
      if (slices.due) await slices.pause();
    }
  }
  return tasks;
}

export const matchesAcceptedTask = ({ node, accepted }: AcceptedTask, task?: string) =>
  !task || node.id === task || accepted.unit.node.id === task;

// Bound the work a synchronous SQLite query can do before returning its first row.
const BATCH_SIZE = 48;
export function* acceptedTaskBatches(tasks: readonly AcceptedTask[], task?: string) {
  const members = tasks.filter(member => matchesAcceptedTask(member, task));
  for (let start = 0; start < members.length; start += BATCH_SIZE) {
    const batch = members.slice(start, start + BATCH_SIZE);
    yield { members: batch, parameters: JSON.stringify(batch.map(({ node, accepted }) => [node.internal, node.id, accepted.at])) };
  }
}

export const acceptedTaskRows = `SELECT value ->> 0 AS uuid, value ->> 1 AS task, value ->> 2 AS accepted_ms FROM json_each(?)`;
