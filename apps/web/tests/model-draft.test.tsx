import { expect, test } from 'vitest';
import { modelOrderKey } from '@alpacawork/contract';
import { readServerAgents } from '../src/features/panels/server-agent-draft';
import { draftOf, id, modelTable, type Draft } from '../src/features/panels/model-draft';

const agentsText = `agents:
  claude:
    params:
      model: [sonnet]
  codex:
    params:
      model: [gpt-6.3-astra]
`;

test('a project inherits the generated default before any model order is saved', () => {
  const agents = readServerAgents(agentsText);
  if (!agents.ok) throw new Error('Invalid agent fixture');
  const table = modelTable([], new Map(), ['P2', null], agents.value.agents);
  const source = table.resolve(modelOrderKey('P2', 'W1'));
  expect(source?.key).toEqual(modelOrderKey(null));
  expect(source?.base).toBeUndefined();
  expect(source?.rows.map(row => row.agent)).toEqual(['claude', 'codex']);
});

test('the continuation uses the parent and default orders, and ends at a fixed parent', () => {
  const parent = modelOrderKey(null, 'W1');
  const child = modelOrderKey(null, 'W2');
  const definition = { kind: 'row', project: null, work: 'W2' } as const;
  const edits = new Map<string, Draft>([
    [id(definition), { key: definition, definition: { name: 'Build', description: '', deleted: false, parent: 'W1' } }],
    [id(parent), draftOf(parent)],
    [id(child), draftOf(child)],
  ]);
  const table = modelTable([], edits, [null], []);
  expect(table.continuation(child, table.resolve(child))).toEqual([parent, modelOrderKey(null)]);
  edits.set(id(parent), { ...draftOf(parent), fixed: true });
  const fixed = modelTable([], edits, [null], []);
  expect(fixed.continuation(child, fixed.resolve(child))).toEqual([parent]);
});
