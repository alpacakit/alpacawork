import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { appendFileSync, existsSync, openSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { platform } from './dist/index.js';

const [action, path, extra] = process.argv.slice(2);
const write = value => writeFileSync(path, value);
if (action === 'lock') {
  const fd = openSync(path, 'r+');
  const locked = extra === 'shared' ? platform.files.trySharedLock(fd) : platform.files.tryLock(fd);
  process.send({ locked });
  setInterval(() => {}, 1000);
} else if (action === 'manager') {
  if (extra) {
    writeFileSync(extra + '.entered', 'ready to claim');
    while (!existsSync(extra)) await delay(5);
  }
  await platform.run.receiveManagerLock();
  write('owned');
  setInterval(() => {}, 1000);
} else if (action === 'tree' || action === 'child') {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), action === 'tree' ? 'child' : 'grandchild', path],
    { detached: true, windowsHide: true, stdio: 'ignore' });
  child.unref();
  if (action === 'tree') {
    process.stdin.resume();
    process.stdin.once('end', () => writeFileSync(path + '.requested', 'EOF'));
  }
  writeFileSync(path + '.' + action, String(process.pid));
  setInterval(() => {}, 1000);
} else if (action === 'grandchild') {
  writeFileSync(path + '.' + action, String(process.pid));
  setInterval(() => {}, 1000);
} else if (action === 'share') {
  const require = createRequire(import.meta.url);
  const kernel = require('koffi').load('kernel32.dll');
  const open = kernel.func('intptr_t CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, intptr_t)');
  const close = kernel.func('int CloseHandle(intptr_t)');
  const handle = open(path, 0x80000000, 1, null, 3, 0x80, 0);
  if (handle === -1 || handle === -1n) throw new Error('Cannot open the sharing fixture');
  process.send('locked');
  const timer = setInterval(() => {
    if (!existsSync(path + '.release')) return;
    clearInterval(timer);
    setTimeout(() => {
      if (!close(handle)) throw new Error('Cannot release the sharing fixture');
      process.disconnect();
    }, 350);
  }, 10);
} else if (action === 'service') {
  const unsubscribe = platform.service.onStop(() => {
    writeFileSync(path + '.drained', 'drained');
    unsubscribe(true);
    clearInterval(keepAlive);
  }, extra);
  const keepAlive = setInterval(() => {}, 1000);
  const failed = path + '.failed';
  appendFileSync(path, String(process.pid) + '\n');
  if (process.send) process.send('listening');
  if (process.env.FAIL_SERVICE === 'always' || (process.env.FAIL_SERVICE === 'once' && !existsSync(failed))) {
    writeFileSync(failed, 'crashed');
    setTimeout(() => process.exit(17), 300);
  }
} else {
  throw new Error(`Unexpected fixture action: ${action}`);
}
