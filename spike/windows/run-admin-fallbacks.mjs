import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  logSection,
  logCmdResult,
  readJsonSafe,
  runCmd,
  runItem3Suite,
  runItem5BNestedInTask,
} from './suite-helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workersDir = path.join(__dirname, 'workers');

const [stdJsonPath, adminWorkRoot] = process.argv.slice(2);
fs.mkdirSync(adminWorkRoot, { recursive: true });

const stdReport = readJsonSafe(stdJsonPath);
const sid = stdReport?.items?.item1?.sid;

logSection('[ADMIN VERIFICATION & FALLBACKS]');
console.log('Loaded std report:', Boolean(stdReport), 'std SID:', sid);

// 1. Verify Item 4 HKCU hive check landed in HKU\<stdtester-SID>
if (sid) {
  const hkuPath = `HKU\\${sid}\\Software\\Microsoft\\Windows\\CurrentVersion\\Run`;
  const q = runCmd('reg.exe', ['query', hkuPath, '/v', 'AlpacaworkSpikeHiveCheck']);
  logCmdResult(`Admin verify HKU\\${sid}\\...\\Run\\AlpacaworkSpikeHiveCheck`, q);
  if (q.status === 0) {
    runCmd('reg.exe', ['delete', hkuPath, '/v', 'AlpacaworkSpikeHiveCheck', '/f']);
  } else {
    // Also check if profile hive was unloaded after stdtester process exited (expected with LoadUserProfile!)
    console.log('Note: HKU\\<SID> may already be unloaded after stdtester process exited. Checking NTUSER.DAT existence...');
    const userProf = stdReport?.items?.item1?.envSummary?.USERPROFILE;
    if (userProf) {
      const ntuser = path.join(userProf, 'NTUSER.DAT');
      console.log('NTUSER.DAT exists:', fs.existsSync(ntuser), 'path:', ntuser);
      if (fs.existsSync(ntuser)) {
        const loadRes = runCmd('reg.exe', ['load', 'HKU\\SpikeVerifyHive', ntuser]);
        logCmdResult('Admin reg load NTUSER.DAT', loadRes);
        if (loadRes.status === 0) {
          const q2 = runCmd('reg.exe', [
            'query',
            'HKU\\SpikeVerifyHive\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
            '/v',
            'AlpacaworkSpikeHiveCheck',
          ]);
          logCmdResult('Admin verify inside loaded NTUSER.DAT', q2);
          runCmd('reg.exe', [
            'delete',
            'HKU\\SpikeVerifyHive\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
            '/v',
            'AlpacaworkSpikeHiveCheck',
            '/f',
          ]);
          const unloadRes = runCmd('reg.exe', ['unload', 'HKU\\SpikeVerifyHive']);
          logCmdResult('Admin reg unload NTUSER.DAT', unloadRes);
        }
      }
    }
  }
}

// 2. Run Item 3 as Admin if skipped or failed to start in standard-user run
const item3SkippedOrFailed =
  !stdReport?.items?.item3 ||
  stdReport.items.item3.skipped ||
  !stdReport.items.item3['3A_normal_children']?.ok ||
  !stdReport.items.item3['3B_detached_children']?.ok;

if (item3SkippedOrFailed) {
  await runItem3Suite({ workRoot: adminWorkRoot, workersDir, runAsLabel: 'ADMIN-FALLBACK' });
} else {
  console.log('Item 3 already succeeded as standard user; skipping admin fallback.');
}

// 3. Run Item 5B as Admin if skipped or failed in standard-user run
const item5BSkippedOrFailed = !stdReport?.items?.item5?.case5B || stdReport.items.item5.case5B.skipped || !stdReport.items.item5.case5B.ok;
if (item5BSkippedOrFailed) {
  await runItem5BNestedInTask({ workRoot: adminWorkRoot, workersDir, runAsLabel: 'ADMIN-FALLBACK' });
} else {
  console.log('Item 5B already succeeded as standard user; skipping admin fallback.');
}

logSection('ADMIN VERIFICATION & FALLBACKS COMPLETE');
