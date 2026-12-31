/**
 * Cleans up one served copy once the process that started it lets go, however that process ends.
 * The starter holds this keeper's stdin: `stop()` closes it, and so does the starter's exit (a test
 * timeout that abandons setup, a stopped or killed worker). Then every process naming the root
 * (serve, its run managers and agents) is stopped and the root removed.
 */
import { chmodSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { cleanupGroups } from "../tests/acceptance/processes.ts";

// Passed in the environment, not argv: cleanupGroups stops every process whose command line names the root.
const root = process.env.ALPACAWORK_E2E_KEEPER_ROOT!;
process.stdin.resume().once("end", async () => {
  await cleanupGroups(root);
  if (process.env.ALPACAWORK_E2E_KEEPER_RETAIN === '1') return;
  // The programs of the automations that ran are kept in folders no one may write to, which nothing is removed from.
  const programs = join(root, '.automations');
  if (existsSync(programs)) for (const entry of readdirSync(programs, { recursive: true, withFileTypes: true }))
    if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o700);
  rmSync(root, { recursive: true, force: true });
});
