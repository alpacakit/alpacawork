/**
 * Installs the packed tarball into an empty project and checks that it imports, exposes only the public values and
 * type-checks a strict consumer. Run by the SDK release workflow only, on Node.js 22 and 24.
 * Usage: node packages/alpacawork-sdk/scripts/check-pack.ts --tarball <file.tgz>
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function fail(message: string): never {
  throw new Error(message);
}

const index = process.argv.indexOf('--tarball');
const tarball = index < 0 ? undefined : process.argv[index + 1];
if (!tarball) fail('Usage: node packages/alpacawork-sdk/scripts/check-pack.ts --tarball <file.tgz>');

const root = fileURLToPath(new URL('../../../', import.meta.url));
const project = mkdtempSync(join(tmpdir(), 'alpacawork-sdk-pack-'));

try {
  writeFileSync(join(project, 'package.json'), JSON.stringify({
    name: 'alpacawork-sdk-pack-check', private: true, type: 'module',
  }, null, 2));
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball], {
    cwd: project, stdio: 'inherit', env: { ...process.env, npm_config_update_notifier: 'false' },
  });

  const packages = readdirSync(join(project, 'node_modules')).filter(name => !name.startsWith('.'));
  if (packages.length !== 1 || packages[0] !== '@alpacakit')
    fail('The installed tree has packages other than @alpacakit: ' + packages.join(', '));
  const scope = readdirSync(join(project, 'node_modules', '@alpacakit'));
  if (scope.length !== 1 || scope[0] !== 'alpacawork-sdk')
    fail('The installed scope has packages other than alpacawork-sdk: ' + scope.join(', '));

  const exported = execFileSync(process.execPath, ['--input-type=module', '-e',
    "import('@alpacakit/alpacawork-sdk').then(module => process.stdout.write(JSON.stringify(Object.keys(module).sort())))",
  ], { cwd: project, encoding: 'utf8' });
  const values = [
    'AlpacaworkClient', 'AlpacaworkError', 'sendHook',
  ];
  if (exported.trim() !== JSON.stringify(values)) fail('Unexpected exports: ' + exported);

  const dist = join(project, 'node_modules', '@alpacakit', 'alpacawork-sdk', 'dist');
  for (const name of readdirSync(dist).filter(entry => entry.endsWith('.js') || entry.endsWith('.d.ts'))) {
    const source = readFileSync(join(dist, name), 'utf8');
    for (const match of source.matchAll(/(?:from\s+|import\s*\(\s*)['"](\.[^'"]*)['"]/g)) {
      if (!match[1]!.endsWith('.js')) fail(`${name} has a relative import without .js: ${match[1]}`);
    }
  }

  writeFileSync(join(project, 'consumer.ts'), `
import { AlpacaworkClient, AlpacaworkError, sendHook } from '@alpacakit/alpacawork-sdk';

const client = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });
const hook = 'http://127.0.0.1:5499/hooks/' + 'a'.repeat(43);
async function use() {
  const sent = await client.automations.signal({ automationId: 'A1', key: 'k', data: { status: 'failed' } });
  if (sent.receipt.status === 'skipped') {
    const reason: string = sent.receipt.reasonKind;
    console.log(reason);
  } else {
    const noReason: null = sent.receipt.reasonKind;
    console.log(noReason);
  }
  console.log(sent.receipt.runNumber);
  const { runs } = await client.automations.runs.list({ automationId: 'A1', limit: 20 });
  const { run } = await client.automations.runs.get({ automationId: 'A1', runNumber: runs[0]!.number });
  await client.automations.runs.stop({ automationId: 'A1', runNumber: run.number, expectedRunVersion: run.version });
  const waitedRun = await client.automations.runs.wait({ automationId: 'A1', runNumber: run.number }, { timeoutMs: 60_000 });
  console.log(waitedRun.run.state);
  // @ts-expect-error timeoutMs is required for automations.runs.wait
  await client.automations.runs.wait({ automationId: 'A1', runNumber: run.number }, {});
  const cursor: string | undefined = undefined;
  await client.automations.runs.list({ cursor });
  const timeoutMs: number | undefined = undefined;
  const fetchOption: typeof globalThis.fetch | undefined = undefined;
  const optional = new AlpacaworkClient({ server: 'http://127.0.0.1:5499', timeoutMs, fetch: fetchOption });
  await optional.automations.runs.list({}, { timeoutMs, abortSignal: undefined });
  await optional.tasks.create({ projectId: 'P1', title: 'T' }, { opId: undefined, timeoutMs, abortSignal: undefined });
  await optional.automations.get({ automationId: 'A1' });
  await client.automations.list({ projectId: 'P1' });
  const fallbackAi = [{ agent: 'claude' }, { agent: 'codex' }] as const;
  const created = await client.tasks.createAndRequest(
    { projectId: 'P1', title: 'Check build', instruction: 'Inspect', ai: fallbackAi },
    { opId: 'op-1' },
  );
  // @ts-expect-error external SDK ai must be an Ai object or array, not an automation AI name
  await client.tasks.request({ taskId: created.taskId, instruction: 'Inspect', ai: 'worker' });
  const waited = await client.tasks.wait({ taskId: created.taskId }, { timeoutMs: 60_000 });
  await optional.tasks.wait({ taskId: created.taskId }, { timeoutMs: 60_000, abortSignal: undefined });
  if (waited.task.lastRun) {
    const detail = await client.runs.get({ runId: waited.task.lastRun.id });
    if (detail.run.replyStatus === 'present') {
      const reply: string = detail.run.reply;
      console.log(reply);
    } else {
      const noReply: null = detail.run.reply;
      console.log(noReply);
    }
  }
  await sendHook({ url: hook, key: 'k', data: { status: 'failed' } }, {
    fetch: fetchOption, timeoutMs, abortSignal: undefined,
  });
  // @ts-expect-error data must be a JSON value
  await sendHook({ url: hook, key: 'k', data: () => 1 });
  // @ts-expect-error automationId is required
  await client.automations.get({});
  // @ts-expect-error timeoutMs is required for tasks.wait
  await client.tasks.wait({ taskId: created.taskId }, {});
  try { await client.automations.signal({ automationId: 'A1' }); }
  catch (error) {
    if (error instanceof AlpacaworkError) console.log(error.code, error.operation, error.opId, error.detail);
  }
  return sent.receipt.status;
}
void use;
`);
  writeFileSync(join(project, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true,
      exactOptionalPropertyTypes: true, noEmit: true, skipLibCheck: false, lib: ['ES2022', 'DOM'],
    },
    include: ['consumer.ts'],
  }, null, 2));
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', project], {
    cwd: project, stdio: 'inherit',
  });
  process.stdout.write(`check-pack: ${process.version} passed\n`);
} finally {
  rmSync(project, { recursive: true, force: true });
}
