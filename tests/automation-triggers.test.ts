import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Problem } from '@alpacawork/core';
import { prepareAutomationVersion } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { automationOnSchema, automationTaskEvents } from '@alpacawork/contract/automation-program';

test('every event, action and actor of the table can be written, and no other actor', () => {
  for (const [event, actions] of Object.entries(automationTaskEvents)) for (const [action, row] of Object.entries(actions))
    for (const by of ['user', 'coordinator', 'ai', 'automation'])
      assert.equal(automationOnSchema.safeParse({ event, where: { action, by, includeAutomated: true } }).success,
        (row.by as readonly string[]).includes(by), `${event} ${action} by ${by}`);
});

test('a trigger that could never start is refused when saved, saying what fits', () => {
  const save = (on: unknown, more: { tasksPerRun?: number; body?: string } = {}) => {
    try {
      prepareAutomationVersion('/unused', [{ path: 'main.ts', source: `
        export const config = { on: ${JSON.stringify(on)}, limits: { perDay: 5, tasksPerRun: ${more.tasksPerRun ?? 0} } };
        /** Do the work. */
        export async function run(event: any, aw: any) { ${more.body ?? ''} return { summary: 'done' }; }
      ` }], new Date(), false);
      return null;
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      return (error.issues ?? []).map(issue => `${issue.path}: ${issue.message}`).join('\n');
    }
  };
  for (const on of [
    { event: 'request' }, { event: 'comment', where: { role: 'member', contains: 'x' } },
    { event: 'task', where: { action: ['doing', 'done'], from: ['todo', 'waiting'] } },
    [{ event: 'question', where: { action: 'asked', askedTo: 'user' } }, { event: 'task', where: { action: 'waiting' } }],
    [{ event: 'task', where: { action: 'doing', from: 'todo' } }, { event: 'task', where: { action: 'doing', from: 'done', contains: 'x' } }],
  ]) assert.equal(save(on), null, JSON.stringify(on));

  const refused: [unknown, RegExp][] = [
    [{ event: 'report' }, /Choose where\.action: progress, done, accepted, sent_back/],
    [{ event: 'report', where: {} }, /where\.action: Use one or more of: progress, done, accepted, sent_back/],
    [{ event: 'report.done' }, /\{ event: 'report', where: \{ action: 'done' \} \}/],
    [{ event: 'task.message' }, /Use one of: request, question/],
    [{ event: 'report', where: { action: 'finished' } }, /Use one or more of: progress, done/],
    [{ event: 'report', where: { action: 'done', to: 'owner' } }, /Use only these filters for "report": action, by/],
    [{ event: 'task', where: { action: ['created', 'done'], from: 'doing' } }, /"from" does not apply to created/],
    [{ event: 'task', where: { action: 'doing', from: 'doing' } }, /A task cannot make this change/],
    [{ event: 'comment', where: { by: 'user', role: 'owner' } }, /"role" matches AIs only/],
    [{ event: 'request', where: { by: 'automation' } }, /needs includeAutomated: true/],
    [[{ event: 'comment' }, { event: 'schedule', where: { cron: '0 9 * * *' } }], /A list takes task events only/],
    [[{ event: 'comment' }, { event: 'report', where: { action: 'accepted', by: 'ai' } }], /Nothing would match\. Who can cause it: accepted \(user, coordinator\)/],
  ];
  for (const [on, message] of refused) assert.match(save(on) ?? 'saved', message, JSON.stringify(on));

  // What an automation causes must not start it again without end.
  const comment = { body: "await aw.tasks.comment({ taskId: 'T1', title: 'Noted' });" };
  const included = { event: 'comment', where: { includeAutomated: true } };
  assert.match(save([{ event: 'request' }, included], comment) ?? 'saved', /comment/);
  assert.equal(save({ event: 'comment' }, comment), null);
  assert.equal(save({ event: 'request', where: { includeAutomated: true } }, comment), null);
  assert.notEqual(save({ event: 'request', where: { includeAutomated: true } }, { tasksPerRun: 1 }), null);
});
