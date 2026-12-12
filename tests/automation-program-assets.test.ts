import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { stringify } from 'yaml';
import { z } from 'zod';
import {
  automationEvents, automationOperations,
} from '@alpacawork/contract/automation-program';
import { automationDeclarations, automationExamples } from '@alpacawork/contract/automation-program-assets';
import { instructionLessons } from '@alpacawork/backend/test-dist/automations/builtin/instruction-lessons/source.js';
import { analyzeAutomationBundle } from '@alpacawork/backend/test-dist/automations/bundle-source.js';
import { prepareAutomationVersion } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { fixtureAgentSetting, installAgentStub } from './helpers/agent-stub.ts';

test('the distributed examples and built-in program pass the save checks', t => {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-automation-examples-'));
  const path = process.env.PATH;
  t.after(() => {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    rmSync(root, { recursive: true, force: true });
  });
  process.env.PATH = installAgentStub(root, 'claude');
  const worker = fixtureAgentSetting('claude');
  worker.params = Object.fromEntries(Object.keys(worker.params).map(key => [key, []]));
  writeFileSync(join(root, 'config.yaml'), stringify({ agents: { claude: fixtureAgentSetting('claude'), worker } }));
  const kinds = ['signal', 'task.message', 'task.message', 'task.state_changed', 'run.state_changed', 'schedule'].sort();
  const prepared = automationExamples.map(({ name, files }) => {
    try { return prepareAutomationVersion(root, [...files]); }
    catch (cause) { throw new Error('The distributed example failed the save checks: ' + name, { cause }); }
  });
  assert.deepEqual(prepared.map(({ config }) => config.on.event).sort(), kinds);

  const exampleMainFiles = automationExamples.map(({ name, files }) => {
    const dir = join(root, 'example-' + name);
    mkdirSync(dir);
    for (const { path, source } of files) writeFileSync(join(dir, path), source);
    return join(dir, 'main.ts');
  });
  const mainFiles = [
    ...exampleMainFiles,
    ...(['en', 'ja'] as const).map(locale => {
      const { files } = instructionLessons(locale);
      const preparedBuiltin = prepareAutomationVersion(root, files);
      assert.equal(preparedBuiltin.config.on.event, 'task.message');
      assert.deepEqual(preparedBuiltin.config.uses?.ai?.judge, { agent: 'claude', model: 'haiku', effort: 'low' });
      assert.deepEqual(preparedBuiltin.config.uses?.ai?.worker, { agent: 'claude', model: 'opus', effort: 'low' });
      const dir = join(root, locale);
      mkdirSync(dir);
      for (const { path, source } of files) writeFileSync(join(dir, path), source);
      return join(dir, 'main.ts');
    }),
  ];
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  for (const index of [0, 1] as const) {
    const { path, source } = automationDeclarations[index];
    writeFileSync(join(root, path), source);
  }
  const program = ts.createProgram([...mainFiles, join(root, automationDeclarations[0].path)], {
    allowImportingTsExtensions: true, module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022,
    noEmit: true, skipLibCheck: true, strict: true, types: [],
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: file => file, getCurrentDirectory: () => root, getNewLine: () => '\n',
  }));

  const invalid = instructionLessons('en').files
    .map(file => ({ ...file, source: file.source.replace("model: 'haiku'", 'model: null') }));
  assert.throws(() => prepareAutomationVersion(root, invalid), /Fix the issues/);
});

test('values received by automation programs have no optional fields', () => {
  const optional: string[] = [];
  const visit = (node: unknown, path: string, seen: Set<object>) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    const schema = node as Record<string, unknown>;
    if (schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)) {
      const required = new Set(Array.isArray(schema.required) ? schema.required : []);
      for (const [key, property] of Object.entries(schema.properties as Record<string, unknown>)) {
        if (!required.has(key)) optional.push(`${path}.${key}`);
        visit(property, `${path}.${key}`, seen);
      }
    }
    if (schema.items) visit(schema.items, `${path}[]`, seen);
    if (Array.isArray(schema.prefixItems)) schema.prefixItems.forEach((item, index) => visit(item, `${path}[${index}]`, seen));
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      visit(schema.additionalProperties, `${path}[*]`, seen);
    }
    for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
      const branches = schema[key];
      if (Array.isArray(branches)) branches.forEach((branch, index) => visit(branch, `${path}|${index}`, seen));
    }
    if (schema.$defs && typeof schema.$defs === 'object' && !Array.isArray(schema.$defs)) {
      for (const [name, def] of Object.entries(schema.$defs as Record<string, unknown>)) {
        visit(def, `${path}#$defs.${name}`, seen);
      }
    }
  };
  const subjects: [string, z.ZodType][] = [
    ...Object.entries(automationEvents).map(([kind, row]): [string, z.ZodType] => [`event:${kind}`, row.event]),
    ...Object.entries(automationOperations).map(([name, row]): [string, z.ZodType] => [`output:${name}`, row.output]),
  ];
  for (const [label, contract] of subjects) {
    visit(z.toJSONSchema(contract, { io: 'output', unrepresentable: 'any' }), label, new Set());
  }
  assert.deepEqual(optional, []);
});

test('static analysis reads ai.ask and tasks.create uses from the second handler argument', () => {
  const analyzed = analyzeAutomationBundle([{ path: 'main.ts', source: `
    export const config = { on: { event: 'signal' }, limits: { perDay: 5, tasksPerRun: 1 } };
    /** Judge incoming signal. */
    export const trigger = async (_event, ctx) => {
      await ctx.ai.ask({ ai: 'judge', prompt: 'Check' });
      return { run: true, reason: 'ok' };
    };
    /** Run follow-up action. */
    export async function run(_event, { ai: model, tasks }) {
      await model.ask({ ai: 'reviewer', prompt: 'Review' });
      await tasks.create({ title: 'Work', ai: 'worker', instruction: 'Do it' });
      await tasks.create({ title: 'Memo', ai: 'ignored', request: false });
      return { summary: 'done' };
    }
  ` }]);
  assert.deepEqual(analyzed.aiUses, {
    judge: ['trigger.ai.ask'],
    reviewer: ['run.ai.ask'],
    worker: ['tasks.create'],
  });
  assert.equal(analyzed.docs.trigger?.summary, 'Judge incoming signal.');
  assert.equal(analyzed.docs.run.summary, 'Run follow-up action.');

  const shadowed = analyzeAutomationBundle([{ path: 'main.ts', source: `
    export const config = { on: { event: 'signal' }, limits: { perDay: 5, tasksPerRun: 1 } };
    /** Shadow the context name. */
    export const run = async (_event, ctx) => {
      const inner = () => { const ctx = { ai: { ask() {} } }; ctx.ai.ask({ ai: 'hidden', prompt: 'x' }); };
      inner();
      await ctx.ai.ask({ ai: 'judge', prompt: 'Check' });
      return { summary: 'done' };
    };
  ` }]);
  assert.deepEqual(shadowed.aiUses, {});
});
