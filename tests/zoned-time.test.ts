import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promptTime, zonedTime, zonedTimes } from '@alpacawork/contract/zoned-time';
import { automationEventInputSchema, automationProgramInputs } from '@alpacawork/contract/automation-program';

test('a moment is told in the time zone with its offset, as precisely as it was written', () => {
  assert.equal(zonedTime('2026-12-29T03:24:59.120Z', 'Asia/Tokyo'), '2026-12-29T12:24:59.120+09:00');
  assert.equal(zonedTime('2026-12-28T15:00:00.788000+00:00', 'Asia/Tokyo'), '2026-12-29T00:00:00.788000+09:00');
  assert.equal(zonedTime('2026-07-01T00:10:00Z', 'America/St_Johns'), '2026-06-30T21:40:00-02:30');
  assert.equal(zonedTime('2026-12-29T03:24:59Z', 'UTC'), '2026-12-29T03:24:59Z');
  assert.equal(zonedTime('2026-12-29T03:24:59.788000+00:00', 'UTC'), '2026-12-29T03:24:59.788000+00:00');
  // Either side of the change to summer time.
  assert.equal(zonedTime('2026-03-29T00:59:59Z', 'Europe/London'), '2026-03-29T00:59:59Z');
  assert.equal(zonedTime('2026-03-29T01:00:00Z', 'Europe/London'), '2026-03-29T02:00:00+01:00');
  assert.equal(promptTime('2026-12-29T03:24:59.120Z', 'Asia/Tokyo'), '2026-12-29T12:24:59+09:00');
});

test('the moments the fields of a value hold are converted; what a person or an agent wrote is not', () => {
  const value = { at: '2026-12-29T03:24:59Z', log: [{ endedAt: null, title: 'At 2026-12-29T03:24:59Z' }], day: '2026-12-29',
    ruleChanges: ['2026-12-29T03:24:59Z'], until: '2026-99-99T03:24:59Z', title: '2026-12-29T03:24:59Z',
    values: { goal: '2026-12-29T03:24:59Z', at: '2026-12-29T03:24:59Z' }, event: { ref: '2026-12-29T03:24:59.000Z', data: { at: '2026-12-29T03:24:59Z' } }, count: 2 };
  assert.deepEqual(zonedTimes(value, 'Asia/Tokyo'), { ...value, at: '2026-12-29T12:24:59+09:00', ruleChanges: ['2026-12-29T12:24:59+09:00'] });
});

test('the times the server keeps under values, and those in its own sentences, are converted', () => {
  const at = '2026-12-29T03:24:59.000Z', local = '2026-12-29T12:24:59.000+09:00';
  assert.deepEqual(zonedTimes({ coverage: { values: { recordedFrom: at } }, values: { 'push.mutedUntil': at, started_at: at },
    modelSummary: `Default v2 → claude [root] · until ${at}`, summary: `until ${at}` }, 'Asia/Tokyo'),
  { coverage: { values: { recordedFrom: local } }, values: { 'push.mutedUntil': local, started_at: at },
    modelSummary: `Default v2 → claude [root] · until ${local}`, summary: `until ${at}` });
});

test('an event read in the time zone can be handed back to an automation', () => {
  const at = '2026-12-29T03:00:00.000Z', schedule = { kind: 'schedule', ref: at, at, scheduledAt: at };
  const signal = { kind: 'signal', ref: 'synthetic-1', at, count: 1, firstAt: at, lastAt: at, items: [{ at, by: { kind: 'user' }, key: null, data: { at } }] };
  for (const event of [schedule, signal])
    assert.deepEqual(automationEventInputSchema.parse(zonedTimes(event, 'Asia/Tokyo')), { ...event, manual: true });
});

test('a time read in the time zone can be handed to the commands that take one', () => {
  const start = '2026-12-29T12:00:00.000+09:00', end = '2026-12-30T12:00:00.000+09:00';
  assert.deepEqual(automationProgramInputs.calendar.parse({ start, end }), { start, end });
  assert.deepEqual(automationProgramInputs.results.parse({ cursor: start }), { cursor: start });
});
