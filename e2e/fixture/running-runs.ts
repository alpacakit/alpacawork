import { fixtureAgentSetting } from '../../tests/helpers/agent-stub.ts';
import { stringify } from 'yaml';
/**
 * A tree of Tasks whose Runs really go, through the real services, on an isolated workspace. `busy` has its owner and
 * a member running, a child and a grandchild running, a child that reported done while its Run still goes (no page loads
 * it), and a child whose Run is still queued. `single` has only its owner running; `queuedOnly` only a queued Run; `asked`
 * waits on the reader with its Run going; `crowded` has 128 Runs going, for the count's three digits. Its limit of one
 * running Run keeps the queued ones queued while serve runs.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDriver } from './run-driver.ts';
import { initializeControlFixture } from '../../tests/helpers/control-fixture.ts';
import { setScopedSettings } from '../../tests/helpers/scoped-settings.ts';
import { ControlStore } from '@alpacawork/db';
import { appendChecklistEvent, checklistItems, eventsOf } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { startChecks } from '@alpacawork/backend/test-dist/control/checklist-commands.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { startServer } from './server.ts';
import { test } from '../fixtures.ts';

export async function runningRuns() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-running-runs-')));
  const project = initializeControlFixture(root);
  // initializeControlFixture installs the claude stub as /usr/bin/false on its isolated PATH.
  writeFileSync(join(root, 'config.yaml'), stringify({ limits: { parallel: 1 }, agents: { fake: fixtureAgentSetting('claude') } }));
  setScopedSettings(root, { 'limits.automatic_per_placement': 2000 });
  const driver = runDriver(root, project);
  const { store, start, end, task, report, askMember, member } = driver;
  const busy = await task('A long and detailed task that runs with a member and children under it');
  await report(busy, { state: 'doing', title: 'Until the report', description: 'Working', estimateMinutes: 60 });
  const busyMember = await member(busy);
  const child = await task('A child at work', busy);
  const grandchild = await task('A grandchild at work', child);
  const finishing = await task('A child that reported done while its Run still goes', busy);
  await report(finishing, { state: 'done', title: 'Done', description: 'Done' });
  const waiting = await task('A child whose Run is still queued', busy, false);
  const single = await task('A task with only its owner running');
  const queuedOnly = await task('A task with only a queued Run', undefined, false);
  const asked = await task('A task asking the reader with its Run going');
  await report(asked, { state: 'waiting', askTo: 'user', title: 'Which one?', description: 'A or B' });
  const crowded = await task('A crowded task, whose count has three digits, with a title long enough to meet it at the end of the row');
  await report(crowded, { state: 'doing', title: 'Until the report', description: 'Working', estimateMinutes: 600 });
  for (let at = 0; at < 127; at++) await member(crowded);
  return {
    root, project, busy: busy.id, single: single.id, queuedOnly: queuedOnly.id, asked: asked.id, crowded: crowded.id,
    busyRun: busy.runId, busyMember, grandchildRun: grandchild.runId, finishingRun: finishing.runId, waitingRun: waiting.runId, queuedOnlyRun: queuedOnly.runId, singleRun: single.runId, start, end,
    queueBusyMember: () => member(busy, false),
    /** `queuedOnly` waits for `single`, so its queued Run is held: History draws its turn as a Work row, not the card. */
    holdQueuedOnly: async () => {
      await new ControlTaskCommands(root, { kind: 'human' }).dependencies({ task: queuedOnly.id, after: [single.id],
        expectedTaskHash: (await new ControlTaskStore(root).get(queuedOnly.id)).hash });
    },
    /** The owner of `single` reports its result while its Run still goes. */
    reportDone: (title: string) => report(single, { state: 'done', title, description: 'Ready.' }),
    /** The owner of `busy` asks the reader while its Run still goes. */
    askBusy: () => report(busy, { state: 'waiting', askTo: 'user', title: 'Which one should it be?', description: 'A or B.' }),
    queueMemberFollowUp: (run: string) => askMember(busy, store.write(tx => tx.getPlacement(tx.get(run)!.placementId)!), 'Check one more thing'),
    /** Let a check arrive or change verdict while the turn is being read. */
    checkEvent: (taskId: string, item: number, event: { added: string } | { ng: string } | { ok: string }) => {
      const control = new ControlStore(root);
      try {
        control.write(db => {
          const row = db.prepare('SELECT id FROM tasks WHERE external_id = ?').get(taskId) as { id: string };
          const base = { item, at: new Date().toISOString(), run: null, because: null };
          if ('added' in event) {
            appendChecklistEvent(db, row.id, { ...base, kind: 'added', detail: { text: event.added, pass: 'Check passes cleanly', how: 'self', path: null, source: { kind: 'none' } } });
            return;
          }
          // On the round the item is at, as a check that has just been done reads it.
          const { version, generation } = checklistItems(eventsOf(db, row.id, item))[0]!, kind = 'ng' in event ? 'ng' : 'ok';
          appendChecklistEvent(db, row.id, { ...base, kind, detail: { version, generation, receivedVersion: version, receivedGeneration: generation, how: 'self', via: kind, note: 'ng' in event ? event.ng : event.ok } });
        });
      } finally { control.close(); }
    },
    /** The owner of `single` begins checking items now, as `task checklist start` does. */
    beginChecks: (...items: string[]) => startChecks(root, single.id, items, single.run),
    /** When a Run started, for a page clock set to a working time. */
    startedAt: (id: string) => Date.parse(store.get(id)!.started_at!),
    close: () => { driver.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

/** A case on this scene, served on its own workspace; the browser's clients go before the server (review-times). */
export const runningRunsTest = test.extend<{ scene: Awaited<ReturnType<typeof runningRuns>> }>({
  fixedTime: false,
  context: async ({ context, runtime: _runtime }, use) => {
    try { await use(context); } finally { await context.close(); }
  },
  scene: async ({}, use) => {
    const fixture = await runningRuns();
    try { await use(fixture); } finally { fixture.close(); }
  },
  runtime: async ({ scene }, use) => {
    const server = await startServer(scene.root, 0);
    try { await use({ root: scene.root, origin: new URL(server.url).origin }); } finally { await server.close(); }
  },
});
