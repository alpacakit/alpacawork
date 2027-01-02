// Usage: node pack-fixtures.mjs <output folder> [package name]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PACKAGE_TARGETS } from '../../../packages/core/dist/platform/targets.js';

const output = resolve(process.argv[2]);
const built = process.cwd();
const stage = mkdtempSync(join(tmpdir(), 'aw-windows-pack-'));
const generated = ['SOURCE', 'FORMAT', 'SCHEMA.json'];
const originals = generated.map(path => existsSync(path) ? readFileSync(path) : null);
const backend = name => join(built, 'apps/backend/dist', name + '.js');
const run = (file, args) => execFileSync(file, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
const assemble = input => run(process.execPath, [backend('release/distribution'), JSON.stringify(input)]);
const name = process.argv[3] ?? 'alpacawork-windows-fixture';
try {
  mkdirSync(output, { recursive: true });
  writeFileSync('FORMAT', run(process.execPath, [backend('storage-format')]));
  writeFileSync('SCHEMA.json', run(process.execPath, [backend('schema-manifest')]));
  for (const [i, version] of ['0.0.1', '0.0.2'].entries()) {
    const source = createHash('sha1').update(process.env.GITHUB_SHA ?? 'windows-fixture').update(version).digest('hex');
    const expected = { source, edition: 'production', targets: i === 0 ? ['win32-x64'] : PACKAGE_TARGETS };
    writeFileSync('SOURCE', source + '\n');
    const image = join(stage, 'image-' + i), release = join(stage, 'release-' + i);
    assemble({ operation: 'assemble', source: built, destination: image, expected });
    assemble({ operation: 'copy', source: image, destination: release, expected, name, version });
    run('npm', ['pack', release, '--offline', '--ignore-scripts', '--pack-destination', output]);
    const file = `${name}-${version}.tgz`;
    const manifest = JSON.parse(readFileSync(join(release, 'package.json'), 'utf8'));
    const integrity = 'sha512-' + createHash('sha512').update(readFileSync(join(output, file))).digest('base64');
    writeFileSync(join(output, version + '.json'), JSON.stringify({ file, manifest, integrity }) + '\n');
    rmSync(image, { recursive: true });
    rmSync(release, { recursive: true });
  }
} finally {
  for (const [index, path] of generated.entries()) {
    if (originals[index] === null) rmSync(path, { force: true });
    else writeFileSync(path, originals[index]);
  }
  rmSync(stage, { recursive: true, force: true });
}
