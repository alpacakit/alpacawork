import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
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

type JsonSchema = { [keyword: string]: unknown };
/** The paths to every moment in the schemas the contract exports, each on its own or inside a table of them. */
async function momentPaths(): Promise<string[][]> {
  const paths = new Map<string, string[]>(), seen = new Set<unknown>();
  const collect = (root: JsonSchema): void => {
    const walk = (node: unknown, path: string[], refs: string[]): void => {
      if (node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) { for (const item of node) walk(item, path, refs); return; }
      const schema = node as JsonSchema, ref = schema.$ref;
      if (schema.format === 'date-time' && path.length) paths.set(JSON.stringify(path), path);
      // A schema that holds itself is followed once.
      if (typeof ref === 'string' && ref !== '#' && !refs.includes(ref))
        walk((root.$defs as JsonSchema)[ref.slice('#/$defs/'.length)], path, [...refs, ref]);
      for (const [name, property] of Object.entries(schema.properties ?? {})) walk(property, [...path, name], refs);
      walk(schema.additionalProperties, [...path, 'some key'], refs);
      for (const keyword of ['items', 'prefixItems', 'anyOf', 'oneOf', 'allOf']) walk(schema[keyword], path, refs);
    };
    walk(root, [], []);
  };
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (value instanceof z.ZodType) {
      for (const io of ['input', 'output'] as const) collect(z.toJSONSchema(value, { io, unrepresentable: 'any' }));
    } else for (const item of Object.values(value)) visit(item);
  };
  const { exports } = JSON.parse(readFileSync(new URL('../packages/contract/package.json', import.meta.url), 'utf8'));
  for (const path of Object.keys(exports)) visit({ ...await import(`@alpacawork/contract${path.slice(1)}`) });
  return [...paths.values()];
}

test('every moment the contract declares is converted where it stands', async () => {
  const at = '2026-12-29T03:24:59Z';
  // A cursor is handed back as it was given; no one reads it as a time.
  const asGiven = new Set(['cursor', 'nextCursor']);
  const holding = (path: readonly string[]) => path.reduceRight<unknown>((value, key) => ({ [key]: value }), at);
  const paths = await momentPaths();
  assert.ok(paths.some(path => path.at(-1) === 'ruleChanges'), 'the contract was read');
  assert.deepEqual(paths.filter(path => !asGiven.has(path.at(-1)!)
    && JSON.stringify(zonedTimes(holding(path), 'Asia/Tokyo')) === JSON.stringify(holding(path))).map(path => path.join('.')), [],
  'zonedTimes (packages/contract/src/zoned-time.ts) leaves these in UTC: it goes by the field\'s name, and does not reach a key of a record or what is under data');
});
