import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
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
  isPidAlive,
  forceKillPid,
} from './win32.mjs';
import {
  sleep,
  runCmd,
  runPowerShell,
  waitForFiles,
  readJsonSafe,
  logSection,
  logCmdResult,
  runItem3Suite,
  runItem5BNestedInTask,
} from './suite-helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workersDir = path.join(__dirname, 'workers');
const fixturesDir = path.join(__dirname, 'fixtures', 'pkg-bins');

function parseArgs() {
  const args = process.argv.slice(2);
  const out = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--work-dir') out.workDir = args[++i];
    else if (args[i] === '--node-dir') out.nodeDir = args[++i];
    else if (args[i] === '--out-json') out.outJson = args[++i];
  }
  return out;
}

const opts = parseArgs();
const workRoot = opts.workDir || path.join(os.tmpdir(), `windows-spike-${Date.now()}`);
fs.mkdirSync(workRoot, { recursive: true });

if (opts.nodeDir) {
  process.env.PATH = `${opts.nodeDir};${process.env.PATH || ''}`;
}

const report = {
  meta: {
    startedAt: new Date().toISOString(),
    nodeVersion: process.version,
    execPath: process.execPath,
    arch: process.arch,
    platform: process.platform,
    osRelease: os.release(),
    osVersion: os.version?.() || '',
    workRoot,
  },
  items: {},
};

async function testItem1() {
  logSection('[ITEM 1] Standard user verification inside Node');
  const whoamiAll = runCmd('whoami.exe', ['/all']);
  const whoamiUser = runCmd('whoami.exe', ['/user']);
  const isAdminPs = runPowerShell(
    '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
  );
  const netSession = runCmd('net.exe', ['session']);
  const devModeReg = runCmd('reg.exe', [
    'query',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock',
    '/v',
    'AllowDevelopmentWithoutDevLicense',
  ]);

  const userInfo = os.userInfo();
  const inheritedUserProfile = process.env.USERPROFILE;
  // Query true token profile directory via os.homedir() with USERPROFILE temporarily cleared
  delete process.env.USERPROFILE;
  const tokenHomedir = os.homedir();
  process.env.USERPROFILE = tokenHomedir;
  process.env.USERNAME = userInfo.username;
  process.env.LOCALAPPDATA = path.join(tokenHomedir, 'AppData', 'Local');
  process.env.APPDATA = path.join(tokenHomedir, 'AppData', 'Roaming');
  process.env.TEMP = path.join(tokenHomedir, 'AppData', 'Local', 'Temp');
  process.env.TMP = process.env.TEMP;

  const envSummary = {
    inheritedUserProfile,
    tokenHomedir,
    USERNAME: process.env.USERNAME,
    USERDOMAIN: process.env.USERDOMAIN,
    COMPUTERNAME: process.env.COMPUTERNAME,
    USERPROFILE: process.env.USERPROFILE,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    APPDATA: process.env.APPDATA,
    TEMP: process.env.TEMP,
    osHomedir: os.homedir(),
    osUsername: userInfo.username,
    sessionId: getCurrentSessionId(),
    inJob: isCurrentProcessInJob(),
  };

  console.log('Node & env summary:', JSON.stringify(envSummary, null, 2));
  logCmdResult('whoami /all', whoamiAll);
  logCmdResult('PS IsInRole(Administrator)', isAdminPs);
  logCmdResult('net session (expect Access is denied)', netSession);
  logCmdResult('Developer Mode registry key', devModeReg);

  // Extract SID from whoami /user
  const sidMatch = whoamiUser.stdout.match(/S-1-5-[0-9-]+/);
  const sid = sidMatch ? sidMatch[0] : null;

  return {
    envSummary,
    sid,
    isAdminPs: isAdminPs.stdout.trim(),
    netSessionStatus: netSession.status,
    netSessionStderr: netSession.stderr,
    devModeReg: { status: devModeReg.status, stdout: devModeReg.stdout, stderr: devModeReg.stderr },
    hasMediumMandatoryLevel: whoamiAll.stdout.includes('Mandatory Label\\Medium Mandatory Level'),
    hasAdministratorsGroup: whoamiAll.stdout.includes('BUILTIN\\Administrators'),
  };
}

async function testItem2() {
  logSection('[ITEM 2] Task Scheduler ONLOGON register / run / end / delete (schtasks & Register-ScheduledTask)');
  const pingPath = path.join(workersDir, 'ping.mjs');
  const realUser = os.userInfo().username;
  const fullUser = `${process.env.COMPUTERNAME}\\${realUser}`;
  const out = { realUser, envUsername: process.env.USERNAME, fullUser, schtasks: {}, powershell: {}, canRunAnyTaskAsCurrentUser: false };
  console.log('Item 2 target principal:', JSON.stringify({ realUser, envUsername: process.env.USERNAME, fullUser }));

  // Helper to run lifecycle after creation succeeded
  async function testSchtasksLifecycle(label, taskName, markerPath) {
    const queryBefore = runCmd('schtasks.exe', ['/Query', '/TN', taskName, '/V', '/FO', 'LIST']);
    const runRes = runCmd('schtasks.exe', ['/Run', '/TN', taskName]);
    logCmdResult(`${label} /Run`, runRes);
    const appeared = await waitForFiles([markerPath], 5_000);
    const marker = appeared ? readJsonSafe(markerPath) : null;
    if (appeared) {
      out.canRunAnyTaskAsCurrentUser = true;
      console.log(`${label} marker appeared:`, JSON.stringify(marker));
    } else {
      const queryAfterRun = runCmd('schtasks.exe', ['/Query', '/TN', taskName, '/V', '/FO', 'LIST']);
      logCmdResult(`${label} /Query after /Run (marker did not appear)`, queryAfterRun);
    }
    const endRes = runCmd('schtasks.exe', ['/End', '/TN', taskName]);
    logCmdResult(`${label} /End`, endRes);
    await sleep(500);
    const aliveAfterEnd = marker?.pid ? isPidAlive(marker.pid) : null;
    if (marker?.pid && aliveAfterEnd) forceKillPid(marker.pid);
    const delRes = runCmd('schtasks.exe', ['/Delete', '/TN', taskName, '/F']);
    logCmdResult(`${label} /Delete`, delRes);
    return {
      queryBeforeStatus: queryBefore.status,
      runRes,
      appeared,
      marker,
      endRes,
      aliveAfterEnd,
      delRes,
    };
  }

  // 2A: schtasks /SC ONLOGON (without /RU)
  {
    const tn = `SpikeNeonSchLogonNoRu_${Date.now()}`;
    const marker = path.join(workRoot, `${tn}.json`);
    const tr = `"${process.execPath}" "${pingPath}" "${marker}"`;
    const createRes = runCmd('schtasks.exe', ['/Create', '/TN', tn, '/TR', tr, '/SC', 'ONLOGON', '/F']);
    logCmdResult('2A schtasks /SC ONLOGON (no /RU)', createRes);
    const lifecycle = createRes.status === 0 ? await testSchtasksLifecycle('2A', tn, marker) : null;
    out.schtasks.onlogonNoRu = { createRes, lifecycle };
  }

  // 2B: schtasks /SC ONLOGON /RU <user> /IT
  {
    const tn = `SpikeNeonSchLogonRuIt_${Date.now()}`;
    const marker = path.join(workRoot, `${tn}.json`);
    const tr = `"${process.execPath}" "${pingPath}" "${marker}"`;
    const createRes = runCmd('schtasks.exe', ['/Create', '/TN', tn, '/TR', tr, '/SC', 'ONLOGON', '/RU', fullUser, '/IT', '/F']);
    logCmdResult('2B schtasks /SC ONLOGON /RU <user> /IT', createRes);
    const lifecycle = createRes.status === 0 ? await testSchtasksLifecycle('2B', tn, marker) : null;
    out.schtasks.onlogonRuIt = { createRes, lifecycle };
  }

  // 2C: schtasks /Create /XML with LogonTrigger(UserId=<user>) + InteractiveToken + LeastPrivilege
  {
    const tn = `SpikeNeonSchLogonXml_${Date.now()}`;
    const marker = path.join(workRoot, `${tn}.json`);
    const xmlPath = path.join(workRoot, `${tn}.xml`);
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const xml =
      `<?xml version="1.0" encoding="UTF-16"?>\r\n` +
      `<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">\r\n` +
      `  <Triggers>\r\n` +
      `    <LogonTrigger>\r\n` +
      `      <Enabled>true</Enabled>\r\n` +
      `      <UserId>${esc(fullUser)}</UserId>\r\n` +
      `    </LogonTrigger>\r\n` +
      `  </Triggers>\r\n` +
      `  <Principals>\r\n` +
      `    <Principal id="Author">\r\n` +
      `      <UserId>${esc(fullUser)}</UserId>\r\n` +
      `      <LogonType>InteractiveToken</LogonType>\r\n` +
      `      <RunLevel>LeastPrivilege</RunLevel>\r\n` +
      `    </Principal>\r\n` +
      `  </Principals>\r\n` +
      `  <Settings>\r\n` +
      `    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>\r\n` +
      `    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>\r\n` +
      `    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>\r\n` +
      `    <Enabled>true</Enabled>\r\n` +
      `  </Settings>\r\n` +
      `  <Actions Context="Author">\r\n` +
      `    <Exec>\r\n` +
      `      <Command>${esc(process.execPath)}</Command>\r\n` +
      `      <Arguments>"${esc(pingPath)}" "${esc(marker)}"</Arguments>\r\n` +
      `    </Exec>\r\n` +
      `  </Actions>\r\n` +
      `</Task>\r\n`;
    fs.writeFileSync(xmlPath, '\ufeff' + xml, 'utf16le');
    const createRes = runCmd('schtasks.exe', ['/Create', '/TN', tn, '/XML', xmlPath, '/F']);
    logCmdResult('2C schtasks /Create /XML (LogonTrigger UserId=self, InteractiveToken)', createRes);
    const lifecycle = createRes.status === 0 ? await testSchtasksLifecycle('2C', tn, marker) : null;
    out.schtasks.onlogonXml = { createRes, lifecycle };
  }

  // 2D: schtasks /SC ONCE baseline
  {
    const tn = `SpikeNeonSchOnceBase_${Date.now()}`;
    const marker = path.join(workRoot, `${tn}.json`);
    const tr = `"${process.execPath}" "${pingPath}" "${marker}"`;
    const createRes = runCmd('schtasks.exe', ['/Create', '/TN', tn, '/TR', tr, '/SC', 'ONCE', '/ST', '23:59', '/F']);
    logCmdResult('2D schtasks /SC ONCE (baseline)', createRes);
    const lifecycle = createRes.status === 0 ? await testSchtasksLifecycle('2D', tn, marker) : null;
    out.schtasks.onceBaseline = { createRes, lifecycle };
  }

  // PowerShell Register-ScheduledTask variants
  const psCases = [
    {
      key: 'atLogonAny',
      label: '2E PS Register-ScheduledTask -AtLogOn (no -User, default principal)',
      taskName: `SpikeNeonPsLogonAny_${Date.now()}`,
      triggerCode: 'New-ScheduledTaskTrigger -AtLogOn',
      principalCode: null,
    },
    {
      key: 'atLogonUserDefaultPrincipal',
      label: '2F-1 PS Register-ScheduledTask -AtLogOn -User <self> (default principal)',
      taskName: `SpikeNeonPsLogonUserDef_${Date.now()}`,
      triggerCode: `New-ScheduledTaskTrigger -AtLogOn -User '${fullUser.replace(/'/g, "''")}'`,
      principalCode: null,
    },
    {
      key: 'atLogonUser',
      label: '2F-2 PS Register-ScheduledTask -AtLogOn -User <self> (Interactive, Limited)',
      taskName: `SpikeNeonPsLogonUser_${Date.now()}`,
      triggerCode: `New-ScheduledTaskTrigger -AtLogOn -User '${fullUser.replace(/'/g, "''")}'`,
      principalCode: `New-ScheduledTaskPrincipal -UserId '${fullUser.replace(/'/g, "''")}' -LogonType Interactive -RunLevel Limited`,
    },
    {
      key: 'onceBaselineDefaultPrincipal',
      label: '2G-1 PS Register-ScheduledTask -Once (baseline, default principal)',
      taskName: `SpikeNeonPsOnceBaseDef_${Date.now()}`,
      triggerCode: 'New-ScheduledTaskTrigger -Once -At (Get-Date).AddHours(1)',
      principalCode: null,
    },
    {
      key: 'onceBaseline',
      label: '2G-2 PS Register-ScheduledTask -Once (baseline, Interactive, Limited)',
      taskName: `SpikeNeonPsOnceBase_${Date.now()}`,
      triggerCode: 'New-ScheduledTaskTrigger -Once -At (Get-Date).AddHours(1)',
      principalCode: `New-ScheduledTaskPrincipal -UserId '${fullUser.replace(/'/g, "''")}' -LogonType Interactive -RunLevel Limited`,
    },
  ];

  for (const c of psCases) {
    const marker = path.join(workRoot, `${c.taskName}.json`);
    const script = `
$ErrorActionPreference = 'Stop'
$taskName = '${c.taskName}'
$action = New-ScheduledTaskAction -Execute '${process.execPath.replace(/'/g, "''")}' -Argument '"${pingPath.replace(/'/g, "''")}" "${marker.replace(/'/g, "''")}"'
$trigger = ${c.triggerCode}
try {
  ${
    c.principalCode
      ? `$principal = ${c.principalCode}\n  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Force | Out-Null`
      : `Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Force | Out-Null`
  }
  Write-Output 'REGISTER_OK'
} catch {
  Write-Output 'REGISTER_FAILED'
  Write-Output ('ERROR_ID: ' + $_.FullyQualifiedErrorId)
  Write-Output ('ERROR_MSG: ' + $_.Exception.Message)
  Write-Output ('ERROR_FULL: ' + ($_ | Out-String))
  exit 1
}
try {
  Start-ScheduledTask -TaskName $taskName
  Write-Output 'START_OK'
  Start-Sleep -Seconds 3
  $info = Get-ScheduledTaskInfo -TaskName $taskName
  $task = Get-ScheduledTask -TaskName $taskName
  Write-Output ('STATE: ' + $task.State)
  Write-Output ('LAST_RESULT: ' + $info.LastTaskResult + ' (0x' + ('{0:X8}' -f $info.LastTaskResult) + ')')
} catch {
  Write-Output ('START_FAILED: ' + $_.Exception.Message)
}
try {
  Stop-ScheduledTask -TaskName $taskName
  Write-Output 'STOP_OK'
} catch {
  Write-Output ('STOP_FAILED: ' + $_.Exception.Message)
}
try {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  Write-Output 'UNREGISTER_OK'
} catch {
  Write-Output ('UNREGISTER_FAILED: ' + $_.Exception.Message)
}
`;
    const psRes = runPowerShell(script, { timeout: 25_000 });
    logCmdResult(c.label, psRes);
    const markerData = fs.existsSync(marker) ? readJsonSafe(marker) : null;
    if (markerData) {
      out.canRunAnyTaskAsCurrentUser = true;
      console.log(`${c.label} marker appeared:`, JSON.stringify(markerData));
      if (isPidAlive(markerData.pid)) forceKillPid(markerData.pid);
    }
    out.powershell[c.key] = { psRes, markerData };
  }

  return out;
}

async function testItem4(sid) {
  logSection('[ITEM 4] HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run register & delete');
  const keyPath = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  const dummyVal = `"${process.execPath}" "${path.join(workersDir, 'ping.mjs')}"`;

  const regAdd = runCmd('reg.exe', ['add', keyPath, '/v', 'AlpacaworkSpikeReg', '/t', 'REG_SZ', '/d', dummyVal, '/f']);
  logCmdResult('4A reg add', regAdd);
  const regQuery1 = runCmd('reg.exe', ['query', keyPath, '/v', 'AlpacaworkSpikeReg']);
  logCmdResult('4B reg query after add', regQuery1);
  const regDel = runCmd('reg.exe', ['delete', keyPath, '/v', 'AlpacaworkSpikeReg', '/f']);
  logCmdResult('4C reg delete', regDel);
  const regQuery2 = runCmd('reg.exe', ['query', keyPath, '/v', 'AlpacaworkSpikeReg']);
  logCmdResult('4D reg query after delete (expect not found)', regQuery2);

  // PowerShell Set/Get/Remove-ItemProperty
  const psScript = `
$ErrorActionPreference = 'Stop'
$p = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
Set-ItemProperty -Path $p -Name 'AlpacaworkSpikePs' -Value '${dummyVal.replace(/'/g, "''")}'
$v = (Get-ItemProperty -Path $p -Name 'AlpacaworkSpikePs').AlpacaworkSpikePs
Write-Output ("PS_READ_BACK=" + $v)
Remove-ItemProperty -Path $p -Name 'AlpacaworkSpikePs'
$exists = $null -ne (Get-ItemProperty -Path $p -Name 'AlpacaworkSpikePs' -ErrorAction SilentlyContinue)
Write-Output ("PS_EXISTS_AFTER_REMOVE=" + $exists)
`;
  const psRes = runPowerShell(psScript);
  logCmdResult('4E PowerShell HKCU Run add/read/remove', psRes);

  // Leave a temporary hive check key so the outer admin script can confirm it landed in HKU\<SID>
  const hiveCheckVal = `SID=${sid || 'unknown'}`;
  const hiveCheckAdd = runCmd('reg.exe', ['add', keyPath, '/v', 'AlpacaworkSpikeHiveCheck', '/t', 'REG_SZ', '/d', hiveCheckVal, '/f']);
  logCmdResult('4F reg add hive-check sentinel (for admin HKU\\<SID> verification)', hiveCheckAdd);

  return {
    regAddStatus: regAdd.status,
    regQueryAfterAdd: regQuery1.stdout,
    regDelStatus: regDel.status,
    regQueryAfterDelStatus: regQuery2.status,
    psStatus: psRes.status,
    psStdout: psRes.stdout,
    hiveCheckAddStatus: hiveCheckAdd.status,
    hiveCheckVal,
  };
}

async function testItem5(canRunTaskAsStdUser) {
  logSection('[ITEM 5] Job Object (koffi + kernel32): 5A TerminateJobObject, 5B Nested, 5C KILL_ON_JOB_CLOSE');
  const jobHolderPath = path.join(workersDir, 'job-holder.mjs');
  const out = {};

  // --- 5A: Named Job, self-assign, child + grandchild (normal & detached), TerminateJobObject ---
  {
    console.log('\n*** 5A: Named Job self-assign + TerminateJobObject ***');
    const stateDir = path.join(workRoot, `item5a-${Date.now()}`);
    fs.mkdirSync(stateDir, { recursive: true });
    const jobName = `Local\\AlpacaworkSpikeJob5A_${Date.now()}`;
    const holder = spawn(process.execPath, [jobHolderPath, stateDir, jobName, '0'], {
      detached: false,
      stdio: 'ignore',
      windowsHide: true,
    });

    const roles = ['job-holder', 'child', 'grandchild-normal', 'grandchild-detached'];
    const appeared = await waitForFiles(roles.map((r) => path.join(stateDir, `${r}.json`)), 10_000);
    const infos = {};
    const aliveBefore = {};
    for (const r of roles) {
      infos[r] = readJsonSafe(path.join(stateDir, `${r}.json`));
      aliveBefore[r] = infos[r] ? isPidAlive(infos[r].pid) : false;
    }
    console.log('5A before TerminateJobObject:', JSON.stringify({ appeared, infos, aliveBefore }, null, 2));

    const hJob = OpenJobObjectW(JOB_OBJECT_TERMINATE | JOB_OBJECT_QUERY, 0, jobName);
    const openErr = isNullHandle(hJob) ? GetLastError() : 0;
    let termOk = false;
    let termErr = 0;
    if (!isNullHandle(hJob)) {
      termOk = Boolean(TerminateJobObject(hJob, 77));
      termErr = termOk ? 0 : GetLastError();
      CloseHandle(hJob);
    }
    await sleep(2000);
    const aliveAfter = {};
    for (const r of roles) {
      const pid = infos[r]?.pid;
      aliveAfter[r] = pid ? isPidAlive(pid) : false;
      if (aliveAfter[r]) forceKillPid(pid);
    }
    if (holder.pid && isPidAlive(holder.pid)) forceKillPid(holder.pid);
    console.log('5A after TerminateJobObject:', JSON.stringify({ opened: !isNullHandle(hJob), openErr, termOk, termErr, aliveAfter }, null, 2));
    out.case5A = { appeared, infos, aliveBefore, opened: !isNullHandle(hJob), openErr, termOk, termErr, aliveAfter };
  }

  // --- 5B: Nested Job inside Task Scheduler outer Job ---
  if (canRunTaskAsStdUser) {
    out.case5B = await runItem5BNestedInTask({ workRoot, workersDir, runAsLabel: 'standard-user' });
  } else {
    console.log('\n*** 5B skipped in standard-user run (Task Scheduler could not run as standard user); will run in admin fallback ***');
    out.case5B = { skipped: true, reason: 'standard user could not run scheduled task' };
  }

  // --- 5C: KILL_ON_JOB_CLOSE when parent holding Job handle is forcibly killed ---
  {
    console.log('\n*** 5C: KILL_ON_JOB_CLOSE when parent holding Job is force-killed ***');
    const stateDir = path.join(workRoot, `item5c-${Date.now()}`);
    fs.mkdirSync(stateDir, { recursive: true });
    const jobName = `Local\\AlpacaworkSpikeJob5C_${Date.now()}`;
    const holder = spawn(process.execPath, [jobHolderPath, stateDir, jobName, '1'], {
      detached: false,
      stdio: 'ignore',
      windowsHide: true,
    });

    const roles = ['job-holder', 'child', 'grandchild-normal', 'grandchild-detached'];
    const appeared = await waitForFiles(roles.map((r) => path.join(stateDir, `${r}.json`)), 10_000);
    const infos = {};
    const aliveBefore = {};
    for (const r of roles) {
      infos[r] = readJsonSafe(path.join(stateDir, `${r}.json`));
      aliveBefore[r] = infos[r] ? isPidAlive(infos[r].pid) : false;
    }
    console.log('5C before force-killing parent only:', JSON.stringify({ appeared, infos, aliveBefore }, null, 2));

    // Force-kill ONLY the parent (job-holder), NOT TerminateJobObject and NOT taskkill /T
    const killRes = infos['job-holder']?.pid ? forceKillPid(infos['job-holder'].pid) : { ok: false, lastError: -1 };
    console.log('5C TerminateProcess(job-holder only):', JSON.stringify(killRes));

    await sleep(2000);
    const aliveAfter = {};
    for (const r of roles) {
      const pid = infos[r]?.pid;
      aliveAfter[r] = pid ? isPidAlive(pid) : false;
      if (aliveAfter[r]) forceKillPid(pid);
    }
    if (holder.pid && isPidAlive(holder.pid)) forceKillPid(holder.pid);
    console.log('5C alive after force-killing parent (2s):', JSON.stringify(aliveAfter, null, 2));
    out.case5C = { appeared, infos, aliveBefore, killRes, aliveAfter };
  }

  return out;
}

async function testItem6() {
  logSection('[ITEM 6] LockFileEx (koffi): cross-process contention, force-kill release, _get_osfhandle');
  const lockHolderPath = path.join(workersDir, 'lock-holder.mjs');
  const osfProbePath = path.join(workersDir, 'osfhandle-probe.mjs');
  const lockFile = path.join(workRoot, `item6-lock-${Date.now()}.lock`);

  function spawnLockClient() {
    const child = spawn(process.execPath, [lockHolderPath, lockFile], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    const queue = [];
    const waiters = [];
    rl.on('line', (line) => {
      const parsed = JSON.parse(line);
      if (waiters.length > 0) waiters.shift()(parsed);
      else queue.push(parsed);
    });
    const nextLine = () =>
      new Promise((resolve, reject) => {
        if (queue.length > 0) return resolve(queue.shift());
        const t = setTimeout(() => reject(new Error('timeout waiting for lock-holder response')), 10_000);
        waiters.push((val) => {
          clearTimeout(t);
          resolve(val);
        });
      });
    const send = async (cmd) => {
      child.stdin.write(cmd + '\n');
      return nextLine();
    };
    return { child, nextLine, send };
  }

  const p1 = spawnLockClient();
  const p2 = spawnLockClient();
  const open1 = await p1.nextLine();
  const open2 = await p2.nextLine();

  const steps = [];
  const rec = async (name, fn) => {
    const res = await fn();
    console.log(`6A/6B ${name}:`, JSON.stringify(res));
    steps.push({ name, res });
    return res;
  };

  await rec('p1_lock_ex', () => p1.send('lock-ex'));
  await rec('p2_lock_ex_while_p1_ex (expect ok=false, err=33)', () => p2.send('lock-ex'));
  await rec('p2_lock_sh_while_p1_ex (expect ok=false, err=33)', () => p2.send('lock-sh'));
  await rec('p1_unlock', () => p1.send('unlock'));
  await rec('p1_lock_sh', () => p1.send('lock-sh'));
  await rec('p2_lock_sh_while_p1_sh (expect ok=true)', () => p2.send('lock-sh'));
  await rec('p2_unlock', () => p2.send('unlock'));
  await rec('p2_lock_ex_while_p1_sh (expect ok=false, err=33)', () => p2.send('lock-ex'));
  await rec('p1_unlock_2', () => p1.send('unlock'));

  // 6B: Force-kill P1 while holding exclusive lock
  await rec('p1_lock_ex_before_kill', () => p1.send('lock-ex'));
  await rec('p2_lock_ex_blocked_before_kill (expect ok=false, err=33)', () => p2.send('lock-ex'));
  const exitP1 = new Promise((resolve) => p1.child.once('exit', (code, sig) => resolve({ code, sig })));
  const killP1 = forceKillPid(p1.child.pid);
  const p1Exit = await exitP1;
  console.log('6B force-killed P1:', JSON.stringify({ killP1, p1Exit }));
  await rec('p2_lock_ex_after_p1_killed (expect ok=true)', () => p2.send('lock-ex'));
  await rec('p2_exit', () => p2.send('exit'));

  // 6C: _get_osfhandle & uv_get_osfhandle probes (each in an isolated child process to survive CRT fastfail!)
  const osfFile = path.join(workRoot, `item6-osf-${Date.now()}.txt`);
  fs.writeFileSync(osfFile, 'osfhandle-test');
  const probeTargets = [
    ['ucrtbase.dll', '_get_osfhandle'],
    ['api-ms-win-crt-stdio-l1-1-0.dll', '_get_osfhandle'],
    ['msvcrt.dll', '_get_osfhandle'],
    ['NULL', '_get_osfhandle'],
    ['NODE_EXE', '_get_osfhandle'],
    ['NODE_EXE', 'uv_get_osfhandle'],
    ['NULL', 'uv_get_osfhandle'],
  ];
  const osfProbes = [];
  let workingTarget = null;

  for (const [dll, sym] of probeTargets) {
    const res = runCmd(process.execPath, [osfProbePath, dll, sym, osfFile, '0']);
    let parsed = null;
    try {
      parsed = JSON.parse(res.stdout.trim());
    } catch {
      parsed = null;
    }
    console.log(`6C ${dll}!${sym}:`, JSON.stringify({ status: res.status, signal: res.signal, parsed, stderr: res.stderr }));
    osfProbes.push({ dll, sym, status: res.status, signal: res.signal, parsed, stderr: res.stderr });
    if (!workingTarget && parsed?.lockOk) {
      workingTarget = { dll, sym };
    }
  }

  // Cross-process lock verification using the working handle lookup (if any)
  let osfCrossProcessCheck = null;
  if (workingTarget) {
    const holder = spawn(process.execPath, [osfProbePath, workingTarget.dll, workingTarget.sym, osfFile, '3000'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const firstLine = await new Promise((resolve) => {
      const rl = readline.createInterface({ input: holder.stdout });
      rl.once('line', (l) => resolve(l));
    });
    const pCheck = spawn(process.execPath, [lockHolderPath, osfFile], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const rl2 = readline.createInterface({ input: pCheck.stdout });
    const readLine2 = () => new Promise((r) => rl2.once('line', (l) => r(JSON.parse(l))));
    const opened = await readLine2();
    pCheck.stdin.write('lock-ex\n');
    const lockAttemptWhileHeld = await readLine2();
    await new Promise((r) => holder.once('exit', r));
    pCheck.stdin.write('lock-ex\n');
    const lockAttemptAfterRelease = await readLine2();
    pCheck.stdin.write('exit\n');
    osfCrossProcessCheck = {
      workingTarget,
      holderInfo: JSON.parse(firstLine),
      opened,
      lockAttemptWhileHeld,
      lockAttemptAfterRelease,
    };
    console.log('6C cross-process lock verification:', JSON.stringify(osfCrossProcessCheck, null, 2));
  }

  return { open1, open2, steps, killP1, p1Exit, osfProbes, osfCrossProcessCheck };
}

async function testItem7() {
  logSection('[ITEM 7] Junction vs dir/file symlink & renameSync over existing junction');
  const base = path.join(workRoot, `item7-${Date.now()}`);
  const dirA = path.join(base, 'dirA');
  const dirB = path.join(base, 'dirB');
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  fs.writeFileSync(path.join(dirA, 'marker.txt'), 'FROM_A');
  fs.writeFileSync(path.join(dirB, 'marker.txt'), 'FROM_B');

  const out = {};

  // 7A: junction creation
  const juncMain = path.join(base, 'current-junction');
  try {
    fs.symlinkSync(dirA, juncMain, 'junction');
    const lstat = fs.lstatSync(juncMain);
    const readlink = fs.readlinkSync(juncMain);
    const content = fs.readFileSync(path.join(juncMain, 'marker.txt'), 'utf8');
    out.junctionCreate = { ok: true, isSymbolicLink: lstat.isSymbolicLink(), readlink, content };
  } catch (err) {
    out.junctionCreate = { ok: false, code: err.code, errno: err.errno, syscall: err.syscall, message: err.message };
  }
  console.log('7A junction create:', JSON.stringify(out.junctionCreate));

  // 7B: dir symlink & file symlink
  const dirLink = path.join(base, 'dir-symlink');
  try {
    fs.symlinkSync(dirA, dirLink, 'dir');
    out.dirSymlink = { ok: true, readlink: fs.readlinkSync(dirLink) };
  } catch (err) {
    out.dirSymlink = { ok: false, code: err.code, errno: err.errno, syscall: err.syscall, message: err.message };
  }
  console.log('7B dir symlink:', JSON.stringify(out.dirSymlink));

  const fileLink = path.join(base, 'file-symlink');
  try {
    fs.symlinkSync(path.join(dirA, 'marker.txt'), fileLink, 'file');
    out.fileSymlink = { ok: true, readlink: fs.readlinkSync(fileLink) };
  } catch (err) {
    out.fileSymlink = { ok: false, code: err.code, errno: err.errno, syscall: err.syscall, message: err.message };
  }
  console.log('7B file symlink:', JSON.stringify(out.fileSymlink));

  // 7C: renameSync over existing junction
  const juncTmp = path.join(base, 'next-junction');
  fs.symlinkSync(dirB, juncTmp, 'junction');
  try {
    fs.renameSync(juncTmp, juncMain);
    out.renameOverExistingJunction = {
      ok: true,
      afterContent: fs.readFileSync(path.join(juncMain, 'marker.txt'), 'utf8'),
      afterReadlink: fs.readlinkSync(juncMain),
    };
  } catch (err) {
    out.renameOverExistingJunction = {
      ok: false,
      code: err.code,
      errno: err.errno,
      syscall: err.syscall,
      message: err.message,
      afterContent: fs.existsSync(path.join(juncMain, 'marker.txt'))
        ? fs.readFileSync(path.join(juncMain, 'marker.txt'), 'utf8')
        : null,
    };
  }
  console.log('7C renameSync(juncTmp -> existing juncMain):', JSON.stringify(out.renameOverExistingJunction));

  // 7D: renameSync junction to non-existent target (for comparison)
  if (fs.existsSync(juncTmp)) {
    const juncRenamed = path.join(base, 'renamed-junction');
    try {
      fs.renameSync(juncTmp, juncRenamed);
      out.renameToNonExistent = { ok: true, content: fs.readFileSync(path.join(juncRenamed, 'marker.txt'), 'utf8') };
    } catch (err) {
      out.renameToNonExistent = { ok: false, code: err.code, message: err.message };
    }
    console.log('7D renameSync(juncTmp -> non-existent):', JSON.stringify(out.renameToNonExistent));
  }

  return out;
}

async function testItem8() {
  logSection('[ITEM 8] renameSync over open file & openSync(dir, "r") + fsyncSync');
  const base = path.join(workRoot, `item8-${Date.now()}`);
  fs.mkdirSync(base, { recursive: true });
  const openerPath = path.join(workersDir, 'file-opener.mjs');
  const modes = ['node-r', 'node-rplus', 'win32-share-read', 'win32-share-all', 'win32-locked'];
  const renameResults = {};

  for (const mode of modes) {
    const target = path.join(base, `target-${mode}.txt`);
    const tmp = path.join(base, `tmp-${mode}.txt`);
    fs.writeFileSync(target, 'OLD_CONTENT');
    fs.writeFileSync(tmp, 'NEW_CONTENT');

    const child = spawn(process.execPath, [openerPath, mode, target], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const readyLine = await new Promise((resolve, reject) => {
      const rl = readline.createInterface({ input: child.stdout });
      const t = setTimeout(() => reject(new Error(`timeout waiting for opener ${mode}`)), 10_000);
      rl.once('line', (l) => {
        clearTimeout(t);
        resolve(JSON.parse(l));
      });
    });

    let renameRes;
    if (!readyLine.ready) {
      renameRes = { skipped: true, openerError: readyLine.error };
    } else {
      try {
        fs.renameSync(tmp, target);
        let contentAfter = null;
        try {
          contentAfter = fs.readFileSync(target, 'utf8');
        } catch (readErr) {
          contentAfter = `READ_ERR:${readErr.code}:${readErr.message}`;
        }
        renameRes = { ok: true, contentAfter };
      } catch (err) {
        renameRes = { ok: false, code: err.code, errno: err.errno, syscall: err.syscall, message: err.message };
      }
    }

    child.stdin.end();
    await new Promise((r) => child.once('exit', r));
    console.log(`8A renameSync while other process holds file (${mode}):`, JSON.stringify(renameRes));
    renameResults[mode] = renameRes;
  }

  // 8B: openSync(dir, 'r') + fsyncSync(fd)
  const dirTarget = path.join(base, 'dir-to-fsync');
  fs.mkdirSync(dirTarget, { recursive: true });
  let dirOpenResult;
  try {
    const fd = fs.openSync(dirTarget, 'r');
    let fsyncResult;
    try {
      fs.fsyncSync(fd);
      fsyncResult = { ok: true };
    } catch (err) {
      fsyncResult = { ok: false, code: err.code, errno: err.errno, syscall: err.syscall, message: err.message };
    } finally {
      fs.closeSync(fd);
    }
    dirOpenResult = { openOk: true, fd, fsyncResult };
  } catch (err) {
    dirOpenResult = {
      openOk: false,
      code: err.code,
      errno: err.errno,
      syscall: err.syscall,
      message: err.message,
    };
  }
  console.log('8B openSync(dir, "r") + fsyncSync:', JSON.stringify(dirOpenResult));

  return { renameResults, dirOpenResult };
}

async function testItem9() {
  logSection('[ITEM 9] npm install -g --prefix .cmd shim contents & direct node.exe <JS>');
  const prefixDir = path.join(workRoot, `item9-prefix-${Date.now()}`);
  fs.mkdirSync(prefixDir, { recursive: true });
  const npmCacheDir = path.join(workRoot, `item9-npm-cache-${Date.now()}`);
  fs.mkdirSync(npmCacheDir, { recursive: true });

  const npmVer = runCmd('npm.cmd', ['--version'], { shell: true });
  logCmdResult('9A npm --version', npmVer);

  const installRes = runCmd(
    'npm.cmd',
    ['install', '-g', '--prefix', prefixDir, '--cache', npmCacheDir, fixturesDir, '--no-audit', '--no-fund'],
    { shell: true, timeout: 60_000 },
  );
  logCmdResult('9B npm install -g --prefix', installRes);

  const topFiles = fs.existsSync(prefixDir) ? fs.readdirSync(prefixDir) : [];
  console.log('Files in prefix root:', JSON.stringify(topFiles));

  const cmdContents = {};
  for (const name of ['spike-node-bin.cmd', 'spike-sh-bin.cmd', 'spike-polyglot-bin.cmd']) {
    const p = path.join(prefixDir, name);
    if (fs.existsSync(p)) {
      const text = fs.readFileSync(p, 'utf8');
      cmdContents[name] = text;
      console.log(`\n--- BEGIN ${name} ---\n${text}\n--- END ${name} ---`);
    } else {
      console.log(`Missing expected shim: ${name}`);
    }
  }

  // Parse JS entrypoint from spike-node-bin.cmd and invoke node.exe <JS> directly
  let directNodeRun = null;
  const nodeCmdText = cmdContents['spike-node-bin.cmd'];
  if (nodeCmdText) {
    // Match "%dp0%\node_modules\..." (typical npm cmd-shim pattern)
    const match = nodeCmdText.match(/"%dp0%\\([^"\r\n]+\.(?:m?js|cjs))"/i);
    if (match) {
      const relJs = match[1];
      const absJs = path.join(prefixDir, relJs);
      const testArgs = ['arg with spaces', '--quoted="a & b"', '%TEMP%', '日本語'];
      try {
        const stdout = execFileSync(process.execPath, [absJs, ...testArgs], { encoding: 'utf8' }).trim();
        directNodeRun = { ok: true, parsedRelJs: relJs, absJs, testArgs, stdout };
      } catch (err) {
        directNodeRun = { ok: false, parsedRelJs: relJs, absJs, error: err.message, stderr: err.stderr?.toString() };
      }
    } else {
      directNodeRun = { ok: false, error: 'Could not match %dp0% JS path in spike-node-bin.cmd' };
    }
  }
  console.log('9C direct node.exe <JS> from spike-node-bin.cmd:', JSON.stringify(directNodeRun, null, 2));

  // Also test running spike-polyglot-bin.cmd and spike-sh-bin.cmd via cmd.exe to observe actual Windows behavior
  const whereSh = runCmd('where.exe', ['sh']);
  logCmdResult('9D-0 where sh (on current PATH)', whereSh);

  const polyglotShim = path.join(prefixDir, 'spike-polyglot-bin.cmd');
  const shShim = path.join(prefixDir, 'spike-sh-bin.cmd');

  const polyglotCmdRun = runCmd(polyglotShim, ['hello'], { shell: true });
  logCmdResult('9D running spike-polyglot-bin.cmd (current PATH)', polyglotCmdRun);

  const cleanEnv = { ...process.env, PATH: `${path.dirname(process.execPath)};C:\\Windows\\System32;C:\\Windows` };
  const polyglotCleanRun = runCmd(polyglotShim, ['hello'], { shell: true, env: cleanEnv });
  logCmdResult('9D-2 running spike-polyglot-bin.cmd (minimal PATH without Git/sh)', polyglotCleanRun);

  const shCmdRun = runCmd(shShim, ['hello'], { shell: true, env: cleanEnv });
  logCmdResult('9E running spike-sh-bin.cmd (minimal PATH without Git/sh)', shCmdRun);

  return {
    npmVersion: npmVer.stdout,
    installStatus: installRes.status,
    topFiles,
    cmdContents,
    directNodeRun,
    whereSh,
    polyglotCmdRun,
    polyglotCleanRun,
    shCmdRun,
  };
}

async function main() {
  try {
    report.items.item1 = await testItem1();
  } catch (err) {
    console.error('ITEM 1 ERROR:', err);
    report.items.item1 = { fatal: String(err?.stack || err) };
  }

  let canRunTaskAsStdUser = false;
  try {
    report.items.item2 = await testItem2();
    canRunTaskAsStdUser = Boolean(report.items.item2?.canRunAnyTaskAsCurrentUser);
  } catch (err) {
    console.error('ITEM 2 ERROR:', err);
    report.items.item2 = { fatal: String(err?.stack || err) };
  }

  try {
    if (canRunTaskAsStdUser) {
      report.items.item3 = await runItem3Suite({ workRoot, workersDir, runAsLabel: 'standard-user' });
    } else {
      logSection('[ITEM 3] Skipped in standard-user run (Task Scheduler could not run as standard user); will run in admin fallback');
      report.items.item3 = { skipped: true, reason: 'standard user could not run scheduled task' };
    }
  } catch (err) {
    console.error('ITEM 3 ERROR:', err);
    report.items.item3 = { fatal: String(err?.stack || err) };
  }

  try {
    report.items.item4 = await testItem4(report.items.item1?.sid);
  } catch (err) {
    console.error('ITEM 4 ERROR:', err);
    report.items.item4 = { fatal: String(err?.stack || err) };
  }

  try {
    report.items.item5 = await testItem5(canRunTaskAsStdUser);
  } catch (err) {
    console.error('ITEM 5 ERROR:', err);
    report.items.item5 = { fatal: String(err?.stack || err) };
  }

  try {
    report.items.item6 = await testItem6();
  } catch (err) {
    console.error('ITEM 6 ERROR:', err);
    report.items.item6 = { fatal: String(err?.stack || err) };
  }

  try {
    report.items.item7 = await testItem7();
  } catch (err) {
    console.error('ITEM 7 ERROR:', err);
    report.items.item7 = { fatal: String(err?.stack || err) };
  }

  try {
    report.items.item8 = await testItem8();
  } catch (err) {
    console.error('ITEM 8 ERROR:', err);
    report.items.item8 = { fatal: String(err?.stack || err) };
  }

  try {
    report.items.item9 = await testItem9();
  } catch (err) {
    console.error('ITEM 9 ERROR:', err);
    report.items.item9 = { fatal: String(err?.stack || err) };
  }

  report.meta.finishedAt = new Date().toISOString();
  if (opts.outJson) {
    fs.writeFileSync(opts.outJson, JSON.stringify(report, null, 2));
  }
  logSection('STANDARD-USER SUITE COMPLETE');
}

await main();
