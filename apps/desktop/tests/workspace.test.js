import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { editMenuItems } from '../electron/edit-menu.js';
import { labels } from '../electron/labels.js';
import { mayLeave } from '../electron/leave.js';
import { shouldWaitForServer } from '../electron/navigation.js';
import { workspacePermission } from '../electron/permissions.js';

test('a responsive page with unsaved changes can only be left after a native confirmation', async () => {
  const signal = new AbortController().signal;
  let confirmations = 0;
  const answer = response => () => { confirmations++; return response; };
  assert.equal(await mayLeave(() => true, answer(false), signal), false);
  assert.equal(await mayLeave(() => true, answer(true), signal), true);
  assert.equal(confirmations, 2);

  for (const read of [() => false, () => 'true', () => { throw Error(); }, () => setTimeout(50, true)]) {
    assert.equal(await mayLeave(read, answer(false), signal, 5), true);
  }
  assert.equal(confirmations, 2);
});

test('only failed top-level loads return to the waiting screen', () => {
  assert.equal(shouldWaitForServer(-102, true), true);
  assert.equal(shouldWaitForServer(-102, false), false);
  assert.equal(shouldWaitForServer(-3, true), false);
});

test('the menu offers only available editing actions and copying selected text', () => {
  const editFlags = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true };
  const roles = params => editMenuItems({ editFlags, ...params }, labels.en).map(item => item.role);
  assert.deepEqual(roles({ isEditable: true }), ['cut', 'copy', 'paste', 'selectAll']);
  assert.deepEqual(roles({ selectionText: 'selected' }), ['copy']);
  assert.deepEqual(roles({ isEditable: true, editFlags: { canPaste: true } }), ['paste']);
  assert.deepEqual(roles({}), []);
});

test('the connected main frame gets fullscreen, audio-only capture and copying', () => {
  const origin = 'https://workspace.example';
  const url = origin + '/?task=1';
  for (const permission of ['fullscreen', 'media', 'clipboard-sanitized-write']) {
    assert.equal(workspacePermission(origin, permission, url, true, true), true);
    assert.equal(workspacePermission(origin, permission, url, false, true), false);
    assert.equal(workspacePermission(origin, permission, 'https://other.example/', true, true), false);
  }
  assert.equal(workspacePermission(origin, 'media', url, true, false), false);
  assert.equal(workspacePermission(origin, 'clipboard-read', url, true, true), false);
});
