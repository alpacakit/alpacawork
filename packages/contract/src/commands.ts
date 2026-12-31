import { resumeStatusInput, resumeStatusSchema } from './resume-continuation.js';
import { modelRulesGetInput, modelRulesListInput, modelRulesPreviewInput, modelRulesPreviewResultSchema,
  modelRulesDeleteInput, modelRulesReadResultSchema, modelRulesRestoreInput, modelRulesResultSchema, modelRulesSetInput } from './model-rules.js';
import { addVersionInput, declareInput, deliverableReceipt, deliverableReadResult, dropInput, exportInput, exportManifest, getDeliverableInput, updateInput } from './deliverables.js';
import { checkListInput, checkGetInput, checkFolderInput, checkSetInput, checkDeleteInput, checkPromoteInput, checkFollowInput, checkUnfollowInput,
  checklistGetInput, checklistLinkInput, checklistAddInput, checklistExcludeInput, checklistReopenInput, checklistStartInput, checklistStartResultSchema, checklistOkInput, checklistNgInput,
  checklistTestInput, checkListResultSchema, checkGetResultSchema, checkWriteResultSchema,
  checklistReadResultSchema, checklistAddResultSchema, checklistPreviewSchema, checklistSubmissionSchema } from './checklists.js';
import { verdictQuestionSchema } from './history-turns.js';
import { automationOriginSchema } from '@alpacawork/raw/automation';
import { runSummarySchema } from './run-summary.js';
import { analysisSubjectSchema } from '@alpacawork/raw/analysis-subject';
import { analysisTasksInput, analysisUsageInput, analysisListInput, analysisTaskInput, analysisTasksBreakdownViewSchema, analysisUsageBreakdownViewSchema,
  analysisUsageHistoryBreakdownViewSchema, analysisUsageChoicesViewSchema,
  analysisTraceInput, analysisTraceViewSchema, analysisFindingsInput, analysisFindingsViewSchema, analysisAtInput, analysisAtViewSchema,
  analysisSpanKinds, analysisMarkKinds, analysisFindingRules, ANALYSIS_FINDING_RULE_MEANINGS, ANALYSIS_STEPS_MISSING_MEANINGS, analysisConditionChangesInput, analysisConditionChangesViewSchema,
  analysisTasksViewSchema, analysisTasksCoreViewSchema, analysisTasksReworkViewSchema, analysisUsageViewSchema, analysisUnitListSchema, analysisUnitValuesSchema,
  analysisTasksProcessViewSchema, analysisTasksCheckViewSchema, analysisTasksWaitingViewSchema, analysisDrilldownViewSchema,
  analysisTasksCostViewSchema, analysisUsageCostViewSchema, analysisUsageOperationsViewSchema, analysisUsageDimensionsViewSchema, analysisTurnsActivityViewSchema,
  analysisJudgmentValues, analysisTaskBySchema, analysisTaskValues, analysisUsageBySchema, analysisUsageValues, analysisWaitingValues } from './analysis.js';
import { ANALYSIS_CHECK_ORDERS, ANALYSIS_COMPARE_BY, analysisCompareChoicesSchema, analysisCompareInput, analysisCompareViewSchema } from './analysis-compare.js';
import { ANALYSIS_WORK_SIZES } from './analysis-place.js';
import { CHANGE_STATES, analysisChangeResultsInput, changeDatesViewSchema, changeResultDetailSchema, changeResultsViewSchema,
  settingKindSchema } from './change-results.js';
import { ANALYSIS_REBUILD_WAIT_MS, analysisRebuildSchema, analysisTurnsInput, analysisTurnsViewSchema } from './analysis.js';
import { uiLocales } from '@alpacawork/core/ui-language';
import { AGENT_CHECK_MS, agentInspectionInput } from './server-settings.js';
import { codecs, createOutputContract, defineEntry, defineEntryEndpoint, defineEntryNode, defineEntryTree, optional, required, verifyEntryOutput,
  type EntryChannelBinding, type EntryTreeDefinition, type EntryTreeEndpoint, type ErasedEntryDefinition, type ParameterSet } from '@alpacakit/channels';
import { bindHttpEntry, type HttpEntryBinding } from '@alpacakit/channels/http';
import { mcpGuideName } from './mcp.js';
import { attachmentsPath, taskFilePath } from './task-file-route.js';
import { parseInput } from '@alpacawork/core';
import { commandPath, commandPrefix } from './command-path.js';
import { errorEntrySchema, problemReasonSchema } from './problem.js';
import type { JsonValue } from './json-value.js';
import { CHANGE_EXCLUSIONS_LIMIT, changeExclusionsAddInput, changeExclusionsGetInput, changeExclusionsSchema, changeExclusionsSetInput } from './change-exclusions.js';
import { policyGetInput, policyListInput, policyListSchema, policySchema, policySetInput } from './policy.js';
import { SCOPED_SETTING_KEYS, scopedSettingsGetInput, scopedSettingsResultSchema, scopedSettingsSetInput, settingsResultSchema } from './scoped-settings.js';
import { hostMeasurementsInput, hostMeasurementsSchema } from './host-contract.js';
import { SNIPPET_LIMITS, SNIPPET_MARK, SNIPPET_PLACEHOLDER, snippetDeleteInput, snippetGetInput, snippetListInput,
  snippetListResponseSchema, snippetSetInput, snippetsResponseSchema } from './snippets.js';
import { RESOLUTION_REASONS, RETURN_OUTCOMES } from './return-outcomes.js';
import { agentNameSchema, automationRunListMetaSchema, runReasonSchema, runRoleSchema, runStateSchema, stopResponseSchema, runStepsPageSchema, runStepDetailSchema, runConditionsViewSchema } from './run-contract.js';
import { beforeRestoreOperationSchema, unknownAfterRestoreOperationSchema } from './recovery.js';
import { attachmentResultSchema, taskGetPlacementSchema, startOrderSchema, taskLifecycleSchema, projectShelfInfoSchema, projectShelfSchema, taskPlanResultSchema, taskWriteResultSchema, taskReportResultSchema,
  taskRequestResultSchema, taskPlacementResultSchema, taskGetRunSchema, controlRunFilesSchema, workspaceUrlSchema } from './control-contract.js';
import { serverAgentChoicesSchema, serverInspectionSchema, serverSettingsSchema } from './server-settings.js';
import {
  automationListInput,
  automationHookResultSchema, automationInputInput, automationInputResultSchema, automationRunStopInput,
  automationSignalResultSchema, automationRunInput, automationTargetInput,
  automationPassInput, automationPassAsWrittenResultSchema,
} from './automation.js';
import {
  automationApprovalSetResultSchema,
  automationBundleSchema, automationCalendarSchema, automationDeclarationsSchema, automationDestinationListSchema, automationProgramInputs, automationProgramListResultSchema, jsonInput, jsonRecord, jsonValue,
  automationPassViewSchema, automationProgramPreviewResultSchema, automationTrialCandidatesResultSchema, automationTrialCandidateDisplaySchema, automationTrialPreviewResultSchema, automationTrialReceiptSchema, automationProgramRunReceiptSchema, automationProgramRunViewSchema,
  automationProgramRunsViewSchema, automationLatestResultsViewSchema, automationRunResultsViewSchema, automationRunWorkSchema, automationProgramViewResultSchema, automationProgramSaveResultSchema, automationVersionsResultSchema, automationDeleteResultSchema,
  AUTOMATION_DESTINATION_MAX_CHARS, automationPullResultSchema, coordinatorContextSchema,
  sdkCommandInputs, sdkCommandOutputs,
} from './automation-program.js';
import { z } from 'zod';
import { COORDINATOR_MEMO_LIMIT, coordinatorMemoSchema, coordinatorMemoSetInputSchema, coordinatorMessageSetResultSchema, coordinatorReplyGetInput } from './coordinator-contract.js';
import { taskValuesAtSchema, taskValuesChangeSchema, fieldGetResultSchema, fieldListResultSchema, fieldSetResultSchema,
  fieldDeleteResultSchema, PROJECT_SCHEMA, PROJECT_SUMMARY, DEFAULT_DIRECTION_FIELDS } from './task-schema.js';
import { ESTIMATE_MINUTES, MAX_CONTROL_BODY, MAX_DETAIL_LENGTH, MAX_INSTRUCTION_BYTES } from '@alpacawork/raw/values';
import { ASPECTS, CAUSES, PLACED_AS, REQUEST_DECISIONS, TAKEN, TRIGGERS, REASON_MEANINGS, placedReasonSchema, takenReasonSchema, triggerReasonSchema } from '@alpacawork/raw/reasons';
import { digestSchema, REPORT_TITLE_GUIDE_WIDTH, REPORT_TITLE_MAX_WIDTH, reportStateSchema, runIdSchema, taskIdSchema,
  taskKindSchema, taskStateSchema } from './fields.js';
import {
  dependencySetInput, dependencyClearInput, taskReturnsInput, taskValuesInput, taskListInput, taskGetInput, taskCreateInput, taskUpdateInput, taskReportInput,
  taskRequestInput, taskAnswerInput, taskDecideInput, taskCommentInput, taskMoveInput, taskLifecycleInput, agentAssignInput,
  agentHandoverInput, agentReleaseInput, runGetInput, runListInput, runStepsInput, singleRunInput, runStopInput,
  fieldSetInput, configSetShape, emptyInput, personSettingsSetShape, settingsGetInput, fieldGetInput, fieldDeleteInput, fieldUseInput, coordinatorMessageSetInput, coordinatorMessageSetRules,
  fieldUseRules, taskGetIncludes, type InputRule,
  ANSWER_DECISIONS, ruleHelp, taskListRules, taskCreateRules, taskUpdateRules, taskReportRules, taskRequestRules, agentAssignRules, validTaskFileName,
} from './inputs.js';

/** How an input is entered on the CLI. Its key is also the REST parameter name. */
export type CommandOption = {
  key: string;
  description: string;
  cliDetail?: string;
  cliKey?: string;
  kind: 'text' | 'boolean' | 'number' | 'list' | 'file' | 'json';
  max?: number;
  /** Read the same parameter from a file or stdin, bounded by this many bytes. */
  fileAlternative?: number;
  jsonFile?: true;
  relativePath?: true;
  nullable?: true;
  jsonScalar?: true;
  queryCount?: true;
  local?: true;
  apiOnly?: true;
  allowZero?: true;
  literalList?: true;
};
export function commandFlag(option: Pick<CommandOption, 'key' | 'kind' | 'cliKey'>): string {
  return '--' + (option.cliKey ?? option.key).replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()) +
    (option.kind === 'file' ? '-file' : '');
}

export function commandRuleHelp(command: Command, showFlags = false): string[] {
  return ruleHelp(command.rules ?? [], key => {
    const option = showFlags && command.options.find(option => option.key === key);
    return option ? commandFlag(option) : key;
  });
}

const groups: Readonly<Record<string, string>> = {
  deliverable: 'Manage task deliverables and their versions',
  dependency: 'Task execution order',
  automation: 'Manage work that starts on a schedule or trigger',
  'automation run': 'Automation runs: list, read, stop, or run once now',
  'automation approval': 'How edited versions of an automation are applied',
  'automation pass': 'What automations did with words before they arrived',
  'automation result': 'How an automation tells its results',
  'automation destination': 'Named private HTTPS destinations for automations',
  'automation hook': 'Private HTTP hooks for signal automations',
  project: 'Project management',
  analysis: 'Counted values of finished tasks and AI use, and one task\'s timeline',
  task: 'Tasks: read, plan, request work, report and record',
  'task file': 'Files in a Task folder',
  'task attachment': 'Files attached to a request',
  'task checklist': 'A Task\'s checklist: the checks it must pass, and their OK and NG results',
  agent: 'The responsible and the members placed on a Task',
  run: 'Unfinished Runs, Run results and stopping',
  coordinator: 'Coordinator conversation references',
  'coordinator reply': 'Answers referenced by the current Run’s messages',
  'coordinator message': 'The Tasks a message to the coordinator is shown under',
  'coordinator memo': 'Memo carried into the next coordinator session',
  'coordinator context': 'Coordinator memo and subsequent user messages',
  field: 'The fields Tasks write: read a Task\'s, choose a project\'s, define the ones every project shares',
  config: 'Server settings in config.yaml',
  model: 'Model and effort settings',
  'model rules': 'Versioned orders and defaults for model selection',
  policy: 'The policy agents follow: the global one, and each project\'s own with --project',
  'change-history': 'The change history of the workspace',
  'change-history exclusions': 'The files hidden from the change history, as rules written like a .gitignore',
  checklist: 'Checks to reuse in Tasks\' checklists: a project\'s own, and the global ones every project can use. A Task\'s own checklist and its OK and NG: task checklist',
  'checklist folder': 'Folders that sort the checks to reuse',
  host: 'This machine and the performance of the open screens',
  snippet: 'Saved instructions the user calls in the input',
  settings: 'Display, notification, reply-language and run-limit settings; the ones a project can decide for itself take --project',
  'scoped-settings': 'The settings a project can decide for itself',
  workspace: 'Workspace operations',
  operation: 'What a write saved, by its op-id',
  sdk: 'External SDK task, run, and settings operations',
  'sdk task': 'External SDK task operations',
  'sdk run': 'External SDK run operations',
  'sdk settings': 'External SDK settings operations',
};

/** CLI write contract; server operation IDs remain mandatory. Offline stop-local has its own explicit UUID. */
export const cliWriteHelp = 'Writes use a fresh operation ID unless you supply --op-id. After an unknown result the CLI tries the same request up to 3 times total within 65 seconds. Specify --op-id to check after process loss. Automatic IDs are not saved. An unknown-result error includes the ID and check command.';

const option = (kind: CommandOption['kind']) =>
  (key: string, description: string, extra: Pick<CommandOption, 'nullable' | 'local' | 'jsonScalar' | 'queryCount' | 'cliDetail' | 'allowZero' | 'fileAlternative'> = {}): CommandOption =>
    ({ key, description, kind, ...extra });
const text = option('text'), number = option('number'), boolean = option('boolean'), json = option('json');
const list = (key: string, description: string) =>
  option('list')(key, description, { cliDetail: 'Repeatable or comma-separated.' });
const file = (key: string, max: number, description: string,
  options: Pick<CommandOption, 'jsonFile' | 'relativePath'> = {}): CommandOption => ({
  key, description, kind: 'file', max, ...options,
  cliDetail: 'Use ' + (options.relativePath ? 'a relative or absolute path' : 'an absolute path') +
    ' to a regular UTF-8 file (a pipe such as /dev/fd/N is refused), or - for stdin (one option per command).',
});
export function commandCliOptions(command: Pick<Command, 'options'>): CommandOption[] {
  return command.options.filter(option => !option.apiOnly).flatMap(option => option.fileAlternative === undefined ? [option] : [
    option, { ...file(option.key, option.fileAlternative, option.description), cliKey: option.cliKey },
  ]);
}
const checkProject = text('project', 'Project ID (default: the Run’s project or the project for the current directory)');
const checklistTask = text('task', 'Task ID (default: the Run’s Task)');
const checkItem = text('item', 'Checklist item ID');
const checkKey = text('check', 'Check ID');
const checkPath = text('path', 'Slash-separated folder path');
const checkWhen = text('when', 'When this check or folder is relevant');
const checkRevision = number('expectedRevision', 'Current revision of the checks being changed, from checklist list', { allowZero: true });
const checkFit: CommandOption = { kind: 'list', key: 'fit', description: 'Source check, read revision and local verification in the form K12@3=wording',
  cliDetail: 'Repeat once for each source check.', literalList: true };
const checkDefinitionOptions = [text('text', 'What to verify'), text('pass', 'Pass condition'),
  text('how', 'How to verify: review, self or test'), text('command', 'Default test command')];
const checkCatalogOptions = [checkPath, checkWhen, ...checkDefinitionOptions, list('sourceTasks', 'Tasks whose instructions showed the check is needed')];
const checkCause = text('because', 'ID of the decision, request or answer that prompted this change');
const checkReason = text('reason', 'Why the check changes (required for AI and program callers)');
const checkPin = [number('version', 'Item version when the check started'), number('generation', 'Generation when the check started', { allowZero: true })];
const localParts = (key: string, description: string): CommandOption =>
  ({ key, description, kind: 'list', local: true, literalList: true, cliDetail: 'Repeatable.' });
const deliverable = text('id', 'Deliverable ID');
const deliveryNote = text('note', 'Short description');
const checkResultOptions = [checklistTask, list('saw', 'Versions checked, such as D12@3'),
  localParts('evidence', 'path=label[@D12@3#part:x,y,w,h][>D13]'),
  { ...json('evidence', 'Evidence metadata in upload order'), apiOnly: true as const }, checkItem, ...checkPin.map(option => ({ ...option, apiOnly: true as const })), checkCause,
  text('note', 'What you found or what fails, then the evidence')];
const checkExitCode = number('exitCode', 'Process exit code', { allowZero: true });
const help = (...lines: string[]) => `\n${lines.join('\n')}`;
/** What one compaction costs, wherever a command can ask for it. */
const COMPACTION_COST = 'Each compaction spends tokens: the model reads the conversation (about its current size, up to the context ' +
  'window, much of it cache reads) and writes a summary of a few thousand tokens. Codex compacts on its server and shows no count.';
const COMPACTION_REFUSALS = 'Copilot on Auto model selection cannot compact, nor can --compact-focus go to Codex or Grok. ' +
  'Grok\'s compaction follows its documentation and has not been tried signed in.';
/** The agents block, as config get returns it and config set saves it. */
const agentsHelp = 'agents: enabled profiles fill both AI stacks after their configured rows. The standard order is Claude, Codex, Antigravity, Grok, Copilot, then Pi Agent. ' +
  'Each can set adapter (for another name), enabled, ' +
  'command (an absolute executable path without arguments; omit for server PATH, unavailable for bundled runtimes), ' +
  'initialModel and models (per-model use, off and initial option values), ' +
  'or params (manual candidate lists by key; a leading - offers leaving the option out). Supported adapters without params follow the model list. ' +
  'env (additional variable names), without (model-specific keys to omit), and options. Omitted settings use the defaults of this version. ' +
  'Use [] for an empty candidate or environment list, and {} for an empty without map.';

const policyHelp = 'Agents get the global policy and those of the projects above their Task in their system instructions. ' +
  'Where two conflict, the project\'s wins over the global one, and a project\'s over those of the projects above it. ' +
  'A saved change reaches each Run from its next launch.';

const exclusionsHelp = 'One rule per line, written as in a .gitignore: *.tsv for every such file, cache/ for every folder of that name, ' +
  '~/.claude/skills/synced/ or a full path for one place, ! to bring files back (not those in a folder that is itself left out), # for a comment. The last rule that matches a file wins. ' +
  'The rules hold in every view of the change history. What changes in those files is still recorded, so it shows again once the rule is gone.';

/** The settings a person or the coordinator changes from the command line (settings get, settings set). */
const settingsHelp = `language: the screen's language (${uiLocales.join(', ')}). ai.language: the language the AI replies to the user in, ` +
  'a BCP 47 tag such as ja-JP, or null while none is chosen; the screen does not show it. ' +
  'timezone: an IANA time zone such as Asia/Tokyo, used by automations whose config names none, the day the AI limit counts and quiet hours; ' +
  'the time zone of the server\'s computer until one is chosen. ' +
  'The others are the screen\'s theme and notification choices, as settings get lists them.';

/** The settings under `scoped`: decided workspace-wide, and by a project for itself and the projects below it. */
const scopedSettingsHelp = `scoped lists ${SCOPED_SETTING_KEYS.join(', ')} with the value in effect and the scope that decides it. ` +
  'With --project, null as the value hands the decision back to the project above or the workspace. ' +
  'A change applies from the next Run, automatic request, notification and saved automation edit.';

/** The snippets, as the screen's Settings and the input's ; list show them. */
const snippetHelp = `A snippet is a text the user calls in the input by typing ${SNIPPET_MARK} and its key, or the start of its text when it has no key; the text goes into the input as it is. ` +
  `${SNIPPET_PLACEHOLDER} in the text is a part the user fills in each time: Tab, or pressing the part, selects it for the user to type over. ` +
  'category sorts snippets for the list; one exists while a snippet names it. Keys that differ only in letter case or width are the same key. ' +
  'uses counts how often the user put a snippet into the input; unseen marks one an AI added that the user has not seen in a list yet; auto marks for good one an AI added on its own judgment (without --source instruction), and the user\'s lists show it so; addedAt is when it was added. The input\'s ; list shows first those added in the last three days or unseen, the latest added leading, then the rest by uses. Settings shows unseen ones first in each category, then by uses. Those used as often go by the latest added first.';

type CommandKind = 'read' | 'write' | 'run';
export type FileBinding = {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  query?: readonly string[];
  headers?: Readonly<Record<string, string>>;
  contentDigest?: string;
  attachmentRoot?: 'attachments';
  body?: 'bytes';
  response?: 'bytes';
};
type CommandDetails<Output extends z.ZodType = z.ZodType> = {
  cli?: false;
  mcp?: false;
  help?: string;
  cliHelp?: string;
  runTimeoutMs?: number;
  attachesDiffs?: 'description';
  rules?: readonly InputRule<never>[];
  output: Output;
  file?: FileBinding;
};
type Input = z.ZodObject;

function command<Schema extends Input, Output extends z.ZodType>(kind: CommandKind, description: string, schema: Schema,
  options: CommandOption[], details: CommandDetails<Output>) {
  return { kind, description, schema, options, ...details };
}
const filePath = z.string().min(1).max(1024).refine(validTaskFileName, 'Safe Task-relative path required');
export const taskFileGetInput = z.object({ task: taskIdSchema, path: filePath });
export const taskFilePutInput = taskFileGetInput.extend({ expectedDigest: digestSchema.optional() });
export const attachmentInput = z.object({ task: taskIdSchema, requestId: z.string().min(1), name: z.string().min(1) });
export const attachmentMoveInput = z.object({ task: taskIdSchema, from: z.string().min(1), to: z.string().min(1) });

const taskId = text('task', 'Task ID (T<number>) or project ID (P<number>)');
const expectedTaskHash = text('expectedTaskHash', 'The Task\'s current hash: task.hash in task get or in the reply to the last write on this Task; ' +
  'one that has since changed (another write, or a Run starting or ending on the Task) is refused as conflict');
const placementRevision = number('expectedPlacementRevision', 'The placement\'s current revision: agents[].revision in task get, ' +
  'or agent.placement.revision in the reply to the agent write that last changed it');
const causeOptions = [
  text('cause', `Main cause for fix, redo or dropped: ${CAUSES.join(', ')}`),
  list('aspects', `Aspects affected by fix, redo or dropped: ${ASPECTS.join(', ')}`),
  text('note', 'One line on what went wrong. Optional with a cause, required for other.'),
];
const decisionOptions = (choices: readonly string[] = TAKEN) => [
  text('decision', `How you took the result: ${choices.join(', ')}`),
  text('result', 'Result ID (report, Run or return). When omitted, the server selects the current result.'),
  ...causeOptions,
];
const pickOptions = [
  text('work', 'Row name, path or ID from model rules list'),
  text('item', 'Main checklist item for the work, such as C1. Requires --work.'),
  json('exclude', 'Launch choices to exclude as a JSON array'),
  json('policyCandidates', 'Policy orders with their source project (null for the global policy) and work scope as a JSON array'),
];
const ruleProject = text('project', 'Project ID');
const ruleRole = text('role', 'Use coordinator for the workspace coordinator');
const ruleWork = text('work', 'Row name, path or ID');
const ruleKeyOptions = [
  boolean('root', 'Use the default order in this scope, or the workspace coordinator order with --role coordinator'),
  ruleProject, ruleRole, ruleWork,
  text('folder', 'Full catalog folder path for a work rule'), text('check', 'Catalog check ID for a work rule, such as K1'),
];
const modelWriteOptions = [
  number('expectedVersion', 'Latest number from model rules get, or 0 for a new row', { allowZero: true }),
  number('expectedActiveVersion', 'Effective version ID from model rules get, or null', { nullable: true }),
  text('reason', 'Why the rule changed (required for AI and program callers, up to 1,000 characters)'),
  boolean('replaceTemporary', 'Confirm replacement of a current temporary or trial version'),
];
const placementOptions = [
  text('placedAs', `Why this agent or launch selection: ${PLACED_AS.join(', ')}`),
  text('placedNote', 'One line for a placement exception'),
];
const directionOptions = [
  text('trigger', `What prompted the rewrite of a direction field: ${TRIGGERS.join(', ')}`),
  text('triggerNote', 'Optional one line explaining the direction trigger'),
];
const meanings = (flag: string, choices: Readonly<Record<string, string>>) =>
  Object.entries(choices).map(([choice, meaning]) => `--${flag} ${choice}: ${meaning}`);
const causeMeanings = [...meanings('cause', REASON_MEANINGS.cause), ...meanings('aspects', REASON_MEANINGS.aspects)];
const takenMeanings = [...meanings('decision', REASON_MEANINGS.taken), ...causeMeanings];
const placementMeanings = meanings('placed-as', REASON_MEANINGS.placedAs);
const directionGuide = [
  `An AI changing an existing direction field supplies --trigger. Default fields: ${DEFAULT_DIRECTION_FIELDS.join(', ')}.`,
  ...meanings('trigger', REASON_MEANINGS.trigger),
];
const TAKEN_GUIDE = 'Did you use the result as it is? Yes → adopted; no → fix, redo or dropped with --cause.';
const quote = text('quote', 'Record the user’s words. The quote grants no permission.');
const sourceRequest = text('sourceRequest', 'Screen message ID this write records; its own or a message delivered to the current Run');
const fromUser = boolean('fromUser', 'Whether the user asked for this Task; only directly below a project, never a child Task');
const reportTitle = text('title', `One plain-text line, display width up to ${REPORT_TITLE_MAX_WIDTH} ` +
  `(aim ${REPORT_TITLE_GUIDE_WIDTH}, wide characters count twice)`);
/** A description counts characters, each at most 4 UTF-8 bytes. */
const descriptionFile = file('description', MAX_DETAIL_LENGTH * 4, 'Description in Markdown');
/** Where a writer reads how to write a Task's values, and a project's own (no Task's schema names those). */
const TASK_VALUES_GUIDE = 'field get';
const PROJECT_VALUES_GUIDE = `${TASK_VALUES_GUIDE}; a project's own, ${PROJECT_SCHEMA.join(' and ')}: field list`;
/** A write's values: only the fields it changes, as `guide` describes them. */
const valuesFile = (description: string, guide = TASK_VALUES_GUIDE) => file('values', MAX_CONTROL_BODY, `${description}: JSON from field IDs to values. ` +
  `Omit to keep or use null to clear. Lists replace (${guide})`, { jsonFile: true });
const subjectOption = 'Analysis or improvement subject as JSON: {"kind":"cause","key":"long-wait"}, ' +
  '{"kind":"task","task":"T12"}, or {"kind":"period","from":"2026-11-01","to":"2026-11-07"}';
const urgent = (what: string) => text('urgent', `Why the requester must read ${what} now (one line)`);
const schemaTask = text('task', 'Task ID. Omit for the Run’s own Task, the resolved project or the default schema.',
  { cliDetail: 'See the cwd rule in alpacawork -h.' });

const automationEventFile = {
  ...file('syntheticEvent', 2 * 1024 * 1024, 'Synthetic event JSON file', { jsonFile: true, relativePath: true }), cliKey: 'event',
};
const automationId = text('automation', 'Automation ID (A<number>)');
const automationUnder = text('under', 'Project ID (P<number>)');
const automationName = text('name', 'Automation name: a short heading for what it does');
const automationTimezone = text('timezone', 'IANA timezone the days are cut in (default: the saved one)');
const automationReason = text('reason', 'Why this setting is changed (required for AI and program callers)');
const destinationSecret = (key: 'url' | 'header', description: string) =>
  text(key, description, { fileAlternative: AUTOMATION_DESTINATION_MAX_CHARS * 4 });

const taskReasonViewSchema = z.strictObject({
  log: z.string(), at: z.string(), by: z.enum(['human', 'main', 'placement']),
  on: z.enum(['request', 'answer', 'placement', 'values', 'stop', 'review', 'own_done', 'standalone']), request: z.string().optional(),
  taken: z.object({ ...takenReasonSchema.shape,
    of: z.strictObject({ request: z.string().nullable(), run: runIdSchema.nullable(), result: z.string().nullable() }).nullable() }).strict().optional(),
  placed: placedReasonSchema.optional(), trigger: triggerReasonSchema.optional(),
  question: verdictQuestionSchema.optional(), receivedRun: runIdSchema.nullable().optional(),
});
const taskGetResultSchema = z.looseObject({
  deliverables: z.array(z.string()),
  checklist: checklistPreviewSchema.optional(), checklistSubmissions: z.record(z.string(), checklistSubmissionSchema).optional(),
  task: z.looseObject({
    id: taskIdSchema, kind: taskKindSchema, parentId: taskIdSchema.nullable(), projectId: taskIdSchema,
    title: z.string(), state: taskStateSchema, baseState: taskStateSchema, hold: z.boolean(),
    lifecycle: taskLifecycleSchema, hash: digestSchema, folder: z.string(),
    values: z.record(z.string(), jsonRecord).optional(), origin: automationOriginSchema.optional(), analysisSubject: analysisSubjectSchema.optional(),
  }),
  shelf: projectShelfInfoSchema,
  agents: z.array(taskGetPlacementSchema),
  runs: z.array(taskGetRunSchema).optional(),
  reasons: z.array(taskReasonViewSchema).optional(),
  questions: z.array(z.looseObject({ id: z.string(), taskId: taskIdSchema, applicable: z.boolean() })),
  dependencies: startOrderSchema,
  errors: z.array(errorEntrySchema),
});
const operationResultSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('committed'), status: z.number().int(), body: jsonRecord }).strict(),
  z.object({ state: z.literal('committed_pending_delivery'), message: z.string() }).strict(),
  z.object({ state: z.enum(['not_found', 'needs_review', 'pending']) }).strict(),
  beforeRestoreOperationSchema, unknownAfterRestoreOperationSchema,
]);

const returnDeliverySchema = z.object({
  wakeRequestId: z.string(), reservedAt: z.string(), receivedAt: z.string().nullable(),
  consumedAt: z.string().nullable(), releasedAt: z.string().nullable(), releaseReason: z.string().nullable(),
}).strict();
const taskReturnsResultSchema = z.object({
  returns: z.array(z.object({
    id: z.string(), requestId: z.string().nullable(), outcome: z.enum(RETURN_OUTCOMES), toTaskId: taskIdSchema,
    boundaryRunId: runIdSchema.nullable(), causeLogId: z.string().nullable(), holdReason: z.string().nullable(),
    holdProblemReason: problemReasonSchema.nullable(), createdAt: z.string(),
    deliveries: z.array(returnDeliverySchema),
    resolution: z.object({ at: z.string(), reason: z.enum(RESOLUTION_REASONS) }).strict().nullable(),
    disposition: z.enum(['pending', 'carried', 'in_flight', 'disposed']),
    urgentReason: z.string().nullable(), receiptUnknown: z.boolean(),
  }).strict()),
  nextAfter: z.string().nullable(),
}).strict();
const workspaceReturnsSchema = z.object({
  acceptedRequestIds: z.array(z.string()),
  held: z.array(z.object({ taskId: taskIdSchema, reason: z.string(), project: taskIdSchema.optional() }).strict()),
}).strict();
const replyPageSchema = z.object({
  id: z.string(), answeredAt: z.string(), from: z.number().int().positive(), to: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(), text: z.string(), next: z.number().int().positive().nullable(),
}).strict();
const fileResultSchema = z.object({ path: z.string(), bytes: z.number().int().nonnegative() }).strict();

const taskListResultSchema = z.object({
  tasks: z.array(z.object({
    id: taskIdSchema, kind: taskKindSchema, parentId: taskIdSchema.nullable(), lifecycle: taskLifecycleSchema,
    title: z.string(), state: taskStateSchema, summary: z.string().optional(),
    match: z.looseObject({
      kind: z.enum(['id', 'title', 'values', 'history', 'runs', 'files', 'work']),
      excerpt: z.string(), otherMatches: z.number().int().nonnegative(),
    }).optional(),
  }).strict()),
  errors: z.array(errorEntrySchema), omitted: z.number().int().positive().optional(), cursor: z.string().optional(),
}).strict();

/** run list: one page of unfinished Runs, what was read, and when. */
const runListResultSchema = z.object({
  observedAt: z.iso.datetime({ offset: true }),
  scope: z.object({ project: taskIdSchema.nullable(), under: taskIdSchema.nullable(), coordinatorRuns: z.boolean() }).strict(),
  runs: z.array(z.object({
    id: runIdSchema, task: taskIdSchema.nullable(), project: taskIdSchema.nullable(), placementId: z.string().nullable(),
    role: runRoleSchema, agent: agentNameSchema, state: runStateSchema, reason: runReasonSchema.nullable(),
    stopRequested: z.boolean(), createdAt: z.iso.datetime({ offset: true }), startedAt: z.iso.datetime({ offset: true }).nullable(),
    parentRun: runIdSchema.nullable(),
    automation: automationRunListMetaSchema.nullable(),
  }).strict()),
  errors: z.array(errorEntrySchema), omitted: z.number().int().positive().optional(), cursor: z.string().optional(),
}).strict();

const analysisScope = [text('project', 'Project ID (nested projects included for people and the coordinator)'), text('timeZone', 'IANA zone (default: server zone)')];
const analysisPeriodOptions = [text('period', 'Calendar preset (today, 7d, 28d, all)'), text('end', 'Last day of the preset (YYYY-MM-DD)'),
  text('from', 'First local day of a custom range (YYYY-MM-DD)'), text('to', 'Last local day of a custom range (YYYY-MM-DD)')];
const analysisBucket = text('bucket', 'Include trends grouped by day, week or month');
const analysisTimelineScope = [text('task', 'Task ID (T<number>)'), text('scope', 'What a trace or an instant lists: self, the task\'s own (default); subtree, with every task under it'),
  text('timeZone', 'IANA zone for display (default: server zone)')];
const analysisUsageFilters = [text('model', 'Exact model name from collected results, the launch setting or the agent name, in that order'),
  text('effort', 'Exact recorded launch effort'), boolean('effortMissing', 'Only launches without a recorded effort')];
const analysisUsageProjection = text('view', 'What to return: period (selected days, default), history (trends of the whole record), breakdown (the --by breakdown alone), history-breakdown (whole-record stacked trends without rows), choices (paged model or effort choices with launch counts), operations (launches, failures and stopped or stalled usage), dimensions (one unified --by axis), or cost (what every launch cost at model prices with the tokens it was for, by model and role, and its cost by week)');
const analysisTaskGroups = analysisTaskBySchema.options.join(', ');
const analysisUsageGroups = analysisUsageBySchema.options.join(', ');

const definitions = {
  'help': command('read', 'List commands or read the full inputs and access for selected commands',
    z.object({ commands: z.array(z.string()).max(45).optional() }).strict(),
    [list('commands', 'Command names, e.g. task get')], { cli: false,
      output: z.object({ guide: z.string().optional(), commands: z.array(z.looseObject({ command: z.string(), kind: z.string(), description: z.string() })) }).strict() }),
  'guide': command('read', 'Read a bundled alpacawork skill document',
    z.object({ name: mcpGuideName }).strict(), [text('name', 'Skill file name; start with SKILL.md')],
    { cli: false, output: z.object({ name: mcpGuideName, text: z.string() }).strict() }),
  'analysis/rebuild': command('run', 'Rebuild the analysis totals across the entire workspace history', emptyInput, [],
    { output: analysisRebuildSchema, mcp: false, runTimeoutMs: ANALYSIS_REBUILD_WAIT_MS }),
  'analysis/tasks': command('read', 'Count finished tasks, acceptance totals and user judgments by period and trend bucket, with counts by wait kind and age at the end of each bucket and period (now for today), lifetime totals, unfinished waits and active analysis work', analysisTasksInput, [
    ...analysisScope, ...analysisPeriodOptions, analysisBucket, text('by', `Breakdown (${analysisTaskGroups})`),
    text('view', 'breakdown: return the --by breakdown alone; core: first acceptance and cost; rework: send-backs and questions; process: check verdicts, revisions and decisions by owners; check: one check in depth; waiting: current waiting and calendar; cost: what the accepted tasks cost at model prices, by role'),
    text('check', 'Check key from analysis compare --by check'),
    text('cursor', 'Cursor from the preceding check or breakdown page'), number('limit', 'Maximum rows per page (up to 100)'),
  ], { output: z.union([analysisTasksViewSchema, analysisTasksBreakdownViewSchema, analysisTasksCoreViewSchema, analysisTasksReworkViewSchema,
    analysisTasksProcessViewSchema, analysisTasksCheckViewSchema, analysisTasksWaitingViewSchema, analysisTasksCostViewSchema]) }),
  'analysis/usage': command('read', 'Count task launches and measured AI usage', analysisUsageInput, [
    ...analysisScope, ...analysisPeriodOptions, analysisBucket, ...analysisUsageFilters, analysisUsageProjection,
    text('by', `Breakdown (${analysisUsageGroups}). Model, effort, skill, tool and MCP breakdowns with --bucket include trends: each bucket lists nonzero [group index, count] pairs. Skill, tool and MCP trends start on their collection date`),
    text('cursor', 'Cursor from the preceding dimensions, choices or breakdown page'), number('limit', 'Maximum rows in a dimensions, choices or breakdown page (up to 100)'),
  ], { output: z.union([analysisUsageViewSchema, analysisUsageBreakdownViewSchema, analysisUsageHistoryBreakdownViewSchema, analysisUsageChoicesViewSchema, analysisUsageOperationsViewSchema, analysisUsageDimensionsViewSchema, analysisUsageCostViewSchema]) }),
  'analysis/list': command('read', 'List the tasks counted in a selected value', analysisListInput, [
    ...analysisScope, ...analysisPeriodOptions, ...analysisUsageFilters,
    text('set', 'Task set (passed, reworked, stopped, doneUnaccepted: done by its owner without the user accepting, accepted, finished, unfinished: not ended as of now whatever the period, judged: tasks with user judgments in the selected days, waitingForUser: awaiting your review or answer at the end of the last selected day (now for today), excluding held tasks, used)'),
    text('by', `Breakdown (used: ${analysisUsageGroups}. Other sets: ${analysisTaskGroups})`),
    text('key', 'Key from the selected row. Omit for skill, tool or MCP totals since collection began. Tool and MCP keys are JSON arrays [provider, name]'),
    text('value', `Per-task value (used: ${analysisUsageValues.join(', ')}. Judged: ${analysisJudgmentValues.join(', ')}; stops include holds; omit for all judgments. WaitingForUser: filter by ${analysisWaitingValues.join(', ')}; omit for all waiting tasks. Value is elapsed wait in milliseconds. Other sets: ${analysisTaskValues.join(', ')}). Tokens sum output, input and cache. OutputSpeed is output tokens per second of run time, over the Runs with tokens on record. Wasted tokens reflect the current state of each Run's task and its ancestors in the analysis unit: wastedStopped for stopped tasks, wastedStalled for tasks on hold or awaiting review, and wasted for both. Use calls to sum tool or MCP calls (a skill counts once for each Run that used it) and launches to count each matching Run once`),
    text('order', 'Order of the tasks, the most first: value (default; what the list is of), day (when it ended) or cost (at model prices: with --set used, what the Runs counted in the period cost, except in the drilldowns runFailures and turnActivity; otherwise what the task and those under it cost from its request to its acceptance or so far)'),
    text('text', 'Only tasks with this text in their ID or title'),
    text('cursor', 'Cursor from the preceding page'), number('limit', 'Maximum rows per page (up to 100)'),
    text('view', 'drilldown: list recorded evidence for a selected metric'),
    text('source', 'Metric whose records to list'),
    text('tab', 'Records for the selected source'),
    text('facet', 'Category of the selected metric'),
    text('decisionBy', 'Filter by decisions made by the user or AI'),
    text('decisionCode', 'Select a decision outcome'), text('decisionCause', 'Select a decision cause'),
    text('decisionAspect', 'Select a decision aspect'),
    text('task', 'Restrict the drill-down to one task or analysis unit'), text('check', 'Check key from analysis compare --by check'),
    text('metric', 'Select checks by firstNg, regressed or repeated; omit for any NG'),
    text('cause', 'Run failure cause from the operations view'), boolean('subjectMissing', 'Show counted NG judgments without a visible subject'),
  ], { output: z.union([analysisUnitListSchema, analysisDrilldownViewSchema]) }),
  'analysis/task': command('read', 'Read the analysis values behind one task', analysisTaskInput, [
    ...analysisScope, taskId,
  ], { output: analysisUnitValuesSchema }),
  'analysis/turns': command('read', 'List user turns, break down their usage, or read one turn’s original words and work',
    analysisTurnsInput, [
      ...analysisScope, ...analysisPeriodOptions, text('task', 'Restrict work to this task; its default period is all time'),
      text('scope', 'With --task: show its own work (self, default) or include descendants (subtree)'),
      text('view', 'activity: daily turn usage and launch counts without turn text'),
      text('model', 'Select turns with an attributed Run using this exact model'), text('effort', 'Exact effort, on the same Run as other launch filters'),
      boolean('effortMissing', 'Select turns with a Run without recorded effort'),
      text('role', 'Select turns with an attributed owner, member or coordinator Run'),
      number('minTokens', 'Minimum measured tokens assigned to the turn'),
      text('skill', 'Exact skill name'), text('mcp', 'Exact MCP key (JSON [provider, name], from the breakdown)'),
      text('decision', 'Recorded outcome (adopted, fix, redo, dropped, continue, later, none, unknown)'),
      text('reason', 'Exact reason from a turn’s reasons, such as decision:shortfall or placed:user'),
      text('by', 'Breakdown (model, effort, role, agent, project, decision, skill, mcp)'),
      text('key', 'Show the turns in this breakdown row; copy its key'),
      text('value', 'Order turns from largest to smallest (tokens, output, runMs, wall, launches); default: newest first'),
      text('turn', 'Read this turn key as listed, including its original words and related records'),
      text('job', 'With --turn: read the full text of this request ID from the detail'),
      text('cursor', 'Cursor from the previous page'), number('limit', 'Rows per page (up to 100; default 20 for lists or 50 for details)'),
    ], { output: z.union([analysisTurnsViewSchema, analysisTurnsActivityViewSchema]), help: help(
      'Each user message, direct instruction or answer opens a turn. Runs follow recorded requests, callers, delivered returns and taken inputs.',
      'A turn falls on the local day it began. Merged and unknown Runs count once by start day in separate totals; those totals are null when the selection only applies to turns.',
      'Measurements that include earlier Runs are excluded from tokens. Decisions on shared or incompletely linked work are marked unknown.',
      'Model, effort and agent groups use the first assigned owner Run of a directly instructed task. Role, decision, skill and MCP groups can share turns.',
      'The default project period is 28 days. Use --turn with a listed key to read its work, then run get, run summary, run steps, or run conditions for Run evidence.') }),
  'analysis/condition-changes': command('read', 'List when what Runs ran under changed (alpacawork\'s version, a skill, an instruction file), ' +
    'each with the first Run under the new condition, over the days analysis tasks reads', analysisConditionChangesInput, [
    ...analysisScope, ...analysisPeriodOptions, text('cursor', 'cursor from the previous page'), number('limit', 'Most changes per page (up to 100, default 100)'),
  ], { output: analysisConditionChangesViewSchema, help: help(
    'Changes need the Runs\' condition records and compare each agent\'s Runs in the order they started; runs.recorded counts the period\'s ' +
    'Runs that have them. A placement\'s agent, model or effort is its task\'s: analysis trace shows those.',
    'An item added to or gone from a set already recorded is a change; the first conditions recorded are not.',
    'For the results before and after a change of a setting, read analysis change-results.') }),
  'analysis/compare': command('read', 'Compare the accepted tasks of a period by the model that made them, the model that reviewed them, ' +
    'a skill, a check, or the model rule that chose the AI, with the filters holding the rest still',
    analysisCompareInput, [
    ...analysisScope, ...analysisPeriodOptions, text('by', `What to compare: ${ANALYSIS_COMPARE_BY.join(', ')}`),
    text('view', 'choices: list instead what each filter can be set to in the period, and when the model rules changed'),
    text('key', 'Read one row with its details: its key in the rows'),
    text('size', `Only work of one size by its number of checks (${ANALYSIS_WORK_SIZES.join(', ')}: up to 5, 6 to 14, 15 or more)`),
    text('folder', 'Only work judged by checks of one top folder'), text('check', 'Compare the items of one check instead of whole tasks (K12)'),
    text('model', 'Only work made by one model, as model(effort)'), text('skill', 'Only work whose making Runs read one skill'),
    text('since', 'Only tasks requested from this instant on (--view choices lists when the model rules changed)'),
    text('base', 'The model the others are compared with (default: the one that made the most)'),
    text('order', `What the checks are listed by (${ANALYSIS_CHECK_ORDERS.join(', ')}; default firstNg; regressed: NG again after an OK, repeated: NG twice or more)`),
    boolean('firstOnly', 'With one check, only the notes of first verdicts'),
    text('cursor', 'cursor from the previous page'), number('limit', 'Rows per page, 1–100 (default 20)'),
  ], { output: z.union([analysisCompareViewSchema, analysisCompareChoicesSchema]), help: help(
    'good counts the tasks accepted with no correction asked for or, with --check, the items OK at the first verdict. cost is the median of what ' +
    'every Run of the task spent by its acceptance, at model prices; a task with a Run that has no price has none, and counted.unrecorded tasks cost more than shown. relativeCost is the ' +
    'median of each cost over the usual cost of work of its size.',
    'quality and costDifference compare with the base, or used with unused: few means fewer than 10 on a side, unclear that chance could make ' +
    'the difference, not that they are the same. costDifference compares only work of the same size.',
    'The model that made a task is the one that wrote the most outside reviews. counted.skillsUnknown is work of agents whose record does ' +
    'not name the skills read: it is on neither side of a skill.',
    'By rule, the counts are the Runs the rule in effect now chose the AI for since it last changed; named are the Runs whose request chose the AI itself.') }),
  'analysis/change-results': command('read', 'List the changes of settings (policies, checks, automations, personal skills, model rules), ' +
    'each with the results before and after it, or read one change with what it changed and the cases behind its counts',
    analysisChangeResultsInput, [
    ...analysisScope, ...analysisPeriodOptions, text('scope', 'self: the project named alone; subtree: with the projects under it. ' +
      'Default: subtree for people and the coordinator, self for a Run, which cannot read subtree'),
    list('kind', `Only settings of these kinds (${settingKindSchema.options.join(', ')})`),
    text('view', 'dates: list instead only which setting changed when, without the results, which is much lighter'),
    text('target', 'One setting, by its target.id or target.title'),
    list('state', `Only changes whose results stand so (${CHANGE_STATES.join(', ')}): still coming in, clearly different before and after, ` +
      'compared with no clear difference, too few to compare, or with no other side to compare with. They come state by state in the order given; ' +
      'counts then gives how many there are of each state and kind'),
    text('change', 'Read one change by its ID, or by the ID of any of its edits. Takes no period, kind, target, state or view'),
    text('cursor', 'cursor from the previous page'), number('limit', 'Most changes (default 50) or, with --change, cases (default 100) per page, up to 100'),
  ], { output: z.union([changeResultsViewSchema, changeDatesViewSchema, changeResultDetailSchema]), help: help(
    'The period lists the changes by the days their version in effect changed. It does not cut the time compared: each side is as long as ' +
    'the other, up to 7 days, and stops at the neighbouring versions, so a change reads the same numbers whatever the period. ' +
    'The same numbers need the same --project and --scope: pass head.project and head.scope with --change. ' +
    'otherChangeCounts counts the changes of other settings in the time compared that could reach the same cases. --change also gives ' +
    'otherChanges, those changes one by one with the side each falls on, and editChanges; both come with its first page and are null ' +
    'on later ones.',
    'Results: check, the first verdict of a new checklist item is OK; model-rule, the request was judged adopted (a review request adopted ' +
    'means the review was accepted as work); automation, the run ended done; policy and skill, the requested task was accepted with ' +
    'no correction (their accuracy is approximate, the others\' exact). Many cases get no verdict: always read a share with noResult ' +
    'beside it.',
    'measures lists what is measured, each with its comparison, and a case\'s measures give its bin and result under each; a change ' +
    'has one measure now, named by its kind. casesDuring counts the cases that began between the edits of one change: their bin is null.',
    'A case that began in a side falls in one bin there. counted: it ran under that side\'s version and got a result by the side\'s ' +
    'end. Not counted: bypassed (a more specific choice took precedence), straddled (it ran under two contents of a skill, or its ' +
    'result came after the side\'s end), unknownVersion (no single version it ran under can be told, or it is not the side\'s), noResult (ended with no ' +
    'verdict) and open (still running). positive is how many of counted had a good result, share is positive / counted from 10 ' +
    'counted, and a counted case\'s result is positive or negative (null for any other). countedWithoutConditions is a part of ' +
    'counted, those resting on a Run with no conditions record: do not add it to the cases left out.',
    'compared: both sides have 10 counted; difference is unclear unless Fisher\'s exact test gives p < 0.05. too-few: waiting, about ' +
    'readyInMs more, estimated from the pace before the change while nothing is counted after it; before-few, after-few and slow ' +
    'will not reach 10. not-comparable: new or removed (no version on one side: the counts of the side there is are still given), ' +
    'reverted, not-in-effect (saved, not in effect) or unsupported (no record says which version was used).',
    'Skills are listed per personal folder, so one edit can show a row for each. Project skills are not listed.',
    'For when what Runs ran under changed (alpacawork\'s version, a skill, an instruction file), read analysis condition-changes.') }),
  'analysis/trace': command('read', 'Read one task\'s timeline: lanes (the task, the tasks under it and each placement that ran), spans and ' +
    'marks in time order, the wall time split into parts that do not overlap, the time the user was waited on, and which Runs have step times',
    analysisTraceInput, [
    ...analysisTimelineScope, text('from', 'Start instant, ISO (e.g. 2026-11-24T09:00:00Z; default: the task\'s creation)'),
    text('to', 'End instant, ISO (e.g. 2026-11-24T18:00:00+09:00; default: now while the task can change, else its last record)'),
    list('kinds', `Span and mark kinds to read (${[...analysisSpanKinds, ...analysisMarkKinds].join(', ')})`),
    list('lanes', 'Lane IDs to read (lanes[].id, e.g. task:T12 or agent:<placement>)'),
    text('cursor', 'cursor from the previous page'), number('limit', 'Most spans and marks per page (up to 500, default 200)'),
  ], { output: analysisTraceViewSchema, help: help(
    'Breakdown parts, each instant to the first that holds: owner-working, member-working, child-working, held, waiting-answer, waiting-review, queued, idle.',
    'The breakdown, time and waits always read the task and every task under it; --scope chooses only the lanes, spans and marks listed.',
    'time and waits follow the rule of analysis task (an open question to the user counts even while an AI works); for a top-level task they are the same numbers.',
    'Step-level values (toolMs, thinkingMs, stepWorkMs) and thinking spans need every Run\'s step times; coverage.steps.unknown names the Runs without them: ' +
    Object.entries(ANALYSIS_STEPS_MISSING_MEANINGS).map(([reason, meaning]) => `${reason}, ${meaning}`).join('; ') + '.',
    'Read a span\'s records with run get, run steps --step, task get --question.') }),
  'analysis/findings': command('read', 'Find places in one task\'s timeline worth a look, each by a fixed rule with its threshold and the ' +
    'records it stands on, the longest first; always over the task and every task under it', analysisFindingsInput, [
    ...analysisTimelineScope, list('rules', `Rules to apply (${analysisFindingRules.join(', ')}; default: all)`),
    list('threshold', 'Threshold as rule=value: minutes for time, a count for repeats or characters for large-output (e.g. long-wait=60)'),
    number('limit', 'Most findings (up to 100, default 20)'),
  ], { output: analysisFindingsViewSchema, help: help(
    ...analysisFindingRules.map(rule => `${rule}: ${ANALYSIS_FINDING_RULE_MEANINGS[rule]}.`),
    'The rule set is experimental: rule IDs stay, thresholds may change. Rules that read step times are under skipped when no Run has them.') }),
  'analysis/at': command('read', 'Read the situation of one task at one instant: each task\'s state, the Runs running with their current, ' +
    'previous and next steps and the instruction that started them, the queue, open questions and the last history lines', analysisAtInput, [
    ...analysisTimelineScope, text('at', 'The instant, ISO (e.g. 2026-11-24T09:00:00Z)'),
  ], { output: analysisAtViewSchema, help: help('Task values at that time are not recorded yet: values is null with valuesReason not-recorded.') }),
  'project/shelf': command('read', 'Read archived projects and their restore targets', emptyInput, [], { output: projectShelfSchema }),
  'task/list': command('read', 'Read the Task tree, or search Tasks with a matching excerpt', taskListInput, [
    text('under', 'Subtree root Task ID, listed first'),
    number('depth', 'Levels below --under (1 = direct children), or below the top', { queryCount: true }),
    text('text', 'Case-insensitive substring in ID, title or any value; all states unless --state is set'),
    list('in', 'Search places (history, runs, files, work). ' +
      'history: reports, questions, answers and requests (light); runs: results, never prompts (light); ' +
      'files: Task documents outside work/ (more I/O); work: documents under work/ (heaviest)'),
    number('limit', 'Maximum rows per page (default 100; includes ancestors)', { queryCount: true }),
    text('cursor', 'Cursor from the previous page, for the same filters'),
    list('state', `States to include (${[...taskStateSchema.options, 'all'].join(', ')})`),
    boolean('all', 'Include archived and deleted Tasks'),
    text('kind', `Only Tasks of this kind (${taskKindSchema.options.join(' or ')}); their ancestors still lead the path`),
  ], { rules: taskListRules, output: taskListResultSchema, help: help(
    `Project rows show ${PROJECT_SUMMARY} as summary when it is set and the caller may read the project.`,
    'ID, title and values are always searched. Without --in no History, Requests, Runs or files are read.',
    'files/work: md, txt, json, csv, html up to 1 MiB each; node_modules is excluded.',
    'Each match shows one excerpt (about 80 characters), its source and other match count; ancestors have none.',
    'Unreadable sources appear in errors; extension/size exclusions are not errors.') }),
  'automation/operate': command('write', 'Use this run’s automation SDK grant', automationProgramInputs.operate,
    [text('operation', 'SDK operation name'), json('input', 'Operation input as JSON'),
      number('timeoutMs', 'Optional operation timeout in milliseconds')], { cli: false, output: jsonRecord }),
  'sdk/task/create': command('write', 'Create a task via the external SDK', sdkCommandInputs.taskCreate,
    [text('projectId', 'Target project ID'), text('title', 'Task title'), boolean('awaitReview', 'Whether completion awaits review')],
    { cli: false, mcp: false, output: sdkCommandOutputs.taskCreate }),
  'sdk/task/request': command('write', 'Request work on a task via the external SDK', sdkCommandInputs.taskRequest,
    [text('taskId', 'Task ID'), text('instruction', 'Work instruction'), json('data', 'Optional JSON reference material'),
      json('ai', 'Optional AI selection when placing an owner')],
    { cli: false, mcp: false, output: sdkCommandOutputs.taskRequest }),
  'sdk/task/create-and-request': command('write', 'Atomically create a task and request work via the external SDK', sdkCommandInputs.taskCreateAndRequest,
    [text('projectId', 'Target project ID'), text('title', 'Task title'), boolean('awaitReview', 'Whether completion awaits review'),
      text('instruction', 'Work instruction'), json('data', 'Optional JSON reference material'),
      json('ai', 'Optional AI selection when placing the owner')],
    { cli: false, mcp: false, output: sdkCommandOutputs.taskCreateAndRequest }),
  'sdk/task/stop': command('write', 'Stop a task via the external SDK', sdkCommandInputs.taskStop,
    [text('taskId', 'Task ID')], { cli: false, mcp: false, output: sdkCommandOutputs.taskStop }),
  'sdk/task/comment': command('write', 'Record a comment on a task via the external SDK', sdkCommandInputs.taskComment,
    [text('taskId', 'Task ID'), text('title', 'Comment title'), text('description', 'Comment description')],
    { cli: false, mcp: false, output: sdkCommandOutputs.taskComment }),
  'sdk/task/answer': command('write', 'Answer an open user-addressed question via the external SDK', sdkCommandInputs.taskAnswer,
    [text('questionId', 'Question ID'), text('answer', 'Answer text')],
    { cli: false, mcp: false, output: sdkCommandOutputs.taskAnswer }),
  'sdk/task/get': command('read', 'Read one task in SDK shape', sdkCommandInputs.taskGet,
    [text('taskId', 'Task ID')], { cli: false, mcp: false, output: sdkCommandOutputs.taskGet }),
  'sdk/task/list': command('read', 'List active tasks in SDK shape', sdkCommandInputs.taskList,
    [text('projectId', 'Optional project ID'), text('automationId', 'Optional creating automation ID'),
      text('title', 'Optional exact task title'), list('state', 'Optional task base state filter'),
      text('since', 'Optional lower bound ISO timestamp'), number('limit', 'Maximum rows per page (1-100)'),
      text('cursor', 'Pagination cursor')],
    { cli: false, mcp: false, output: sdkCommandOutputs.taskList }),
  'sdk/run/get': command('read', 'Read one AI run in SDK shape', sdkCommandInputs.runGet,
    [text('runId', 'Run ID')], { cli: false, mcp: false, output: sdkCommandOutputs.runGet }),
  'sdk/settings/get': command('read', 'Read the workspace settings in SDK shape', sdkCommandInputs.settingsGet,
    [], { cli: false, mcp: false, output: sdkCommandOutputs.settingsGet }),
  'sdk/settings/set': command('write', 'Change workspace settings via the external SDK', sdkCommandInputs.settingsSet,
    [text('timezone', 'IANA time zone'), text('language', 'Screen language')],
    { cli: false, mcp: false, output: sdkCommandOutputs.settingsSet }),
  'automation/types': command('read', 'Write SDK types and complete examples to a directory', emptyInput,
    [text('dir', 'Local destination directory', { local: true })], { output: z.strictObject({ declarations: automationDeclarationsSchema,
      examples: z.array(z.strictObject({ name: z.string(), files: automationBundleSchema })) }) }),
  'automation/get': command('read', 'Read an automation with its latest and running versions', automationTargetInput, [automationId],
    { output: automationProgramViewResultSchema }),
  'automation/list': command('read', 'List automations, optionally in one project', automationListInput, [automationUnder, { ...text('cursor', 'Automation list checkpoint'), apiOnly: true }],
    { output: automationProgramListResultSchema }),
  'automation/calendar': command('read', 'Read scheduled times and what the runs came to, for up to 42 days', automationProgramInputs.calendar,
    [automationUnder, automationId, text('start', 'Inclusive UTC timestamp'), text('end', 'Exclusive UTC timestamp'), automationTimezone,
      boolean('disabled', 'Also the times disabled automations would run at')], { output: automationCalendarSchema }),
  'automation/versions': command('read', 'Read the saved versions', automationTargetInput, [automationId],
    { output: automationVersionsResultSchema }),
  'automation/run/list': command('read', 'Read runs newest first, optionally by project, automation or task', automationProgramInputs.runs,
    [automationId, taskId, automationUnder, { ...text('taskTree', 'Runs started by, or that made or asked, this task or a task below it'), apiOnly: true },
      number('limit', 'Maximum runs (default 50, maximum 200)'), number('before', 'Run numbers below this number in one automation'),
      text('cursor', 'Cursor from the previous page')],
    { output: automationProgramRunsViewSchema }),
  'automation/run/results': command('read', 'Read what the runs came to, day by day', automationProgramInputs.results,
    [automationId, automationUnder, text('taskTree', 'Runs started by, or that made or asked, this task or a task below it'),
      text('ids', 'Comma-separated automation IDs'), automationTimezone, text('show', 'all, result or failed'), number('days', 'Days with runs to read (default 7)'),
      text('cursor', 'Cursor from the previous page'),
      number('run', 'Read only the row that holds this run of the automation')], { output: automationRunResultsViewSchema, cli: false }),
  'automation/run/latest': command('read', 'Read what each automation last came to', automationProgramInputs.latestResults,
    [automationUnder, text('taskTree', 'Runs started by, or that made or asked, this task or a task below it')], { output: automationLatestResultsViewSchema, cli: false }),
  'automation/run/get': command('read', 'Read an automation run and its retained reference data', automationRunInput,
    [automationId, number('number', 'Run number within the automation')], { output: automationProgramRunViewSchema }),
  'automation/run/work': command('read', 'Read what the tasks of a run say and what they made', automationRunInput,
    [automationId, number('number', 'Run number within the automation')], { output: automationRunWorkSchema, cli: false }),
  'automation/trial-candidates': command('read', 'Read recent event choices and one input example for an automation trial',
    automationProgramInputs.trialCandidates, [automationId, text('version', 'Saved version digest')], { output: automationTrialCandidatesResultSchema, cli: false }),
  'automation/trial-candidate-detail': command('read', 'Read display fields for one retained signal', automationProgramInputs.trialCandidateDetail,
    [automationId, text('version', 'Saved version digest'), text('event', 'Retained signal reference')],
    { output: automationTrialCandidateDisplaySchema, cli: false }),
  'automation/preview': command('write', 'Preview the condition and optionally preview execution', automationProgramInputs.preview,
    [automationId, automationUnder, json('files', 'Source files in the bundle'), text('dir', 'Local source directory', { local: true }), boolean('run', 'Preview execution as well as the condition'),
      text('event', 'Choose a recent event'), automationEventFile, { ...boolean('trial', 'Prepare a trial without publishing the preview'), apiOnly: true },
      { ...text('version', 'Saved version digest for a trial'), apiOnly: true }],
    { output: automationProgramPreviewResultSchema.or(automationTrialPreviewResultSchema) }),
  'automation/try': command('write', 'Try an automation with a confirmed preview', automationProgramInputs.try,
    [automationId, text('previewHash', 'Hash returned by preview'), text('event', 'Choose a recent event'),
      automationEventFile, { ...text('receipt', 'Return only the accepted run number'), apiOnly: true }],
    { output: automationProgramRunReceiptSchema.or(automationTrialReceiptSchema),
      help: help('The test run acts for real: it can create and request tasks, send to destinations and call AI. ' +
        'Pass the preview.hash from automation preview --automation <id>, then read the outcome with automation run get. ' +
        'When the edit approval is manual, only a person tests a new version that declares uses.coordinator.') }),
  'automation/new': command('write', 'Save a new automation as a draft', automationProgramInputs.new,
    [automationName, automationUnder, { ...json('files', 'Source files in the bundle'), apiOnly: true }, text('dir', 'Local source directory', { local: true }), sourceRequest, automationReason], { output: automationProgramSaveResultSchema }),
  'automation/save': command('write', 'Save a new version of an automation', automationProgramInputs.save,
    [automationId, text('expectedHash', 'Current hash returned by automation get'), { ...json('files', 'Source files in the bundle'), apiOnly: true }, text('dir', 'Local source directory', { local: true }), sourceRequest, automationReason],
    { output: automationProgramSaveResultSchema }),
  'automation/pull': command('read', 'Read source files of an automation version', automationProgramInputs.pull,
    [automationId, text('version', 'Version digest, or latest when omitted'), text('dir', 'Local destination directory', { local: true })],
    { output: automationPullResultSchema }),
  'automation/enable': command('write', 'Enable the latest version of an automation', automationProgramInputs.enable,
    [automationId, text('expectedHash', 'Current hash returned by automation get'), automationReason],
    { output: automationProgramViewResultSchema,
      help: help('When the edit approval of the automation is manual, only a person enables a version other than the one enabled last.') }),
  'automation/approval/set': command('write', 'Choose how edited versions of one automation are applied', automationProgramInputs.approvalSet,
    [automationId, text('expectedHash', 'Current hash returned by automation get'),
      text('approval', 'manual (a person enables edits), auto (saved edits apply while running), or inherit (use the project\'s or workspace\'s setting)'),
      automationReason],
    { output: automationApprovalSetResultSchema, help: help('The workspace-wide and project settings are automations.edit_approval in settings get and settings set.') }),
  'automation/result/set': command('write', 'Choose how an automation tells its results', automationProgramInputs.resultSet,
    [automationId, text('choice', 'urgent (list results and notify the urgent ones), list (list only), or history (run history only)')],
    { output: automationProgramViewResultSchema }),
  'automation/pass/get': command('read', 'Read words as they were written and as automations left them', automationPassInput,
    [text('pass', 'ID of the pass')], { output: automationPassViewSchema, cli: false }),
  'automation/pass/as-written': command('write', 'Pass words on as they were written, without waiting for automations', automationPassInput,
    [text('pass', 'ID of the pass')], { output: automationPassAsWrittenResultSchema, cli: false }),
  'automation/result/read': command('write', 'Mark an automation’s results as read up to one run', automationProgramInputs.resultRead,
    [automationId, number('number', 'Run number within the automation')], { output: automationProgramViewResultSchema, cli: false }),
  'automation/disable': command('write', 'Disable an automation', automationProgramInputs.disable, [automationId, automationReason],
    { output: automationProgramViewResultSchema }),
  'automation/rename': command('write', 'Change the automation display name', automationProgramInputs.rename,
    [automationId, text('expectedHash', 'Current hash returned by automation get'), automationName, automationReason], { output: automationProgramViewResultSchema }),
  'automation/restore': command('write', 'Restore a saved version as the latest version', automationProgramInputs.restore,
    [automationId, text('expectedHash', 'Current hash returned by automation get'), text('version', 'Version digest'), automationReason], { output: automationProgramViewResultSchema }),
  'automation/delete': command('write', 'Delete an automation', automationProgramInputs.delete,
    [automationId, text('expectedHash', 'Current hash returned by automation list or automation get'), automationReason], { output: automationDeleteResultSchema }),
  'automation/destination/set': command('write', 'Set a named private HTTPS destination in one project', automationProgramInputs.destination,
    [automationUnder, text('name', 'Destination name'), destinationSecret('url', 'Private HTTPS URL (person only)'),
      destinationSecret('header', 'Optional private authentication header'),
      text('signingKey', 'Optional Standard Webhooks signing key'), sourceRequest], { output: automationDestinationListSchema }),
  'automation/destination/list': command('read', 'Read named destinations and their public hosts', automationProgramInputs.destinations,
    [automationUnder], { output: automationDestinationListSchema }),
  'automation/hook/get': command('read', 'Read the private HTTP hook URL', automationTargetInput,
    [automationId], { output: automationHookResultSchema }),
  'automation/hook/new': command('write', 'Create an HTTP hook for a signal automation', automationProgramInputs.version,
    [automationId, text('expectedHash', 'Current hash returned by automation get')], { output: automationProgramViewResultSchema }),
  'automation/hook/rotate': command('write', 'Replace an automation’s HTTP hook key', automationProgramInputs.version,
    [automationId, text('expectedHash', 'Current hash returned by automation get')], { output: automationProgramViewResultSchema }),
  'automation/hook/delete': command('write', 'Remove an automation’s HTTP hook', automationProgramInputs.version,
    [automationId, text('expectedHash', 'Current hash returned by automation get')], { output: automationProgramViewResultSchema }),
  'automation/signal': command('write', 'Send a signal to an enabled automation', automationTargetInput.extend({
    data: jsonValue.optional(), key: z.string().min(1).max(512).optional(),
  }),
    [automationId, text('key', 'Retry key for this occurrence (1 to 512 characters)'),
      json('data', 'JSON reference data (up to 64 KiB, depth 8)')],
    { output: automationSignalResultSchema }),
  'automation/input': command('read', 'Read reference data attached to a request on this task', automationInputInput,
    [taskId, text('request', 'Request ID whose reference data to read (optional for your own Run input or a task with only one input)')],
    { output: automationInputResultSchema }),
  'automation/run/stop': command('write', 'Stop a waiting or running run', automationRunStopInput,
    [automationId, number('number', 'Run number within the automation'), number('expectedRunVersion', 'Current run version')],
    { output: automationProgramRunReceiptSchema }),
  'automation/run/now': command('write', 'Run an enabled automation once within its limits', automationProgramInputs.runNow,
    [automationId, text('event', 'Choose a recent event'), automationEventFile],
    { output: automationProgramRunReceiptSchema }),
  'task/get': command('read', 'Read one Task with its values, placements, open questions and the Run under review; ' +
    'more only when asked', taskGetInput, [
    taskId,
    number('log', 'Latest log entries to include', { queryCount: true }),
    number('runs', 'Latest Runs to include', { queryCount: true }),
    list('include', `Additional data: ${taskGetIncludes.join(', ')}. agents includes inactive placements.`),
    text('question', 'A question\'s ID: its full text as asked, whether it is open, answered, withdrawn or expired, ' +
      'and its answer\'s full text once answered'),
  ], { output: taskGetResultSchema, help: help(
    'answersGiven lists questions this Task answered and closed. decisionsMade lists its recorded decisions on results.',
    'Each placement in agents has its latest conversation context when available. context.compactionThresholdTokens gives the shared boundary in tokens, and context.compactionThresholdReached says whether the last measured fill reached it. context.usedPercent is present when both token counts are known.') }),
  'task/new': command('write', 'Create a Task, or a project, with optional field values; or sibling Tasks from a plan',
    taskCreateInput, [
      text('title', 'Task title'),
      text('color', 'Project color: six lowercase hex digits #rrggbb. Pass it only when the user names a color; left out, the often-used color farthest from the other projects\' colors'),
      text('alias', 'Optional short project alias (up to 12 characters) shown in narrow headers'),
      text('kind', `${taskKindSchema.options.join(' or ')}; task when left out`),
      text('parent', 'Parent Task ID, or none for a top project. Runs must name it. Other callers can omit it when one project resolves.',
        { cliDetail: 'See the cwd rule in alpacawork -h.' }),
      text('cwd', 'A project\'s code location on this PC (absolute, or ~/…); empty turns it off'),
      text('expectedParentHash', 'Current parent Task SHA-256 hash'),
      valuesFile('Field values', PROJECT_VALUES_GUIDE),
      file('plan', MAX_CONTROL_BODY, 'Sibling Tasks made at once under the parent, with one mark: ' +
        'a JSON array of {"title", "values"?, "analysisSubject"?}', { jsonFile: true }),
      json('analysisSubject', subjectOption),
      fromUser, quote, sourceRequest,
    ], { rules: taskCreateRules, output: z.union([taskWriteResultSchema, taskPlanResultSchema]), help: help(
      'A Run creates below its own Task, with --parent and --expected-parent-hash; its Tasks are internal.',
      'Only the parent Task’s responsible Run creates children; ask it for additional results with task request.',
      'A person\'s Task is the user\'s unless --no-from-user; the coordinator supplies --from-user or ' +
        '--no-from-user.',
      'The coordinator records the user’s words with --quote when creating a project for them.') }),
  'task/update': command('write', 'Change a Task\'s title, field values or analysis subject, a project\'s code location or color, or whether the ' +
    'user asked for the Task, in one save', taskUpdateInput, [
    taskId,
    text('title', 'New title'),
    json('analysisSubject', subjectOption + '; null clears it, omission keeps it'),
    valuesFile('Changed field values', PROJECT_VALUES_GUIDE),
    text('cwd', 'A project\'s code location on this PC (absolute, or ~/…); empty turns it off; null inherits', { nullable: true }),
    text('color', 'Project color: six lowercase hex digits #rrggbb; omitted keeps the current color'),
    text('alias', 'Short project alias (up to 12 characters) for narrow headers; null clears it, omission keeps it', { nullable: true }),
    ...directionOptions, fromUser, quote, sourceRequest, expectedTaskHash,
  ], { rules: taskUpdateRules, output: taskWriteResultSchema.extend({ ignoredTrigger: z.literal(true).optional() }), help: help(
    '--quote records the user’s words; permission to carry out their decision is governed by the skill.',
    ...directionGuide, 'A Task awaiting review turns internal only after it is confirmed or sent back.') }),
  'task/returns': command('read', 'Read returns and their full identities without acknowledging them',
    taskReturnsInput, [taskId, text('after', 'Previous return ID'), number('limit', 'Page size (1–200)')], { output: taskReturnsResultSchema }),
  'task/values': command('read', 'Read a Task\'s values as they were at a time: each write that replaced a value keeps the value it replaced',
    taskValuesInput, [taskId, text('at', 'The time, as ISO 8601 with its offset (2026-11-26T09:30:00+09:00)'),
      text('changeLog', 'The log ID of a values change: return exact before and after for each changed field')],
    { output: z.union([taskValuesAtSchema, taskValuesChangeSchema]), help: help(
      'values is null before the Task existed (reason not-created) and before earlier values began to be kept (reason not-recorded); recordedSince says from when they are known.',
      'Who changed the values and when is in the log (body_updated and reports with values: task get --task <ID> --log <count>).') }),
  'task/resume-status': command('read', 'Read when a stopped conversation continues by itself', resumeStatusInput,
    [taskId], { cli: false, mcp: false, output: resumeStatusSchema }),
  'task/request': command('write', 'Ask a Task’s responsible or a member to work', taskRequestInput, [
    taskId,
    file('instruction', MAX_INSTRUCTION_BYTES, 'The instruction'),
    text('agent', 'Member placement receiving the instruction'),
    list('review', 'Independent review item IDs for that member'),
    boolean('newConversation', 'Begin a new conversation'),
    boolean('compact', 'Compact the conversation before this instruction (it spends tokens; see below)'),
    text('compactFocus', 'What the compaction\'s summary should keep in focus (Claude, Copilot and pi)'),
    text('cwd', 'Absolute launch directory for a new conversation (default: the code location on this PC ' +
      'that the Task\'s project sets or inherits, else the workspace root)'),
    json('selected', 'Override launch choices by key. Use a candidate, or null when candidates are absent or start with -.'),
    json('aiStack', 'AI rows for this request, ahead of the placement and server rows, as JSON: [{"agent":"claude","values":{"model":"opus"}},"stop"]'),
    ...pickOptions, quote, sourceRequest, expectedTaskHash, placementRevision,
    text('expectedHeadRun', 'The target placement\'s conversation head: agents[].headRunId in task get'),
    json('resumeFrom', 'Exact failed conversation: failureLogId, runId and placementRevision'),
    ...decisionOptions(REQUEST_DECISIONS), ...placementOptions,
  ], { rules: taskRequestRules, output: taskRequestResultSchema, help: help(
    TAKEN_GUIDE, ...takenMeanings, ...placementMeanings, 'For a review, use adopted when you take its advice; use fix when the review itself needs fixing.',
    'Use --decision adopted to accept the previous result and send another instruction.',
    'Use --decision continue to ask for more work or a different task while leaving the previous result undecided.',
    'If you have decided to use the result as delivered, choose adopted. If you are still deciding, choose continue.',
    'AI actors give --decision when following up on a result that the requester received and has yet to judge.',
    'AI actors provide --placed-as with a launch choice. Use --policy-candidates with --placed-as policy for a choice the policy names. ' +
      'Use --ai-stack or --selected with --placed-as user or exception for a direct choice.',
    'An ordinary instruction to the responsible closes the old question or review and resumes work. Member instructions leave the responsible’s work as it is.',
    'Changing the model or effort for the same agent can continue its conversation. Use --new-conversation to start fresh, ' +
      'including when a custom resume command cannot pass the new values.',
    'Each request reads the current model rules. Use --selected to override the first candidate for this request.',
    'An implicit first request may also use the initial choices given at placement.',
    'With --compact the agent summarizes this conversation with its own model before the instruction and goes on from the summary; --compact-focus names what the summary must keep. As with --new-conversation, it is refused for an unfinished Run; a first request has no conversation to compact.',
    COMPACTION_COST, COMPACTION_REFUSALS,
    'Check agents[].context.compactionThresholdReached in task get to decide whether to compact.') }),
  'task/answer': command('write', 'Answer a question at its original destination', taskAnswerInput, [
    text('question', 'ID of the question being answered'), taskId,
    file('instruction', MAX_INSTRUCTION_BYTES, 'The answer'), ...decisionOptions(ANSWER_DECISIONS), quote, sourceRequest,
  ], { output: taskRequestResultSchema, help: help(
    'For an acceptance question, an AI supplies --decision based on its accept items. Use later to discuss or ask before deciding.',
    'If acceptance items have different outcomes, give the more consequential one (send back over adopt) and explain each item in the answer.',
    'A late answer becomes a work instruction and names the original question. Expired questions refuse answers.',
    ...takenMeanings) }),
  'task/decide': command('write', 'Record a decision on a result, or accept a submission awaiting review', taskDecideInput, [
    taskId, ...decisionOptions(), expectedTaskHash, placementRevision, reportTitle, descriptionFile, quote, sourceRequest,
  ], { attachesDiffs: 'description', output: taskReportResultSchema, help: help(
    'A person or coordinator accepts a review with --decision adopted and the --expected-task-hash presented for review.',
    'For a Run review, also supply --result and --expected-placement-revision as shown.',
    'A parent can record a child’s result without changing its state or sending work.', ...takenMeanings) }),
  'task/report': command('write', 'Report Task state, ask the user or an ancestor Task, or withdraw a question',
    taskReportInput, [
      text('task', 'Task ID; a Run reports on its own Task when left out'),
      text('state', `New state: ${reportStateSchema.options.join(', ')}`),
      text('askTo', 'Question destination: an ancestor Task ID or user (directly); required when a Run asks'),
      text('withdraw', 'ID of the question to withdraw'),
      reportTitle, descriptionFile,
      valuesFile('Changed field values, saved atomically with this owner report'),
      text('nextConversation', 'After this Run succeeds, start the next conversation: new (from these values) or compact ' +
        '(the same conversation, compacted first)'),
      text('compactFocus', 'With --next-conversation compact: what the summary should keep in focus (Claude, Copilot and pi)'),
      urgent('this done report'), ...directionOptions,
      ...decisionOptions(['dropped']),
      number('estimateMinutes', `Remaining work estimate in minutes (${ESTIMATE_MINUTES.min}–${ESTIMATE_MINUTES.max})`),
      quote, sourceRequest, expectedTaskHash, placementRevision,
    ], { attachesDiffs: 'description', rules: taskReportRules, output: taskReportResultSchema,
      help: help(
        'An owner’s done report needs --title and a nonblank --description-file. User-requested Tasks go to review; internal Tasks become done.',
        'A Run asks with --state waiting, --ask-to, --title and --description-file. Put the full question in values.decide. Outside a Run, waiting submits a done user-requested Task for snapshot review.',
        'One question or review can be pending. Asking replaces it. An owner’s doing resumes work and closes it. Use task update to save values alone. Open questions to this Task block done. A successful done report closes its own question.',
        'To accept a review, use task decide --decision adopted. The user can close their open question and finish with --state done.',
        'Completing a question and unholding need neither title nor description.',
        'Managers return a hold with --state <current baseState>. This only lifts the hold. A held Task’s own progress and questions keep the hold; Runs, requests and children stay. A hold does not change what a parent’s owner, a person or the coordinator may stop (see Access); the stop lifts the hold too.',
        'Stopped stops the Task, its subtree and their Runs. To set aside its result as part of the stop, supply --decision dropped and --cause.',
        ...directionGuide, ...causeMeanings,
        'With --next-conversation compact the next conversation goes on compacted first, the agent summarizing it with its own model; --compact-focus names what the summary must keep. An instruction that arrives after the save cancels it, as for new.',
        COMPACTION_COST, COMPACTION_REFUSALS),
      cliHelp: help('A Git diff in the description is attached automatically.',
        'For multiline Markdown, pass --description-file - and write the text on stdin.') }),
  'task/comment': command('write', 'Add a comment without changing Task state; --urgent sends it to the requester now',
    taskCommentInput, [taskId, reportTitle, descriptionFile, urgent('this comment'), quote, sourceRequest, expectedTaskHash],
    { attachesDiffs: 'description', output: taskWriteResultSchema, cliHelp: help('A Git diff in the description is attached automatically.') }),
  'dependency/set': command('write', 'Replace a Task’s dependencies before its first start', dependencySetInput,
    [taskId, list('after', 'IDs of Tasks that must finish first'), expectedTaskHash, quote, sourceRequest],
    { output: taskWriteResultSchema.extend({ dependencies: startOrderSchema }) }),
  'dependency/clear': command('write', 'Clear a Task’s dependencies before its first start', dependencyClearInput,
    [taskId, expectedTaskHash, quote, sourceRequest], { output: taskWriteResultSchema.extend({ dependencies: startOrderSchema }) }),
  'task/move': command('write', 'Change a Task’s parent within its project, or a project’s parent, without changing its ID or path', taskMoveInput,
    [taskId, text('parent', 'New parent: for a Task, its project or a Task of that project; for a project, another project or none for the top'), quote, sourceRequest, expectedTaskHash], { output: taskWriteResultSchema }),
  'task/archive': command('write', 'Archive a Task and keep its files', taskLifecycleInput, [taskId, quote, sourceRequest, expectedTaskHash], { output: taskWriteResultSchema }),
  'task/delete': command('write', 'Mark a Task deleted; keep its files', taskLifecycleInput, [taskId, quote, sourceRequest, expectedTaskHash],
    { output: taskWriteResultSchema, help: help('The coordinator follows the skill’s approval rule and records the user’s words with --quote.') }),
  'task/restore': command('write', 'Restore an archived or deleted Task', taskLifecycleInput, [taskId, quote, sourceRequest, expectedTaskHash], { output: taskWriteResultSchema }),
  'task/file/get': command('read', 'Download a file of the Task folder', taskFileGetInput, [
    taskId, text('path', 'File path in the Task folder'), text('output', 'File to write; it must not exist yet', { local: true }),
  ], { output: fileResultSchema, file: { method: 'GET', path: taskFilePath, query: ['path'], response: 'bytes' } }),
  'task/file/put': command('write', 'Upload a file into the Task folder', taskFilePutInput, [
    taskId, text('path', 'File path in the Task folder'), text('file', 'Local file to upload', { local: true }),
    text('expectedDigest', 'SHA-256 of the file it replaces; left out, the path must be new'),
  ], { output: fileResultSchema.extend({ digest: digestSchema }), file: { method: 'PUT', path: taskFilePath, query: ['path'], headers: { expectedDigest: 'X-Alpacawork-Expected-Digest' }, contentDigest: 'X-Alpacawork-Content-Digest', body: 'bytes' } }),
  'task/attachment/put': command('write', 'Attach a file to a request, for its instruction to link',
    attachmentInput, [taskId, text('requestId', 'The request (its op-id) the file goes with'),
      text('name', 'File name'), text('file', 'Local file to attach', { local: true })],
    { output: attachmentResultSchema, file: { method: 'POST', path: attachmentsPath, query: ['requestId', 'name'], attachmentRoot: 'attachments', body: 'bytes' } }),
  'task/attachment/remove': command('write', 'Remove a file attached to a request', attachmentInput,
    [taskId, text('requestId', 'The request (its op-id) the file goes with'), text('name', 'File name')],
    { output: z.object({ removed: z.literal(true) }).strict() }),
  'task/attachment/move': command('write', 'Move the files attached to one request to another', attachmentMoveInput,
    [taskId, text('from', 'Request ID the files go with'), text('to', 'Request ID they are to go with')],
    { output: z.array(attachmentResultSchema) }),
  'agent/assign': command('write', 'Assign a responsible agent or a member', agentAssignInput, [
    taskId, text('role', 'responsible or member'), text('person', 'Existing agent ID for a member'),
    text('profile', 'Launch profile, defaulting to the first AI row'), json('selected', 'Initial launch choices as a JSON object: a candidate string, or null where the candidates begin with - (or none are written); ' +
      'only a Request without --new-conversation while the placement has no Run yet starts from them; ' +
      'any other new conversation, --new-conversation included, starts from the first candidates'),
    json('aiStack', 'AI rows to use for this placement before the server stack, as JSON, with an optional final "stop"'),
    expectedTaskHash, text('replace', 'Responsible placement to replace'),
    number('expectedPlacementRevision', 'Revision of the responsible placement it replaces'),
    number('expectedResponsibleRevision', 'Current responsible revision'), ...pickOptions, ...placementOptions, quote, sourceRequest,
  ], { rules: agentAssignRules, output: taskPlacementResultSchema, help: help(
    'Pass choices the policy names with --policy-candidates and --placed-as policy, so a work rule can take precedence. ' +
      'Use --ai-stack or --selected with --placed-as user for an explicit user choice, or with --placed-as exception for a one-off exception. ' +
      'When no choice is given, the model rules select the launch.', ...placementMeanings) }),
  'agent/handover': command('write', 'Transfer responsibility to an active placement; it learns the Task\'s state and open work',
    agentHandoverInput, [taskId, text('agent', 'Placement ID'), expectedTaskHash, placementRevision, ...placementOptions, quote, sourceRequest],
    { output: taskPlacementResultSchema, help: help(...placementMeanings) }),
  'agent/release': command('write', 'End an idle placement without losing its history', agentReleaseInput, [
    taskId, text('agent', 'Placement ID'), expectedTaskHash, placementRevision,
    number('expectedResponsibleRevision', 'Current responsible revision when releasing a member'), ...decisionOptions(), quote, sourceRequest,
  ], { output: taskPlacementResultSchema, help: help(TAKEN_GUIDE, ...takenMeanings, 'Releasing a member: --expected-responsible-revision required.',
    'A responsible is released only from a Task without children or work under way; replace any other ' +
      'by agent handover or agent assign --replace.') }),
  'run/get': command('read', 'Read a bounded run prompt, request or result with explicit file status', runGetInput,
    [text('run', 'Run ID'), text('kind', 'result (default); result_original, the result before automations changed it; prompt, the delivered start text; or request_original, the request as it was written, before automations changed it')], { output: controlRunFilesSchema }),
  'run/steps': command('read', 'Read a Run\'s steps (tool calls) in order: what each ran on one line, how it ended, when it started and ' +
    'ended and where those times came from (reported: the agent\'s output said it; observed: the time the line was read, within about a second; ' +
    'transcript: read afterwards from the agent\'s own conversation record), a ' +
    'fingerprint of what it ran (paths, IDs and numbers replaced) and the size of what came back', runStepsInput,
    [text('run', 'Run ID'), number('from', 'First step number (from 0); without it, the latest steps'),
      number('limit', 'Most steps to read (up to 200)'), number('step', 'One step\'s number: what it ran and got back, in full')],
    { output: z.union([runStepsPageSchema, runStepDetailSchema]), help: help(
      'A Run from before step times were kept has null times; an end not yet seen is null too.') }),
  'run/conditions': command('read', 'Read how a Run was launched (agent, model, effort) and what it ran under: alpacawork\'s version and ' +
    'release, the commit where the agent worked, each skill it could read and the person\'s own instruction files, each with a digest',
    singleRunInput, [text('run', 'Run ID')],
    { output: runConditionsViewSchema, help: help('A Run from before conditions were kept has null conditions. Two Runs whose digests differ ran under a change.',
      'Compare its start with savedAt in policy list for the policies.') }),
  'run/summary': command('read', 'Read a Run’s tools, skills, outputs, tests, produced records, basis and conversation changes',
    singleRunInput, [text('run', 'Run ID')], { output: runSummarySchema, help: help(
      'The produced field lists commits, pull requests and files found in the Run.',
      'Tests and repeats come from retained output and the step journal. An observed revision comes from Git when the manager sees the shell step start.',
      'dirSource is tool for a directory reported by the tool, command for an absolute path in the command, relative-command for a relative path in the command, or cwd for the Run’s launch directory. A missing diff digest cannot identify dirty content.',
      'A pending summary has yet to be collected. Partial summaries cover only the records read. Older and unsupported Runs may have only conversation changes.',
      'Output sizes are characters in tool results, including reported omissions.') }),
  'run/list': command('read', 'List the unfinished Runs (queued, running, needs_review), whatever state their Task is in',
    runListInput, [
      text('under', 'Only the Runs of this Task and the Tasks below it'),
      number('limit', 'Maximum Runs per page (default 100)', { queryCount: true }),
      text('cursor', 'Cursor from the previous page, for the same --under'),
    ], { output: runListResultSchema, help: help(
      'Unfinished is what finishing or archiving a Task and an update wait for. A Task\'s state, hold, archive or shelf hides none of its Runs.',
      'parentRun is the Run whose request started the Run (null for a person\'s or the coordinator\'s). Stopping a Run also stops the Runs under it. ' +
        'stopRequested: a stop was asked and the Run has not ended yet. The Run that calls run list is listed too.',
      'scope is what was read: project null is the whole workspace, else that project\'s Task Runs only; ' +
        'coordinatorRuns says whether the coordinator conversation\'s Runs were included.',
      'Each page is read at its own observedAt and continues after the last Run returned: a Run that ends between pages is not shown again, ' +
        'and one created later comes on a later page. A read failure is an error, never an empty list.',
      'An update also waits for ended Runs whose input or output is not yet settled and for stops not yet delivered. ' +
        'This list does not show those, so an update can still report Runs remaining while it is empty.') }),
  'run/stop': command('write', 'Stop a Run; task report --state stopped stops a Task with its subtree', runStopInput,
    [text('run', 'Run ID'), quote, sourceRequest], { output: stopResponseSchema }),
  'field/get': command('read', 'Read the shape of the values a Task writes, as JSON Schema: its fields in order, each with ' +
    'how to write it, naming the project the order comes from. A project\'s ID gives the fields of the Tasks in it; a project\'s own values ' +
    `(${PROJECT_SCHEMA.join(', ')}) are in field list. A field\'s definition is changed with field set`, fieldGetInput, [text('version', 'Previously read schema version'), schemaTask],
    { output: fieldGetResultSchema }),
  'field/use': command('write', 'Choose the fields a project\'s Tasks use and their order, or inherit the nearest project above\'s',
    fieldUseInput, [text('task', 'Project ID (P<number>) whose Tasks use these fields'),
      list('fields', 'Field IDs in order, system fields included (decide, user_instructions, conclusion, notes)'),
      boolean('inherit', 'Drop the project\'s own fields and use the nearest project above\'s'),
      quote, sourceRequest, expectedTaskHash], { rules: fieldUseRules, output: taskWriteResultSchema, help: help(
      'A field left out keeps its stored values; they show again when it comes back.') }),
  'field/list': command('read', 'Read every field definition, with where each is used: the fields projects choose for their Tasks, and ' +
    `a project\'s own values (${PROJECT_SCHEMA.join(', ')}). maxChars and maxItems are the size to aim for; a write is refused past about 1.3 times it`, emptyInput, [],
    { output: fieldListResultSchema }),
  'field/set': command('write', 'Add a field definition or change one; it changes for every project using it. A field that comes with the app changes only --required or --direction', fieldSetInput, [
    text('field', 'Field ID: lowercase letters, digits and _ starting with a letter'),
    text('title', 'Title shown to writers and on screen'), text('type', 'text or schema (an item of member fields)'),
    boolean('many', 'A list of values'),
    number('maxChars', 'A text\'s target characters, said in the description; a write is refused past about 1.3 times it. Use null for a schema', { nullable: true }),
    number('maxItems', 'A list\'s target items, said in the description; a write is refused past about 1.3 times it. Use null for a single value', { nullable: true }),
    text('hint', 'How to write the value besides its size: the JSON Schema description writers read, after the size words'),
    list('members', 'A schema field\'s member field IDs in order; the first, a single text, names each item'),
    boolean('required', 'Require a value before reporting done. ' +
      'It applies where a project\'s fields list the field, not to a member inside another field'),
    boolean('direction', 'Ask for a trigger when an existing value of this field changes'),
    boolean('create', 'Only add a new field: refused when the field ID already exists'),
    quote, sourceRequest,
  ], { output: fieldSetResultSchema, help: help('A key left out keeps its current value; a new field needs --title and --type. With --create an existing ID is refused instead of changed.',
    'System fields keep their type; the question fields never change. A field with stored values keeps its type, list shape and members. Stored values are not rewritten: a new size applies to the next write.') }),
  'field/delete': command('write', 'Delete a field definition the workspace added, with its stored values', fieldDeleteInput,
    [text('field', 'Field ID'), quote, sourceRequest], {
      output: fieldDeleteResultSchema, help: help('A default field, or one a project or another field still uses, is refused.') }),
  'workspace/returns': command('write', 'Retry returns and wakes now', emptyInput, [], { output: workspaceReturnsSchema }),
  'workspace/url': command('read', 'Read the running workspace UI URL', emptyInput, [], { output: workspaceUrlSchema }),
  'change-history/exclusions/get': command('read', 'Read the rules for the files hidden from the change history', changeExclusionsGetInput, [],
    { output: changeExclusionsSchema, help: help(exclusionsHelp) }),
  'change-history/exclusions/set': command('write', 'Replace the rules for the files hidden from the change history', changeExclusionsSetInput,
    [file('rules', CHANGE_EXCLUSIONS_LIMIT * 4, 'All the rules as they should now read; an empty text hides nothing'),
      number('expectedRevision', 'Latest revision from change-history exclusions get')],
    { output: changeExclusionsSchema, help: help(exclusionsHelp) }),
  'change-history/exclusions/add': command('write', 'Add one rule for the files hidden from the change history', changeExclusionsAddInput,
    [text('rule', 'The rule, added after the others; one that already holds changes nothing')],
    { output: changeExclusionsSchema, help: help(exclusionsHelp) }),
  'model/rules/list': command('read', 'List and search model rules', modelRulesListInput,
    [text('editor', 'Include settings previews and visible check targets (settings)'), ruleProject, ruleWork, boolean('deleted', 'Show deleted rows with their IDs'), text('text', 'Find work, targets, agents or models'),
      boolean('available', 'Only orders with a candidate that can start now')], { output: modelRulesReadResultSchema }),
  'model/rules/get': command('read', 'Read one model rule and check the effective or specified version', modelRulesGetInput,
    [text('key', 'Rule key as JSON'), ...ruleKeyOptions, number('version', 'An earlier version of the named row'), text('history', 'Include version history (all)')], { output: modelRulesReadResultSchema }),
  'model/rules/preview': command('read', 'See which model and effort can start for a task, project or the workspace coordinator', modelRulesPreviewInput,
    [taskId, ruleProject, ruleRole,
      ...pickOptions.map(option => ({ ...option, kind: 'text' as const })),
      text('aiStack', 'Direct AI order as JSON, with an optional final stop'), text('selected', 'Launch values as a JSON object to apply to the first candidate')],
    { output: modelRulesPreviewResultSchema, help: help(
      'Use --task or --project to preview a project’s settings. Use --role coordinator without --task, --project, --work or --item for the workspace coordinator.') }),
  'model/rules/set': command('write', 'Append model rule versions', modelRulesSetInput,
    [json('key', 'Rule key as JSON'), ...ruleKeyOptions, ...modelWriteOptions, json('content', 'Complete rule content as JSON'),
      json('aiStack', 'Explicit order as JSON, with an optional final stop'),
      list('preferTo', 'Projects whose policy candidates this work rule may precede'),
      text('description', 'Describe when to use the row'), text('rename', 'New row name'),
      text('until', 'Expiry date and time with an offset'), json('trial', 'Trial reviewer as JSON'),
      text('origin', 'user or approved'), json('changes', 'Atomic batch of complete rule edits')],
    { output: modelRulesResultSchema, help: help('Use --work with --expected-version 0 to add a row. A row can exist without a model order.',
      'Omitted content options keep the base version’s values. For a batch, one --reason covers all edits, or each edit can have its own reason.') }),
  'model/rules/delete': command('write', 'Delete a work row whose references have been removed', modelRulesDeleteInput,
    [ruleProject, ruleWork, number('expectedVersion', 'Latest version of the row definition'),
      text('reason', 'Why the row was deleted (required for AI and program callers, up to 1,000 characters)')], { output: modelRulesResultSchema }),
  'model/rules/restore': command('write', 'Append a normal version from an earlier version', modelRulesRestoreInput,
    [json('key', 'Rule key as JSON'), ...ruleKeyOptions, ...modelWriteOptions, number('to', 'Earlier version number to restore')], { output: modelRulesResultSchema }),
  'policy/list': command('read', 'List the global policy and each active project\'s own, with their revisions and lengths', policyListInput,
    [text('project', 'Only the policies this project\'s agents get: the global one, those of the projects above it and its own'),
      boolean('texts', 'Include each policy\'s text, in place of its length')], { output: policyListSchema }),
  'policy/get': command('read', 'Read the global policy, or one project\'s own', policyGetInput,
    [text('project', 'Project whose own policy to read (the global one when omitted)'),
      number('revision', 'An earlier revision (the latest when omitted)')],
    { output: policySchema, help: help(policyHelp) }),
  'policy/set': command('write', 'Replace the global policy, or one project\'s own', policySetInput,
    [text('project', 'Project whose own policy to replace (the global one when omitted)'),
      file('text', MAX_CONTROL_BODY, 'The whole policy as it should now read; an empty text removes it'),
      number('expectedRevision', 'Latest revision from policy get, 0 when the policy was never written', { allowZero: true }),
      text('reason', 'Why the policy changed (required for AI and program callers, up to 1,000 characters)')],
    { output: policySchema, help: help(policyHelp) }),
  'config/get': command('read', 'Read saved limits, agents and AI stacks', emptyInput, [],
    { output: serverSettingsSchema, help: help(agentsHelp,
      'agentsText gives the YAML as written, agents gives effective settings, modelLists gives effective model lists by profile, and catalog describes adapters.',
      'offers gives the selectable values for profiles that accept requests. modelPricing gives schedules by profile, model and speed.') }),
  'config/refresh-models': command('run', 'Refresh model lists for configured agents', emptyInput, [], {
    output: serverAgentChoicesSchema, help: help(
      'Returns modelLists and offers in the same form as config get. An unavailable CLI keeps its last usable list.',
      'Also starts a refresh of the public prices available in config get.',
      'When the wait expires, returns the current lists and choices while discovery continues.') }),
  'config/inspect': command('run', 'Check executable paths, versions and sign-in status', agentInspectionInput,
    [text('adapter', 'Adapter to inspect with --command'), text('command', 'Absolute executable path to inspect (version only)')],
    { output: serverInspectionSchema, help: help(
      `Host observations share a ${AGENT_CHECK_MS / 1000}-second deadline and are never saved. availability is keyed by profile and detected by adapter.`,
      'With --adapter codex --command /absolute/path/to/codex, inspected gives a version-only observation.',
      'A lost response leaves the execution result unknown. The command is never resent automatically.') }),
  'config/set': command('write', 'Save the screen\'s part of config.yaml', configSetShape, [
    text('config', 'Limits as YAML'), text('agents', 'The agents block as written'),
    text('expectedConfigHash', 'Current config.yaml hash'),
  ], { output: serverSettingsSchema, help: help(agentsHelp,
    'Saved choices are checked independently of list availability. Model and off entries absent from the current list stay as written.',
    'A new request or conversation uses the saved agents; a Run already accepted keeps the launch it was accepted with.') }),
  'settings/get': command('read', 'Read the shared settings and the settings a project can decide', settingsGetInput,
    [text('project', 'Project whose values to read under scoped (workspace-wide when omitted)'),
      boolean('own', 'Only the person\'s own settings, without scoped')],
    { output: settingsResultSchema, help: help(settingsHelp, scopedSettingsHelp) }),
  'settings/set': command('write', 'Save one setting', personSettingsSetShape, [
    text('key', 'Setting key, as settings get lists it'),
    text('value', 'New value: text, a number, true, false, or null', { jsonScalar: true }),
    text('expectedRevision', 'Current revision: revision for the person\'s own settings, scoped.revision for a key listed under scoped'),
    text('project', 'Project to decide the value for (a key under scoped; workspace-wide when omitted)'),
    text('reason', 'Why automations.edit_approval is changed (up to 1,000 characters)'),
  ], { output: settingsResultSchema, help: help(settingsHelp, scopedSettingsHelp,
    'The values the server keeps itself (push.mutedUntil, push.quietResumedUntil) are refused. The screen shows a saved change at once.') }),
  'scoped-settings/get': command('read', 'Read the settings a project can decide, workspace-wide or for one project', scopedSettingsGetInput,
    [text('project', 'Project to read (workspace-wide when omitted)')], { cli: false, output: scopedSettingsResultSchema }),
  'scoped-settings/set': command('write', 'Save settings a project can decide, workspace-wide or for one project', scopedSettingsSetInput,
    [text('project', 'Project to decide the values for (workspace-wide when omitted)'),
      number('expectedRevision', 'Revision read with scoped-settings get', { allowZero: true }),
      json('values', 'Settings to change by key; null hands a decision back to the scope above'),
      text('reason', 'Why automations.edit_approval is changed (up to 1,000 characters)')],
    { cli: false, output: scopedSettingsResultSchema }),
  'checklist/list': command('read', 'List or search the checks a project can use: its own, its ancestors\' and the global ones', checkListInput,
    [checkProject, text('under', 'Folder to open'), text('text', 'Case-insensitive substring in a check\'s text, "when" or pass condition, or a folder\'s path or "when"'),
      text('scope', 'Only checks registered in one scope: global or project')], { output: checkListResultSchema }),
  'checklist/get': command('read', 'Read one check', checkGetInput,
    [text('project', 'Project ID (default: the calling Run’s project or the check’s registration for a person or coordinator)'), checkKey], { output: checkGetResultSchema }),
  'checklist/folder/set': command('write', 'Create or update a folder of checks', checkFolderInput, [checkProject, checkPath, checkWhen, checkRevision, checkReason], { output: checkWriteResultSchema }),
  'checklist/set': command('write', 'Register a check in the project, or change one', checkSetInput,
    [checkProject, text('check', 'Check ID; left out, a new check is registered'), ...checkCatalogOptions,
      text('source', 'instruction when the user asked for the new check; left out, the user\'s check list shows an AI\'s check as registered on its own judgment'), checkRevision, checkReason], { output: checkWriteResultSchema,
      help: help('With --check, an option left out keeps its current value. A registered check is answered with similar checks and promotion candidates.') }),
  'checklist/delete': command('write', 'Delete a check', checkDeleteInput, [checkProject, checkKey, checkRevision, checkReason], { output: checkWriteResultSchema }),
  'checklist/promote': command('write', 'Make one global check from project checks that say the same', checkPromoteInput,
    [checkProject, list('checks', 'Source check IDs'), checkFit, checkPath, checkWhen,
      text('text', 'What to verify'), text('pass', 'Pass condition'), text('how', 'How to verify: review, self or test'),
      text('source', 'instruction when the user asked for the global check; left out, the user\'s check list shows an AI\'s global check as made on its own judgment'), checkRevision, checkReason],
    { output: checkWriteResultSchema, help: help('Supply the global revision from checklist list.',
      'Choose a folder of the global checks or of a source project. Read other projects’ source revisions in the promotion candidates checklist set answers.') }),
  'checklist/follow': command('write', 'Make this project follow a global check, or change how it verifies one it follows', checkFollowInput,
    [checkProject, text('check', 'Project check ID: with --to, the check that comes to follow; alone, the following check to change'),
      text('to', 'Global check ID to follow'), text('howText', 'How this project verifies the global pass condition'),
      text('how', 'How to verify: review, self or test'), text('command', 'Project test command'), checkRevision, checkReason],
    { output: checkWriteResultSchema, help: help('Supply this project\'s revision from checklist list.') }),
  'checklist/unfollow': command('write', 'Stop following the global check in this project', checkUnfollowInput,
    [checkProject, checkKey, checkRevision, checkReason], { output: checkWriteResultSchema }),
  'deliverable/declare': command('write', 'Declare a task deliverable', declareInput,
    [checklistTask, text('name', 'Deliverable name'), deliveryNote], { output: deliverableReceipt }),
  'deliverable/add': command('write', 'Add a version or declare and add with --new', addVersionInput,
    [deliverable, checklistTask, text('new', 'New deliverable name'), deliveryNote, text('basedOn', 'Base version, such as D12@3'),
      text('change', 'What changed'), list('drop', 'Whole parts to remove'), list('addresses', 'Checklist items or NG event numbers'),
      localParts('file', 'path[=label] or directory'), localParts('changeFile', 'path=label[@part:x,y,w,h]'),
      localParts('commit', 'SHA[=label]'), localParts('pr', 'URL[=label]'), localParts('url', 'URL[=label]'),
      { ...json('parts', 'Version parts in upload order'), apiOnly: true }], { output: deliverableReceipt,
        help: help('HTTP uploads use multipart/form-data: send JSON in input and file parts as file0, file1, ... in parts order.',
          'A GitHub pull request URL given with --pr, run inside a repository that has the pull request\'s commits, also stores the diff; otherwise the link alone is stored and diffs gives the reason.') }),
  'deliverable/update': command('write', 'Rename, describe or restore a deliverable', updateInput,
    [deliverable, text('name', 'New name'), deliveryNote, boolean('restore', 'Restore a dropped deliverable')], { output: deliverableReceipt }),
  'deliverable/drop': command('write', 'Drop a deliverable and keep its history', dropInput,
    [deliverable, text('reason', 'Why it is no longer needed')], { output: deliverableReceipt }),
  'deliverable/get': command('read', 'List task deliverables, inspect a version, browse history or compare versions', getDeliverableInput,
    [deliverable, checklistTask, boolean('checks', 'Include checklist evidence'), checkItem,
      { ...boolean('active', 'Omit dropped deliverables'), apiOnly: true },
      { ...boolean('turns', 'Include each turn’s latest versions'), apiOnly: true }, number('version', 'Version number'),
      boolean('versions', 'List versions'), number('before', 'Versions before this number'), number('limit', 'Page size'),
      text('only', 'Filter: marked or verdict with --versions; changed with --from and --to'), number('selected', 'Selected version'),
      number('from', 'Compare from version'), number('to', 'Compare to version'),
      boolean('all', 'With --checks, include verdicts no longer in effect'),
      { ...number('at', 'Read the check item as it stood after this checklist event'), apiOnly: true }], { output: deliverableReadResult,
        help: help('--from and --to return each part\'s status (changed, unchanged, added, removed) and their counts in summary.') }),
  'deliverable/export': command('read', 'Extract the whole files of a version', exportInput,
    [text('id', 'Version such as D12@3'), text('to', 'New destination directory', { local: true })], { output: exportManifest }),
  'task/checklist/link': command('write', 'Link a deliverable to a checklist item', checklistLinkInput,
    [checklistTask, checkItem, text('deliverable', 'Deliverable ID'), boolean('remove', 'Remove the link')], { output: checklistReadResultSchema }),
  'task/checklist/get': command('read', 'Read a Task\'s checklist groups, or one item and its history', checklistGetInput, [checklistTask, checkItem], { output: checklistReadResultSchema }),
  'task/checklist/add': command('write', 'Add checks to a Task\'s checklist, or one check for this Task only', checklistAddInput,
    [checklistTask, list('checks', 'Check IDs from checklist list'), boolean('new', 'Add one check for this Task only'),
      ...checkDefinitionOptions, text('path', 'Existing folder for a check for this Task only'),
      text('source', 'Optional origin: policy or instruction'), checkCause], { output: checklistAddResultSchema,
    help: help('Already-added checks are returned with their checklist item IDs and are left unchanged.',
      'With --source instruction, cite the request or answer with --because when the Run has no single instruction.') }),
  'task/checklist/exclude': command('write', 'Mark an item out of scope', checklistExcludeInput, [checklistTask, checkItem,
    text('reason', 'Why the check no longer applies'), text('trigger', `What prompted excluding the item: ${TRIGGERS.join(', ')} (left out: instruction when --because cites the user's approval, else found)`), checkCause], { output: checklistReadResultSchema }),
  'task/checklist/reopen': command('write', 'Return an item to unchecked', checklistReopenInput, [checklistTask, checkItem, checkCause], { output: checklistReadResultSchema }),
  'task/checklist/start': command('write', 'Record that you begin checking items now, so that the screen shows them as being checked and each result how long it took', checklistStartInput,
    [checklistTask, list('items', 'Checklist item IDs')], { output: checklistStartResultSchema,
      help: help('The OK or NG this Run sends next for each item ends its time, and the end of the Run ends the check. Items checked at the same time share the time equally.',
        'Not needed for a test item, whose start task checklist test sends, or for an item a review request names, which is being checked from when the request arrived.') }),
  'task/checklist/ok': command('write', 'Send an OK result', checklistOkInput, checkResultOptions, { output: checklistReadResultSchema,
    help: help('HTTP evidence uploads use multipart/form-data: send JSON in input and files as file0, file1, ... in evidence order.') }),
  'task/checklist/ng': command('write', 'Send an NG result', checklistNgInput, checkResultOptions, { output: checklistReadResultSchema }),
  'task/checklist/test': command('write', 'Run a test locally and record its result', checklistTestInput,
    [checklistTask, checkItem, checkCause, text('note', 'What you found or what fails, then the evidence'),
      ...[...checkPin, checkExitCode, json('trial', 'Captured test execution')].map(option => ({ ...option, apiOnly: true as const }))], { output: checklistReadResultSchema, cliHelp: '\nPass the command and its arguments after --.' }),
  'host/measurements': command('read', 'Read what this machine and the open screens recorded in a stretch of time', hostMeasurementsInput, [
    text('from', 'Start, ISO with an offset (e.g. 2026-11-24T09:00:00Z)'), text('to', 'End, up to 2 hours after --from'),
  ], { output: hostMeasurementsSchema, help: help(
    'minutes: this machine\'s CPU use and free memory in percent, one row per minute, kept 7 days; the minute under way is not included.',
    'screen.samples: about one row per 5 seconds an alpacawork screen was in use (frames, long tasks, input delay, API waits, kinds of operation), without titles or text. ' +
      'Only a diagnostic release records them (screen.sampling), and about 2 MB are kept: screen.oldestAt is the oldest row left. ' +
      'An hour can hold about 1 MB, so save the answer to a file.') }),
  'snippet/list': command('read', 'Read the snippet list, or search snippets with a matching excerpt', snippetListInput, [
    text('text', 'Case-insensitive substring in key, text or category; full- and half-width characters match'),
  ], { output: snippetListResponseSchema, help: help(
    'Each row shows one excerpt (about 80 characters). The answer includes the current revision.',
    'Use snippet get to read the full text.') }),
  'snippet/get': command('read', 'Read one snippet with its full text, or all snippets when no ID is given', snippetGetInput, [
    text('snippet', 'Snippet ID (snippet list)'),
  ], { output: snippetsResponseSchema, help: help(snippetHelp, 'The answer includes the current revision.') }),
  'snippet/set': command('write', 'Add a snippet or change one', snippetSetInput, [
    text('snippet', 'Snippet ID (snippet list); left out, a new snippet is added'),
    text('key', `Key without the ${SNIPPET_MARK} (no spaces, up to ${SNIPPET_LIMITS.key} characters), or null for none`, { nullable: true }),
    file('text', SNIPPET_LIMITS.text * 4, `Text put into the input (up to ${SNIPPET_LIMITS.text} characters)`),
    text('category', 'Category, or null for none', { nullable: true }),
    text('source', 'instruction when the user asked for the new snippet; left out, the user\'s lists show an AI\'s snippet as added on its own judgment'),
    text('expectedRevision', 'Current revision (snippet list)'),
  ], { output: snippetsResponseSchema, help: help(snippetHelp,
    'With --snippet, an option left out keeps its current value; a new snippet needs --text-file. Snippets added by a task Run are always marked as AI additions. Answers every snippet and the new revision.') }),
  'snippet/delete': command('write', 'Delete a snippet', snippetDeleteInput, [
    text('snippet', 'Snippet ID (snippet list)'), text('expectedRevision', 'Current revision (snippet list)'),
  ], { output: snippetsResponseSchema, help: help('Answers the snippets left and the new revision.') }),
  'coordinator/memo/get': command('read', 'Read the current coordinator memo', emptyInput, [],
    { output: coordinatorMemoSchema }),
  'coordinator/context/get': command('read', 'Read the coordinator memo and subsequent user messages', emptyInput, [],
    { cli: false, mcp: false, output: coordinatorContextSchema }),
  'coordinator/memo/set': command('write', 'Save the memo carried into the next coordinator session', coordinatorMemoSetInputSchema,
    [file('text', COORDINATOR_MEMO_LIMIT * 4, 'Memo (up to 2,000 characters)')], { output: coordinatorMemoSchema }),
  'coordinator/message/set': command('write', 'Set the Tasks whose History shows a message to the coordinator and its reply', coordinatorMessageSetInput, [
    text('message', 'Screen message ID: the Request ID of that input'), list('tasks', 'Every Task to show it under (a project: in its own History only)'),
    boolean('none', 'Show it under no Task'),
  ], { rules: coordinatorMessageSetRules, output: coordinatorMessageSetResultSchema, help: help(
    'It replaces what the message had, so a wrong one is corrected by setting it again, also after the reply.',
    'Until it is set, the message is shown under the Tasks its own writes (--source-request) left a record on.') }),
  'coordinator/reply/get': command('read', 'Read an answer referenced by a message delivered to the current screen Run (1,200 characters)', coordinatorReplyGetInput,
    [text('message', 'Reply source Request ID'), number('from', 'First character, starting at 1')], { output: replyPageSchema }),
  'operation/get': command('read', 'Read what a write saved, by its op-id', z.object({ opId: z.string().min(1) }),
    [text('opId', 'The --op-id the write was sent with')], { output: operationResultSchema }),
};

export type CommandName = keyof typeof definitions;
type ByteCommand = 'task/file/get' | 'task/file/put' | 'task/attachment/put';
export function byteBinding(id: ByteCommand): FileBinding {
  const binding = definitions[id].file;
  if (!binding) throw new Error(`Missing byte binding for ${id}`);
  return binding;
}
export type CommandInput<Name extends CommandName> = z.output<(typeof definitions)[Name]['schema']>;
export type CommandHandler<Context> = (input: Record<string, unknown>, context: Context) => unknown;
export type Command = ReturnType<typeof command> & {
  id: CommandName;
  words: readonly string[];
  path: string;
  method: 'GET' | 'POST' | 'PUT';
  access: string;
};

function compileCommand(id: CommandName): Command {
  const definition = definitions[id];
  const words = id.split('/');
  const { options } = definition;
  const access = id.startsWith('task/file/') || id.startsWith('task/attachment/')
    ? `task.${words.slice(1).join('-')}`
    : words.length <= 2 ? words.join('.') : `${words.slice(0, -1).join(' ')}.${words.at(-1)}`;
  return { ...definition, id, words, options, access,
    path: definition.file?.path ?? commandPath(id),
    method: definition.file?.method ?? (definition.kind === 'read' ? 'GET' : 'POST') };
}

function parametersOf(command: Command): ParameterSet {
  return command.options.filter(option => !option.local).map(option => {
    const field = command.schema.shape[option.key];
    if (!field) throw new Error(`Missing field for ${command.id}: ${option.key}`);
    const codec = option.jsonFile || option.jsonScalar || option.nullable || option.kind === 'json'
      ? codecs.json(jsonInput)
      : option.kind === 'boolean' ? codecs.boolean()
      : option.kind === 'number' && !option.queryCount
        ? option.allowZero ? codecs.json(z.number().int().nonnegative()) : codecs.positiveInteger()
      : option.kind === 'list' ? codecs.stringList()
      : codecs.string();
    return { name: option.key, description: option.description, codec,
      requirement: field.isOptional() ? optional() : required() };
  });
}

type CommandEndpoint<Context> = EntryTreeEndpoint<ErasedEntryDefinition, CommandHandler<Context>,
  readonly EntryChannelBinding<'http', HttpEntryBinding>[]>;
type Group<Context> = {
  readonly name: string;
  readonly description: string;
  readonly children: Map<string, Group<Context>>;
  readonly endpoints: CommandEndpoint<Context>[];
};
function group<Context>(name: string, description: string): Group<Context> {
  return { name, description, children: new Map(), endpoints: [] };
}
function nodeFor<Context>(group: Group<Context>): ReturnType<typeof defineEntryNode<readonly CommandEndpoint<Context>[]>> {
  const children = Array.from(group.children.values(), nodeFor<Context>);
  return defineEntryNode({ name: group.name, description: group.description, endpoints: group.endpoints, children });
}

/** One tree of entry definitions, with handlers supplied by the caller's adapter. */
type BoundCommand<Context> = Command & {
  handler: CommandHandler<Context>;
  parse: (values: Record<string, unknown>) => Record<string, unknown>;
};
export function commandTree<Context>(implement: (command: Command, verify: (value: unknown) => JsonValue) => CommandHandler<Context>):
  { tree: EntryTreeDefinition<CommandEndpoint<Context>>; cliRoot: ReturnType<typeof nodeFor<Context>>;
    commands: readonly BoundCommand<Context>[]; cliCommands: readonly BoundCommand<Context>[];
    mcpCommands: readonly BoundCommand<Context>[] } {
  const root = group<Context>('alpacawork', 'Task tree and agent runs');
  const cliTree = group<Context>('alpacawork', 'Task tree and agent runs');
  const attach = (target: Group<Context>, command: Command, endpoint: CommandEndpoint<Context>) => {
    let parent = target;
    const path: string[] = [];
    for (const word of command.words) {
      path.push(word);
      let child = parent.children.get(word);
      if (!child) {
        const description = path.length === command.words.length ? command.description : groups[path.join(' ')];
        if (description === undefined) throw new Error(`Missing command group description for ${path.join(' ')}`);
        child = group<Context>(word, description);
        parent.children.set(word, child);
      }
      parent = child;
    }
    parent.endpoints.push(endpoint);
  };
  const commands = (Object.keys(definitions) as CommandName[]).map(compileCommand).map(command => {
    const parse = (values: Record<string, unknown>) => parseInput(command.schema, values) as Record<string, unknown>;
    const entry = defineEntry({
      name: command.words.at(-1)!,
      parameters: parametersOf(command),
      project: ({ values }) => parse(values),
      output: createOutputContract(command.output as z.ZodType<JsonValue>),
    });
    const handler = implement(command, value => verifyEntryOutput(entry, value as JsonValue));
    const endpoint = defineEntryEndpoint(entry, {
      handler,
      channels: command.file ? [] : [bindHttpEntry({ method: command.method })],
    });
    attach(root, command, endpoint);
    if (command.cli !== false) attach(cliTree, command, endpoint);
    return { ...command, handler, parse };
  });
  const logical = nodeFor(root);
  const http = defineEntryNode({ name: 'alpacawork', description: logical.description, children: [
    nodeFor({ ...root, name: commandPrefix }),
  ] });
  return { tree: defineEntryTree(http), cliRoot: nodeFor(cliTree), commands,
    cliCommands: commands.filter(command => command.cli !== false),
    mcpCommands: commands.filter(command => command.mcp !== false) };
}

/** Metadata for callers that classify or construct command requests. */
export const commandCatalog = commandTree<never>(() => () => {
  throw new Error('The command catalog does not execute commands');
});

/** Format a byte route using the binding's path, query and headers. */
export function byteRequest(binding: FileBinding, input: Record<string, unknown>) {
  const path = binding.path.replace(/:([^/]+)/g, (_match, key: string) => encodeURIComponent(String(input[key])));
  const query = new URLSearchParams(binding.query?.map(key => [key, String(input[key])]));
  const headers = new Headers();
  for (const [key, name] of Object.entries(binding.headers ?? {})) {
    if (input[key] !== undefined) headers.set(name, String(input[key]));
  }
  return { path: query.size ? `${path}?${query}` : path, headers };
}

/** A Task-relative attachment destination supplies the two keys of the attachment byte route. */
export function byteInputFromMcp(command: Command, input: Record<string, unknown>) {
  if (!command.file?.attachmentRoot) return input;
  const { path, ...rest } = input;
  const parts = typeof path === 'string' ? path.split('/') : [];
  const [root, requestId, name] = parts;
  if (parts.length !== 3 || root !== command.file.attachmentRoot || !requestId || !name ||
      Object.hasOwn(rest, 'requestId') || Object.hasOwn(rest, 'name'))
    return parseInput(z.object({ path: z.never({ error: 'path must be attachments/<requestId>/<name>' }) }), { path });
  return { ...rest, requestId, name };
}
