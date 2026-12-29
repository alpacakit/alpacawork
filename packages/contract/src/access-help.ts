/** Access is a view of real authorization decisions, never a second permission table. */
import { Problem } from '@alpacawork/core';
import { commandAction, decide, actsOf, isAutomationAiCaller, SEAT_TEXT, CONDITION_TEXT, type AccessCommand, type Action,
  type Caller, type CommandFacts, type TaskFacts, type Act } from './command-access.js';
import { operationReadActions, operationReadHelp, replyAccess, reportCallerRules, urgentRecipient, localCaller } from './access-boundaries.js';
import { localStopCaller } from './local-stop.js';

type Example = { label: string; action: Action; task?: Partial<TaskFacts>; asked?: boolean;
  /** The Task is the project above the Run callers' own (P0, above T1). */ above?: boolean };
const example = (command: AccessCommand, label: string, input: Record<string, unknown> = {},
  facts: CommandFacts = {}, task?: Partial<TaskFacts>): Example =>
  ({ label, action: commandAction(command, input, facts), task, asked: facts.askedTo !== undefined && facts.askedTo !== null });
const read: Example[] = [{ label: 'Read', action: { name: 'task.read' } }];
/** A read a Run may also make of the projects above its own: their policies reach its launches. */
const readUp: Example[] = [...read, { label: 'Read a project above the Run\'s own (Task here means that project)',
  action: { name: 'task.read' }, task: { id: 'P0', kind: 'project', parentId: null, project: 'P0' }, above: true }];
const readTree: Example[] = [{ label: 'Read', action: { name: 'task.list' } }];
const file: Example[] = [{ label: 'Write files', action: { name: 'file.write' } }];
const projectAddonFile: Example = { label: 'Write under addons/<installed add-on>/ in a project',
  action: { name: 'file.write', path: 'addons/example-addon/record.md' },
  task: { id: 'T1', kind: 'project', parentId: null, project: 'T1' } };
const held = { state: 'held', hold: true } as const;
const review = { state: 'waiting', baseState: 'waiting', userRequested: true } as const;
const failure = { state: 'error', baseState: 'error', userRequested: true } as const;

/** Only example inputs and their labels live here. commandAction and decide supply all permission facts. */
const accessExamples: Readonly<Record<string, readonly Example[]>> = {
  deploy: [{label:'Local deployment (Run acts on its own Task)',action:{name:'release'}}],
  'project.shelf': [{ label: 'Project catalog', action: { name: 'screen' } }],
  'task.get': readUp, 'task.returns': readUp, 'task.values': readUp, 'run.get': readUp, 'run.steps': readUp, 'run.conditions': readUp, 'run.summary': readUp, 'field.get': readUp,
  'field.list': [{ label: 'Read field definitions', action: { name: 'field.list' } }],
  'field.set': [{ label: 'Add or change a field definition', action: { name: 'field.set' } }],
  'field.delete': [{ label: 'Delete a field definition', action: { name: 'field.delete' } }],
  'field.use': [{ label: 'Project fields (Task here means the project)', action: { name: 'field.use' },
    task: { kind: 'project', id: 'T1', parentId: null, project: 'T1' } }],
  'task.file-get': readUp,
  'automation.types': [{ label: 'Read SDK types and examples', action: { name: 'automation.types' } }],
  'automation.pull': [{ label: 'Read source files', action: { name: 'automation.pull' } }],
  'automation.versions': [{ label: 'Read saved versions', action: { name: 'automation.versions' } }],
  'automation destination.list': [{ label: 'Read named destinations', action: { name: 'automation.destination.list' } }],
  'automation.save': [{ label: 'Save version', action: { name: 'automation.save' } }],
  'automation.rename': [{ label: 'Rename', action: { name: 'automation.rename' } }],
  'automation.get': [{ label: 'Read automation', action: { name: 'automation.get' } }],
  'automation.list': [{ label: 'List automations', action: { name: 'automation.list' } }],
  'automation.calendar': [{ label: 'Read calendar', action: { name: 'automation.calendar' } }],
  'automation run.list': [{ label: 'Read runs', action: { name: 'automation.run.list' } }],
  'automation run.get': [{ label: 'Read one run', action: { name: 'automation.run.get' } }],
  'automation.preview': [{ label: 'Preview a trial', action: { name: 'automation.preview' } }],
  'automation.try': [{ label: 'Try an automation', action: { name: 'automation.try' } }],
  'automation.new': [{ label: 'Create draft', action: { name: 'automation.new' } }],
  'automation.enable': [{ label: 'Enable', action: { name: 'automation.enable' } }],
  'automation approval.set': [{ label: 'Set one automation\'s edit approval mode', action: { name: 'automation.approval.set' } }],
  'automation result.set': [{ label: 'Choose how results are told', action: { name: 'automation.result.set' } }],
  'automation.disable': [{ label: 'Disable', action: { name: 'automation.disable' } }],
  'automation.restore': [{ label: 'Restore a saved version as the draft', action: { name: 'automation.restore' } }],
  'automation.signal': [{ label: 'Send signal', action: { name: 'automation.signal' } }],
  'automation.input': [{ label: 'Read run input', action: { name: 'automation.input' } }],
  'automation destination.set': [
    { label: 'Enter the private HTTPS destination directly', action: { name: 'automation.destination.set' } },
    { label: 'Set the destination from a delivered screen message', action: { name: 'automation.destination.set.from_request' } },
  ],
  'automation hook.get': [{ label: 'Read the private HTTP hook URL', action: { name: 'automation.hook.get' } }],
  'automation hook.new': [{ label: 'Create HTTP hook', action: { name: 'automation.hook.new' } }],
  'automation hook.rotate': [{ label: 'Replace HTTP hook key', action: { name: 'automation.hook.rotate' } }],
  'automation hook.delete': [{ label: 'Remove HTTP hook', action: { name: 'automation.hook.delete' } }],
  'automation run.stop': [{ label: 'Stop a run', action: { name: 'automation.run.stop' } }],
  'automation run.now': [{ label: 'Run once now', action: { name: 'automation.run.now' } }],
  'automation.delete': [{ label: 'Delete', action: { name: 'automation.delete' } }],
  'analysis.rebuild': [{ label: 'Rebuild the workspace analysis', action: { name: 'admin' } }],
  'analysis.tasks': readTree, 'analysis.usage': readTree,
  'analysis.list': readTree, 'analysis.task': readTree, 'analysis.turns': readTree,
  'analysis.condition-changes': readTree, 'analysis.change-results': readTree, 'analysis.compare': readTree, 'analysis.trace': readUp, 'analysis.findings': readUp, 'analysis.at': readUp,
  'task.list': readTree, 'run.list': readTree,
  'policy.list': [{ label: 'List the global policy and those of the projects it may read', action: { name: 'task.list' } }],
  'policy.get': [{ label: 'Read the global policy', action: { name: 'task.list' } }, ...readUp],
  'policy.set': [{ label: 'Replace the global policy or a project\'s own', action: { name: 'policy.set' } }],
  'change-history exclusions.get': [{ label: 'Read the rules', action: { name: 'task.list' } }],
  'change-history exclusions.set': [{ label: 'Replace the rules', action: { name: 'change-exclusions.set' } }],
  'change-history exclusions.add': [{ label: 'Add a rule', action: { name: 'change-exclusions.set' } }],
  'model rules.list': [{ label: 'List visible model rules', action: { name: 'task.list' } }, ...readUp],
  'model rules.get': [{ label: 'Read workspace roots', action: { name: 'task.list' } }, ...readUp],
  'model rules.preview': [{ label: 'Preview the workspace coordinator', action: { name: 'task.list' } }, ...readUp],
  'model rules.set': [{ label: 'Append rule versions', action: { name: 'model.rules.write' } }],
  'model rules.delete': [{ label: 'Delete a work row', action: { name: 'model.rules.write' } }],
  'model rules.restore': [{ label: 'Restore an earlier version', action: { name: 'model.rules.write' } }],
  'task.file-put': [...file, projectAddonFile], 'task.attachment-put': file, 'task.attachment-remove': file, 'task.attachment-move': file,
  'task.new': [
    example('task.new', '--no-from-user (Task here means --parent)', { fromUser: false }),
    example('task.new', '--no-from-user --parent <project>', { fromUser: false }, {}, { kind: 'project', id: 'T1', parentId: null, project: 'T1' }),
    example('task.new', '--from-user --parent <project>', { fromUser: true }, {}, { kind: 'project', id: 'T1', parentId: null, project: 'T1' }),
    example('task.new', '--kind project', { kind: 'project' }),
  ],
  'task.update': [
    example('task.update', '--title / --values-file / --analysis-subject', { title: 'Title', values: {}, analysisSubject: { kind: 'cause', key: 'idle' } }),
    example('task.update', '--cwd / --color / --alias / --from-user / --no-from-user', { cwd: '', color: '#39659b', alias: 'AW', fromUser: false }),
  ],
  'task.report': [
    example('task.report', '--withdraw <id> (question\'s Task)', { withdraw: 'Q1' }),
    example('task.report', '--state doing', { state: 'doing' }),
    example('task.report', '--state doing (own Run: progress; manager: return held Task)', { state: 'doing' }, {}, held),
    example('task.report', '--state waiting (Run: question; outside Run: submit review)', { state: 'waiting' }),
    example('task.report', '--state done (owner report)', { state: 'done' }),
    example('task.report', '--state done (target with an open question to the user)', { state: 'done' }, {},
      { baseState: 'doing', openUserQuestion: true }),
    example('task.report', '--values-file (--state doing/waiting/done)', { state: 'doing', values: {} }),
    example('task.report', '--state held', { state: 'held' }),
    example('task.report', '--state todo/error (return held Task)', { state: 'todo' }, {}, { ...held, baseState: 'todo' }),
    example('task.report', '--state waiting (own Run: question; manager: return held review)', { state: 'waiting' }, {}, { ...held, baseState: 'waiting', userRequested: true }),
    example('task.report', '--state done/stopped (return held terminal Task)', { state: 'done' }, {}, { ...held, baseState: 'done' }),
    example('task.report', '--state stopped', { state: 'stopped' }),
    example('task.report', '--state stopped (review or failed user-requested Task)', { state: 'stopped' }, {}, failure),
  ],
  'task.request': [
    example('task.request', 'Instruction to responsible', {}),
    example('task.request', 'Instruction to responsible (a task directly created by this automation)', {}, {}, { parentId: 'T1', originAutomationId: 'A1' }),
    example('task.request', '--agent <member> (including --review)', { agent: 'P4' }, { worker: true }),
    example('task.request', 'Instruction to failed user-requested Task', {}, {}, failure),
  ],
  'task.decide': [example('task.decide', 'Record a result decision'), example('task.decide', 'Accept a review (person or coordinator)', {}, {}, review)],
  'task.answer': [
    example('task.answer', 'Question addressed to user', { question: 'Q1' }, { askedTo: null, closed: false }),
    example('task.answer', '(question addressed to Task)', { question: 'Q1' }, { askedTo: 'T5', closed: false }),
    example('task.answer', '(closed; failed user-requested Task; addressed to user)', { question: 'Q1' }, { askedTo: null, closed: true }, failure),
    example('task.answer', '(closed; failed user-requested Task; addressed to Task)', { question: 'Q1' }, { askedTo: 'T5', closed: true }, failure),
  ],
  'dependency.set': [
    { label: 'Set dependencies', action: { name: 'dependency.write' } },
    { label: 'Set dependencies (failed user-requested Task)', action: { name: 'dependency.write' }, task: failure },
  ],
  'dependency.clear': [
    { label: 'Clear dependencies', action: { name: 'dependency.write' } },
    { label: 'Clear dependencies (failed user-requested Task)', action: { name: 'dependency.write' }, task: failure },
  ],
  'task.comment': [
    example('task.comment', 'Comment'),
    example('task.comment', 'Comment (trigger task or task created by this automation)', {}, {}, { parentId: 'T1', originAutomationId: 'A1' }),
    example('task.comment', '--urgent', { urgent: 'Reason' }),
  ],
  'task.move': [
    example('task.move', 'Within parent responsible\'s subtree', { parent: 'T6' }, { to: ['T6', 'T2', 'T1'] }),
    example('task.move', 'Outside that subtree', { parent: 'T7' }, { to: ['T7', 'T1'] }),
  ],
  ...Object.fromEntries((['archive', 'delete', 'restore'] as const).map(name =>
    [`task.${name}`, [example(`task.${name}`, 'Manage Task')]])),
  'agent.assign': [
    example('agent.assign', '--role responsible', { role: 'responsible' }),
    example('agent.assign', '--role responsible (a task directly created by this automation)', { role: 'responsible' }, {}, { parentId: 'T1', originAutomationId: 'A1' }),
    example('agent.assign', '--role responsible --replace', { role: 'responsible', replace: 'P2' }),
    example('agent.assign', '--role member', { role: 'member' }),
  ],
  'agent.handover': [example('agent.handover', 'Transfer responsibility')],
  'agent.release': [example('agent.release', 'Responsible placement', {}, { worker: false }),
    example('agent.release', 'Member placement', {}, { worker: true })],
  'run.stop': [example('run.stop', 'Target Run\'s Task')],
  'config.refresh-models': [{ label: 'Refresh model lists', action: { name: 'config.inspect' } }],
  'config.inspect': [{ label: 'Inspect executables', action: { name: 'config.inspect' } }],
  'config.set': [{ label: 'Change configuration', action: { name: 'config.set' } }],
  'settings.get': [{ label: 'Read the person\'s settings and notification choices', action: { name: 'settings.read' } },
    { label: 'Read automations.edit_approval and limits.*', action: { name: 'scoped-settings.read' } }],
  'settings.set': [{ label: 'Save one of the person\'s settings', action: { name: 'settings.set' } },
    { label: 'Save push.* or limits.* (workspace-wide or --project)', action: { name: 'scoped-settings.set' } },
    { label: 'Save automations.edit_approval', action: { name: 'scoped-settings.set.person' } }],
  'scoped-settings.get': [{ label: 'Read the settings a project can decide', action: { name: 'scoped-settings.read' } }],
  'scoped-settings.set': [{ label: 'Save push.* or limits.*', action: { name: 'scoped-settings.set' } },
    { label: 'Save automations.edit_approval', action: { name: 'scoped-settings.set.person' } }],
  'coordinator message.set': [{ label: 'Set the Tasks of a message', action: { name: 'coordinator.message' } }],
  'checklist.list': readUp, 'checklist.get': readUp, 'task checklist.get': read,
  'checklist.set': [{ label: 'Register a check in this project, or change one of its checks (--check)', action: { name: 'check.project' } },
    { label: 'Change a global check (--check)', action: { name: 'check.global' } }],
  'checklist folder.set': [{ label: 'Create or update a folder in this project', action: { name: 'check.project' } }],
  'checklist.promote': [{ label: 'Promote a source from this project along with other project checks', action: { name: 'check.promote' } }],
  'checklist.follow': [{ label: 'Follow a global check or change how this project verifies it', action: { name: 'check.project' } }],
  'checklist.unfollow': [{ label: 'Stop following a global check in this project', action: { name: 'check.project' } }],
  'checklist.delete': [{ label: 'Delete a check in this project', action: { name: 'check.project' } },
    { label: 'Delete a global check', action: { name: 'check.global' } }],
  'deliverable.get': read, 'deliverable.export': read,
  ...Object.fromEntries(['declare', 'add', 'update', 'drop'].map(name =>
    ['deliverable.' + name, [{ label: 'Write a task deliverable', action: { name: 'deliverable.write' } }]])),
  ...Object.fromEntries(['add', 'exclude', 'reopen', 'link'].map(name =>
    ['task checklist.' + name, [{ label: 'Manage the task checklist', action: { name: 'checklist.manage' } }]])),
  ...Object.fromEntries(['start', 'ok', 'ng', 'test'].map(name =>
    ['task checklist.' + name, [{ label: name === 'start' ? 'Record the start of a check' : 'Send a result', action: { name: 'checklist.result' } }]])),
  'host.measurements': [{ label: 'Read recorded measurements', action: { name: 'host.measurements' } }],
  'snippet.list': [{ label: 'List or search snippets', action: { name: 'snippet.list' } }],
  'snippet.get': [{ label: 'Read the full text of snippets', action: { name: 'snippet.read' } }],
  'snippet.set': [{ label: 'Add a snippet', action: { name: 'snippet.add' } },
    { label: 'Change a snippet', action: { name: 'snippet.set' } }],
  'snippet.delete': [{ label: 'Delete a snippet', action: { name: 'snippet.set' } }],
  'workspace.returns': [{ label: 'Retry returns', action: { name: 'admin' } }],
  'workspace.init': [{ label: 'Local administration', action: { name: 'admin' } }],
  'workspace.serve': [{ label: 'Local administration', action: { name: 'admin' } }],
  'workspace.maintenance': [{ label: 'Local administration', action: { name: 'admin' } }],
  ...Object.fromEntries(['build', 'pack', 'rollback', 'recover', 'operation', 'prune', 'status'].map(name =>
    [`release.${name}`, [{ label: 'Local release (Run acts on its own Task)', action: { name: 'release' } }]])),
};
const run = (taskId: string, worker = false): Caller => ({ kind: 'run', taskId,
  runId: `R${taskId.slice(1)}`, placementId: `P${taskId.slice(1)}`, role: worker ? 'worker' : 'owner', responsible: !worker });
const automationAgent = (projectId: string): Caller => ({
  kind: 'automation_agent_run', runId: 'R8', projectId,
});
const automationCoordinator = (projectId: string): Caller => ({
  kind: 'automation_coordinator_run', runId: 'R9', automationUuid: 'auto-1', automationId: 'A1',
  revision: 1, runNumber: 1, operationId: 'op-1', projectId, awaitReview: false, triggerTaskId: 'T9',
});
const callers = {
  human: { kind: 'human' }, coordinator: { kind: 'coordinator', source: 'claude', conversation: 'S1' },
  screenCoordinator: { kind: 'coordinator', source: 'screen', conversation: 'S1', runId: 'R1' },
  own: run('T3'), parent: run('T2'), member: run('T3', true), other: run('T4'), asked: run('T5'), foreign: run('T20'),
  automationAgent: automationAgent('T1'),
  automationAgentForeign: automationAgent('T10'),
  automationCoordinator: automationCoordinator('T1'),
  automationCoordinatorForeign: automationCoordinator('T10'),
} satisfies Record<string, Caller>;
type Person = keyof typeof callers;
const taskFor = (item: Example): TaskFacts => ({ id: 'T3', parentId: 'T2', project: 'T1', kind: 'task',
  state: 'doing', baseState: 'doing', hold: false, userRequested: false, ...item.task });
function permits(item: Example, person: Person, ownHeld: boolean): boolean {
  const caller = callers[person], task = taskFor(item);
  const runProject = caller.kind === 'run'
    ? (person === 'foreign' ? 'T10' : 'T1')
    : isAutomationAiCaller(caller) ? caller.projectId : null;
  const runProjectsAbove = (caller.kind === 'run' && person !== 'foreign') || person === 'automationAgent' || person === 'automationCoordinator' ? ['P0'] : [];
  const result = decide(caller, item.action, { task: item.action.name === 'task.list' ? null : task,
    quote: null, isInstalledAddon: name => name === 'example-addon',
    runProject,
    runProjectsAbove,
    runState: caller.kind !== 'run' ? null : ownHeld || (caller.taskId === task.id && task.hold) ? 'held' : 'doing' });
  return !(result instanceof Problem);
}
function peopleText(people: readonly Person[], item: Example): string {
  const remaining = new Set(people), text: string[] = [];
  if (remaining.has('human') && remaining.has('coordinator') && remaining.has('screenCoordinator')) {
    text.push(SEAT_TEXT.user);
    remaining.delete('human'); remaining.delete('coordinator'); remaining.delete('screenCoordinator');
  }
  if (remaining.has('human')) { text.push(SEAT_TEXT.human); remaining.delete('human'); }
  if (remaining.has('coordinator') && remaining.has('screenCoordinator')) {
    text.push('the coordinator'); remaining.delete('coordinator'); remaining.delete('screenCoordinator');
  }
  const runs: Person[] = ['own', 'parent', 'member', 'other', ...(item.asked ? ['asked' as const] : [])];
  if (runs.every(person => remaining.has(person))) {
    text.push(remaining.has('foreign') ? SEAT_TEXT.run
      : `${SEAT_TEXT.run} ${item.above ? CONDITION_TEXT.project_above : CONDITION_TEXT.same_project}`);
    remaining.delete('foreign');
    for (const person of runs) remaining.delete(person);
  } else if (['own', 'parent', 'other'].every(person => remaining.has(person as Person)) && !remaining.has('member')) {
    text.push(`${SEAT_TEXT.responsible} ${CONDITION_TEXT.same_project}`);
    for (const person of ['own', 'parent', 'other'] as const) remaining.delete(person);
  } else if (remaining.has('own') && remaining.has('member')) {
    text.push(SEAT_TEXT.placement); remaining.delete('own'); remaining.delete('member');
  }
  if (remaining.has('automationAgent') && remaining.has('automationCoordinator')) {
    if (remaining.has('automationAgentForeign') && remaining.has('automationCoordinatorForeign')) {
      text.push(SEAT_TEXT.automation_ai);
      remaining.delete('automationAgentForeign');
      remaining.delete('automationCoordinatorForeign');
    } else if (item.above) {
      text.push(`${SEAT_TEXT.automation_ai} ${CONDITION_TEXT.project_above}`);
    } else {
      text.push(`${SEAT_TEXT.automation_ai} ${CONDITION_TEXT.same_project}`);
    }
    remaining.delete('automationAgent');
    remaining.delete('automationCoordinator');
  } else if (remaining.has('automationCoordinator')) {
    const acts = actsOf(item.action, taskFor(item), callers.automationCoordinator);
    if (remaining.has('automationCoordinatorForeign')) {
      text.push(SEAT_TEXT.automation_coordinator);
      remaining.delete('automationCoordinatorForeign');
    } else if (item.above) {
      text.push(`${SEAT_TEXT.automation_coordinator} ${CONDITION_TEXT.project_above}`);
    } else if (acts.includes('task.comment')) {
      text.push(`${SEAT_TEXT.automation_coordinator} ${CONDITION_TEXT.automation_commentable}`);
    } else if (acts.includes('agent.assign') || acts.includes('task.request')) {
      text.push(`${SEAT_TEXT.automation_coordinator} ${CONDITION_TEXT.automation_direct}`);
    } else {
      text.push(`${SEAT_TEXT.automation_coordinator} ${CONDITION_TEXT.same_project}`);
    }
    remaining.delete('automationCoordinator');
  }
  const labels: Record<Person, string> = { human: SEAT_TEXT.human, coordinator: 'the coordinator in an outside conversation',
    screenCoordinator: SEAT_TEXT.screen_coordinator, own: SEAT_TEXT.own,
    parent: SEAT_TEXT.parent, member: 'a member Run of this Task', other: 'another Run in this project',
    foreign: 'a Run in another project', asked: SEAT_TEXT.own.replace('the Task', 'the addressed Task'),
    automationAgent: 'an automation agent Run',
    automationAgentForeign: 'an automation agent Run in another project',
    automationCoordinator: SEAT_TEXT.automation_coordinator,
    automationCoordinatorForeign: 'an automation coordinator Run in another project' };
  for (const person of remaining) text.push(labels[person]);
  return text.join('; or ') || 'none';
}
function permissionText(item: Example): string {
  const people = (Object.keys(callers) as Person[]).filter(person => person !== 'asked' || item.asked);
  const normal = people.filter(person => permits(item, person, false));
  const text = peopleText(normal, item);
  const runs = normal.filter(person => callers[person].kind === 'run');
  if (!runs.length) return text;
  const allowedHeld = runs.filter(person => permits(item, person, true));
  return text + (allowedHeld.length === runs.length ? ' [own Task held: allowed]' :
    !allowedHeld.length ? ' [own Task held: unavailable]' : ` [own Task held: ${peopleText(allowedHeld, item)}]`);
}
const unrestricted = new Set(['config.get', 'workspace.url', 'help', 'guide']);
const clientOnly = new Set(['server.show', 'server.set', 'server.unset']);
export const accessHelpPointer = 'Before executing, read Access in <group> <command> -h (roles, targets and options).';
export function accessHelp(command: string): string {
  if (clientOnly.has(command)) return '\nAccess: local client settings; outside server authorization. Changing the server grants no server permissions.';
  if (command === 'open') return '\nAccess: local; starts a browser on this PC and grants no server permissions.';
  if (unrestricted.has(command)) return '\nAccess: no role restriction at this entry; caller identification still applies.';
  if (command === 'run.stop-local') return `\nAccess: ${localStopCaller.help}`;
  if (command === 'coordinator memo.get' || command === 'coordinator memo.set')
    return `\nAccess: Only ${SEAT_TEXT.screen_coordinator} in the open conversation.`;
  if (command === 'coordinator reply.get') return `\nAccess: ${replyAccess.help}`;
  if (command === 'operation.get') return `\nAccess: ${operationReadHelp}\n  Referenced Tasks: only ${permissionText({ label: 'Referenced Tasks', action: operationReadActions(['T3'])[0]!.action })}.\n  Other receipts: only ${permissionText({ label: 'Other receipts', action: operationReadActions([])[0]!.action })}.`;
  const examples = accessExamples[command];
  if (!examples) throw new Error(`No access description for ${command}`);
  const groups = new Map<string, string[]>();
  for (const item of examples) {
    const permission = permissionText(item);
    groups.set(permission, [...(groups.get(permission) ?? []), item.label]);
  }
  const lines = [...groups].map(([permission, labels]) => `  ${labels.join(' / ')}: ${permission === 'none' ? 'no caller' : 'only ' + permission}.`);
  if (command === 'task.report') lines.push(
    '  Withdrawal: ask that responsible through task request; check task request -h for instruction access.',
    `  ${reportCallerRules.checkpoint.help}`, `  ${reportCallerRules.askTo.help}`, `  ${urgentRecipient.help}`);
  if (command === 'task.comment') {
    const index = lines.findIndex(line => line.includes('--urgent:'));
    if (index >= 0) lines[index] += ' ' + urgentRecipient.help.replace('--urgent: ', '');
  }
  if (command === 'task.update') lines.push('  Every changed field must be allowed.');
  if (['automation.get', 'automation.list', 'automation.calendar', 'automation run.list', 'automation run.get', 'automation.preview'].includes(command))
    lines.push('  A Run reads automations and runs only in its own project.');
  if (['automation.new', 'automation.save', 'automation.enable', 'automation.disable', 'automation.try', 'automation run.now', 'automation.signal'].includes(command))
    lines.push('  A Run of a task that an automation created is refused.');
  if (command === 'settings.get') lines.push('  A Run reads only the workspace-wide values and its own project\'s.');
  if (command.startsWith('analysis.') && command !== 'analysis.rebuild') lines.push("  A Run's analysis is restricted to its own project.");
  if (command === 'task.list') lines.push('  A Run\'s tree is restricted to its own project.');
  if (command === 'run.list') lines.push('  A Run lists only its own project\'s Task Runs, and its --under must be in that project. ' +
    'A person or the coordinator lists the whole workspace, the coordinator conversation\'s Runs included unless --under is given.');
  if (command === 'deploy' || command.startsWith('release.') || ['workspace.init', 'workspace.serve', 'workspace.maintenance'].includes(command))
    lines.push('  ' + localCaller.help);
  return `\nAccess (server authorization; user approval and state rules still apply):\n${lines.join('\n')}`;
}

/** Exhaustiveness evidence: every real act is explained by a CLI example, or explicitly has no CLI. */
const nonCliActs: readonly Act[] = ['automation.operate', 'automation.result.read', 'automation.pass', 'sdk.write', 'screen', 'coordinator.screen', 'coordinator.memo', 'runtime', 'update.review', 'update.confirm', 'update.cancel', 'update.automatic', 'update.check'];
export function describedActs(): Act[] {
  const result = new Set<Act>(nonCliActs);
  for (const examples of Object.values(accessExamples)) for (const item of examples)
    for (const caller of Object.values(callers)) for (const act of actsOf(item.action, taskFor(item), caller)) result.add(act);
  // operation get also uses screen for receipts naming no Task; the reply read has its own entry constraint.
  return [...result];
}
