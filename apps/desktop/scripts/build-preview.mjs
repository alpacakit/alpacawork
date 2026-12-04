import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const desktop = fileURLToPath(new URL('../', import.meta.url));
const node = JSON.parse(await readFile(new URL('../node-runtime.json', import.meta.url), 'utf8'));
const platform = `${process.platform}-${process.arch}`;
const target = {
  'darwin-arm64': { closure: 'darwin-arm64', bundle: 'app' },
  'linux-x64': { closure: 'linux-x64-glibc', bundle: 'deb' },
}[platform];
const digest = node.archives[platform];
if (!target || !digest || (process.platform === 'linux' && !process.report.getReport().header.glibcVersionRuntime)) {
  throw new Error('Local setup bundles require macOS arm64 or Linux x64 with glibc.');
}
const args = process.argv.slice(2);
if (args.some(arg => arg !== '--debug')) throw new Error('Usage: pnpm build:preview [--debug]');

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
if (git('status', '--porcelain', '--untracked-files=no')) {
  throw new Error('Commit tracked changes before building the app and server from the same revision.');
}

const source = git('rev-parse', 'HEAD');
const scratch = await mkdtemp(join(tmpdir(), 'alpacawork-desktop-bundle-'));
const nodeArchive = join(scratch, 'node.tar.gz');
const download = `https://nodejs.org/dist/v${node.version}/node-v${node.version}-${platform}.tar.gz`;
const run = (command, args, cwd = root) => execFileSync(command, args, { cwd, stdio: 'inherit' });
try {
  run('curl', [
    '--disable', '--fail', '--silent', '--show-error', '--proto', '=https',
    '--connect-timeout', '15', '--max-time', '180', '--max-filesize', '100000000',
    '--output', nodeArchive, download,
  ]);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(nodeArchive)) hash.update(chunk);
  if (hash.digest('hex') !== digest) throw new Error('The Node.js archive does not match the pinned SHA-256.');

  run('pnpm', ['build:packages']);
  run('pnpm', ['--filter', '@alpacawork/backend', 'build']);
  const { packRelease } = await import('../../backend/test-dist/release/package.js');
  const { tarball } = await packRelease({
    repo: root,
    releases: join(scratch, 'releases'),
    output: join(scratch, 'package'),
    ref: source,
    name: 'alpacawork',
    targets: [target.closure],
    say: console.log,
  });

  if (git('rev-parse', 'HEAD') !== source || git('status', '--porcelain', '--untracked-files=no')) {
    throw new Error('The checkout changed while the server was being built.');
  }
  const config = join(scratch, 'tauri.json');
  await writeFile(config, JSON.stringify({
    bundle: {
      resources: {
        [nodeArchive]: 'desktop-node.tar.gz',
        [tarball]: 'desktop-server.tgz',
      },
    },
  }));
  run('tauri', ['build', '--bundles', target.bundle, '--config', config, ...args], desktop);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
