import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  OpenJobObjectW,
  TerminateJobObject,
  CloseHandle,
  GetLastError,
  JOB_OBJECT_TERMINATE,
  JOB_OBJECT_QUERY,
  isNullHandle,
  isCurrentProcessInJob,
  getCurrentSessionId,
} from '../win32.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const jobHolderPath = path.join(__dirname, 'job-holder.mjs');

// Usage: node task-wrapper-5b.mjs <stateDir> <innerJobName>
const [stateDir, innerJobName] = process.argv.slice(2);
fs.mkdirSync(stateDir, { recursive: true });

const outerJobStatus = isCurrentProcessInJob();
const holder = spawn(
  process.execPath,
  [jobHolderPath, stateDir, innerJobName, '1'],
  { detached: false, stdio: 'ignore', windowsHide: true },
);

const wrapperInfo = {
  role: 'task-wrapper-5b',
  pid: process.pid,
  ppid: process.ppid,
  sessionId: getCurrentSessionId(),
  inJob: outerJobStatus.inJob,
  inJobOk: outerJobStatus.ok,
  inJobLastError: outerJobStatus.lastError,
  innerJobName,
  holderPid: holder.pid,
  startedAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(stateDir, 'task-wrapper.json'), JSON.stringify(wrapperInfo, null, 2));

const signalPath = path.join(stateDir, 'kill-inner.signal');
const resultPath = path.join(stateDir, 'same-session-kill.json');

const poll = setInterval(() => {
  if (fs.existsSync(signalPath) && !fs.existsSync(resultPath)) {
    const h = OpenJobObjectW(JOB_OBJECT_TERMINATE | JOB_OBJECT_QUERY, 0, innerJobName);
    const openErr = isNullHandle(h) ? GetLastError() : 0;
    let termOk = false;
    let termErr = 0;
    if (!isNullHandle(h)) {
      termOk = Boolean(TerminateJobObject(h, 42));
      termErr = termOk ? 0 : GetLastError();
      CloseHandle(h);
    }
    fs.writeFileSync(
      resultPath,
      JSON.stringify({ opened: !isNullHandle(h), openErr, termOk, termErr, wrapperPid: process.pid }, null, 2),
    );
  }
}, 200);

setTimeout(() => {
  clearInterval(poll);
  process.exit(0);
}, 60_000);
