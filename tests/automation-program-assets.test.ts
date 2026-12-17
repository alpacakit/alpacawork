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
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { automationDeclarations, automationExamples } from '@alpacawork/contract/automation-program-assets';
import { uiLocales } from '@alpacawork/core/ui-language';
import { instructionLessons } from '@alpacawork/backend/test-dist/automations/builtin/instruction-lessons/source.js';
import { instructionLessonsWords } from '@alpacawork/backend/test-dist/automations/builtin/instruction-lessons/words.js';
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
    ...uiLocales.map(locale => {
      const { files } = instructionLessons(locale);
      const preparedBuiltin = prepareAutomationVersion(root, files);
      assert.deepEqual(preparedBuiltin.config.on, {
        event: 'task.message',
        where: { by: 'human', type: 'instruction' },
      });
      assert.equal(preparedBuiltin.config.uses?.ai, undefined);
      assert.deepEqual(preparedBuiltin.aiUses, {
        named: {},
        default: [
          { use: 'run.agent.run', purpose: instructionLessonsWords[locale].agentPurpose },
          { use: 'tasks.createAndRequest', purpose: instructionLessonsWords[locale].taskPurpose },
        ],
      });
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
    import type { ConditionContext, AutomationEvent } from 'alpacawork';
    export const config = { on: { event: 'schedule', where: { cron: '0 3 * * *' } }, limits: { perDay: 5 } } as const;
    /** Verify folder and automation.get declarations accept omitted and explicit projectId. */
    export async function condition(_event: AutomationEvent, context: ConditionContext) {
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

  assert.deepEqual(
    prepareAutomationVersion(root, instructionLessons('en').files, new Date('2026-12-13T00:00:00Z'), false).aiUses,
    { named: {}, default: [
      { use: 'run.agent.run', purpose: instructionLessonsWords.en.agentPurpose },
      { use: 'tasks.createAndRequest', purpose: instructionLessonsWords.en.taskPurpose },
    ] },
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
      worker: [{ use: 'tasks.createAndRequest', purpose: null }],
      backup: [{ use: 'tasks.createAndRequest', purpose: null }, { use: 'tasks.request', purpose: null }],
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
  assert.deepEqual(savedBoth.aiUses, {
    named: { worker: [{ use: 'run.agent.run', purpose: null }, { use: 'tasks.createAndRequest', purpose: null }] },
    default: [],
  });
});

test('a call records its literal purpose and ignores a variable, and an omitted AI on a task call is the default', () => {
  const files = [{ path: 'main.ts', source: `
    export const config = { on: { event: 'signal' }, limits: { perDay: 5, tasksPerRun: 1 } };
    /** Call AIs with literal and variable purposes. */
    export const run = async (_event: unknown, context: {
      agent: { run: (x: unknown) => Promise<{ reply: string; runId: string }> };
      tasks: {
        request: (x: unknown) => Promise<{ taskId: string; runId: string }>;
        createAndRequest: (x: unknown) => Promise<{ taskId: string; runId: string }>;
      };
    }) => {
      const purpose = 'From a variable';
      await context.agent.run({ purpose: '  Read the notice  ', prompt: 'Check' });
      await context.agent.run({ purpose: \`Summarize the notice\`, prompt: 'Check with a backtick' });
      await context.agent.run({ purpose, prompt: 'Check again' });
      await context.agent.run({ prompt: 'Check as const', purpose: 'Cast the input' } as const);
      await context.tasks.request({ taskId: 'T1', instruction: 'Follow up', purpose: 'Follow up on the notice' });
      await context.tasks.createAndRequest({ title: 'Follow up', instruction: 'Handle the notice' });
      return { summary: 'done' };
    };
  ` }];
  const saved = prepareAutomationVersion('/unused', files, new Date('2026-12-13T00:00:00Z'), false);
  assert.deepEqual(saved.aiUses, {
    named: {},
    default: [
      { use: 'run.agent.run', purpose: null },
      { use: 'run.agent.run', purpose: 'Cast the input' },
      { use: 'run.agent.run', purpose: 'Read the notice' },
      { use: 'run.agent.run', purpose: 'Summarize the notice' },
      { use: 'tasks.createAndRequest', purpose: null },
      { use: 'tasks.request', purpose: 'Follow up on the notice' },
    ],
  });
});

test('a literal purpose that breaks the input rule is refused when saved, naming its file and line', () => {
  for (const purpose of ['x'.repeat(41), 'First line\nSecond line']) {
    const source = [
      "export const config = { on: { event: 'signal' }, limits: { perDay: 5, tasksPerRun: 1 } };",
      '/** Call an AI. */',
      'export const run = async (_event: unknown, context: {',
      '  agent: { run: (x: unknown) => Promise<{ reply: string; runId: string }> };',
      '}) => {',
      '  await context.agent.run({',
      "    prompt: 'Check',",
      `    purpose: ${JSON.stringify(purpose)},`,
      '  });',
      "  return { summary: 'done' };",
      '};',
    ].join('\n');
    assert.throws(
      () => prepareAutomationVersion('/unused', [{ path: 'main.ts', source }], new Date('2026-12-13T00:00:00Z'), false),
      (error: unknown) => {
        assert.ok(error instanceof Problem);
        assert.equal(error.code, PROBLEM_CODE.invalidInput);
        const issue = error.issues?.find(item => item.path === 'main.ts:purpose');
        assert.ok(issue, JSON.stringify(error.issues));
        assert.equal(issue.params?.line, 8);
        return true;
      },
    );
  }
});

test('typed writes, type-only declarations, duplicate declarations, and non-string literal purposes are checked at save time', () => {
  const long = 'x'.repeat(41);
  const run = (body: string[], preamble: string[] = []) => [
    ...preamble,
    "export const config = { on: { event: 'signal' }, limits: { perDay: 5, tasksPerRun: 1 } };",
    '/** Run an automation step. */',
    'export const run = async (event: any, aw: any) => {',
    ...body,
    '};',
  ].join('\n');
  const noUses = { named: {}, default: [] };
  const cases: {
    name: string;
    files?: { path: string; source: string }[];
    source?: string;
    outcome: { aiUses?: unknown; directFetch?: boolean; error?: { path: string; line: number } };
  }[] = [
    ...['aw! = {};', '(aw as any) = {};', 'aw!++;', 'for (aw! of []) {}'].map(body => ({
      name: `a typed write (${body})`,
      source: run([body, `await aw.agent.run({ purpose: ${JSON.stringify(long)} });`]),
      outcome: { aiUses: noUses },
    })),
    {
      name: 'a write after a declared local type is still a write to the context',
      source: run([
        'function helper(other: any) {',
        '  declare var aw: any;',
        '  aw! = other;',
        '}',
        'helper({});',
        `await aw.agent.run({ purpose: ${JSON.stringify(long)} });`,
      ]),
      outcome: { aiUses: noUses },
    },
    {
      name: 'a declared local type does not hide the context from a nested function',
      source: run([
        'function helper() {',
        '  declare var aw: any;',
        "  return aw.agent.run({ purpose: 'Nested helper' });",
        '}',
        'return helper();',
      ]),
      outcome: { aiUses: { named: {}, default: [{ use: 'run.agent.run', purpose: 'Nested helper' }] } },
    },
    {
      name: 'a typed eval call',
      source: run([`(eval as any)('aw = {}');`, `await aw.agent.run({ purpose: ${JSON.stringify(long)} });`]),
      outcome: { aiUses: noUses },
    },
    {
      name: 'a type-only import named undefined does not hide the default AI',
      source: run(["await aw.agent.run({ ai: undefined, prompt: 'Check' });"], [
        "import type { Marker as undefined } from 'alpacawork';",
      ]),
      outcome: { aiUses: { named: {}, default: [{ use: 'run.agent.run', purpose: null }] } },
    },
    {
      name: 'a type-only import named fetch does not hide the global fetch',
      source: run(["fetch('/');"], ["import type { fetch } from 'alpacawork';"]),
      outcome: { directFetch: true },
    },
    {
      name: 'a declared const named fetch does not hide the global fetch',
      source: run(["fetch('/');"], ['declare const fetch: unknown;']),
      outcome: { directFetch: true },
    },
    {
      name: 'a duplicate parameter declaration is reported as a syntax error',
      source: run(['  const aw = 1;']),
      outcome: { error: { path: 'main.ts:source', line: 3 } },
    },
    {
      name: 'a duplicate const declaration is reported as a syntax error',
      source: run(['  const x = 1;', '  const x = 2;']),
      outcome: { error: { path: 'main.ts:source', line: 5 } },
    },
    {
      name: 'a numeric literal purpose is refused',
      source: run(['await aw.agent.run({ purpose: 42 });']),
      outcome: { error: { path: 'main.ts:purpose', line: 4 } },
    },
    {
      name: 'a null purpose is refused',
      source: run(['await aw.agent.run({ purpose: null });']),
      outcome: { error: { path: 'main.ts:purpose', line: 4 } },
    },
    {
      name: 'an invalid regular expression purpose is refused with the file and line',
      source: run(['await aw.agent.run({ purpose: /(/ });']),
      outcome: { error: { path: 'main.ts:purpose', line: 4 } },
    },
    {
      name: 'an invalid regular expression purpose in a re-exported JavaScript file is refused with its file and line',
      files: [
        { path: 'main.ts', source: "export { config, run } from './entry.js';" },
        {
          path: 'entry.js',
          source: [
            "export const config = { on: { event: 'signal' }, limits: { perDay: 5, tasksPerRun: 1 } };",
            '/** Run an automation step. */',
            'export const run = async (event, aw) => {',
            '  await aw.agent.run({ purpose: /(/ });',
            '};',
          ].join('\n'),
        },
      ],
      outcome: { error: { path: 'entry.js:purpose', line: 4 } },
    },
  ];

  for (const { name, source, files: fileList, outcome } of cases) {
    const files = fileList ?? [{ path: 'main.ts', source: source! }];
    if (outcome.error) {
      assert.throws(
        () => prepareAutomationVersion('/unused', files, new Date('2026-12-13T00:00:00Z'), false),
        (error: unknown) => {
          assert.ok(error instanceof Problem, name);
          assert.equal(error.code, PROBLEM_CODE.invalidInput, name);
          const issue = error.issues?.find(item => item.path === outcome.error!.path);
          assert.ok(issue, `${name}: ${JSON.stringify(error.issues)}`);
          assert.equal(issue.params?.line, outcome.error!.line, name);
          return true;
        },
      );
    } else {
      const saved = prepareAutomationVersion('/unused', files, new Date('2026-12-13T00:00:00Z'), false);
      if ('aiUses' in outcome) assert.deepEqual(saved.aiUses, outcome.aiUses, name);
      if ('directFetch' in outcome) assert.equal(saved.directFetch, outcome.directFetch, name);
    }
  }
});

test('automation calls use the local binding: nested parameters, blocks, and writes to the context', () => {
  const long = 'x'.repeat(41);
  const program = (body: string[]) => [
    "export const config = { on: { event: 'signal' }, limits: { perDay: 5, tasksPerRun: 1 } };",
    '/** Run an automation step. */',
    'export const run = async (event: any, aw: any) => {',
    ...body,
    '};',
  ].join('\n');
  const cases: { name: string; body: string[]; expected: { use: string; purpose: string }[] }[] = [
    {
      name: 'nested parameters shadow the context',
      body: [
        `const first = ({ aw }: any) => aw.agent.run({ purpose: ${JSON.stringify(long)} });`,
        `const second = (aw = {}) => aw.agent.run({ purpose: ${JSON.stringify(long)} });`,
        `const third = (...aw: any[]) => aw.agent.run({ purpose: ${JSON.stringify(long)} });`,
        "await aw.agent.run({ purpose: 'Outer' });",
        'first({}); second(); third();',
      ],
      expected: [{ use: 'run.agent.run', purpose: 'Outer' }],
    },
    {
      name: 'a nested block shadows the context',
      body: [
        '{',
        '  const aw = { agent: { run: () => null } };',
        `  aw.agent.run({ purpose: ${JSON.stringify(long)} });`,
        '}',
        "await aw.agent.run({ purpose: 'Outer' });",
      ],
      expected: [{ use: 'run.agent.run', purpose: 'Outer' }],
    },
    {
      name: 'a write to the context skips the entry',
      body: [
        'aw = { agent: { run: () => null } };',
        `await aw.agent.run({ purpose: ${JSON.stringify(long)} });`,
      ],
      expected: [],
    },
  ];
  for (const { name, body, expected } of cases) {
    const saved = prepareAutomationVersion('/unused', [{ path: 'main.ts', source: program(body) }], new Date('2026-12-13T00:00:00Z'), false);
    assert.deepEqual(saved.aiUses, { named: {}, default: expected }, name);
  }
});

test('an entry with type parameters records its calls and checks their purposes', () => {
  const source = (purpose: string) => [
    "export const config = { on: { event: 'signal' }, limits: { perDay: 5 } };",
    '/** Run with a generic event. */',
    'export const run = <E extends object>(event: E, aw: any) => {',
    `  aw.agent.run({ prompt: 'Check', purpose: ${JSON.stringify(purpose)} });`,
    "  return { summary: 'done' };",
    '};',
  ].join('\n');
  const saved = prepareAutomationVersion('/unused', [{ path: 'main.ts', source: source('Check the event') }], new Date('2026-12-13T00:00:00Z'), false);
  assert.deepEqual(saved.aiUses, { named: {}, default: [{ use: 'run.agent.run', purpose: 'Check the event' }] });
  assert.throws(
    () => prepareAutomationVersion('/unused', [{ path: 'main.ts', source: source('x'.repeat(41)) }], new Date('2026-12-13T00:00:00Z'), false),
    (error: unknown) => error instanceof Problem && error.issues?.some(item => item.path === 'main.ts:purpose' && item.params?.line === 4) === true,
  );
});

test('a local function parameter does not hide the automation context from the same entry', () => {
  const long = 'x'.repeat(41);
  for (const localFirst of [true, false]) {
    const localCall = `  function helper(aw: any) { return aw.agent.run({ prompt: 'Local', purpose: ${JSON.stringify(long)} }); }`;
    const officialCall = (purpose: string) => `  await aw.agent.run({ prompt: 'Official', purpose: ${JSON.stringify(purpose)} });`;
    const sourceFor = (purpose: string) => {
      const lines = [
        "export const config = { on: { event: 'signal' }, limits: { perDay: 5 } };",
        '/** Run a step. */',
        'export const run = async (event: any, aw: any) => {',
        ...(localFirst ? [localCall, officialCall(purpose)] : [officialCall(purpose), localCall]),
        '};',
      ];
      return { source: lines.join('\n'), officialLine: lines.findIndex(line => line.includes('Official')) + 1 };
    };

    const valid = sourceFor('Official');
    const saved = prepareAutomationVersion('/unused', [{ path: 'main.ts', source: valid.source }], new Date('2026-12-13T00:00:00Z'), false);
    assert.deepEqual(saved.aiUses, { named: {}, default: [{ use: 'run.agent.run', purpose: 'Official' }] });

    const invalid = sourceFor(long);
    assert.throws(
      () => prepareAutomationVersion('/unused', [{ path: 'main.ts', source: invalid.source }], new Date('2026-12-13T00:00:00Z'), false),
      (error: unknown) => {
        assert.ok(error instanceof Problem);
        assert.equal(error.code, PROBLEM_CODE.invalidInput);
        const issues = error.issues?.filter(item => item.path === 'main.ts:purpose') ?? [];
        assert.equal(issues.length, 1);
        assert.equal(issues[0]?.params?.line, invalid.officialLine);
        return true;
      },
    );
  }
});

test('direct network calls resolve fetch bindings through Babel scopes', () => {
  const bodies = [
    ['a default parameter and a body var', "function helper(url = fetch('/')) { var fetch = 1; return url; }\nhelper();"],
    ['a switch discriminant and a clause declaration', "switch (fetch('/')) { case 1: let fetch = 1; return fetch; }"],
    ['a computed key and a method parameter', "const entries = { [fetch('/')]: 1, method(fetch: any) { return fetch('/'); } };\nentries;"],
  ] as const;
  for (const [name, body] of bodies) {
    const source = [
      "export const config = { on: { event: 'signal' }, limits: { perDay: 5 } };",
      '/** Read external data. */',
      'export const run = async () => {',
      body,
      "  return { summary: 'ok' };",
      '};',
    ].join('\n');
    const saved = prepareAutomationVersion('/unused', [{ path: 'main.ts', source }], new Date('2026-12-13T00:00:00Z'), false);
    assert.equal(saved.directFetch, true, name);
  }
});
