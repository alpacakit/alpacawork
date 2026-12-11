import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isCurrentProcessInJob, getCurrentSessionId } from '../win32.mjs';

const __filename = fileURLToPath(import.meta.url);

// Usage: node tree-node.mjs <stateDir> <role> [<childrenSpecJsonOrAtFile>]
const [stateDir, role, specArg] = process.argv.slice(2);
let childrenSpec = [];
if (specArg) {
  const raw = specArg.startsWith('@') ? fs.readFileSync(specArg.slice(1), 'utf8') : specArg;
  childrenSpec = JSON.parse(raw);
}

const jobStatus = isCurrentProcessInJob();
const info = {
  role,
  pid: process.pid,
  ppid: process.ppid,
  sessionId: getCurrentSessionId(),
  inJob: jobStatus.inJob,
  inJobOk: jobStatus.ok,
  inJobLastError: jobStatus.lastError,
  startedAt: new Date().toISOString(),
  spawnedChildren: [],
};

for (const child of childrenSpec) {
  const opts = child.detached
    ? { detached: true, stdio: 'ignore', windowsHide: true }
    : { detached: false, stdio: 'ignore', windowsHide: true };
  const childSpecFile = path.join(stateDir, `spec-${child.role}.json`);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(childSpecFile, JSON.stringify(child.children || []));
  const proc = spawn(
    process.execPath,
    [__filename, stateDir, child.role, `@${childSpecFile}`],
    opts,
  );
  info.spawnedChildren.push({
    role: child.role,
    pid: proc.pid,
    detached: Boolean(child.detached),
  });
  if (child.detached) {
    proc.unref();
  }
}

fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, `${role}.json`), JSON.stringify(info, null, 2));

// Stay alive up to 60s max so no stray process hangs CI
const timer = setInterval(() => {}, 1000);
setTimeout(() => {
  clearInterval(timer);
  process.exit(0);
}, 60_000);
