const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { api, check, inJob, joinNewJob } = require('./win32.cjs');

const [dir, mode, role = 'parent'] = process.argv.slice(2);
const record = path.join(dir, `${role}.json`);
const log = path.join(dir, 'tree.log');
const namedJob = ['terminate', 'close', 'close-control'].includes(mode);
const detached = mode !== 'plain';
const killOnClose = mode !== 'close-control';
const jobName = `AlpacaSpike-${path.basename(path.dirname(dir))}-${path.basename(dir)}`;

function writeEvent(event) {
  fs.appendFileSync(log, JSON.stringify(event) + '\n');
}

function start(nextRole, detached = false) {
  const child = spawn(process.execPath, [__filename, dir, mode, nextRole], {
    detached,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', error => writeEvent({ role, nextRole, error: error.stack }));
}

function presentInJob(name) {
  const handle = check(api.openJob(4, 0, name), 'OpenJobObjectW'); // JOB_OBJECT_QUERY
  try {
    return inJob(api.currentProcess(), handle);
  } finally {
    check(api.close(handle), 'CloseHandle');
  }
}

try {
  const before = inJob();
  const ownJob = role === 'parent' && namedJob ? joinNewJob(jobName, killOnClose) : null;
  const member = namedJob ? presentInJob(jobName) : null;
  const whoami = category => execFileSync('whoami.exe', [category, '/fo', 'csv', '/nh'], { encoding: 'utf8' }).trim();
  const identity = role === 'parent' ? whoami('/user') : undefined;
  const adminGroup = role === 'parent' ? whoami('/groups').includes('S-1-5-32-544') : undefined;
  const state = { role, pid: process.pid, before, after: inJob(), member, identity, adminGroup, detached };
  fs.writeFileSync(record, JSON.stringify(state));
  writeEvent(state);

  // Assign the root before creating either descendant.
  if (role === 'parent') start('child', detached);
  if (role === 'child') start('grandchild', detached);

  const timer = setInterval(() => {
    if (ownJob && mode === 'terminate' && fs.existsSync(path.join(dir, 'terminate'))) {
      writeEvent({ operation: 'TerminateJobObject', callerPid: process.pid, exitCode: 73 });
      check(api.terminateJob(ownJob, 73), 'TerminateJobObject');
    }
  }, 75);
  setTimeout(() => {
    clearInterval(timer);
    writeEvent({ role, pid: process.pid, operation: 'timeout' });
    if (ownJob) check(api.close(ownJob), 'CloseHandle');
    process.exit(70);
  }, 90_000);
} catch (error) {
  writeEvent({ role, pid: process.pid, error: error.stack });
  process.exitCode = 1;
}
