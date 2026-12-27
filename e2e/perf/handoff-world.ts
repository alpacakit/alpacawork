/**
 * What the hand-over measurements (list-handoff, history-handoff) share: a workspace of its own, the return router
 * held between a Run's end and its continuation, and the child process that owns a scene, so the process watching the
 * screen never waits for a write.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { stringify } from 'yaml';
import { ReturnRouter } from '@alpacawork/backend/test-dist/control/return-router.js';
import { fixtureAgentSetting } from '../../tests/helpers/agent-stub.ts';
import { initializeControlFixture } from '../../tests/helpers/control-fixture.ts';
import { setScopedSettings } from '../../tests/helpers/scoped-settings.ts';
import { seedSetupSkill } from '../../tests/helpers/setup-skill-fixture.ts';
import { runDriver } from '../fixture/run-driver.ts';
import { startServer } from '../fixture/server.ts';

export const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

/** A workspace with one project, driven by runDriver; its queued Runs wait for the script (one Run at a time). */
export async function handoffWorkspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-handoff-')));
  // The server in this process reads the user state of an empty home of its own, not this computer's installation.
  const home = join(root, '.home');
  mkdirSync(home);
  Object.assign(process.env, { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_STATE_HOME: join(home, '.local/state'),
    XDG_DATA_HOME: join(home, '.local/share') });
  await seedSetupSkill(home, resolve('.'));
  const project = initializeControlFixture(root);
  writeFileSync(join(root, 'config.yaml'), stringify({ limits: { parallel: 1 }, agents: { fake: fixtureAgentSetting('claude') } }));
  setScopedSettings(root, { 'limits.automatic_per_placement': 2000 });
  return { root, project, driver: runDriver(root, project) };
}
type Workspace = Awaited<ReturnType<typeof handoffWorkspace>>;

let gate: Promise<void> | null = null, openGate = () => {};
const route = ReturnRouter.prototype.route;
ReturnRouter.prototype.route = async function (this: ReturnRouter, ...params: Parameters<typeof route>) {
  if (gate) await gate;
  return route.apply(this, params);
};

/**
 * The worker's Run ends, `gap` seconds later its return is routed and the owner's continuation queued, `gap` seconds
 * later that Run starts. `0.4:0.1` gives the two waits apart.
 */
export async function handOver({ driver }: Workspace, task: string, worker: string, gap: string) {
  const [routed, started = routed] = gap.split(':').map(Number) as [number, number?];
  gate = new Promise<void>(done => { openGate = () => { gate = null; done(); }; });
  await driver.end(worker);
  await sleep(routed * 1000);
  openGate();
  let next: string | undefined;
  while (!next) {
    next = driver.store.read().find(run => run.task === task && run.state === 'queued')?.id;
    if (!next) await sleep(10);
  }
  await sleep(started * 1000);
  await driver.start(next);
  return next;
}

/**
 * In the scene's child: serves the workspace, performs each change the parent names, and ends when it disconnects.
 * `prepare` brings the scene to where it starts, with the server already routing returns.
 */
export async function serveScene(workspace: Workspace, hello: object, act: (name: string, gap: string) => Promise<void>,
  prepare?: () => Promise<void>) {
  const server = await startServer(workspace.root, 0);
  await prepare?.();
  process.on('message', ({ name, gap }: { name: string; gap: string }) => { void act(name, gap).then(() => process.send!('done')); });
  process.once('disconnect', () => {
    openGate();
    void server.close().finally(() => { workspace.driver.close(); rmSync(workspace.root, { recursive: true, force: true }); process.exit(0); });
  });
  process.send!({ ...hello, origin: new URL(server.url).origin });
}

/** In the watching process: the scene in a child of `script`, told apart by `env`. */
export async function stagedScene<Hello extends object>(script: string, env: Record<string, string>) {
  const child = fork(script, [], { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(child, 'exit');
  const reply = () => Promise.race([once(child, 'message').then(([message]) => message as unknown),
    exited.then(([code]) => { throw new Error(`The scene's process ended with ${code}`); })]);
  const hello = await reply() as Hello & { origin: string };
  return {
    ...hello,
    async act(name: string, gap: string) { child.send({ name, gap }); await reply(); },
    async close() { if (child.connected) child.disconnect(); await exited; },
  };
}
