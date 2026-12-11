/**
 * Cross-platform unit tests for OS-independent target metadata and pure Windows platform rules
 * (paths, filename validation, env/command planning, Task Scheduler XML/definition state machine).
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  isPlatformTarget, PLATFORM_TARGETS, targetInfo, validateService, type ServiceDefinition,
} from '@alpacawork/core';
import {
  isWindowsAbsolutePath, isWindowsRootPath, normalizeWindowsPathPure, sameWindowsPath,
  stripExtendedPrefix, validateWindowsFileName, windowsPathContains,
} from '../packages/core/dist/platform/windows-paths.js';
import {
  parseNpmNodeCmdShim, parsePathExt, planWindowsLaunch, quoteForCmdExe,
  winEnvDelete, winEnvGet, winEnvSet, winNormalizeEnv, windowsCommands,
} from '../packages/core/dist/platform/windows-commands.js';
import {
  createWindowsService, parseTaskXml, windowsScopedTaskName, windowsTaskXml,
} from '../packages/core/dist/platform/windows-service.js';

test('PLATFORM_TARGETS table lists all supported distribution targets cleanly', () => {
  assert.deepEqual([...PLATFORM_TARGETS], ['linux-x64-glibc', 'darwin-arm64', 'win32-x64']);
  assert.equal(isPlatformTarget('win32-x64'), true);
  assert.equal(isPlatformTarget('win32-arm64'), false);
  const win = targetInfo('win32-x64');
  assert.equal(win.os, 'win32');
  assert.equal(win.arch, 'x64');
  assert.equal(win.packagePlatform, 'win32-x64');
  assert.equal(win.binaryFormat, 'pe-x64');
  assert.equal(win.executableSuffix, '.exe');
});

test('Windows path normalization, equality, containment, and filename validation', () => {
  assert.equal(isWindowsAbsolutePath('C:\\Users\\alice'), true);
  assert.equal(isWindowsAbsolutePath('d:/work/project'), true);
  assert.equal(isWindowsAbsolutePath('/usr/bin'), false);
  assert.equal(isWindowsAbsolutePath('relative\\path'), false);

  assert.equal(isWindowsRootPath('c:\\'), true);
  assert.equal(isWindowsRootPath('C:/'), true);
  assert.equal(isWindowsRootPath('C:\\Users'), false);

  assert.equal(stripExtendedPrefix('\\\\?\\C:\\Users\\alice'), 'C:\\Users\\alice');
  assert.equal(normalizeWindowsPathPure('c:/Users/Alice/work/'), 'C:\\Users\\Alice\\work');
  assert.equal(normalizeWindowsPathPure('d:\\'), 'D:\\');

  assert.equal(sameWindowsPath('c:/Users/Alice', 'C:\\users\\alice\\'), true);
  assert.equal(sameWindowsPath('C:\\Users\\Alice', 'C:\\Users\\Bob'), false);
  assert.equal(windowsPathContains('C:\\Users\\Alice', 'c:/users/alice/sub/file.txt'), true);
  assert.equal(windowsPathContains('C:\\Users\\Alice', 'C:\\Users\\Alice2\\file.txt'), false);

  assert.equal(validateWindowsFileName('report-2026.md'), null);
  assert.equal(validateWindowsFileName(''), 'empty');
  assert.equal(validateWindowsFileName('..'), 'dot_segment');
  assert.equal(validateWindowsFileName('a/b'), 'path_separator');
  assert.equal(validateWindowsFileName('a\\b'), 'path_separator');
  assert.equal(validateWindowsFileName('bad:name'), 'reserved_char');
  assert.equal(validateWindowsFileName('trailing.'), 'trailing_dot_or_space');
  assert.equal(validateWindowsFileName('trailing '), 'trailing_dot_or_space');
  for (const reserved of ['CON', 'con', 'nul.txt', 'PRN.md', 'AUX', 'COM1', 'LPT9.log']) {
    assert.equal(validateWindowsFileName(reserved), 'reserved_name', reserved);
  }
});

test('Windows case-insensitive env, Path/PATH unification, npm .cmd shim parsing, and cmd.exe quoting', () => {
  const env: Record<string, string | undefined> = { Path: 'C:\\Windows\\System32', PATH: 'C:\\Tools', ComSpec: 'C:\\Windows\\System32\\cmd.exe' };
  assert.equal(winEnvGet(env, 'comspec'), 'C:\\Windows\\System32\\cmd.exe');
  const norm = winNormalizeEnv(env);
  assert.equal(norm.PATH, 'C:\\Tools');
  assert.equal('Path' in norm, false);

  winEnvSet(norm, 'path', 'C:\\New');
  assert.equal(norm.path, 'C:\\New');
  assert.equal('PATH' in norm, false);
  winEnvDelete(norm, 'PATH');
  assert.equal(winEnvGet(norm, 'path'), undefined);

  const childEnv = windowsCommands.childEnvironment(
    { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\alice', Path: 'C:\\Old' },
    'C:\\Node;C:\\Windows\\System32',
    { path: 'C:\\Override', CUSTOM: '1' },
  );
  assert.equal(winEnvGet(childEnv, 'PATH'), 'C:\\Override');
  assert.equal(childEnv.SystemRoot, 'C:\\Windows');
  assert.equal(childEnv.CUSTOM, '1');

  assert.deepEqual(parsePathExt('.exe;.cmd'), ['.EXE', '.CMD']);
  assert.deepEqual(parsePathExt(undefined), ['.COM', '.EXE', '.BAT', '.CMD']);

  const npmShim = [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
    ')',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\alpacawork\\bin\\alpacawork.mjs" %*',
  ].join('\r\n');
  assert.deepEqual(parseNpmNodeCmdShim(npmShim), {
    relativeScript: 'node_modules\\alpacawork\\bin\\alpacawork.mjs',
    nodeFlags: [],
  });

  const shShim = 'SET "_prog=/bin/sh"\r\n"%_prog%" "%dp0%\\script.sh" %*\r\n';
  assert.equal(parseNpmNodeCmdShim(shShim), null);

  assert.equal(quoteForCmdExe('C:\\tool.cmd', ['hello world', 'a&b|c']), '""C:\\tool.cmd" "hello world" "a&b|c""');
  assert.throws(() => quoteForCmdExe('C:\\tool.cmd', ['bad\nline']), /CR, LF, NUL/);
  assert.throws(() => quoteForCmdExe('C:\\tool.cmd', ['has"quote']), /double quotes/);
  assert.throws(() => quoteForCmdExe('C:\\tool.cmd', ['%TEMP%']), /percent/);
  assert.throws(() => planWindowsLaunch('C:\\scripts\\tool.ps1', [], {}), /PowerShell script launch is not supported/);
});

test('Windows Task Scheduler XML generation, parsing, and service state machine', () => {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-win-svc-unit-'));
  try {
    const def: ServiceDefinition = {
      name: 'alpacawork',
      executable: 'C:\\Program Files\\nodejs\\node.exe',
      args: ['C:\\Users\\alice\\releases\\current\\apps\\backend\\dist\\backend.js', 'workspace', 'serve'],
      workingDirectory: 'C:\\Users\\alice\\alpacawork',
      environment: {
        USERPROFILE: 'C:\\Users\\alice',
        SystemRoot: 'C:\\Windows',
        ALPACAWORK_WORKSPACE: 'C:\\Users\\alice\\alpacawork',
      },
    };
    assert.doesNotThrow(() => validateService(def, 'windows'));
    assert.throws(() => validateService({ ...def, executable: '/usr/bin/node' }, 'windows'));

    const sid = 'S-1-5-21-100-200-300-1001';
    const taskName = windowsScopedTaskName(def.name, sid);
    assert.equal(taskName, `alpacawork-${sid}`);

    const xml = windowsTaskXml(def, 'HOST\\alice', 'C:\\cfg\\alpacawork.launcher.mjs', 'C:\\cfg\\alpacawork.definition.json');
    const parsed = parseTaskXml(xml);
    assert.equal(parsed.command, 'C:\\Windows\\System32\\conhost.exe');
    assert.equal(parsed.args, '--headless "C:\\Program Files\\nodejs\\node.exe" "C:\\cfg\\alpacawork.launcher.mjs" "C:\\cfg\\alpacawork.definition.json"');
    assert.equal(parsed.logonUserId, 'HOST\\alice');
    assert.equal(parsed.logonType, 'InteractiveToken');
    assert.equal(parsed.runLevel, 'LeastPrivilege');
    assert.equal(parsed.multipleInstances, 'IgnoreNew');
    assert.equal(parsed.executionTimeLimit, 'PT0S');

    let registeredXml: string | null = null;
    let running = false;
    let gracefulStops = 0;
    let schtasksEnds = 0;
    const service = createWindowsService({
      userIds: () => ({ sid, primary: 'HOST\\alice', accepted: ['HOST\\alice', sid] }),
      nodeExecutable: d => d.executable,
      resolvePaths: name => ({
        dir: root,
        definitionFile: join(root, `${name}.definition.json`),
        launcher: join(root, `${name}.launcher.mjs`),
        xml: join(root, `${name}.xml`),
        stopMarker: join(root, `${name}.stop-requested`),
      }),
      signalStopEvent: () => {
        gracefulStops++;
        running = false;
        return true;
      },
      command: (file, args) => {
        if (file === 'powershell.exe') return { status: 0, stdout: registeredXml ? (running ? '4\n' : '3\n') : '\n' };
        if (args[0] === '/Query') {
          return registeredXml ? { status: 0, stdout: registeredXml } : { status: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.' };
        }
        if (args[0] === '/Create') {
          assert.equal(args[args.indexOf('/TN') + 1], taskName);
          registeredXml = windowsTaskXml(def, sid, join(root, `${def.name}.launcher.mjs`), join(root, `${def.name}.definition.json`));
          return { status: 0, stdout: 'SUCCESS' };
        }
        if (args[0] === '/Run') { running = true; return { status: 0, stdout: 'SUCCESS' }; }
        if (args[0] === '/End') { schtasksEnds++; running = false; return { status: 0, stdout: 'SUCCESS' }; }
        if (args[0] === '/Delete') { registeredXml = null; running = false; return { status: 0, stdout: 'SUCCESS' }; }
        return { status: 1, stdout: '', stderr: 'unexpected command' };
      },
    });

    assert.equal(service.observe(def).state, 'absent');
    assert.equal(service.known(def.name), false);
    assert.equal(service.register(def), true);
    assert.equal(service.known(def.name), true);
    // /Query returned SID while /Create wrote HOST\alice: XML field matcher accepts both.
    assert.deepEqual(service.observe(def), { state: 'matching', running: false, registrationStarts: false });

    assert.equal(service.start(def), true);
    assert.equal(service.observe(def).running, true);
    assert.equal(service.stop(def), true);
    assert.equal(gracefulStops, 1, 'stop signals graceful event before /End');
    assert.equal(schtasksEnds, 0, 'graceful stop avoids /End when task stops cleanly');

    // Editing definition file turns observe into conflict.
    writeFileSync(join(root, `${def.name}.definition.json`), '{"tampered":true}\n');
    assert.equal(service.observe(def).state, 'conflict');

    // Re-register cleanly and unregister.
    rmSync(join(root, `${def.name}.definition.json`));
    rmSync(join(root, `${def.name}.launcher.mjs`));
    registeredXml = null;
    assert.equal(service.register(def), true);
    assert.equal(service.unregister(def), true);
    assert.equal(service.observe(def).state, 'absent');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
