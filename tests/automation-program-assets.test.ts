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
      assert.deepEqual(preparedBuiltin.config.on, {
        event: 'task.message',
        where: { by: 'human', type: 'instruction', role: 'user' },
      });
      assert.deepEqual(preparedBuiltin.config.uses?.ai?.reader, { agent: 'claude', model: 'haiku', effort: 'low' });
      assert.deepEqual(preparedBuiltin.config.uses?.ai?.worker, { agent: 'claude', model: 'opus', effort: 'medium' });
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
  const specA1Dir = join(root, 'spec-4-1-a1');
  mkdirSync(specA1Dir);
  writeFileSync(join(specA1Dir, 'main.ts'), `
    import type { Config, RunHandler, TriggerHandler } from 'alpacawork';

    export const config = {
      on: { event: 'task.message', where: { by: 'human', type: 'instruction', role: 'user' } },
      limits: { perDay: 40, aiCallsPerDay: 40, tasksPerRun: 1, waitForPrevious: false },
      uses: { ai: {
        reader: { agent: 'claude', model: 'haiku', effort: 'low' },
        worker: { agent: 'claude', model: 'opus', effort: 'medium' },
      } },
    } satisfies Config;

    /** Check whether the instruction is long enough and untruncated. */
    export const trigger: TriggerHandler<typeof config> = async event => ({
      run: event.description.length >= 40 && !event.descriptionTruncated,
      reason: 'Long enough to hold a rule',
    });

    type Rule = { rule: string; count: number; tasks: string[]; askedIn: string | null };
    const PATH = 'rules.json';

    /** Tally rules from instructions in rules.json and create a task after three occurrences. */
    export const run: RunHandler<typeof config> = async (event, aw) => {
      const { z } = aw;

      const file = await aw.folder.get({ path: PATH });
      const rules: Rule[] = JSON.parse(file.content ?? '[]');

      const { reply } = await aw.agent.run({
        ai: 'reader',
        prompt: 'Pick the rules in data.instruction that should hold for later work. ' +
          'For each, give the index of the same rule in data.known, or null if it is new. ' +
          'Answer only. Do not edit files and do not create tasks.',
        data: { instruction: event.description, known: rules.map(r => r.rule) },
        schema: z.object({
          found: z.array(z.object({ rule: z.string(), known: z.number().int().nullable() })),
        }),
      });
      if (reply.found.length === 0) return { summary: 'No rule in this instruction.' };

      for (const { rule, known } of reply.found) {
        const hit = known === null ? undefined : rules[known];
        if (!hit) rules.push({ rule, count: 1, tasks: [event.task.id], askedIn: null });
        else {
          hit.count += 1;
          hit.tasks = [...hit.tasks.filter(id => id !== event.task.id), event.task.id].slice(-5);
        }
      }
      const saved = await aw.folder.put({
        path: PATH, content: JSON.stringify(rules, null, 2), expectedDigest: file.digest,
      });

      const ripe = rules.filter(r => r.count >= 3 && r.askedIn === null);
      if (ripe.length === 0) return { summary: \`Counted \${reply.found.length} rule(s).\` };
      const { taskId } = await aw.tasks.createAndRequest({
        title: 'Propose project rules from repeated instructions',
        instruction: 'The rules in the reference data were given 3 times or more. Propose where each belongs.',
        data: { rules: ripe.map(({ rule, count, tasks }) => ({ rule, count, tasks })) },
        ai: 'worker',
        awaitReview: true,
      });

      for (const r of ripe) r.askedIn = taskId;
      await aw.folder.put({
        path: PATH, content: JSON.stringify(rules, null, 2), expectedDigest: saved.digest,
      });
      return { summary: \`Asked in \${taskId}.\`, notify: true };
    };
  `);
  const specA1BasicDir = join(root, 'spec-4-1-a1-basic');
  mkdirSync(specA1BasicDir);
  writeFileSync(join(specA1BasicDir, 'main.ts'), `
    import type { AlpacaworkError, Config, RunHandler } from 'alpacawork';

    export const config = {
      on: { event: 'task.message', where: { by: 'human', type: 'instruction', role: 'user' } },
      limits: { perDay: 40, aiCallsPerDay: 40, tasksPerRun: 1, waitForPrevious: false },
      uses: { ai: { worker: { agent: 'claude', model: 'opus', effort: 'medium' } } },
    } satisfies Config;

    /** Exercise the basic-API variant of spec 4.1 step 4. */
    export const run: RunHandler<typeof config> = async (_event, aw) => {
      const ripe = [{ rule: 'Use English', count: 3, tasks: ['T1', 'T2', 'T3'] }];
      const { taskId } = await aw.tasks.create({
        title: 'Propose project rules from repeated instructions', awaitReview: true,
      });
      try {
        await aw.tasks.request({
          taskId, ai: 'worker',
          instruction: 'The rules in the reference data were given 3 times or more. Propose where each belongs.',
          data: { rules: ripe.map(({ rule, count, tasks }) => ({ rule, count, tasks })) },
        });
      } catch (error) {
        const refused = ['invalid', 'forbidden', 'conflict', 'limit', 'temporary'];
        if (refused.includes((error as AlpacaworkError).code)) await aw.tasks.stop({ taskId });
        throw error;
      }
      return { summary: \`Asked in \${taskId}.\`, notify: true };
    };
  `);
  const folderCheckDir = join(root, 'folder-check');
  mkdirSync(folderCheckDir);
  writeFileSync(join(folderCheckDir, 'main.ts'), `
    import type { TriggerContext, AutomationEvent } from 'alpacawork';
    export const config = { on: { event: 'schedule', where: { cron: '0 3 * * *' } }, limits: { perDay: 5 } } as const;
    /** Verify folder and automation.get declarations accept omitted and explicit projectId. */
    export async function trigger(_event: AutomationEvent, context: TriggerContext) {
      await context.automation.get();
      await context.folder.list();
      await context.folder.list({ projectId: 'P1' });
      const file = await context.folder.get({ path: 'notes.md', projectId: 'P1' });
      await context.folder.put({ path: 'notes.md', content: 'hi', expectedDigest: file.digest, projectId: 'P1' });
      if (file.digest) await context.folder.edit({ path: 'notes.md', expectedDigest: file.digest, edits: [{ oldText: '', newText: '!' }], projectId: 'P1' });
      return { run: false, reason: 'checked' };
    }
    /** Empty run for declaration type check. */
    export function run() { return { summary: 'ok' }; }
  `);
  const program = ts.createProgram([
    ...mainFiles,
    join(specA1Dir, 'main.ts'),
    join(specA1BasicDir, 'main.ts'),
    join(folderCheckDir, 'main.ts'),
    join(root, automationDeclarations[0].path),
  ], {
    allowImportingTsExtensions: true, module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022,
    noEmit: true, skipLibCheck: true, strict: true, types: [],
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: file => file, getCurrentDirectory: () => root, getNewLine: () => '\n',
  }));

  const withDefaults = instructionLessons('en').files
    .map(file => ({ ...file, source: file.source.replace("model: 'haiku'", 'model: null') }));
  assert.deepEqual(
    prepareAutomationVersion(root, withDefaults, new Date('2026-12-13T00:00:00Z'), false).aiUses,
    { named: { reader: ['run.agent.run'], worker: ['tasks.createAndRequest'] }, default: [] },
  );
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

test('both tasks.createAndRequest and agent.run AIs may omit model and effort and record their uses', () => {
  const taskOnly = [{ path: 'main.ts', source: `
    export const config = {
      on: { event: 'signal' },
      limits: { perDay: 5, tasksPerRun: 1 },
      uses: { ai: { worker: { agent: 'claude', model: null, effort: null }, backup: { agent: 'claude', model: null, effort: null } } },
    };
    /** Request a task using a task-only AI with default model and effort. */
    export const run = async (_event: unknown, context: {
      tasks: {
        createAndRequest: (x: unknown) => Promise<{ taskId: string; runId: string }>;
        request: (x: unknown) => Promise<{ taskId: string; runId: string }>;
      };
    }) => {
      const { taskId } = await context.tasks.createAndRequest({ title: 'Follow up', ai: ['worker', 'backup'], instruction: 'Handle the signal.' });
      await context.tasks.request({ taskId, ai: 'backup', instruction: 'Follow up.' });
      return { summary: 'done' };
    };
  ` }];
  const saved = prepareAutomationVersion('/unused', taskOnly, new Date('2026-12-13T00:00:00Z'), false);
  assert.deepEqual(saved.aiUses, {
    named: {
      worker: ['tasks.createAndRequest'],
      backup: ['tasks.createAndRequest', 'tasks.request'],
    },
    default: [],
  });

  const alsoRuns = [{ path: 'main.ts', source: `
    export const config = {
      on: { event: 'signal' },
      limits: { perDay: 5, tasksPerRun: 1 },
      uses: { ai: { worker: { agent: 'claude', model: null, effort: null } } },
    };
    /** Run an agent and request a task with the same AI. */
    export const run = async (_event: unknown, context: {
      agent: { run: (x: unknown) => Promise<{ reply: string; runId: string }> };
      tasks: { createAndRequest: (x: unknown) => Promise<{ taskId: string; runId: string }> };
    }) => {
      await context.agent.run({ ai: 'worker', prompt: 'Check' });
      await context.tasks.createAndRequest({ title: 'Follow up', ai: 'worker', instruction: 'Handle the signal.' });
      return { summary: 'done' };
    };
  ` }];
  const savedBoth = prepareAutomationVersion('/unused', alsoRuns, new Date('2026-12-13T00:00:00Z'), false);
  assert.deepEqual(savedBoth.aiUses, { named: { worker: ['run.agent.run', 'tasks.createAndRequest'] }, default: [] });
});
