import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { readWords, sourceFromSnapshot } from '@alpacawork/backend/test-dist/control/task-views.js';
import { markMessages } from '@alpacawork/backend/test-dist/coordinator/messages.js';

/** Every Task of the workspace with every word its views read but a question's text. */
export async function readControlSource(root: string) {
  const snapshot = await new ControlTaskStore(root).snapshot();
  return sourceFromSnapshot(root, snapshot, null, readWords(root, markMessages(snapshot.tasks.map(task => task.meta.log))));
}
