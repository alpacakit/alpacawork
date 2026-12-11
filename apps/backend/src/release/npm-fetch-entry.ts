/** Stream the confirmed URL using the installation's npm authentication and transport configuration. */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const [npmCli, url, integrity, destination, limit, ...configArgs] = process.argv.slice(2) as
  [string, string, string, string, string, ...string[]];
const maxBytes = Number(limit);
const exceeded = new Error('download_limit');
let published = false;
try {
  // npm's public CLI cannot stream a confirmed tarball with its registry authentication and proxy rules
  // while we count and verify the bytes. Use the packages shipped with npm 11 (11.13.0 bundled with the minimum Node 24.16.0).
  const requireNpm = createRequire(npmCli);
  const Config = requireNpm('@npmcli/config') as new (options: object) => {
    load(): Promise<void>; validate(): unknown; flat: Record<string, unknown>;
  };
  const config = new Config({ ...requireNpm('@npmcli/config/lib/definitions'), npmPath: dirname(dirname(npmCli)),
    argv: [process.execPath, npmCli, ...configArgs], warn: false });
  await config.load();
  config.validate();
  const fetch = requireNpm('npm-registry-fetch') as (url: string, options: object) => Promise<{ body: Readable }>;
  // Authenticate for the tarball URL itself, preserving explicitly scoped credentials.
  const response = await fetch(url, { ...config.flat, registry: url, cache: undefined, integrity });
  const sha256 = createHash('sha256'), sha512 = createHash('sha512');
  let bytes = 0;
  const bound = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      if (bytes > maxBytes) { done(exceeded); return; }
      sha256.update(chunk); sha512.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline(response.body, bound, createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
  if (`sha512-${sha512.digest('base64')}` !== integrity) throw Object.assign(new Error('Integrity mismatch'), { code: 'EINTEGRITY' });
  published = true;
  process.stdout.write(JSON.stringify({ sha256: sha256.digest('hex'), bytes }));
} catch (error) {
  if (!published) await rm(destination, { force: true });
  const cause = error as { code?: unknown; statusCode?: unknown };
  if (error === exceeded) process.stdout.write(JSON.stringify({ error: 'download_limit' }));
  else {
    if (typeof cause.code === 'string' && /^E[A-Z0-9]+$/.test(cause.code))
      process.stdout.write(JSON.stringify({ error: { code: cause.code, statusCode: cause.statusCode } }));
    process.exitCode = 1;
  }
}
