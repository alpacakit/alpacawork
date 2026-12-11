import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import {
  OpenJobObjectW,
  TerminateJobObject,
  CloseHandle,
  GetLastError,
  JOB_OBJECT_TERMINATE,
  JOB_OBJECT_QUERY,
  isNullHandle,
  isPidAlive,
  forceKillPid,
  getCurrentSessionId,
} from './win32.mjs';

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function runCmd(file, args, opts = {}) {
  const res = spawnSync(file, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: opts.timeout ?? 20_000,
    ...opts,
  });
  return {
    cmd: [file, ...args].join(' '),
    status: res.status,
    signal: res.signal,
    error: res.error ? `${res.error.code || ''} ${res.error.message}` : null,
    stdout: (res.stdout || '').trimEnd(),
    stderr: (res.stderr || '').trimEnd(),
  };
}

export function runPowerShell(script, opts = {}) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return runCmd(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    opts,
  );
}

export async function waitForFiles(files, timeoutMs = 10_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (files.every((f) => fs.existsSync(f))) {
      await sleep(250);
      return true;
    }
    await sleep(150);
  }
  return false;
}

export function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function logSection(title) {
  console.log('\n' + '='.repeat(76));
  console.log(title);
  console.log('='.repeat(76));
}

export function logCmdResult(label, res) {
  console.log(`--- ${label} ---`);
  console.log(`status: ${res.status}, signal: ${res.signal}, error: ${res.error}`);
  if (res.stdout) console.log(`stdout:\n${res.stdout}`);
  if (res.stderr) console.log(`stderr:\n${res.stderr}`);
}

export async function runItem3Suite({ workRoot, workersDir, runAsLabel }) {
  logSection(`[ITEM 3] Task Scheduler /End with child & grandchild (${runAsLabel})`);
  const treeNodePath = path.join(workersDir, 'tree-node.mjs');
  const results = {};

  const cases = [
    {
      name: '3A_normal_children',
      taskName: `SpikeNeonItem3A_${Date.now()}`,
      spec: [
        {
          role: 'child',
          detached: false,
          children: [{ role: 'grandchild', detached: false, children: [] }],
        },
      ],
      expectedRoles: ['parent', 'child', 'grandchild'],
    },
    {
      name: '3B_detached_children',
      taskName: `SpikeNeonItem3B_${Date.now()}`,
      spec: [
        {
          role: 'child-detached',
          detached: true,
          children: [
            { role: 'grandchild-normal', detached: false, children: [] },
            { role: 'grandchild-detached', detached: true, children: [] },
          ],
        },
      ],
      expectedRoles: ['parent', 'child-detached', 'grandchild-normal', 'grandchild-detached'],
    },
  ];

  for (const c of cases) {
    const stateDir = path.join(workRoot, `item3-${c.name}-${Date.now()}`);
    fs.mkdirSync(stateDir, { recursive: true });
    const specFile = path.join(stateDir, 'spec-parent.json');
    fs.writeFileSync(specFile, JSON.stringify(c.spec));

    // Use a tiny launcher script so schtasks /TR has no nested quote escaping issues
    const launcherPath = path.join(stateDir, 'launch.mjs');
    fs.writeFileSync(
      launcherPath,
      `import { spawn } from 'node:child_process';\n` +
        `// Directly import tree-node semantics via spawn? No, execute tree-node directly as the task process!\n`,
    );
    // Actually we can invoke node directly with tree-node.mjs and simple paths (no spaces in C:\spike-...)
    const tr = `"${process.execPath}" "${treeNodePath}" "${stateDir}" parent "@${specFile}"`;

    console.log(`\n*** Case ${c.name} (task=${c.taskName}) ***`);
    const createRes = runCmd('schtasks.exe', ['/Create', '/TN', c.taskName, '/TR', tr, '/SC', 'ONCE', '/ST', '23:59', '/F']);
    logCmdResult(`${c.name} /Create`, createRes);
    if (createRes.status !== 0) {
      results[c.name] = { ok: false, stage: 'create', createRes };
      continue;
    }

    const runRes = runCmd('schtasks.exe', ['/Run', '/TN', c.taskName]);
    logCmdResult(`${c.name} /Run`, runRes);

    const expectedFiles = c.expectedRoles.map((r) => path.join(stateDir, `${r}.json`));
    const appeared = await waitForFiles(expectedFiles, 10_000);
    const queryBefore = runCmd('schtasks.exe', ['/Query', '/TN', c.taskName, '/V', '/FO', 'LIST']);
    if (!appeared) {
      logCmdResult(`${c.name} /Query (processes did not appear)`, queryBefore);
      runCmd('schtasks.exe', ['/End', '/TN', c.taskName]);
      runCmd('schtasks.exe', ['/Delete', '/TN', c.taskName, '/F']);
      results[c.name] = {
        ok: false,
        stage: 'start-wait',
        filesPresent: expectedFiles.filter((f) => fs.existsSync(f)),
        queryBefore,
      };
      continue;
    }

    const infos = {};
    const aliveBefore = {};
    for (const r of c.expectedRoles) {
      const info = readJsonSafe(path.join(stateDir, `${r}.json`));
      infos[r] = info;
      aliveBefore[r] = info ? isPidAlive(info.pid) : false;
    }
    console.log(`${c.name} process info before /End:`, JSON.stringify({ infos, aliveBefore }, null, 2));

    const endRes = runCmd('schtasks.exe', ['/End', '/TN', c.taskName]);
    logCmdResult(`${c.name} /End`, endRes);

    await sleep(2500);
    const aliveAfter = {};
    for (const r of c.expectedRoles) {
      const pid = infos[r]?.pid;
      aliveAfter[r] = pid ? isPidAlive(pid) : false;
    }
    console.log(`${c.name} alive after /End (2.5s):`, JSON.stringify(aliveAfter, null, 2));

    // Cleanup any surviving processes
    for (const r of c.expectedRoles) {
      const pid = infos[r]?.pid;
      if (pid && isPidAlive(pid)) {
        forceKillPid(pid);
      }
    }
    const delRes = runCmd('schtasks.exe', ['/Delete', '/TN', c.taskName, '/F']);
    logCmdResult(`${c.name} /Delete`, delRes);

    results[c.name] = {
      ok: true,
      runAsLabel,
      infos,
      aliveBefore,
      endStatus: endRes.status,
      aliveAfter,
    };
  }

  return results;
}

export async function runItem5BNestedInTask({ workRoot, workersDir, runAsLabel }) {
  logSection(`[ITEM 5B] Nested Job Object inside Task Scheduler outer Job (${runAsLabel})`);
  const wrapperPath = path.join(workersDir, 'task-wrapper-5b.mjs');
  const stateDir = path.join(workRoot, `item5b-${Date.now()}`);
  fs.mkdirSync(stateDir, { recursive: true });

  const taskName = `SpikeNeonItem5B_${Date.now()}`;
  const innerJobName = `Local\\AlpacaworkSpikeJob5B_${Date.now()}`;
  const tr = `"${process.execPath}" "${wrapperPath}" "${stateDir}" "${innerJobName}"`;

  const createRes = runCmd('schtasks.exe', ['/Create', '/TN', taskName, '/TR', tr, '/SC', 'ONCE', '/ST', '23:59', '/F']);
  logCmdResult('5B /Create', createRes);
  if (createRes.status !== 0) {
    return { ok: false, stage: 'create', runAsLabel, createRes };
  }

  const runRes = runCmd('schtasks.exe', ['/Run', '/TN', taskName]);
  logCmdResult('5B /Run', runRes);

  const expectedRoles = ['task-wrapper', 'job-holder', 'child', 'grandchild-normal', 'grandchild-detached'];
  const expectedFiles = expectedRoles.map((r) => path.join(stateDir, `${r}.json`));
  const appeared = await waitForFiles(expectedFiles, 10_000);
  if (!appeared) {
    const queryRes = runCmd('schtasks.exe', ['/Query', '/TN', taskName, '/V', '/FO', 'LIST']);
    logCmdResult('5B /Query (timeout)', queryRes);
    runCmd('schtasks.exe', ['/End', '/TN', taskName]);
    runCmd('schtasks.exe', ['/Delete', '/TN', taskName, '/F']);
    return {
      ok: false,
      stage: 'start-wait',
      runAsLabel,
      filesPresent: expectedFiles.filter((f) => fs.existsSync(f)),
      queryRes,
    };
  }

  const infos = {};
  const aliveBefore = {};
  for (const r of expectedRoles) {
    infos[r] = readJsonSafe(path.join(stateDir, `${r}.json`));
    aliveBefore[r] = infos[r] ? isPidAlive(infos[r].pid) : false;
  }
  console.log('5B harness sessionId:', getCurrentSessionId());
  console.log('5B process info before TerminateJobObject:', JSON.stringify({ infos, aliveBefore }, null, 2));

  // Step 1: Try OpenJobObjectW directly from the harness process
  const hDirect = OpenJobObjectW(JOB_OBJECT_TERMINATE | JOB_OBJECT_QUERY, 0, innerJobName);
  const directOpenErr = isNullHandle(hDirect) ? GetLastError() : 0;
  let directTermOk = false;
  let directTermErr = 0;
  let sameSessionResult = null;

  if (!isNullHandle(hDirect)) {
    directTermOk = Boolean(TerminateJobObject(hDirect, 55));
    directTermErr = directTermOk ? 0 : GetLastError();
    CloseHandle(hDirect);
    console.log('5B direct OpenJobObjectW from harness SUCCEEDED:', { directTermOk, directTermErr });
  } else {
    console.log(`5B direct OpenJobObjectW from harness failed (lastError=${directOpenErr}); signaling same-session task-wrapper to terminate inner job.`);
    fs.writeFileSync(path.join(stateDir, 'kill-inner.signal'), 'go');
    const resultFile = path.join(stateDir, 'same-session-kill.json');
    await waitForFiles([resultFile], 5_000);
    sameSessionResult = readJsonSafe(resultFile);
    console.log('5B same-session TerminateJobObject result:', JSON.stringify(sameSessionResult, null, 2));
  }

  await sleep(2000);
  const aliveAfter = {};
  for (const r of expectedRoles) {
    const pid = infos[r]?.pid;
    aliveAfter[r] = pid ? isPidAlive(pid) : false;
  }
  console.log('5B alive after inner TerminateJobObject (2s):', JSON.stringify(aliveAfter, null, 2));

  // Cleanup
  runCmd('schtasks.exe', ['/End', '/TN', taskName]);
  await sleep(500);
  for (const r of expectedRoles) {
    const pid = infos[r]?.pid;
    if (pid && isPidAlive(pid)) forceKillPid(pid);
  }
  runCmd('schtasks.exe', ['/Delete', '/TN', taskName, '/F']);

  return {
    ok: true,
    runAsLabel,
    harnessSessionId: getCurrentSessionId(),
    infos,
    aliveBefore,
    directOpenFromHarness: { opened: !isNullHandle(hDirect), openErr: directOpenErr, directTermOk, directTermErr },
    sameSessionResult,
    aliveAfter,
  };
}
