import { packager } from '@electron/packager';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (process.platform !== 'linux' || process.arch !== 'x64') {
  throw new Error('This package command builds the Linux x64 comparison bundle.');
}

const desktop = resolve(import.meta.dirname, '..');
const out = resolve(process.argv[2] ?? 'out');
const metadata = JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8'));
const stage = await mkdtemp(join(tmpdir(), 'alpacawork-desktop-package-'));
try {
  await writeFile(join(stage, 'package.json'), JSON.stringify({
    name: 'alpacawork-electron', type: 'module', version: metadata.version, main: metadata.main,
  }));
  for (const directory of ['electron', 'src', 'installers']) {
    await cp(join(desktop, directory), join(stage, directory), { recursive: true });
  }
  await rm(join(stage, 'electron', 'package.js'));
  await mkdir(out, { recursive: true });
  const paths = await packager({
    dir: stage,
    out,
    platform: 'linux',
    arch: 'x64',
    electronVersion: metadata.devDependencies.electron,
    asar: false,
  });
  for (const path of paths) console.log(path);
} finally {
  await rm(stage, { recursive: true, force: true });
}
