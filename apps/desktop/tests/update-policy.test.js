import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canAutoRestart, checkOverdue, classifyUpdateError, isPermanentFailure, isSuppressed,
  readyOverdue, supportsAutoInstall,
} from '../electron/update-policy.js';

test('automatic restart requires an idle or locked PC, verified work safety and an installable update', () => {
  const state = { automatic: true, supportsAutoInstall: true, phase: { kind: 'ready', manualDownloadUrl: null } };
  const context = { locked: false, idleTime: 300, leaveStatus: 'safe' };
  assert.equal(canAutoRestart(state, context), true);
  assert.equal(canAutoRestart(state, { ...context, idleTime: 299 }), false);
  assert.equal(canAutoRestart(state, { ...context, idleTime: 0, locked: true }), true);
  for (const block of [
    { isInstalling: true }, { settingsOpen: true }, { leaveDialogOpen: true }, { changingConnection: true },
    { leaveStatus: 'at-risk' }, { leaveStatus: 'unknown' },
  ]) {
    assert.equal(canAutoRestart(state, { ...context, ...block }), false);
  }
  for (const block of [
    { automatic: false }, { supportsAutoInstall: false },
    { phase: { kind: 'checking' } }, { phase: { kind: 'ready', manualDownloadUrl: 'https://example.invalid' } },
  ]) {
    assert.equal(canAutoRestart({ ...state, ...block }, context), false);
  }
  assert.equal(supportsAutoInstall('darwin'), true);
  assert.equal(supportsAutoInstall('win32'), true);
  assert.equal(supportsAutoInstall('linux'), false);
});

test('the ready and unavailable notices appear at their separate time thresholds', () => {
  const date = '2026-01-01T00:00:00.000Z';
  const hour = 3_600_000;
  const time = Date.parse(date);
  assert.equal(readyOverdue(date, time + 24 * hour - 1), false);
  assert.equal(readyOverdue(date, time + 24 * hour), true);
  assert.equal(checkOverdue(date, time + 48 * hour - 1), false);
  assert.equal(checkOverdue(date, time + 48 * hour), true);
  assert.equal(checkOverdue(null, time + 48 * hour), false);
});

test('only a permanent failure can suppress the exact offered version', () => {
  const code = classifyUpdateError(new Error('New version is not signed by the application owner: invalid signature'));
  assert.equal(code, 'signature');
  assert.equal(isPermanentFailure(code), true);
  const network = classifyUpdateError(new Error('net::ERR_INTERNET_DISCONNECTED'));
  assert.equal(network, 'network');
  assert.equal(isPermanentFailure(network), false);
  assert.equal(classifyUpdateError(Object.assign(new Error(), { code: 'ENOSPC' })), 'disk');
  assert.equal(classifyUpdateError(new Error('Corrupt archive')), 'other');
  const record = { suppressedVersion: '0.2.1' };
  assert.equal(isSuppressed(record, '0.2.1'), true);
  assert.equal(isSuppressed(record, '0.2.10'), false);
});
