import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { agentSettingSchemaFor, type AgentSetting, type AgentAvailability } from '@alpacawork/contract';
import { defaultAgentSetting } from './helpers/agent-settings.ts';
import { AGENT_ADAPTERS, optionsBase } from '@alpacawork/contract/agent-adapters';
import { inspectAgent, inspectAgents, commandPrefix } from '@alpacawork/backend/test-dist/agents/availability.js';
import { initialAgentsTemplate, parseAgentsSettings, launchSnapshot, coordinatorLaunchSnapshot } from '@alpacawork/backend/test-dist/agents-settings.js';
import { inspectSetupAgents } from '@alpacawork/backend/test-dist/installation/setup-ai.js';
import { launchArgv } from '@alpacawork/backend/test-dist/runs/launch-agent.js';

import { syntheticStatusBridge } from './helpers/agent-inspection.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'agent-availability-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin'); mkdirSync(bin);
  const script = (name: string, status: number) => {
    const path = join(bin, name);
    writeFileSync(path, `#!${process.execPath}\nif(process.argv[2]==='--version')console.log('synthetic 1');else if(process.argv.slice(2).join(' ')==='login status'||process.argv.slice(2).join(' ')==='auth status')process.exit(${status});else process.exit(99);\n`, { mode: 0o700 });
    return path;
  };
  return { root, bin, script, environment: { cwd: root, env: { PATH: bin, HOME: root }, bridge: syntheticStatusBridge(root) } };
}
test('creation lists only confirmed sign-in; signed-out and uncheckable executables are left to the setup screen', async t => {
  const f = fixture(t); f.script('claude', 0); f.script('codex', 1); f.script('grok', 0); f.script('agy', 0); f.script('opencode', 0);
  const agents = await inspectSetupAgents(f.environment);
  assert.deepEqual(agents.map(a => [a.id, a.status]), [
    ['claude', 'ready'], ['codex', 'signed_out'], ['agy', 'unknown'], ['grok', 'unknown'], ['opencode', 'unknown'],
  ]);
  const settings = parseAgentsSettings(initialAgentsTemplate(agents));
  assert.deepEqual((Object.entries(settings.agents) as [string, AgentSetting][]).map(([name, agent]) => [name, agent.enabled !== false]), [['claude', true]]);
  f.script('codex', 42);
  assert.equal((await inspectAgent('codex', undefined, f.environment)).status, 'unknown');
});
test('each agent says in its own way whether it is signed in, and the command that signs it in', async t => {
  const f = fixture(t);
  // What each CLI prints, and its exit code, in the two states; `null` prints nothing.
  const says = {
    claude: { args: 'auth status', signedOut: [null, 1], ready: [null, 0], signIn: 'claude auth login' },
    codex: { args: 'login status', signedOut: ['Not logged in', 1], ready: ['Logged in using ChatGPT', 0], signIn: 'codex login' },
    agy: { args: 'login --status', signedOut: ["Error: not signed in; run 'agy login' to sign in", 1], ready: ['Signed in', 0], signIn: 'agy login' },
    grok: { args: 'models', signedOut: ['You are not authenticated.', 0], ready: ['You are logged in with grok.com.', 0], signIn: 'grok login' },
    pi: { args: '--list-models', signedOut: ['No models available. Use /login to log into a provider.', 0], ready: ['provider  model', 0], signIn: 'pi' },
  } as const;
  for (const [id, { args, signIn, ...states }] of Object.entries(says) as [keyof typeof says, typeof says[keyof typeof says]][]) {
    const answer = ([text, status]: readonly [string | null, number]) => writeFileSync(join(f.bin, id), `#!${process.execPath}
if (process.argv[2] === '--version') console.log('synthetic 1');
else if (process.argv.slice(2).join(' ') === ${JSON.stringify(args)}) { ${text === null ? '' : `console.error(${JSON.stringify(text)});`} process.exitCode = ${status}; }
else process.exitCode = 99;\n`, { mode: 0o700 });
    for (const [state, status] of [['signedOut', 'signed_out'], ['ready', 'ready']] as const) {
      answer(states[state]);
      const observed = await inspectAgent(id, undefined, f.environment);
      assert.deepEqual([id, observed.status, observed.nextAction], [id, status, signIn]);
    }
    answer(['Could not reach the server', 70]);
    assert.equal((await inspectAgent(id, undefined, f.environment)).status, 'unknown', id);
  }
  f.script('opencode', 0);
  const openCode = await inspectAgent('opencode', undefined, f.environment);
  assert.deepEqual([openCode.status, openCode.nextAction], ['unknown', null], 'OpenCode works without a sign-in, so it has none to report');
});
test('the bundled Copilot, which has no command of its own, is asked through the bridge', async t => {
  const f = fixture(t), bridge = join(f.root, 'copilot-bridge.cjs');
  f.environment.bridge = [process.execPath, bridge];
  for (const [exitCode, status] of [[0, 'ready'], [1, 'signed_out'], [2, 'unknown']] as const) {
    writeFileSync(bridge, `if (process.argv.slice(2).join(' ') === 'copilot --auth-status') process.exitCode = ${exitCode}; else console.log('synthetic 1');`);
    const observed = await inspectAgent('copilot', undefined, f.environment);
    assert.deepEqual([observed.status, observed.nextAction], [status, 'gh auth login']);
  }
});
test("a sign-in check never starts a program the user wrote around pi, it asks the pi on the PATH instead", async t => {
  const f = fixture(t), log = join(f.root, 'asked'), wrapper = join(f.root, 'pi-local'), onPath = join(f.bin, 'pi');
  const pi = (path: string, models: string) => writeFileSync(path, `#!${process.execPath}
require('node:fs').appendFileSync(${JSON.stringify(log)}, [process.argv[1], ...process.argv.slice(2)].join(' ') + '\\n');
console.log(process.argv[2] === '--version' ? 'synthetic 1' : ${JSON.stringify(models)});\n`, { mode: 0o700 });
  const wrapped = { ...defaultAgentSetting('pi'), command: wrapper, adapter: 'pi' as const };
  const statuses = async () => {
    const { detected, availability } = await inspectAgents({ wrapped, pinned: { ...wrapped, command: onPath } }, f.environment);
    return [detected.pi.status, availability.pinned!.status, availability.wrapped!.status, availability.wrapped!.version];
  };
  pi(wrapper, 'provider  model');
  assert.deepEqual(await statuses(), ['not_found', 'not_found', 'unknown', 'synthetic 1'], 'no pi on the PATH to ask');
  pi(onPath, 'provider  model');
  assert.deepEqual(await statuses(), ['ready', 'ready', 'ready', 'synthetic 1']);
  pi(onPath, 'No models available');
  assert.deepEqual(await statuses(), ['signed_out', 'signed_out', 'unknown', 'synthetic 1'], 'the program may bring a key of its own');
  const asked = readFileSync(log, 'utf8').trim().split('\n');
  assert.deepEqual([...new Set(asked.filter(line => line.startsWith(wrapper)))], [`${wrapper} --version`]);
  assert.equal(asked.filter(line => line === `${onPath} --list-models`).length, 2, 'one question for all three in each inspection');
});
test('admission fixes native and bridge paths including restart; a missing explicit target cannot fall back', async t => {
  const f = fixture(t), native = f.script('claude', 0), external = f.script('codex', 0);
  const settings = parseAgentsSettings(initialAgentsTemplate(await inspectSetupAgents(f.environment)));
  const first = launchSnapshot(settings, 'codex', 'start', f.bin); assert.ok(first.ok);
  assert.deepEqual(first.launch.argv.slice(0, 4), ['alpacawork-agent', 'codex', '--command', external]);
  const resume = coordinatorLaunchSnapshot(settings, 'codex', 'resume', f.bin, {}, first.launch); assert.ok(resume.ok);
  assert.equal(launchSnapshot(settings, 'claude', 'start', f.bin).launch?.argv[0], native);
  const saved = structuredClone(first.launch);
  settings.agents.codex!.command = join(f.root, 'missing');
  const unavailable = launchSnapshot(settings, 'codex', 'start', f.bin); assert.ok(unavailable.ok);
  assert.deepEqual(unavailable.launch.argv.slice(0, 4), ['alpacawork-agent', 'codex', '--command', settings.agents.codex!.command]);
  assert.deepEqual(unavailable.launch.unavailableCommand, { path: settings.agents.codex!.command, detail: 'not_found' });
  assert.throws(() => coordinatorLaunchSnapshot(settings, 'codex', 'start', f.bin), /not found.*missing/i);
  assert.deepEqual(first.launch, saved);
  const observed = await inspectAgent('codex', settings.agents.codex, f.environment);
  assert.equal(observed.status, 'not_found'); assert.equal(observed.candidates[0]?.path, external);
  const literal = join(f.root, '{model}');
  assert.equal(launchArgv({ launch: { ...saved, argv: [...commandPrefix('codex', literal), '-o', '{result}'] }, session: null }, f.root)[3], literal);
});
test('configuration rejects relative paths, arguments and bundled commands independently of editable options', () => {
  assert.throws(() => parseAgentsSettings('agents:\n  codex:\n    command: relative\n'), /absolute executable path/);
  for (const [id, command] of [['codex', '/bin/codex --help'], ['copilot', '/bin/copilot']] as const)
    assert.equal(agentSettingSchemaFor(id).safeParse({ ...defaultAgentSetting(id), command }).success, false);
  assert.equal(agentSettingSchemaFor('codex').safeParse({ ...defaultAgentSetting('codex'), command: '/path with spaces/codex' }).success, true);
  assert.equal(agentSettingSchemaFor('codex').safeParse({ ...defaultAgentSetting('codex'), options: { base: optionsBase('codex'),
    start: '[--command /tmp/codex] ' + AGENT_ADAPTERS.codex.options.start, resume: AGENT_ADAPTERS.codex.options.resume } }).success, false);
});
test('the real bridge entry starts the supplied executable and rejects a missing path even with a PATH candidate', async t => {
  const f = fixture(t), explicit = join(f.root, 'chosen');
  writeFileSync(explicit, `#!${process.execPath}\nconsole.error('chosen executable started');process.exit(1);\n`, { mode: 0o700 });
  f.script('codex', 0);
  const cli = join(import.meta.dirname, '../apps/agent-cli/dist/cli.js');
  const run = (command: string) => spawnSync(process.execPath, [cli, 'codex', '--command', command], { input: '', encoding: 'utf8', env: { ...f.environment.env, CODEX_HOME: join(f.root, 'dedicated-codex') }, timeout: 5000 });
  assert.match(run(explicit).stderr, /chosen executable started/);
  const missing = run(join(f.root, 'missing'));
  assert.notEqual(missing.status, 0); assert.match(missing.stderr, /not found.*missing/i);
  assert.equal(AGENT_ADAPTERS.copilot.command, null);
});

test('one deadline bounds all hung targets, shares probes across profiles and reaps every child', async t => {
  const f = fixture(t), log = join(f.root, 'checks.jsonl');
  const source = `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(log)},JSON.stringify({pid:process.pid,argv:process.argv.slice(1)})+'\\n');setInterval(()=>{},1000);\n`;
  for (const { command } of Object.values(AGENT_ADAPTERS))
    if (command) writeFileSync(join(f.bin, command), source, { mode: 0o700 });
  const bridge = join(f.root, 'hung-bridge.cjs'); writeFileSync(bridge, source);
  f.environment.bridge = [process.execPath, bridge];
  const started = performance.now();
  const result = await inspectAgents({ first: { ...defaultAgentSetting('claude'), adapter: 'claude' },
    second: { ...defaultAgentSetting('claude'), adapter: 'claude' }, codex: defaultAgentSetting('codex') }, f.environment, 500);
  assert.ok(performance.now() - started < 2000, 'the whole check must not accumulate per-command waits');
  for (const agent of [...Object.values(result.detected), ...Object.values(result.availability)] as AgentAvailability[]) assert.equal(agent.status, 'unknown');
  const rows = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const keys = rows.map(row => JSON.stringify(row.argv));
  assert.equal(new Set(keys).size, keys.length, 'a target/operation is probed only once across detected and saved profiles');
  assert.ok(rows.length > 1, 'multiple real synthetic processes reached the deadline');
  for (const row of rows) assert.throws(() => process.kill(row.pid, 0), { code: 'ESRCH' });
});

/** Agents that write who started them, then answer at once or never. */
function reportingAgents(f: ReturnType<typeof fixture>, hang: boolean) {
  const log = join(f.root, 'started.jsonl');
  writeFileSync(log, '');
  for (const command of ['claude', 'codex']) writeFileSync(join(f.bin, command),
    `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(log)},JSON.stringify([process.pid,process.ppid])+'\\n');${hang ? 'setInterval(()=>{},1000)' : "console.log('synthetic 1')"};\n`, { mode: 0o700 });
  return () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as [pid: number, starter: number]);
}
const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };
/** A program whose starter is already gone reports the system's own process as its parent, so the starter is named apart. */
const allGone = (started: readonly [pid: number, starter: number][], starter: number) => gone(starter) && started.every(([pid]) => gone(pid));
async function until(condition: () => boolean, what: string) {
  for (const deadline = Date.now() + 10_000; !condition();) {
    assert.ok(Date.now() < deadline, what);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
test('one kept process starts every check, never the asking process; when it is lost or stuck the check fails, nothing is left and the next one works', async t => {
  const f = fixture(t);
  let started = reportingAgents(f, false);
  for (let i = 0; i < 2; i++) assert.equal((await inspectAgent('claude', undefined, f.environment)).version, 'synthetic 1');
  const [starter, ...others] = new Set(started().map(([, parent]) => parent));
  assert.deepEqual(others, []);
  assert.notEqual(starter, process.pid);

  for (const [signal, timeoutMs] of [['SIGKILL', 60_000], ['SIGSTOP', 500]] as const) {
    started = reportingAgents(f, true);
    const checking = inspectAgent('claude', undefined, f.environment, false, timeoutMs);
    await until(() => started().length > 0, 'the check did not start');
    const lost = started()[0]![1];
    process.kill(lost, signal);
    assert.equal((await checking).status, 'unknown');
    await until(() => allGone(started(), lost), `a process was left after ${signal}`);

    started = reportingAgents(f, false);
    assert.equal((await inspectAgent('claude', undefined, f.environment)).version, 'synthetic 1');
    assert.notEqual(started()[0]![1], lost);
  }
});
test('a check whose program leaves a process holding its output ends at the deadline without failing the check beside it', async t => {
  const f = fixture(t), log = join(f.root, 'left');
  writeFileSync(join(f.bin, 'claude'), `#!${process.execPath}
const left = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
require('node:fs').writeFileSync(${JSON.stringify(log)}, String(left.pid));setInterval(()=>{},1000);\n`, { mode: 0o700 });
  writeFileSync(join(f.bin, 'codex'), `#!${process.execPath}\nsetTimeout(()=>console.log('synthetic 1'),2500);\n`, { mode: 0o700 });
  const [left, beside] = await Promise.all([inspectAgent('claude', undefined, f.environment, false, 500), inspectAgent('codex', undefined, f.environment)]);
  process.kill(Number(readFileSync(log, 'utf8')), 'SIGKILL');
  assert.equal(left.status, 'unknown');
  assert.equal(beside.version, 'synthetic 1');
});
test('the starting process and what it started end with the process that asked', async t => {
  const f = fixture(t), started = reportingAgents(f, true);
  const module = new URL('../apps/backend/test-dist/agents/availability.js', import.meta.url).href;
  const ask = (before: string, timeoutMs: number) => {
    writeFileSync(join(f.root, 'started.jsonl'), '');
    const asking = spawn(process.execPath, ['--input-type=module', '-e',
      `${before}const {inspectAgent}=await import(${JSON.stringify(module)});await inspectAgent('claude',undefined,${JSON.stringify(f.environment)},false,${timeoutMs});`], { stdio: 'ignore', detached: true });
    t.after(() => asking.kill('SIGKILL'));
    return asking;
  };
  const killed = ask('', 60_000);
  await until(() => started().length > 0, 'the check did not start');
  const first = started()[0]![1];
  killed.kill('SIGKILL');
  await until(() => allGone(started(), first), 'a process outlived the one that asked');

  // A terminal's Ctrl-C reaches the whole process group; one that goes on after it still ends its check at the deadline.
  const interrupted = ask("process.on('SIGINT',()=>{});", 1500);
  await until(() => started().length > 0, 'the check did not start');
  const second = started()[0]![1];
  process.kill(-interrupted.pid!, 'SIGINT');
  await until(() => interrupted.exitCode === 0 && allGone(started(), second), 'a process outlived the deadline after Ctrl-C');
});
