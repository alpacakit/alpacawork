import fs from 'node:fs';
import os from 'node:os';
import { isCurrentProcessInJob, getCurrentSessionId } from '../win32.mjs';

const [markerPath] = process.argv.slice(2);
const info = {
  pid: process.pid,
  ppid: process.ppid,
  username: os.userInfo().username,
  homedir: os.homedir(),
  sessionId: getCurrentSessionId(),
  inJob: isCurrentProcessInJob(),
  startedAt: new Date().toISOString(),
};
fs.writeFileSync(markerPath, JSON.stringify(info, null, 2));

// Stay alive 20s so /End or Stop-ScheduledTask can stop a running task
setTimeout(() => process.exit(0), 20_000);
