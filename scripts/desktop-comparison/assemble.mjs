// Build a self-contained, synthetic comparison kit from the checked-out sources.
import { createRequire } from 'node:module';
import { cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join, relative } from 'node:path';
import { createServer } from 'vite';

const [, , output] = process.argv;
const kit = join(realpathSync(dirname(output)), basename(output));
const root = process.cwd();
const runtime = join(kit, 'Runtime');
const backend = join(runtime, 'server');
const desktop = join(root, 'apps/desktop');
const electronBinary = createRequire(join(desktop, 'package.json'))('electron');
const electronApp = dirname(dirname(dirname(electronBinary)));

mkdirSync(runtime, { recursive: true });
execFileSync('/usr/bin/ditto', [electronApp, join(runtime, 'Electron.app')]);
execFileSync('/usr/bin/ditto', [process.execPath, join(runtime, 'node')]);
const notices = join(runtime, 'notices');
mkdirSync(notices);
cpSync(join(dirname(electronApp), 'LICENSE'), join(notices, 'Electron-LICENSE'));
cpSync(join(dirname(electronApp), 'LICENSES.chromium.html'), join(notices, 'LICENSES.chromium.html'));
cpSync(join(dirname(dirname(process.execPath)), 'LICENSE'), join(notices, 'Node-LICENSE'));

const electronSource = join(runtime, 'electron-source');
mkdirSync(electronSource);
for (const part of ['electron', 'src']) cpSync(join(desktop, part), join(electronSource, part), { recursive: true });
writeFileSync(join(electronSource, 'package.json'), JSON.stringify({
  name: 'alpacawork-electron-comparison', type: 'module', main: 'entry.mjs',
}));
writeFileSync(join(electronSource, 'entry.mjs'), `import { app } from 'electron';
app.setPath('userData', process.env.ALPACA_COMPARISON_PROFILE);
app.setPath('sessionData', process.env.ALPACA_COMPARISON_PROFILE);
// The comparison server is spawned locally on 127.0.0.1.
app.commandLine.appendSwitch('no-proxy-server');
if (process.env.ALPACA_COMPARISON_SMOKE === '1') {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('did-start-navigation', (_navigation, url, _sameDocument, mainFrame) => {
      if (mainFrame) console.log('Electron starting navigation:', url);
    });
    contents.on('render-process-gone', (_event, details) => console.error('Electron renderer exited:', details));
    contents.on('did-navigate', (_navigation, url) => console.log('Electron navigated:', url));
    contents.on('did-fail-load', (_navigation, code, description, url, mainFrame) => {
      if (mainFrame) console.error('Electron navigation failed:', code, description, url);
    });
    contents.on('did-finish-load', () => console.log('Electron loaded:', contents.getURL()));
    contents.once('did-start-navigation', (_navigation, address) => {
      if (!address.startsWith('http://127.0.0.1:')) return;
      const identity = new URL('/api/identity', address);
      contents.session.fetch(identity.href, { signal: AbortSignal.timeout(8_000) })
        .then(response => console.log('Electron browser session identity HTTP status:', response.status))
        .catch(error => console.error('Electron browser session identity request failed:', error));
    });
  });
}
await import('./electron/main.js');
`);

for (const path of ['apps/backend/dist', 'apps/backend/public', 'LICENSE']) {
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
