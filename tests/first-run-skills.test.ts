import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, readFileSync, symlinkSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { FirstRunSkills, skillInstallCommand } from '@alpacawork/backend/test-dist/installation/first-run-skills.js';
import { SKILL_OFFERS } from '@alpacawork/contract';
import { seedSetupSkill } from './helpers/setup-skill-fixture.ts';
import { ManagedSkillsWriter } from '@alpacawork/backend/test-dist/installation/skills.js';
import { InstalledSkillsStore } from '@alpacawork/core/installed-skills';
import { FirstRunCommandFailure, type FirstRunCommand } from '@alpacawork/backend/test-dist/installation/first-run-command.js';

async function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'first-run-skills-'))), home = join(base, 'home'), release = join(base, 'release');
  mkdirSync(home); mkdirSync(release); writeFileSync(join(release, 'package.json'), '{"version":"0.1.0"}');
  for (const name of ['alpacawork', 'alpacawork-betterquality']) {
    mkdirSync(join(release, 'skills', name), { recursive: true }); writeFileSync(join(release, 'skills', name, 'SKILL.md'), name);
  }
  t.after(() => rmSync(base, { recursive: true, force: true }));
  await seedSetupSkill(home, release);
  // The commands the repository skills drive are already on the PATH.
  const tools = join(base, 'tools'); mkdirSync(tools);
  for (const command of ['agent-browser', 'agent-desktop']) writeFileSync(join(tools, command), '#!/bin/sh\n', { mode: 0o700 });
  return { base, home, release, root: join(home, '.agents/skills'), env: { HOME: home, PATH: tools },
    fetchCommit: async () => new Response(null, { status: 503 }) };
}
async function settled(service: FirstRunSkills) {
  for (let at = 0; at < 400; at++) { const result = await service.status(); if (result.job?.finished) return result; await delay(5); }
  throw new Error('Skill job did not finish');
}

test('unknown and duplicate skill names start no processes and preserve the setup installation', async t => {
  const f = await fixture(t), calls: unknown[] = [];
  const service = new FirstRunSkills({ ...f, run: async (...args) => { calls.push(args); return ''; } });
  t.after(() => service.close());
  for (const names of [['unknown'], ['agent-browser;touch /tmp/no'], ['agent-browser', 'agent-browser'], []])
    assert.throws(() => service.install({ press: 'install', names }), { status: 400 });
  assert.throws(() => skillInstallCommand('unknown'), { status: 400 });
  assert.deepEqual(calls, []);
  assert.deepEqual(new InstalledSkillsStore(f.root).read()!.receipt.skills.map(item => item.name), ['alpacawork']);
  assert.deepEqual(skillInstallCommand('agent-browser'), ['--yes', 'skills@1.8.1', 'add', 'https://github.com/vercel-labs/agent-browser.git', '--global', '--agent', 'codex', '--skill', 'agent-browser', '--yes', '--json']);
});

test('each folder a press writes is told around the write alone, also when it fails', async t => {
  const f = await fixture(t), told: string[] = [];
  const service = new FirstRunSkills({ ...f, run: async command => { told.push(command); if (command === 'npx') throw new FirstRunCommandFailure('exit'); return ''; },
    writing: path => { told.push(`begin ${path}`); return () => told.push(`end ${path}`); } });
  t.after(() => service.close());
  service.install({ press: 'install', names: ['alpacawork-betterquality', 'agent-browser'] });
  await settled(service);
  const [bundled, fetched] = ['alpacawork-betterquality', 'agent-browser'].map(name => join(f.root, name));
  assert.deepEqual(told, [`begin ${bundled}`, `end ${bundled}`, 'npm', `begin ${fetched}`, 'npx', `end ${fetched}`]);
});

test('selected bundled and repository skills share the update lock; private skills stay outside the managed receipt', async t => {
  const f = await fixture(t), writer = new ManagedSkillsWriter({ root: f.root });
  await writer.install({ version: 2, operationId: randomUUID(), release: f.release, intent: { place: ['alpacawork'], remove: [] } });
  mkdirSync(join(f.home, '.claude'));
  const calls: string[] = [];
  const run: FirstRunCommand = async (command, args, options) => {
    calls.push(args.includes('--list') ? 'probe' : command);
    assert.equal(options.env.DISABLE_TELEMETRY, '1');
    if (command === 'npx' && !args.includes('--list')) { const name = args[args.indexOf('--skill') + 1]!;
      mkdirSync(join(f.root, name), { recursive: true }); writeFileSync(join(f.root, name, 'SKILL.md'), 'external'); }
    return 'source reachable';
  };
  const service = new FirstRunSkills({ ...f, run }); t.after(() => service.close());
  let releaseLock!: () => void, locked!: () => void;
  const acquired = new Promise<void>(resolve => { locked = resolve; });
  const hold = new InstalledSkillsStore(f.root).session(async () => { locked(); await new Promise<void>(resolve => { releaseLock = resolve; }); });
  await acquired;
  const accepted = service.install({ press: 'install', names: ['alpacawork-betterquality', 'agent-browser'] }, 'replay-key');
  assert.equal(service.install({ press: 'install', names: ['alpacawork-betterquality', 'agent-browser'] }, 'replay-key').job.id, accepted.job.id);
  assert.throws(() => service.install({ press: 'install', names: ['agent-desktop'] }, 'replay-key'), { code: 'idempotency_conflict' });
  assert.throws(() => service.install({ press: 'install', names: ['agent-desktop'] }), { status: 409 });
  await delay(40); assert.equal(calls.includes('npx'), false, 'the same writer lock blocks external commands');
  releaseLock(); await hold;
  const result = await settled(service);
  assert.ok(result.job?.items.every(item => item.state === 'done'));
  const receipt = new InstalledSkillsStore(f.root).read()!.receipt;
  assert.deepEqual(receipt.skills.map(item => item.name), ['alpacawork', 'alpacawork-betterquality']);
  assert.equal(result.skills.find(item => item.name === 'agent-browser')?.claudeLink, 'ok');
});

test('a conflicting Claude link is preserved and returned as a failed selected row', async t => {
  const f = await fixture(t); mkdirSync(join(f.home, '.claude/skills/agent-browser'), { recursive: true });
  const marker = join(f.home, '.claude/skills/agent-browser/SKILL.md'); writeFileSync(marker, 'personal content');
  const calls: string[] = [], service = new FirstRunSkills({ ...f, run: async (cmd, args) => { calls.push(args.includes('--list') ? 'probe' : cmd); return ''; } });
  t.after(() => service.close()); service.install({ press: 'install', names: ['agent-browser'] });
  const result = await settled(service);
  assert.deepEqual(result.job?.items.map(item => item.state === 'failed' && item.reason), ['link_conflict']);
  assert.equal(calls.includes('npx'), false); assert.equal(readFileSync(marker, 'utf8'), 'personal content');
});

test('installer timeout terminates a child group even when a descendant ignores TERM', { skip: process.platform !== 'linux' }, async t => {
  const { runFirstRunCommand } = await import('@alpacawork/backend/test-dist/installation/first-run-command.js');
  const f = await fixture(t), pidFile = join(f.base, 'child-pid');
  const descendant = `process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000);`;
  const parent = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)},process.argv[1]],{stdio:'ignore'});setInterval(()=>{},1000);`;
  await assert.rejects(runFirstRunCommand(process.execPath, ['-e', parent, pidFile], { env: f.env, timeout: 300 }), { kind: 'timeout' });
  const pid = Number(readFileSync(pidFile, 'utf8'));
  // SIGKILL delivery and the kernel's transition to a zombie are asynchronous.
  for (let tries = 0; tries < 50; tries++) {
    let state: string | null;
    try { state = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ')[0]!; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; state = null; }
    if (state === null || state === 'Z') return;
    await delay(5);
  }
  assert.fail('a running installer descendant remains');
});

test('shutdown cancels a job waiting behind the shared update lock without starting its installer', async t => {
  const f = await fixture(t); mkdirSync(f.root, { recursive: true });
  let releaseLock!: () => void, acquired!: () => void;
  const held = new Promise<void>(resolve => { acquired = resolve; });
  const holder = new InstalledSkillsStore(f.root).session(async () => { acquired(); await new Promise<void>(resolve => { releaseLock = resolve; }); });
  await held;
  let started = false;
  const service = new FirstRunSkills({ ...f, run: async (_cmd, args) => { if (!args.includes('--list')) started = true; return ''; } });
  try {
    service.install({ press: 'install', names: ['agent-browser'] });
    await Promise.race([service.close(), delay(500).then(() => { throw new Error('shutdown waited for an unrelated installation'); })]);
    assert.equal(started, false);
  } finally { releaseLock(); await holder; await service.close(); }
});


test('listing skills never starts commands, including concurrent reads during an approved install', async t => {
  const f = await fixture(t);
  let complete!: () => void, calls = 0;
  const pending = new Promise<void>(resolve => { complete = resolve; });
  const service = new FirstRunSkills({ ...f, run: async () => { calls++; await pending; return ''; } });
  t.after(() => service.close());
  const reads = await Promise.all(Array.from({ length: 8 }, () => service.status()));
  assert.equal(calls, 0);
  assert.ok(reads.every(read => read.skills.filter(skill => SKILL_OFFERS.some(offer => offer.name === skill.name && offer.from.kind === 'repo')).every(skill => skill.available === 'unknown')));
  service.install({ press: 'install', names: ['agent-browser'] });
  try {
    const progress = await Promise.race([service.status(), delay(100).then(() => { throw new Error('Progress waited for an installer'); })]);
    assert.equal(progress.job?.finished, false);
    assert.equal(progress.skills.find(skill => skill.name === 'agent-browser')?.available, 'unknown');
  } finally { complete(); }
  await settled(service);
  assert.equal(calls, 2, 'only the explicit installation starts commands: npm for the tool, npx for the skill');
});


test('a Claude skills folder linked to the shared root exposes the updated skill', async t => {
  const f = await fixture(t); mkdirSync(join(f.root, 'agent-browser'), { recursive: true });
  const skill = join(f.root, 'agent-browser/SKILL.md');
  writeFileSync(skill, 'existing');
  mkdirSync(join(f.home, '.claude')); symlinkSync(f.root, join(f.home, '.claude/skills'), 'dir');
  const service = new FirstRunSkills({ ...f, run: async () => { writeFileSync(skill, 'updated'); return ''; } });
  t.after(() => service.close());
  assert.equal((await service.status()).skills.find(skill => skill.name === 'agent-browser')?.claudeLink, 'ok');
  service.install({ press: 'update', names: ['agent-browser'] });
  assert.equal((await settled(service)).job?.items[0]?.state, 'done');
  assert.equal(readFileSync(join(f.home, '.claude/skills/agent-browser/SKILL.md'), 'utf8'), 'updated');
});


test('a missing setup skill returns a recovery action for the selected bundled skill', async t => {
  for (const missing of ['files', 'record']) {
    const f = await fixture(t); rmSync(join(f.root, missing === 'files' ? 'alpacawork' : '.alpacawork/installed.json'), { recursive: true });
    const service = new FirstRunSkills({ ...f, locale: () => 'ja', run: async () => { throw new Error('No process is needed'); } });
    t.after(() => service.close()); service.install({ press: 'install', names: ['alpacawork-betterquality'] });
    const item = (await settled(service)).job!.items[0]!;
    assert.equal(item.state, 'failed');
    assert.ok(item.state === 'failed' && item.detail?.includes('alpacawork setup'));
  }
});


test('an installer that writes no files leaves no link, and a broken skill cannot break the listing', async t => {
  for (const sharedFolder of [false, true]) {
    const f = await fixture(t); mkdirSync(join(f.home, '.claude'));
    if (sharedFolder) symlinkSync(f.root, join(f.home, '.claude/skills'), 'dir');
    const service = new FirstRunSkills({ ...f, run: async () => '' });
    t.after(() => service.close()); service.install({ press: 'install', names: ['agent-browser'] });
    assert.equal((await settled(service)).job!.items[0]!.state, 'failed');
    assert.equal(lstatSync(join(f.home, '.claude/skills/agent-browser'), { throwIfNoEntry: false }), undefined);
    symlinkSync(join(f.root, 'agent-browser'), join(f.root, 'agent-browser'), 'dir');
    const listed = await service.status();
    assert.equal(listed.skills.length, SKILL_OFFERS.length);
    assert.equal(listed.skills.find(skill => skill.name === 'agent-browser')?.installed, false);
  }
});


test('owned links with a missing destination can be reinstalled, while a self link stays a conflict', async t => {
  const f = await fixture(t); mkdirSync(join(f.home, '.claude/skills'), { recursive: true });
  for (const name of ['agent-browser', 'alpacawork-betterquality']) symlinkSync(join(f.root, name), join(f.home, '.claude/skills', name), 'dir');
  let calls = 0;
  const service = new FirstRunSkills({ ...f, run: async command => {
    if (command !== 'npx') return '';
    calls++; mkdirSync(join(f.root, 'agent-browser')); writeFileSync(join(f.root, 'agent-browser/SKILL.md'), 'synthetic'); return '';
  } });
  t.after(() => service.close()); service.install({ press: 'install', names: ['agent-browser', 'alpacawork-betterquality'] });
  assert.ok((await settled(service)).job!.items.every(item => item.state === 'done'));
  assert.equal(calls, 1);
  rmSync(join(f.root, 'agent-browser'), { recursive: true });
  symlinkSync(join(f.root, 'agent-browser'), join(f.root, 'agent-browser'), 'dir');
  assert.equal((await service.status()).skills.find(skill => skill.name === 'agent-browser')?.claudeLink, 'conflict');
  service.install({ press: 'install', names: ['agent-browser'] });
  const item = (await settled(service)).job!.items[0]!;
  assert.ok(item.state === 'failed' && item.reason === 'link_conflict');
  assert.equal(calls, 1);
});

test('a skill that drives a command installs the command first and counts as installed only while the command is on PATH', async t => {
  const f = await fixture(t), bin = join(f.base, 'bin'); mkdirSync(bin);
  const env = { ...f.env, PATH: bin }, calls: string[] = [];
  let npmPlaces = true, npmFails = false, npxFailsAfterPlacing = false;
  const fetchCommit = async () => Response.json([{ sha: 'a'.repeat(40), commit: { committer: { date: '2026-12-01T00:00:00Z' } } }]);
  const service = new FirstRunSkills({ ...f, env, fetchCommit, run: async (command, args) => {
    calls.push(command === 'npx' ? `npx ${args[args.indexOf('--skill') + 1]}` : [command, ...args].join(' '));
    if (command === 'npm' && npmFails) throw new FirstRunCommandFailure('timeout');
    if (command === 'npm' && npmPlaces) writeFileSync(join(bin, args.at(-1)!), '#!/bin/sh\n', { mode: 0o700 });
    if (command === 'npx') { const name = args[args.indexOf('--skill') + 1]!; mkdirSync(join(f.root, name), { recursive: true }); writeFileSync(join(f.root, name, 'SKILL.md'), name); }
    if (command === 'npx' && npxFailsAfterPlacing) throw new FirstRunCommandFailure('exit');
    return '';
  } });
  t.after(() => service.close());
  const browser = async () => (await service.status()).skills.find(skill => skill.name === 'agent-browser')!;
  service.install({ press: 'install', names: ['agent-browser'] });
  assert.equal((await settled(service)).job!.items[0]!.state, 'done');
  assert.deepEqual(calls, ['npm install --global agent-browser', 'npx agent-browser']);
  assert.equal((await browser()).installedAt, '2026-12-01T00:00:00Z');
  // An update whose command step stops leaves no version, so Settings offers it again, and the row names the step.
  npmFails = true; service.install({ press: 'update', names: ['agent-browser'] });
  const stopped = (await settled(service)).job!.items[0]!;
  assert.ok(stopped.state === 'failed' && stopped.detail?.startsWith('npm install --global agent-browser:'));
  assert.equal((await browser()).installedAt, null);
  npmFails = false;
  // An installer that fails after placing the files records no version either: the date waits until the row is done.
  npxFailsAfterPlacing = true; service.install({ press: 'update', names: ['agent-browser'] });
  assert.equal((await settled(service)).job!.items[0]!.state, 'failed');
  assert.equal((await browser()).installedAt, null);
  npxFailsAfterPlacing = false; service.install({ press: 'update', names: ['agent-browser'] });
  assert.equal((await settled(service)).job!.items[0]!.state, 'done');
  assert.equal((await browser()).installedAt, '2026-12-01T00:00:00Z');
  rmSync(join(bin, 'agent-browser'));
  assert.equal((await browser()).installed, false, 'the skill alone is not enough');
  // npm that leaves the command where the server cannot run it fails the row before the skill is fetched.
  npmPlaces = false; calls.length = 0; service.install({ press: 'install', names: ['agent-desktop'] });
  const item = (await settled(service)).job!.items[0]!;
  assert.ok(item.state === 'failed' && item.detail?.startsWith('npm install --global agent-desktop:'));
  assert.deepEqual(calls, ['npm install --global agent-desktop']);
  assert.equal((await service.status()).skills.find(skill => skill.name === 'agent-desktop')?.installed, false);
});

test('files placed by hand stay out of the app\'s updates until they are taken over, which alone replaces them', async t => {
  const f = await fixture(t); mkdirSync(join(f.home, '.claude'));
  const name = 'alpacawork-betterquality', file = join(f.root, name, 'SKILL.md');
  mkdirSync(join(f.root, name)); writeFileSync(file, 'edited by hand');
  const service = new FirstRunSkills({ ...f, run: async () => { throw new Error('No process is needed'); } });
  t.after(() => service.close());
  const read = async () => (await service.status()).skills.find(skill => skill.name === name)!;
  assert.deepEqual([(await read()).claudeLink, (await read()).updatesWithApp], ['missing', false]);
  // Installing again only links it.
  service.install({ press: 'install', names: [name] });
  assert.equal((await settled(service)).job!.items[0]!.state, 'done');
  assert.deepEqual([(await read()).claudeLink, (await read()).updatesWithApp, readFileSync(file, 'utf8')], ['ok', false, 'edited by hand']);
  service.install({ press: 'takeOver', names: [name] });
  assert.equal((await settled(service)).job!.items[0]!.state, 'done');
  assert.deepEqual([(await read()).claudeLink, (await read()).updatesWithApp, readFileSync(file, 'utf8')], ['ok', true, name]);
  // It is the latest only while its files are the ones alpacawork carries: edited, it says so, and can be replaced again.
  assert.equal((await read()).asBundled, true);
  writeFileSync(file, 'edited again');
  assert.deepEqual([(await read()).updatesWithApp, (await read()).asBundled], [true, false]);
  service.install({ press: 'takeOver', names: [name] });
  assert.equal((await settled(service)).job!.items[0]!.state, 'done');
  assert.deepEqual([(await read()).asBundled, readFileSync(file, 'utf8')], [true, name]);
  assert.throws(() => service.install({ press: 'takeOver', names: ['agent-browser'] }), { status: 400 });
  // A damaged installation record leaves the list readable.
  writeFileSync(join(f.root, '.alpacawork/installed.json'), '{');
  assert.equal((await read()).updatesWithApp, false);
});

test('files placed by hand that are the ones of this release join its updates without a press; anything else is left alone', async t => {
  const f = await fixture(t), name = 'alpacawork-betterquality', folder = join(f.root, name);
  const service = () => { const made = new FirstRunSkills({ ...f, run: async () => { throw new Error('No process is needed'); } }); t.after(() => made.close()); return made; };
  const joined = async () => (await service().status()).skills.find(skill => skill.name === name)!.updatesWithApp;
  mkdirSync(folder); writeFileSync(join(folder, 'SKILL.md'), name); writeFileSync(join(folder, 'notes.md'), 'mine');
  assert.equal(await joined(), false, 'a file of the person is a difference');
  assert.equal(readFileSync(join(folder, 'notes.md'), 'utf8'), 'mine');
  // A working copy linked in is not turned into a copy.
  rmSync(folder, { recursive: true }); symlinkSync(join(f.release, 'skills', name), folder, 'dir');
  assert.equal(await joined(), false);
  assert.ok(lstatSync(folder).isSymbolicLink());
  rmSync(folder); mkdirSync(folder); writeFileSync(join(folder, 'SKILL.md'), name);
  // A writer that holds the folders does not hold the list up.
  let release!: () => void, locked!: () => void;
  const held = new Promise<void>(resolve => { locked = resolve; });
  const holder = new InstalledSkillsStore(f.root).session(async () => { locked(); await new Promise<void>(resolve => { release = resolve; }); });
  await held;
  try { assert.equal(await joined(), false); } finally { release(); await holder; }
  assert.deepEqual(await Promise.all([joined(), joined()]), [true, true]);
  assert.deepEqual(new InstalledSkillsStore(f.root).read()!.receipt.skills.map(skill => skill.name), ['alpacawork', name]);
});

test('joining the updates by itself writes the record alone, and a folder it cannot read holds no other skill up', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), [name, closed] = ['alpacawork-betterquality', 'alpacawork-betterreport'], locked: string[] = [];
  for (const [skill, mode] of [[name, 0o500], [closed, 0o000]] as const) for (const at of [join(f.release, 'skills', skill), join(f.root, skill)]) {
    mkdirSync(join(at, 'references'), { recursive: true }); writeFileSync(join(at, 'SKILL.md'), skill); writeFileSync(join(at, 'references/more.md'), 'more');
    if (at.startsWith(f.root)) { chmodSync(join(at, 'references'), mode); locked.push(join(at, 'references')); }
  }
  const files = ['SKILL.md', 'references/more.md'].map(file => join(f.root, name, file)), stamps = () => files.map(file => { const { ino, mtimeMs, mode } = lstatSync(file); return { ino, mtimeMs, mode }; });
  const before = stamps(), service = new FirstRunSkills({ ...f, run: async () => { throw new Error('No process is needed'); } });
  t.after(() => service.close());
  // Opened again before the folders are removed, whatever is found.
  const { skills } = await service.status().finally(() => { for (const path of locked) chmodSync(path, 0o700); });
  assert.deepEqual([name, closed].map(each => skills.find(skill => skill.name === each)!.updatesWithApp), [true, false]);
  assert.deepEqual(stamps(), before);
  assert.equal(new InstalledSkillsStore(f.root).read()!.receipt.state, 'complete');
});

test('a job is under way from its first answer, and a skill whose files it replaces stays installed', async t => {
  const f = await fixture(t), file = join(f.root, 'agent-browser/SKILL.md');
  mkdirSync(join(f.root, 'agent-browser')); writeFileSync(file, 'old');
  let emptied!: () => void, go!: () => void;
  const empty = new Promise<void>(resolve => { emptied = resolve; }), proceed = new Promise<void>(resolve => { go = resolve; });
  const service = new FirstRunSkills({ ...f, run: async command => {
    if (command === 'npx') { rmSync(join(f.root, 'agent-browser'), { recursive: true }); emptied(); await proceed; mkdirSync(join(f.root, 'agent-browser')); writeFileSync(file, 'new'); }
    return '';
  } });
  t.after(() => service.close());
  const { job } = service.install({ press: 'update', names: ['agent-browser', 'agent-desktop'] });
  assert.deepEqual(job.items.map(item => item.state), ['installing', 'waiting']);
  await empty;
  try { assert.equal((await service.status()).skills.find(skill => skill.name === 'agent-browser')!.installed, true); } finally { go(); }
  await settled(service);
});

test('installing or reconnecting a GitHub skill keeps the files already there; a failed first install leaves none', async t => {
  const f = await fixture(t); mkdirSync(join(f.home, '.claude'));
  const file = join(f.root, 'agent-browser/SKILL.md'), tools = join(f.base, 'tools'), calls: string[] = [];
  mkdirSync(join(f.root, 'agent-browser')); writeFileSync(file, 'edited by hand');
  const service = new FirstRunSkills({ ...f, run: async (command, args) => {
    calls.push(command);
    if (command === 'npm') { writeFileSync(join(tools, args.at(-1)!), '#!/bin/sh\n', { mode: 0o700 }); return ''; }
    const name = args[args.indexOf('--skill') + 1]!;
    mkdirSync(join(f.root, name), { recursive: true }); writeFileSync(join(f.root, name, 'reference.md'), 'half');
    throw new FirstRunCommandFailure('exit');
  } });
  t.after(() => service.close());
  const read = async () => (await service.status()).skills.find(skill => skill.name === 'agent-browser')!;
  service.install({ press: 'connect', names: ['agent-browser'] });
  assert.equal((await settled(service)).job!.items[0]!.state, 'done');
  assert.deepEqual([(await read()).claudeLink, readFileSync(file, 'utf8'), calls], ['ok', 'edited by hand', []]);
  // Without its command it reads as not installed, though its files are there.
  rmSync(join(tools, 'agent-browser')); assert.equal((await read()).installed, false);
  service.install({ press: 'install', names: ['agent-browser'] });
  assert.equal((await settled(service)).job!.items[0]!.state, 'done');
  assert.deepEqual([(await read()).installed, readFileSync(file, 'utf8'), calls], [true, 'edited by hand', ['npm']]);
  service.install({ press: 'install', names: ['agent-desktop'] });
  assert.equal((await settled(service)).job!.items[0]!.state, 'failed');
  assert.equal(lstatSync(join(f.root, 'agent-desktop'), { throwIfNoEntry: false }), undefined);
  // A folder without SKILL.md is not a skill, but what is in it is still the person's.
  const names = ['agent-desktop', 'alpacawork-betterquality'] as const, notes = names.map(name => join(f.root, name, 'notes.md'));
  for (const [at, name] of names.entries()) { mkdirSync(join(f.root, name)); writeFileSync(notes[at]!, 'mine'); }
  service.install({ press: 'install', names: [...names] });
  assert.deepEqual((await settled(service)).job!.items.map(item => item.state === 'failed' && item.reason), ['folder_in_use', 'folder_in_use']);
  assert.deepEqual(notes.map(note => readFileSync(note, 'utf8')), ['mine', 'mine']);
});

test('a failure stays with its skill through a job on another, until a press on it ends well', async t => {
  const f = await fixture(t), failing = new Set(['agent-browser']);
  const service = new FirstRunSkills({ ...f, run: async (command, args) => {
    const name = args[args.indexOf('--skill') + 1]!;
    if (command !== 'npx') return '';
    if (failing.has(name)) throw new FirstRunCommandFailure('exit');
    mkdirSync(join(f.root, name), { recursive: true }); writeFileSync(join(f.root, name, 'SKILL.md'), name);
    return '';
  } });
  t.after(() => service.close());
  const failed = async () => (await settled(service)).skills.find(skill => skill.name === 'agent-browser')!.failed;
  service.install({ press: 'install', names: ['agent-browser'] });
  assert.deepEqual(await failed(), { press: 'install', reason: 'npm' });
  service.install({ press: 'install', names: ['agent-desktop'] });
  assert.deepEqual(await failed(), { press: 'install', reason: 'npm' });
  failing.clear();
  service.install({ press: 'install', names: ['agent-browser'] });
  assert.equal(await failed(), null);
});

test('removing a skill deletes its folder and link, and no update puts a bundled one back; a command it drives stays', async t => {
  const f = await fixture(t), tool = join(f.base, 'tools/agent-browser'); mkdirSync(join(f.home, '.claude'));
  const service = new FirstRunSkills({ ...f, run: async (command, args) => {
    if (command === 'npx') { const at = join(f.root, args[args.indexOf('--skill') + 1]!); mkdirSync(at, { recursive: true }); writeFileSync(join(at, 'SKILL.md'), 'external'); }
    return '';
  } });
  t.after(() => service.close());
  const names = ['alpacawork-betterquality', 'agent-browser'] as const;
  service.install({ press: 'install', names }); await settled(service);
  for (const name of names) assert.ok(lstatSync(join(f.home, '.claude/skills', name)).isSymbolicLink());

  service.install({ press: 'remove', names });
  const removed = await settled(service);
  assert.ok(removed.job!.items.every(item => item.state === 'done'));
  for (const name of names) {
    assert.equal(removed.skills.find(skill => skill.name === name)!.installed, false);
    for (const path of [join(f.root, name), join(f.home, '.claude/skills', name)]) assert.equal(lstatSync(path, { throwIfNoEntry: false }), undefined);
  }
  assert.ok(lstatSync(tool).isFile());
  assert.deepEqual(new InstalledSkillsStore(f.root).read()!.receipt.skills.map(skill => skill.name), ['alpacawork'], 'an update places only what the record lists');
});

test('removing a skill linked from a working copy, or named by something else in the Claude folder, leaves that content alone', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), copy = join(f.base, 'working-copy'), own = join(f.home, '.claude/skills/alpacawork-betterquality');
  for (const path of [copy, own]) { mkdirSync(path, { recursive: true }); writeFileSync(join(path, 'SKILL.md'), 'mine'); }
  symlinkSync(copy, join(f.root, 'alpacawork-betterquality'));
  const service = new FirstRunSkills(f); t.after(() => service.close());
  service.install({ press: 'remove', names: ['alpacawork-betterquality'] });
  assert.equal((await settled(service)).job!.items[0]!.state, 'done');
  assert.equal(lstatSync(join(f.root, 'alpacawork-betterquality'), { throwIfNoEntry: false }), undefined);
  for (const path of [copy, own]) assert.equal(readFileSync(join(path, 'SKILL.md'), 'utf8'), 'mine');
});
