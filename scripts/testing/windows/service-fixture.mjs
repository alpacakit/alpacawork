import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { platform } from './dist/index.js';

const kit = dirname(fileURLToPath(import.meta.url));
export function serviceFixture(directory, path) {
  const releases = join(directory, 'releases');
  const release = name => {
    const target = join(releases, name);
    mkdirSync(target, { recursive: true });
    copyFileSync(join(kit, 'dist', 'platform', 'windows-service-launcher.mjs'),
      join(target, 'windows-service-launcher.mjs'));
    platform.files.linkDirectory(join(kit, 'node_modules'), join(target, 'node_modules'));
    writeFileSync(join(target, 'fixture.mjs'), `import ${JSON.stringify(pathToFileURL(join(kit, 'fixture.mjs')).href)};\n`);
    platform.files.releasePointer.write(join(releases, 'current'), name);
    return join(target, 'fixture.mjs');
  };
  const initial = release('first');
  return { release, initial, args: ['--', join(releases, 'current', 'fixture.mjs'), 'service', path],
    environment: { HOME: platform.user.home(), PATH: kit, XDG_CONFIG_HOME: directory, ALPACAWORK_MANAGED_RELEASES: releases } };
}
