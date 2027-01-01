import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { macBundle, removeProgram, uninstallServer, uninstallTarget } from '../electron/uninstall.js';

const put = (path, text, mode) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text, { mode }); };

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'desktop-uninstall-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { home, env: { HOME: home, USERPROFILE: home }, log: join(home, 'install.log') };
}

test('only the server the app installed goes with the app', t => {
  const { home, env } = fixture(t), record = join(home, '.alpacawork/config/installation.json');
  const node = join(home, '.alpacawork/desktop-node/node-v24'), workspace = join(home, 'alpacawork');
  assert.deepEqual(uninstallTarget(env), { server: null });
  put(record, 'not JSON');
  assert.deepEqual(uninstallTarget(env), { server: 'person' });
  put(record, JSON.stringify({ nodeExecutable: process.execPath, workspace }));
  put(join(node, 'bin/node'), '');
  assert.deepEqual(uninstallTarget(env), { server: 'person' });
  const executable = join(node, process.platform === 'win32' ? 'node.exe' : 'bin/node');
  put(executable, '');
  put(record, JSON.stringify({ nodeExecutable: executable, workspace }));
  assert.deepEqual(uninstallTarget(env), { server: 'person' }, 'without its command, the app cannot take the server away');
  const modules = join(node, process.platform === 'win32' ? 'node_modules' : 'lib/node_modules', 'alpacawork');
  put(join(modules, 'package.json'), JSON.stringify({ bin: { alpacawork: 'bin/alpacawork.mjs' } }));
  assert.deepEqual(uninstallTarget(env), { server: 'app', folder: workspace, command: [executable, join(modules, 'bin/alpacawork.mjs')] });
});

test('the command gets the choices, and says what was in the way', async t => {
  const { home, env, log } = fixture(t), script = join(home, 'command.mjs');
  const run = (body, options = {}) => {
    writeFileSync(script, body);
    return uninstallServer([process.execPath, script], options, log, { ...process.env, ...env });
  };
  const refuse = error => `console.error('words'); console.error(${JSON.stringify(JSON.stringify({ error }))}); process.exit(1);`;
  assert.equal(await run('console.log(process.argv.slice(2).join(" "))', { deleteData: true, stopAgents: true }), undefined);
  assert.match(readFileSync(log, 'utf8'), /^uninstall --yes --delete-data --stop-agents$/m);
  assert.equal(await run(refuse({ reason: { kind: 'uninstall_agents_running' } })), 'agents');
  assert.equal(await run(refuse({ reason: { kind: 'uninstall_update_running' } })), 'updating');
  assert.equal(await run(refuse({ code: 'conflict' })), 'failed');
  assert.equal(await run('process.exit(1)'), 'failed');
  assert.match(readFileSync(log, 'utf8'), /uninstall_update_running/, 'the log keeps what the command said');
});

test('on a Mac the app goes to the Trash, and it says so when it stays', async t => {
  const { home } = fixture(t), executable = join(home, 'alpacawork.app/Contents/MacOS/alpacawork'), faults = [];
  put(executable, '');
  const fault = error => faults.push(error.message);
  assert.equal(await removeProgram(executable, async () => { throw new Error('denied'); }, fault, 'darwin'), true);
  assert.deepEqual(faults, ['denied']);
  const trashed = [];
  assert.equal(await removeProgram(executable, async path => { trashed.push(path); rmSync(path, { recursive: true }); }, fault, 'darwin'), false);
  assert.deepEqual(trashed, [macBundle(executable)]);
});
