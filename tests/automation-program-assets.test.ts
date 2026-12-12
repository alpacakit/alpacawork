import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { stringify } from 'yaml';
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

  const mainFiles = (['en', 'ja'] as const).map(locale => {
    const { files } = instructionLessons(locale);
    const preparedBuiltin = prepareAutomationVersion(root, files);
    assert.equal(preparedBuiltin.config.on.event, 'task.message');
    assert.deepEqual(preparedBuiltin.config.uses?.ai?.judge, { agent: 'claude', model: 'haiku', effort: 'low' });
    assert.deepEqual(preparedBuiltin.config.uses?.ai?.worker, { agent: 'claude', model: 'opus', effort: 'low' });
    const dir = join(root, locale);
    mkdirSync(dir);
    for (const { path, source } of files) writeFileSync(join(dir, path), source);
    return join(dir, 'main.ts');
  });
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

test('generated SDK declarations use named types, have no optional fields on received values, and narrow unions strictly', t => {
  const source = automationDeclarations[0].source;
  assert.doesNotMatch(source, /__\d+/, 'Generated declaration must not emit synthetic __0 type aliases');

  const sourceFile = ts.createSourceFile('alpacawork.d.ts', source, ts.ScriptTarget.ES2022, true);
  const receivedTypes = new Set([
    'AutomationOrigin', 'EventTask', 'TaskListItem', 'TaskRecord', 'TaskSkills', 'TaskRun', 'SignalItem',
    'ScheduleEvent', 'TaskStateChangedEvent', 'TaskMessageEvent', 'RunStateChangedEvent', 'SignalEvent',
    'TasksGetOutput', 'TasksListOutput', 'FetchOutput', 'TasksCreateOutput', 'TasksCommentOutput',
    'SendOutput', 'DisableOutput',
  ]);
  const seen = new Set<string>();
  const optionalFields: string[] = [];
  const collectOptional = (typeName: string, node: ts.Node) => {
    if (ts.isPropertySignature(node) && node.questionToken) {
      optionalFields.push(`${typeName}.${node.name.getText(sourceFile)}`);
    }
    ts.forEachChild(node, child => collectOptional(typeName, child));
  };
  const visit = (node: ts.Node) => {
    if (ts.isTypeAliasDeclaration(node) && receivedTypes.has(node.name.text)) {
      seen.add(node.name.text);
      collectOptional(node.name.text, node.type);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  assert.deepEqual([...seen].sort(), [...receivedTypes].sort());
  assert.deepEqual(optionalFields, []);

  // Verify strict type narrowing and runtime rejection of omitted required flags.
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-sdk-strict-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  for (const index of [0, 1] as const) {
    writeFileSync(join(root, automationDeclarations[index].path), automationDeclarations[index].source);
  }
  const probe = join(root, 'probe.ts');
  writeFileSync(probe, `
    import type {
      AiMessageType, AiRole, FetchOutput, HumanMessageRole, HumanMessageType,
      SendOutput, TaskMessageEvent, TasksGetOutput,
    } from 'alpacawork';
    export function checkSend(res: SendOutput): number | null {
      if (res.preview) {
        const s: null = res.status;
        const b: null = res.body;
        return s ?? b;
      }
      const s: number = res.status;
      return s;
    }
    export function checkFetch(res: FetchOutput): number {
      return res.status;
    }
    export function checkMessage(event: TaskMessageEvent): [string, string, boolean] {
      if (event.by === 'human') {
        const kind: HumanMessageType = event.type;
        const role: HumanMessageRole = event.role;
        return [kind, role, event.descriptionTruncated];
      }
      const kind: AiMessageType = event.type;
      const role: AiRole = event.role;
      return [kind, role, event.descriptionTruncated];
    }
    export function checkTask(task: TasksGetOutput): [boolean, boolean] {
      return [task.preview, task.records[0]?.truncated ?? false];
    }
  `);
  const program = ts.createProgram([probe, join(root, automationDeclarations[0].path)], {
    allowImportingTsExtensions: true, module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022,
    noEmit: true, skipLibCheck: true, strict: true, types: [],
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: file => file, getCurrentDirectory: () => root, getNewLine: () => '\n',
  }));

  assert.equal(automationOperations.send.output.safeParse({ status: 200, body: null }).success, false);
  assert.equal(automationOperations.send.output.safeParse({ preview: true, status: 200, body: null }).success, false);
  assert.equal(automationOperations.send.output.safeParse({ preview: false, status: null, body: null }).success, false);
  assert.equal(automationOperations.send.output.safeParse({ preview: false, status: 200, body: 'ok' }).success, true);
  assert.equal(automationOperations.send.output.safeParse({ preview: true, status: null, body: null }).success, true);
  assert.equal(automationOperations.fetch.output.safeParse({ status: null, body: null }).success, false);
  assert.equal(automationOperations.fetch.output.safeParse({ status: 200, body: null }).success, true);
  assert.equal(automationEvents['task.state_changed'].event.safeParse({
    kind: 'task.state_changed', ref: 'L1', at: '2026-12-13T00:00:00.000Z', manual: false,
    task: { id: 'T1', title: 't', state: 'done', userRequested: true, origin: null },
    title: 't', description: '', from: 'doing', to: 'done',
  }).success, false);
});
