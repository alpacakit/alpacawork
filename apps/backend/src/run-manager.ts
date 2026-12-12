/** Internal observation entry. The platform transfers the manager lock before observation. */
import { runIdSchema } from '@alpacawork/contract/fields';
import { platform } from '@alpacawork/core';
import { manageRun } from './runs/manager.js';
try {
  const stopping = new AbortController();
  platform.run.enterGroup(() => stopping.abort());
  const [root, id, attempt] = process.argv.slice(2);
  if (!root || !id || !attempt || process.argv.length !== 5) throw new Error('Expected <root> <R-id> <attempt-id>');
  await manageRun(root, runIdSchema.parse(id), attempt, stopping.signal);
} catch (error) {
  console.log(`Run manager failed: ${error instanceof Error ? error.stack : String(error)}`);
  process.exit(1);
}
