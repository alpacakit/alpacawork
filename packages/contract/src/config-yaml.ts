/**
 * YAML validation for config.yaml (`agents:` and `config/set`). Kept apart from server-settings.ts and
 * inputs.ts so browser startup reads `serverSettingsSchema` without bundling the `yaml` parser.
 */
import { LineCounter, parseDocument } from 'yaml';
import { z } from 'zod';
import { MAX_DOCUMENT } from '@alpacawork/raw/values';
import { ABSOLUTE_COMMAND_MESSAGE } from './agent-settings.js';
import { configSetShape } from './inputs.js';
import { agentsSchema, configEditSchema, limitsShape } from './server-settings.js';

type Agents = z.infer<typeof agentsSchema>;
type AgentsIssueKind = 'yaml' | 'top' | 'type' | 'empty' | 'unknownKey' | 'value' | 'name' | 'shape';
type AgentsIssue = { line: number | null; path: string; kind: AgentsIssueKind; detail?: string; message: string };

/** A host's rule for an absolute path. The screen has none: it does not know which OS the server runs on. */
export type HostPathRule = (path: string) => boolean;

const kindOf = (issue: z.core.$ZodIssue): { kind: AgentsIssueKind; detail?: string } => {
  if (issue.code === 'custom') return (issue.params?.kind ? issue.params : { kind: 'shape' }) as { kind: AgentsIssueKind; detail?: string };
  if (issue.path.length === 0) return { kind: 'top' };
  if (issue.code === 'invalid_type') return { kind: 'type', detail: issue.expected };
  if (issue.code === 'too_small') return { kind: 'empty' };
  if (issue.code === 'unrecognized_keys') return { kind: 'unknownKey', detail: issue.keys.join(', ') };
  if (issue.code === 'invalid_value') return { kind: 'value', detail: issue.values.map(String).join(', ') };
  if (issue.code === 'invalid_key') return { kind: 'name', detail: String(issue.path.at(-1) ?? '') };
  return { kind: 'shape' };
};

/**
 * Checks the `agents:` block exactly as written (the screen's text area, or the block a save would
 * put into config.yaml). Every problem names its line, so the writer can find it.
 */
function checkAgentsDocument(text: string, full: boolean, isAbsoluteCommand?: HostPathRule):
{ agents: Agents | null; issues: AgentsIssue[] } {
  const lineCounter = new LineCounter();
  const document = parseDocument(text, { uniqueKeys: true, lineCounter });
  const broken = [...document.errors, ...document.warnings];
  if (broken.length) return { agents: null, issues: broken.map(error => ({ line: error.linePos?.[0].line ?? null, path: '',
    kind: 'yaml', detail: error.message.split('\n')[0], message: error.message })) };
  let value: unknown;
  try { value = document.toJS({ maxAliasCount: 0 }); }
  catch (error) { return { agents: null, issues: [{ line: null, path: '', kind: 'yaml', message: String(error) }] }; }
  const parsed = (full ? z.object({ agents: agentsSchema }).passthrough() : z.object({ agents: agentsSchema }).strict()).safeParse(value);
  if (parsed.success) {
    const issues: AgentsIssue[] = [];
    if (isAbsoluteCommand) for (const [profile, setting] of Object.entries(parsed.data.agents)) {
      if (setting.command === undefined || isAbsoluteCommand(setting.command)) continue;
      const offset = (document.getIn(['agents', profile, 'command'], true) as { range?: [number] } | undefined)?.range?.[0];
      issues.push({ line: offset === undefined ? null : lineCounter.linePos(offset).line, path: `agents.${profile}.command`, kind: 'value',
        message: ABSOLUTE_COMMAND_MESSAGE });
    }
    return issues.length ? { agents: null, issues } : { agents: parsed.data.agents, issues: [] };
  }
  return { agents: null, issues: parsed.error.issues.map(issue => {
    let node: unknown;
    for (let path = [...issue.path]; path.length && !node; path.pop()) node = document.getIn(path as (string | number)[], true);
    const offset = (node as { range?: [number] } | undefined)?.range?.[0] ?? (issue.path.length ? undefined : 0);
    return { line: offset === undefined ? null : lineCounter.linePos(offset).line, path: issue.path.join('.'),
      ...kindOf(issue), message: issue.message };
  }) };
}

export function checkAgentsText(text: string): { agents: Agents | null; issues: AgentsIssue[] } {
  return checkAgentsDocument(text, false);
}

/** What the screen's form and config/set both report for a refused agents block, at the field the screen draws them under. */
export function addAgentsIssues(text: string, context: z.RefinementCtx): void {
  for (const problem of checkAgentsText(text).issues)
    context.addIssue({ code: 'custom', path: ['agentsText'], message: problem.message,
      params: { kind: problem.kind, ...(problem.line === null ? {} : { line: problem.line }) } });
}

/** Validate agents against the original complete YAML so CLI errors use real line numbers. `isAbsoluteCommand` is the
 * host's rule; the screen calls the OS-neutral check above instead. */
export function checkAgentsConfigText(text: string, isAbsoluteCommand: HostPathRule):
{ agents: Agents | null; issues: AgentsIssue[] } {
  return checkAgentsDocument(text, true, isAbsoluteCommand);
}

/** The fields the settings' Agents tab edits: config/set saves the limits, Jev and the agents block. */
export const serverFormSchema = z.object({
  // jev: jevFormSettingsSchema, // Initial release.
  limits: z.object(limitsShape).strict(),
  agentsText: z.string(),
}).superRefine((draft, context) => {
  addAgentsIssues(draft.agentsText, context);
});

const inputIssue = (context: z.RefinementCtx, path: string, code: string, message: string) =>
  context.addIssue({ code: 'custom', path: [path], message, params: { kind: code } });

export const configSetInput = configSetShape.transform((value, context) => {
  const bytes = new TextEncoder().encode(value.config).length + new TextEncoder().encode(value.agents).length;
  if (bytes > MAX_DOCUMENT) inputIssue(context, '', 'too_big', 'Settings must be at most 1 MiB');
  let edit: z.output<typeof configEditSchema> | undefined;
  try {
    const document = parseDocument(value.config, { uniqueKeys: true });
    for (const problem of [...document.errors, ...document.warnings])
      inputIssue(context, '', 'yaml', problem.message);
    if (!document.errors.length && !document.warnings.length) {
      const input: unknown = document.toJS({ maxAliasCount: 0 });
      if (input && typeof input === 'object' && ('aiStack' in input || 'coordinatorAiStack' in input)) {
        inputIssue(context, '', 'model_rules_root', 'Save AI orders with model rules set --root');
      }
      const parsed = configEditSchema.safeParse(input);
      if (parsed.success) edit = parsed.data;
      else for (const problem of parsed.error.issues) context.addIssue({ ...problem });
    }
  } catch (error) {
    inputIssue(context, '', 'yaml', error instanceof Error ? error.message : 'Invalid YAML');
  }
  addAgentsIssues(value.agents, context);
  return edit === undefined ? z.NEVER : { ...value, edit };
});

export type ConfigSetValues = z.output<typeof configSetInput>;
