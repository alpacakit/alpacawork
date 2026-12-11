import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { appendFileSync, closeSync, existsSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { platform } from './dist/index.js';
import { serviceEventName } from './dist/platform/windows-service.js';
import { scheduledServeEvent } from './dist/platform/windows-service-launcher.js';

const [action, path, extra] = process.argv.slice(2);
const write = value => writeFileSync(path, value);
if (action === 'lock') {
  const fd = openSync(path, 'r+');
  const locked = extra === 'shared' ? platform.files.trySharedLock(fd) : platform.files.tryLock(fd);
  process.send({ locked });
  setInterval(() => {}, 1000);
} else if (action === 'manager') {
  platform.run.enterGroup(() => process.exit(0));
  if (extra) {
    writeFileSync(extra + '.entered', 'ready to claim');
    while (!existsSync(extra)) await delay(5);
  }
  await platform.run.receiveManagerLock();
  write('owned');
  setInterval(() => {}, 1000);
} else if (action === 'tree' || action === 'child') {
  if (action === 'tree') {
    platform.run.enterGroup(() => writeFileSync(path + '.requested', 'event'));
    if (extra === 'console') {
      const consoleChild = spawn(process.execPath, [fileURLToPath(import.meta.url), 'console-parent', path], { stdio: 'ignore' });
      consoleChild.unref();
    }
    if (extra === 'stdio') {
      process.stdin.once('data', data => process.stdout.write(data));
    }
  }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), action === 'tree' ? 'child' : 'grandchild', path],
    { detached: true, windowsHide: true, stdio: 'ignore' });
  child.unref();
  writeFileSync(path + '.' + action, String(process.pid));
  setInterval(() => {}, 1000);
} else if (action === 'console-parent') {
  spawn(process.execPath, [fileURLToPath(import.meta.url), 'console', path], { stdio: 'ignore' });
} else if (action === 'console') {
  writeFileSync(path + '.console', String(process.pid));
  setTimeout(() => {}, 800);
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
  if (extra) process.env[scheduledServeEvent] = serviceEventName(extra);
  const managerRoot = process.env.TEST_MANAGER_ROOT;
  const unsubscribe = platform.service.onStop(async () => {
    if (managerRoot) await delay(250);
    const completed = openSync(path + '.drained', 'w');
    try {
      writeFileSync(completed, 'drained');
      platform.files.syncFile(completed);
    } finally { closeSync(completed); }
    unsubscribe(true);
    if (!managerRoot) clearInterval(keepAlive);
  });
  const keepAlive = setInterval(() => {}, 1000);
  const failed = path + '.failed';
  if (managerRoot) {
    const lock = join(managerRoot, 'manager.lock');
    writeFileSync(lock, '');
    const fd = openSync(lock, 'r+');
    try {
      if (!platform.files.tryLock(fd)) throw new Error('Cannot acquire the fixture manager lock');
      const log = openSync(join(managerRoot, 'manager.log'), 'a');
      try {
        const manager = await platform.run.transferManagerLock(process.execPath,
          [fileURLToPath(import.meta.url), 'manager', join(managerRoot, 'owned')],
          { cwd: managerRoot, stdio: ['ignore', 'ignore', log] }, fd, 'fixture');
        writeFileSync(join(managerRoot, 'process'), JSON.stringify({ pid: manager.pid, birth: platform.run.started(manager.pid) }));
        manager.unref();
      } finally { closeSync(log); }
    } finally { closeSync(fd); }
  }
  writeFileSync(path + '.launcher', String(process.ppid));
  writeFileSync(path + '.entry', process.argv[1]);
  appendFileSync(path, String(process.pid) + '\n');
  if (process.send) process.send('listening');
  if (process.env.FAIL_SERVICE === 'always' || (process.env.FAIL_SERVICE === 'once' && !existsSync(failed))) {
    writeFileSync(failed, 'crashed');
    setTimeout(() => process.exit(17), 300);
  }
} else {
  throw new Error(`Unexpected fixture action: ${action}`);
}
