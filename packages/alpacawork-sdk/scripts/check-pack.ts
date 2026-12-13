/**
 * Installs the packed tarball into an empty project and checks that it imports, exposes only the public values and
 * type-checks a strict consumer. Run by the SDK release workflow only, on Node.js 22 and 24.
 * Usage: node packages/alpacawork-sdk/scripts/check-pack.ts --tarball <file.tgz>
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
    'AlpacaworkApiError', 'AlpacaworkClient', 'AlpacaworkConnectionError', 'AlpacaworkRequestError',
    'AlpacaworkUnconfirmedWriteError', 'sendHook',
  ];
  if (exported.trim() !== JSON.stringify(values)) fail('Unexpected exports: ' + exported);

  writeFileSync(join(project, 'consumer.ts'), `
import { AlpacaworkClient, AlpacaworkUnconfirmedWriteError, sendHook } from '@alpacakit/alpacawork-sdk';

const client = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });
const hook = 'http://127.0.0.1:5499/hooks/' + 'a'.repeat(43);
async function use() {
  const sent = await client.automations.signal({ automation: 'A1', key: 'k', data: { status: 'failed' } });
  const { runs } = await client.automations.runs.list({ automation: 'A1', limit: 20 });
  const { run } = await client.automations.runs.get({ automation: 'A1', number: runs[0]!.number });
  await client.automations.runs.stop({ automation: 'A1', number: run.number, expectedRunVersion: run.version });
  await client.automations.get({ automation: 'A1' });
  await client.automations.list({ under: 'P1' });
  await sendHook({ url: hook, key: 'k', data: { status: 'failed' } });
  // @ts-expect-error data must be a JSON value
  await sendHook({ url: hook, key: 'k', data: () => 1 });
  // @ts-expect-error automation is required
  await client.automations.get({});
  try { await client.automations.signal({ automation: 'A1' }); }
  catch (error) {
    if (error instanceof AlpacaworkUnconfirmedWriteError) console.log(error.operationId, error.cause.retry);
  }
  return sent.receipt.status;
}
void use;
`);
  writeFileSync(join(project, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true,
      noEmit: true, skipLibCheck: false, lib: ['ES2022', 'DOM'],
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
