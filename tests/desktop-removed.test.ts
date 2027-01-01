/** The server whose desktop app is gone, over a synthetic HOME: a script stands in for the app's Node.js and records what it was asked to run. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { platform, productFolders } from '@alpacawork/core';
import { readDesktopAppLocation, saveDesktopAppLocation } from '@alpacawork/core/desktop-app';
import { installationPath } from '@alpacawork/core/installation-path';
import { uninstallGuideUrl, type DesktopRemoved } from '@alpacawork/contract';
import { uiLocales } from '@alpacawork/core/ui-language';
import { DesktopRemovedService, installDesktopRemovedRoutes } from '@alpacawork/backend/test-dist/installation/desktop-removed.js';
import { Hono } from '../apps/backend/node_modules/hono/dist/index.js';
import { cleanCliEnv } from './helpers/http-cli.ts';

const put = (path: string, text: string, mode?: number) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text, { mode }); };

function fixture(t: TestContext, { app = true } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'desktop-removed-'))), env = cleanCliEnv({ HOME: home });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const workspace = join(home, 'alpacawork'), location = join(home, 'Applications/alpacawork'), node = join(productFolders(env).desktopNode, 'node-v24');
  const executable = app ? join(node, 'bin/node') : join(home, 'bin/node'), asked = join(home, 'asked'), refusal = join(home, 'refusal');
  put(executable, `#!/bin/sh\necho "$@" >> '${asked}'\necho said\n[ ! -e '${refusal}' ] || { cat '${refusal}' >&2; exit 1; }\n`, 0o700);
  const modules = join(platform.commands.npmGlobalModules(node), 'alpacawork');
  put(join(modules, 'package.json'), JSON.stringify({ bin: { alpacawork: 'bin/alpacawork.mjs' } }));
  put(installationPath(env), JSON.stringify({ nodeExecutable: executable, workspace }));
  put(location, 'app');
  saveDesktopAppLocation(env, location);
  const opened: number[] = [];
  const service = (root = workspace) => new DesktopRemovedService(root, env, async () => { opened.push(1); });
  return { env, workspace, location, service, opened, script: join(modules, 'bin/alpacawork.mjs'),
    asked: () => readFileSync(asked, 'utf8').trim().split('\n').at(-1),
    refuse: (kind: string | null) => { if (kind) writeFileSync(refusal, `words\n${JSON.stringify({ error: { code: 'conflict', reason: { kind } } })}\n`); else rmSync(refusal, { force: true }); } };
}
async function settled(service: DesktopRemovedService): Promise<DesktopRemoved> {
  for (const deadline = performance.now() + 10_000; service.status().state === 'removing'; await delay(20)) assert(performance.now() < deadline);
  return service.status();
}

test('the page opens once, after the app was missing twice in a row; an app that is back is not asked about', async t => {
  const f = fixture(t), service = f.service();
  await service.look(); assert.deepEqual(service.status(), { state: 'none' });
  rmSync(f.location); await service.look(); assert.deepEqual(service.status(), { state: 'none' });
  writeFileSync(f.location, 'updated app'); await service.look();
  rmSync(f.location); await service.look(); assert.deepEqual(service.status(), { state: 'none' }); assert.equal(f.opened.length, 0);
  await service.look(); await service.look();
  assert.deepEqual(service.status(), { state: 'asking', dataFolder: f.workspace, blocked: null }); assert.equal(f.opened.length, 1);
  writeFileSync(f.location, 'installed again'); await service.look(); assert.deepEqual(service.status(), { state: 'none' });
});

test('a server the app did not install, and another server on this PC, ask nothing', async t => {
  const terminal = fixture(t, { app: false }), app = fixture(t);
  for (const [f, service] of [[terminal, terminal.service()], [app, app.service(join(app.workspace, 'other'))]] as const) {
    rmSync(f.location); for (let i = 0; i < 3; i++) await service.look();
    assert.deepEqual(service.status(), { state: 'none' }); assert.equal(f.opened.length, 0);
    assert.deepEqual(service.answer({ answer: 'remove', deleteData: true, stopAgents: true }), { state: 'none' });
  }
});

test('keeping the server settles it for good; removing runs the one uninstall command and tells what was in its way', async t => {
  const kept = fixture(t), keep = kept.service(); rmSync(kept.location); await keep.look(); await keep.look();
  assert.deepEqual(keep.answer({ answer: 'keep' }), { state: 'none' }); assert.equal(readDesktopAppLocation(kept.env), null);
  await keep.look(); await keep.look(); assert.deepEqual(keep.status(), { state: 'none' });

  const f = fixture(t), service = f.service(); rmSync(f.location); await service.look(); await service.look();
  for (const [kind, blocked] of [['uninstall_agents_running', 'agents'], ['uninstall_update_running', 'updating'], ['other', 'failed']] as const) {
    f.refuse(kind);
    assert.deepEqual(service.answer({ answer: 'remove', deleteData: false, stopAgents: false }), { state: 'removing' });
    assert.deepEqual(await settled(service), { state: 'asking', dataFolder: f.workspace, blocked });
    assert.equal(f.asked(), `${f.script} uninstall --yes --desktop-app`);
  }
  f.refuse(null);
  service.answer({ answer: 'remove', deleteData: true, stopAgents: true }); await settled(service);
  assert.equal(f.asked(), `${f.script} uninstall --yes --delete-data --stop-agents --desktop-app`);
  assert(existsSync(f.workspace) === false);
});

test('only a person at this PC is asked and can answer', async t => {
  const f = fixture(t), service = f.service(); rmSync(f.location); await service.look(); await service.look();
  const app = new Hono(); let person = true, here = true;
  app.onError(error => new Response(error.message, { status: 403 }));
  installDesktopRemovedRoutes(app, service, { requirePerson: () => { if (!person) throw new Error('person required'); }, fromThisPc: () => here,
    readJson: request => request.json() });
  const ask = () => app.request('/api/desktop-removed'), answer = () => app.request('/api/desktop-removed', { method: 'POST', body: '{"answer":"keep"}' });
  assert.equal((await (await ask()).json()).state, 'asking');
  here = false; assert.deepEqual(await (await ask()).json(), { state: 'none' }); assert.equal((await answer()).status, 403);
  here = true; person = false; assert.equal((await ask()).status, 403); assert.equal((await answer()).status, 403);
  assert.equal(service.status().state, 'asking');
  person = true; assert.deepEqual(await (await answer()).json(), { state: 'none' });
});

test('the guide linked from the uninstall windows opens on its section in every language', () => {
  for (const locale of uiLocales) {
    const url = new URL(uninstallGuideUrl(locale)), page = decodeURIComponent(url.pathname).split('/blob/main/')[1]!;
    const headings = readFileSync(page, 'utf8').split('\n').filter(line => line.startsWith('## ')).map(line => line.slice(3).toLowerCase().replaceAll(' ', '-'));
    assert(headings.includes(decodeURIComponent(url.hash.slice(1))), `${page}${url.hash}`);
  }
});
