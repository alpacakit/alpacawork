// Build a self-contained, synthetic comparison kit from the checked-out sources.
import { createRequire } from 'node:module';
import { cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join, relative } from 'node:path';
import { createServer } from 'vite';
import { createOriginal, copyWorkspace, profiles } from '../dev-fixtures/fixture.ts';

const [output, tauriApp] = process.argv.slice(2);
const kit = join(realpathSync(dirname(output)), basename(output));
const root = process.cwd();
const runtime = join(kit, 'Runtime');
const backend = join(runtime, 'server');
const desktop = join(root, 'apps/desktop');
const electronBinary = createRequire(join(desktop, 'package.json'))('electron');
const electronApp = dirname(dirname(dirname(electronBinary)));

mkdirSync(runtime, { recursive: true });
for (const [from, to] of [[electronApp, 'Electron.app'], [tauriApp, 'Tauri Comparison.app']]) {
  execFileSync('/usr/bin/ditto', [from, join(runtime, to)]);
}
execFileSync('/usr/bin/ditto', [process.execPath, join(runtime, 'node')]);

const electronSource = join(runtime, 'electron-source');
mkdirSync(electronSource);
for (const part of ['electron', 'src']) cpSync(join(desktop, part), join(electronSource, part), { recursive: true });
writeFileSync(join(electronSource, 'package.json'), JSON.stringify({
  name: 'alpacawork-electron-comparison', type: 'module', main: 'entry.mjs',
}));
writeFileSync(join(electronSource, 'entry.mjs'), `import { app } from 'electron';
app.setPath('userData', process.env.ALPACA_COMPARISON_PROFILE);
app.setPath('sessionData', process.env.ALPACA_COMPARISON_PROFILE);
await import('./electron/main.js');
`);

for (const path of ['apps/backend/dist', 'apps/backend/public', 'LICENSE', 'FORMAT', 'SCHEMA.json']) {
  cpSync(join(root, path), join(backend, path), { recursive: true });
}
const { version } = createRequire(import.meta.url)(join(root, 'package.json'));
writeFileSync(join(backend, 'package.json'), JSON.stringify({ name: 'alpacawork', version, type: 'module' }));
const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false } });
try {
  const { runtimeClosure, checkNative } = await vite.ssrLoadModule('/apps/backend/src/release/package-closure.ts');
  runtimeClosure(root, backend, ['darwin-arm64']);
  checkNative(backend, ['darwin-arm64']);
} finally {
  await vite.close();
}

const original = createOriginal(profiles.perf, join(dirname(kit), 'comparison-fixture-cache'));
const workspace = join(dirname(kit), 'comparison-fixture-copy');
copyWorkspace(original.root, workspace);
for (const path of ['.alpacawork/alpacawork.sqlite', 'config.yaml']) {
  cpSync(join(workspace, path), join(runtime, 'fixture', path));
}
cpSync(new URL('./launch.mjs', import.meta.url), join(runtime, 'launch.mjs'));
for (const [label, engine] of [['Electron', 'electron'], ['Tauri', 'tauri']]) {
  writeFileSync(join(kit, `Open ${label}.command`), `#!/bin/bash
set -e
cd -- "$(dirname -- "$0")/Runtime"
./node launch.mjs ${engine} "$@"
`, { mode: 0o755 });
}
writeFileSync(join(kit, 'Versions.txt'), [
  `Electron source: ${process.env.ELECTRON_SOURCE}`,
  `Tauri source: ${process.env.TAURI_SOURCE}`,
  `Kit source: ${execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()}`,
  'Data: synthetic-v1, perf profile',
].join('\n') + '\n');
console.log(`Assembled ${relative(root, kit)}`);
