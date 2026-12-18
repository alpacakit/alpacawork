import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { continuationSessionUnavailable, conversationForRequest } from '../apps/backend/test-dist/control/conversation-context.js';
import { canResumeInDirectory, launchDirectory } from '../apps/backend/test-dist/control/launch-directory.js';
import { hasContinuableSession } from '../packages/contract/dist/run-contract.js';

test('sessionless finished task Run starts anew by default; explicit continuation remains a continuation', () => {
  for (const state of ['failed', 'cancelled'] as const) {
    const head = { agent: 'codex', state, session: null } as any;
    const facts = { rotation: null, handoff: null, resolvesUnknown: false, agent: 'codex', head, direct: true, resume: 'available' as const };
    assert.equal(hasContinuableSession(head), false);
    assert.equal(continuationSessionUnavailable(head), true);
    assert.equal(conversationForRequest({ ...facts, explicit: undefined }).mode, 'new');
    // History says why: the last conversation could not be resumed; a sender's choice, or another AI, says so instead.
    assert.deepEqual(conversationForRequest({ ...facts, explicit: undefined }).newConversation, { because: 'unresumable' });
    assert.deepEqual(conversationForRequest({ ...facts, explicit: 'new' }).newConversation, { because: 'asked' });
    assert.deepEqual(conversationForRequest({ ...facts, agent: 'claude', explicit: undefined }).newConversation, { because: 'another_ai' });
    assert.equal(conversationForRequest({ ...facts, explicit: 'continue' }).mode, 'continue');
  }
});

test('an incompatible launch choice names another AI only when the profile or model changes', () => {
  const base = { rotation: null, handoff: null, resolvesUnknown: false, direct: true, explicit: undefined,
    resume: 'choices_unavailable' as const, head: { agent: 'codex', state: 'running',
      session: { provider: 'codex', id: 'example' }, launch: { values: { model: 'gpt-1', effort: 'high' } } } as any };
  const newConversation = (next: { agent: string; values: Record<string, string> }) => {
    const result = conversationForRequest({ ...base, agent: next.agent, next });
    assert.equal(result.mode, 'new');
    return result.newConversation;
  };
  assert.deepEqual(newConversation({ agent: 'codex', values: { model: 'gpt-1', effort: 'low' } }), { because: 'unresumable' });
  assert.deepEqual(newConversation({ agent: 'codex', values: { model: 'gpt-2', effort: 'high' } }), { because: 'another_ai' });
  assert.deepEqual(newConversation({ agent: 'claude', values: { model: 'gpt-1', effort: 'high' } }), { because: 'another_ai' });
});

test('each unavailable resume fact records its own reason for starting anew', () => {
  const base = { rotation: null, handoff: null, resolvesUnknown: false, agent: 'codex', explicit: undefined, direct: true };
  const head = { agent: 'codex', state: 'succeeded', session: { provider: 'codex', id: 'example' },
    launch: { values: { model: 'gpt-1' } } } as any;
  assert.deepEqual(conversationForRequest({ ...base, head, resume: 'directory_gone' }).newConversation, { because: 'directory_gone' });
  assert.deepEqual(conversationForRequest({ ...base, head, resume: 'directory_unusable' }).newConversation, { because: 'unresumable' });
  assert.deepEqual(conversationForRequest({ ...base, head, resume: 'profile_unavailable' }).newConversation, { because: 'unresumable' });
  assert.deepEqual(conversationForRequest({ ...base, head: { ...head, session: null }, resume: 'available' }).newConversation, { because: 'unresumable' });
});

test('directory state separates absence from unusable folders and keeps the input errors', t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-launch-dir-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'data'), folder = join(base, 'work'), file = join(base, 'file');
  mkdirSync(root); mkdirSync(folder); writeFileSync(file, '');
  const missing = join(base, 'missing'), inside = join(root, 'inside');
  mkdirSync(inside);
  assert.equal(canResumeInDirectory(root, folder), 'available');
  assert.equal(canResumeInDirectory(root, missing), 'gone');
  assert.equal(canResumeInDirectory(root, join(file, 'child')), 'gone');
  assert.equal(canResumeInDirectory(root, file), 'unusable');
  assert.equal(canResumeInDirectory(root, inside), 'unusable');
  assert.equal(canResumeInDirectory(root, 'relative'), 'unusable');
  const issueCode = (work: () => unknown) => {
    try { work(); return undefined; } catch (error) { return (error as { issues?: { code?: string }[] }).issues?.[0]?.code; }
  };
  assert.equal(issueCode(() => launchDirectory(root, missing)), 'missing_directory');
  assert.equal(issueCode(() => launchDirectory(root, join(file, 'child'))), 'missing_directory');
  assert.equal(issueCode(() => launchDirectory(root, file)), 'not_directory');
  assert.equal(issueCode(() => launchDirectory(root, inside)), 'inside_workspace');
  assert.equal(issueCode(() => launchDirectory(root, 'relative')), 'absolute_path');
  if (process.getuid?.() !== 0) {
    const closed = join(base, 'closed'); mkdirSync(closed); chmodSync(closed, 0o000);
    try {
      assert.equal(canResumeInDirectory(root, closed), 'unusable');
      assert.equal(issueCode(() => launchDirectory(root, closed)), 'missing_directory');
    } finally { chmodSync(closed, 0o755); }
  }
});
