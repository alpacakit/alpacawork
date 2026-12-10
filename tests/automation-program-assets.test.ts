import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { stringify } from 'yaml';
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
