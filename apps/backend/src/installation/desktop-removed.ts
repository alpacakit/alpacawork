/**
 * What the server does once the desktop app that installed it is gone from this PC (the Trash, a package manager): it
 * opens its own page, where a person at this PC says whether the server goes too. The removal is the one
 * `alpacawork uninstall`, run outside the server that it stops.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { parseInput, platform, Problem, PROBLEM_CODE, productFolders } from '@alpacawork/core';
import { desktopServer, forgetDesktopApp, readDesktopAppLocation, uninstallArguments, uninstallBlocker } from '@alpacawork/core/desktop-app';
import { desktopRemovedAnswerSchema, type DesktopRemoved, type DesktopRemovedAnswer, type UninstallBlocked } from '@alpacawork/contract';

type Env = Readonly<Record<string, string | undefined>>;

export class DesktopRemovedService {
  private missing = 0;
  private removing = false;
  private blocked: UninstallBlocked | null = null;

  constructor(private readonly root: string, private readonly env: Env, private readonly openPage: () => Promise<unknown>) {}

  /** The server the app installed, when this is that server: another one on this PC has nothing to ask. */
  private installed() {
    const server = desktopServer(this.env);
    return server.from === 'app' && platform.paths.same(server.workspace, this.root) ? server : null;
  }

  /** Two looks in a row: an update of the app takes it away for a moment. */
  async look(): Promise<void> {
    const location = readDesktopAppLocation(this.env);
    this.missing = location && !existsSync(location) && this.installed() ? this.missing + 1 : 0;
    if (!this.missing) this.blocked = null;
    if (this.missing === 2) await this.openPage();
  }

  status(): DesktopRemoved {
    if (this.removing) return { state: 'removing' };
    return this.missing >= 2 ? { state: 'asking', dataFolder: this.root, blocked: this.blocked } : { state: 'none' };
  }

  answer(answer: DesktopRemovedAnswer): DesktopRemoved {
    if (this.status().state !== 'asking') return this.status();
    if (answer.answer === 'keep') {
      forgetDesktopApp(this.env);
      this.missing = 0;
    } else this.remove(answer);
    return this.status();
  }

  private remove({ deleteData, stopAgents }: { deleteData: boolean; stopAgents: boolean }): void {
    const server = this.installed();
    if (!server) { this.blocked = 'failed'; return; }
    const [executable, script] = server.command, folder = productFolders(this.env).desktop;
    mkdirSync(folder, { recursive: true });
    // A file, not a pipe: the command goes on after this server, which would be the reader, has ended.
    const path = join(folder, 'uninstall.log'), log = openSync(path, 'w', 0o600);
    try {
      const { child } = platform.run.spawnGroup(executable, [script, ...uninstallArguments({ deleteData, stopAgents, desktopApp: true })],
        { env: { ...this.env }, cwd: platform.user.home(this.env), stdio: ['ignore', log, log] },
        { kind: 'owned', unit: `alpacawork-uninstall-${randomUUID()}` });
      this.removing = true;
      const ended = (blocked: UninstallBlocked | null) => { this.removing = false; this.blocked = blocked; };
      child.once('error', error => { console.error('Uninstall did not start', error); ended('failed'); });
      child.once('exit', code => ended(code === 0 ? null : uninstallBlocker(readFileSync(path, 'utf8'))));
      child.unref();
    } finally { closeSync(log); }
  }
}

/** One cancellable unref lifetime, as telemetry's. */
export function monitorDesktopRemoved(service: DesktopRemovedService, every = 15_000): () => void {
  const timer = setInterval(() => void service.look().catch(error => console.error('Cannot tell whether the desktop app is still here', error)), every);
  timer.unref();
  return () => clearInterval(timer);
}

export function installDesktopRemovedRoutes(api: Hono, service: DesktopRemovedService, at: {
  requirePerson: (request: Request) => void; fromThisPc: (request: Request) => boolean;
  readJson: (request: Request) => Promise<unknown>;
}): void {
  api.get('/api/desktop-removed', c => {
    at.requirePerson(c.req.raw);
    return c.json(at.fromThisPc(c.req.raw) ? service.status() : { state: 'none' } satisfies DesktopRemoved);
  });
  api.post('/api/desktop-removed', async c => {
    at.requirePerson(c.req.raw);
    if (!at.fromThisPc(c.req.raw)) throw new Problem(PROBLEM_CODE.forbidden, 'Only a person at this PC can uninstall alpacawork', undefined,
      { reason: { kind: 'uninstall_only_on_this_pc' } });
    return c.json(service.answer(parseInput(desktopRemovedAnswerSchema, await at.readJson(c.req.raw))));
  });
}
