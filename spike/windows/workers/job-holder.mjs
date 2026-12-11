import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CreateJobObjectW,
  AssignProcessToJobObject,
  GetCurrentProcess,
  GetLastError,
  isNullHandle,
  handleAddress,
  isCurrentProcessInJob,
  getCurrentSessionId,
  setJobKillOnClose,
} from '../win32.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const treeNodePath = path.join(__dirname, 'tree-node.mjs');

// Usage: node job-holder.mjs <stateDir> <jobNameOrEmpty> <killOnClose: 0|1>
const [stateDir, jobNameArg, killOnCloseArg] = process.argv.slice(2);
const jobName = jobNameArg && jobNameArg !== 'UNNAMED' ? jobNameArg : null;
const killOnClose = killOnCloseArg === '1';

const inJobBefore = isCurrentProcessInJob();
const hJob = CreateJobObjectW(null, jobName);
const createErr = isNullHandle(hJob) ? GetLastError() : 0;

let killLimitRes = null;
let assignOk = false;
let assignErr = 0;

if (!isNullHandle(hJob)) {
  if (killOnClose) {
    killLimitRes = setJobKillOnClose(hJob);
  }
  assignOk = Boolean(AssignProcessToJobObject(hJob, GetCurrentProcess()));
  assignErr = assignOk ? 0 : GetLastError();
}

const inJobAfter = isCurrentProcessInJob();

const childSpec = [
  { role: 'grandchild-normal', detached: false, children: [] },
  { role: 'grandchild-detached', detached: true, children: [] },
];

let childPid = null;
if (assignOk) {
  const child = spawn(
    process.execPath,
    [treeNodePath, stateDir, 'child', JSON.stringify(childSpec)],
    { detached: false, stdio: 'ignore', windowsHide: true },
  );
  childPid = child.pid;
}

const info = {
  role: 'job-holder',
  pid: process.pid,
  ppid: process.ppid,
  sessionId: getCurrentSessionId(),
  jobName,
  killOnClose,
  inJobBefore,
  hJobAddress: handleAddress(hJob).toString(),
  createErr,
  killLimitRes,
  assignOk,
  assignErr,
  inJobAfter,
  childPid,
  startedAt: new Date().toISOString(),
};

fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'job-holder.json'), JSON.stringify(info, null, 2));

// Keep hJob open and stay alive up to 60s
const keepAlive = [hJob];
const timer = setInterval(() => {
  void keepAlive.length;
}, 1000);
setTimeout(() => {
  clearInterval(timer);
  process.exit(0);
}, 60_000);
