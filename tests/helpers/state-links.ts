import { finishRoutingRead } from '@alpacawork/backend/test-dist/control/routing-read-work.js';
import { routingContextSteps, routingTasks, type RoutingTasks } from '@alpacawork/backend/test-dist/control/routing-work.js';
import { applyStateLink, stateLinks } from '@alpacawork/backend/test-dist/control/task-reports.js';
import { TaskTransition } from '@alpacawork/backend/test-dist/control/task-transition.js';
import type { RunStore, RunTransaction } from '@alpacawork/runs';

type Transaction = { store: RunStore; runs: RunTransaction };

/** Apply every state link the router would apply to these Tasks, in one transaction, and return the Tasks after it. */
export function reconcileStateLinks(tx: Transaction, work: RoutingTasks | string) {
  const found = stateLinks(tx, work);
  if (!found.links.length) return found.snapshot;
  const transition = new TaskTransition();
  for (const link of found.links) applyStateLink(tx, transition, link);
  return { tasks: finishRoutingRead(routingContextSteps(tx.store.connection,
    routingTasks(tx.store.connection, work))) };
}
