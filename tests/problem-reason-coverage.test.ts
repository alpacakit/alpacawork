import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

// These administrative entry points cannot return their Problems to a running screen.
const cliOnly = new Set([
  'apps/backend/src/control/initialize.ts', 'apps/backend/src/workspace.ts',
  'packages/core/src/platform/index.ts', 'apps/backend/src/installation/public-setup.ts', 'apps/backend/src/installation/uninstall.ts',
  // cli/entries -> deployNode or CLI-only public-setup -> deploy -> deploy-source.
  'apps/backend/src/installation/deploy-entry.ts', 'apps/backend/src/installation/deploy.ts',
  'apps/backend/src/release/deploy-source.ts',
  'apps/backend/src/release/build.ts', 'apps/backend/src/release/entries.ts', 'apps/backend/src/release/layout.ts',
  'apps/backend/src/release/switch.ts', 'apps/backend/src/release/maintenance-process.ts',
  // Only the `migrate` commands reach these. (migration/state.ts also answers the screen.)
  ...['back', 'copy', 'open', 'remove-old', 'resolve', 'scoped-settings-v020', 'switch', 'transform-v020', 'verify']
    .map(name => `apps/backend/src/migration/${name}.ts`),
  // Signals arrive from webhooks, Runs and automation programs, and only programs hold program credentials.
  'apps/backend/src/receiver/automation-hook.ts', 'apps/backend/src/automations/signals.ts',
  'apps/backend/src/automations/program-credentials.ts',
  // `setup`, `uninstall` and `workspace init`.
  'apps/backend/src/installation/entries.ts', 'apps/backend/src/installation/setup.ts',
  // Checklists are written by Runs and the CLI; the screen reads them through receiver/checklist-timeline.ts.
  'apps/backend/src/control/checklist-commands.ts', 'apps/backend/src/control/deliverable-checks.ts',
]);
// restoreChanged already names the common restore refusal and has a complete translated next step.
// These dedicated public codes already express the complete source refusal, including status where needed.
const completeCodes = new Set(['attachmentRequestReplaced', 'urgentToUser', 'questionClosed', 'questionExpired',
  'questionStopped', 'restoreChanged', 'voiceTooLarge', 'voiceEmpty', 'voiceRecognitionFailed']);

// Only these top-level functions never answer the screen; the rest of each module does.
const cliOnlyFunctions = new Map([
  ['apps/backend/src/installation/files.ts', new Set(['assertProductDirectory'])],
  ['apps/backend/src/control/credentials.ts', new Set(['localManagementClaim'])],
  ['apps/backend/src/release/journal.ts', new Set(['assertFinishedJournalRemoval'])], // `uninstall`
  ['apps/backend/src/control/run-list.ts', new Set(['readRunList'])], // `run list`
  ['apps/backend/src/automations/bundle-commands.ts', new Set(['operateProblem'])], // automation programs
  ['apps/backend/src/control/deliverables.ts', new Set(['writeDeliverable'])], // `deliverable` writes
  ['apps/backend/src/control/deliverable-blobs.ts', new Set(['prepareBlob', 'registerBlob'])], // `deliverable` and `checklist` uploads
  ['apps/backend/src/migration/state.ts', new Set(['assertNoMovedEntriesIn'])], // `migrate`
  ['apps/backend/src/analysis/findings.ts', new Set(['thresholdsOf'])], // the screen sends no threshold
  ['apps/backend/src/entries.ts', new Set(['answerTask', 'checklistCaller', 'modelQueryJson'])], // CLI arguments
  // Automation folder files are read and written by automation programs.
  ['apps/backend/src/control/file-journal.ts', new Set(['decodeFolderText', 'requireAutomationFilePath', 'checkAutomationFolderSize'])],
  ['apps/backend/src/automations/bundle-runs.ts', new Set(['settleBundleRun'])], // the server settling its own runs
  // `checklist` writes. Restoring change history also writes checks, through the functions not named here.
  ['apps/backend/src/control/check-catalog.ts', new Set(['checkSources', 'checkDuplicate', 'checkRevision', 'fitOf',
    'promote', 'override', 'remove', 'writeCatalog', 'findChecks'])],
]);
// Refusals no person meets, in modules where no file or top-level function above can name them.
// Each message is written as it stands in the source.
const notForPeople: { file: string; why: string; messages: string[] }[] = [
  { file: 'apps/backend/src/entries.ts', why: 'CLI commands and Run scopes; the screen always sends a project.',
    messages: [`'Select a project with --project'`, `'Cannot request work on a project'`, `'Cannot comment on a project'`,
      `'Model rule does not exist'`, `'--role coordinator does not take --task, --project, --work or --item'`, `'Choose --task or --project'`] },
  { file: 'apps/backend/src/receiver/entries.ts', why: 'The screen sends a reason only with a setting whose changes are kept.',
    messages: [`'No reason is kept for these settings. Leave the reason out.'`] },
  { file: 'apps/backend/src/control/deliverable-versions.ts', why: 'Only deliverable and checklist writes refuse through this helper.',
    messages: ['message'] },
  { file: 'apps/backend/src/control/file-journal.ts', why: 'Automation folder files are read and written by automation programs.',
    messages: [`'Use a project ID'`, `'File publication is pending'`, `'Use automations/<automation ID>/<relative text file path>'`] },
  { file: 'apps/backend/src/control/placements.ts', why: 'Guards a programming mistake.',
    messages: [`'Placement transaction callback must be synchronous'`] },
  { file: 'apps/backend/src/runs/execution-control.ts', why: 'Guards a programming mistake.',
    messages: [`'Update Run inspection must be synchronous'`] },
  { file: 'apps/backend/src/control/return-router.ts', why: 'The routing reader catches it and tries again.',
    messages: [`'Returns yielded to a Task write'`] },
  { file: 'apps/backend/src/receiver/routing-owner.ts', why: 'The routing reader catches it and tries again.',
    messages: [`'Routing waits for published facts or a waiting reader'`, `'Routing yielded while waiting for publication'`] },
  { file: 'apps/backend/src/control/change-history.ts', why: 'The person at the screen is never refused this.',
    messages: [`'Only a person can restore settings'`] },
  { file: 'apps/backend/src/control/requests.ts', why: 'Only a Run names review items.',
    messages: [`'The task owner assigns review items to a member'`] },
  { file: 'apps/backend/src/control/task-commands.ts', why: 'Only automation programs create tasks this way.',
    messages: [`'Tasks must be created directly below a project'`, `'An automation creates tasks directly below its project'`] },
  { file: 'apps/backend/src/analysis/scope.ts', why: 'Only a Run has a project of its own.',
    messages: [`'A Run reads only its own project'`] },
  { file: 'apps/backend/src/installation/first-run-skills.ts', why: 'The screen offers only skills that are not bundled.',
    messages: [`'This skill is bundled'`] },
  { file: 'apps/backend/src/receiver/server.ts', why: 'Answers automation programs.',
    messages: [`'This operation is outside the automation program grant'`] },
  { file: 'apps/backend/src/automations/bundle-commands.ts', why: 'Answers Runs and automation programs.',
    messages: [`'Use a message with one HTTPS destination on its own line'`, `'Only the screen coordinator can use a source Request'`, `'This operation requires an automation credential'`,
      `'Project does not exist'`] },
  { file: 'apps/backend/src/automations/bundle-runtime.ts', why: 'Server shutdown and answers to automation programs.',
    messages: [`'An automation process has not been confirmed stopped'`, `'Automation credential is not active'`,
      `'Operation ID belongs to a different operation'`, `'The run reached its CLI operation limit'`] },
  { file: 'apps/backend/src/control/task-commands.ts', why: 'Restoring a policy starts from the history of a project.',
    messages: [`'Project policy belongs to a project'`] },
  { file: 'apps/backend/src/control/task-request.ts', why: 'Only an automation sends a request this way.',
    messages: [`'This task cannot accept an automation request in its current state'`] },
  { file: 'apps/backend/src/control/task-decide.ts', why: 'The screen decides only on a result it shows, without a title.',
    messages: [`'Only a Task has a result'`, `'A decision title or description is for a review approval'`, `'Specify a member result when deciding on your own Task'`] },
  { file: 'apps/backend/src/control/check-catalog.ts', why: 'Answers `checklist` writes; a restore reports its own refusal.',
    messages: [`'A test check needs --command. Other checks have no test command.'`] },
  { file: 'apps/backend/src/automations/bundle-store.ts', why: 'A person is never refused.',
    messages: [`'Only a person enables a new version of this automation: its edit approval is manual'`] },
  { file: 'apps/backend/src/automations/bundle-commands.ts', why: 'A person is never refused.',
    messages: [`"Only a person tests a new version that reads the coordinator's conversation: its edit approval is manual"`] },
  { file: 'packages/core/src/platform/windows-service.ts', why: 'Services are installed from a terminal.',
    messages: [`'Task Scheduler needs absolute launcher paths without quotes, percent signs, exclamation marks or control characters'`] },
  { file: 'packages/raw/src/control-document.ts', why: 'Only `task` commands write the analysis subject.',
    messages: [`'Only a task has an analysis subject'`] },
];
function cliOnlyFunction(file: string, node: ts.Node) {
  return ts.isFunctionDeclaration(node) && ts.isSourceFile(node.parent) && !!node.name &&
    !!cliOnlyFunctions.get(file)?.has(node.name.text);
}
function missingProblemReasons(file: string, text: string) {
  if (cliOnly.has(file)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const missing: string[] = [];
  const visit = (node: ts.Node) => {
    if (cliOnlyFunction(file, node)) return;
    if (ts.isNewExpression(node) && node.expression.getText(source) === 'Problem') {
      const args = node.arguments ?? [];
      const code = args[0]?.getText(source).replace('PROBLEM_CODE.', '');
      const options = args[3];
      const reason = options && ts.isObjectLiteralExpression(options) && options.properties.some(property =>
        (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && property.name.getText(source) === 'reason');
      if (!reason && !completeCodes.has(code ?? '')) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        missing.push(`${file}:${line}: ${args[1]?.getText(source)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return missing;
}

test('every production Problem has an explicit reason unless its complete code or CLI-only boundary owns the text', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'apps/backend/src', 'packages/core/src', 'packages/db/src',
    'packages/raw/src', 'packages/runs/src'], { encoding: 'utf8' }).trim().split('\n').filter(file => file.endsWith('.ts') && existsSync(file));
  const missing = files.flatMap(file => missingProblemReasons(file, readFileSync(file, 'utf8')));
  const listed = new Set(notForPeople.flatMap(({ file, messages }) => messages.map(message => `${file}: ${message}`)));
  const withoutLine = (entry: string) => entry.replace(/:\d+:/, ':');
  assert.deepEqual(missing.filter(entry => !listed.has(withoutLine(entry))), []);
  const found = new Set(missing.map(withoutLine));
  assert.deepEqual([...listed].filter(entry => !found.has(entry)), [], 'remove these from notForPeople');
});

test('side errors keep reasons when copying a Problem code, message and path', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'apps/backend/src', 'packages/core/src'], { encoding: 'utf8' })
    .trim().split('\n').filter(file => file.endsWith('.ts') && existsSync(file));
  const missing: string[] = [];
  for (const file of files) {
    if (cliOnly.has(file)) continue;
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (cliOnlyFunction(file, node)) return;
      if (ts.isObjectLiteralExpression(node)) {
        const properties = node.properties.filter(ts.isPropertyAssignment);
        const named = (name: string) => properties.find(property => property.name.getText(source) === name);
        const code = named('code')?.initializer;
        const problemCode = code && ts.isPropertyAccessExpression(code) &&
          (code.expression.getText(source) === 'PROBLEM_CODE' || code.name.text === 'code');
        if (problemCode && named('message') && named('path')) {
          let reason = false;
          const find = (part: ts.Node) => {
            if ((ts.isPropertyAssignment(part) || ts.isShorthandPropertyAssignment(part)) && part.name.getText(source) === 'reason') reason = true;
            ts.forEachChild(part, find);
          };
          find(node);
          if (!reason) missing.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(missing, []);
});
