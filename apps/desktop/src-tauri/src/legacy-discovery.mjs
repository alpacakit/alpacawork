// The verified connection record also exists in releases without the local
// workspace URL command. This adapter reads its published loopback protocol.
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[1];
try {
  const file = join(root, '.alpacawork', 'connection.json');
  const read = () => readFileSync(file, 'utf8');
  const before = read();
  const { url, generation } = JSON.parse(before);
  if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(url) ||
      typeof generation !== 'string' || !/^[\da-f-]{36}$/i.test(generation)) process.exit(1);
  const response = await fetch(new URL('/api/identity', url), {
    signal: AbortSignal.timeout(1500), redirect: 'error',
  });
  if (!response.ok) process.exit(1);
  const live = await response.json();
  if (live.generation !== generation || realpathSync(live.root) !== realpathSync(root) || read() !== before) process.exit(1);
  console.log(url);
} catch {
  process.exitCode = 1;
}
