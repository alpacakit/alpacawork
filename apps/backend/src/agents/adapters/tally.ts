import { BUILTIN_ADAPTER_IDS } from '@alpacawork/contract/agent-adapters';
import { callCommand, callPath, toolKind } from '@alpacawork/contract/run';
import { z } from 'zod';
import { runUsageNameSchema as name, runUsageSummarySchema } from '@alpacawork/contract/run-summary';
import { noOutputs, noProduced } from '../../runs/step-evidence.js';
import { simpleInvocations } from '../../runs/shell-command.js';
import { object } from './output.js';

export const TALLY_VERSION = 3;
export const tallySchema = runUsageSummarySchema.extend({
  v: z.literal(TALLY_VERSION), provider: name, model: name.nullable(),
  state: z.enum(['complete', 'partial', 'unsupported']),
});
export type Tally = z.infer<typeof tallySchema>;

const builtins = new Set<string>(BUILTIN_ADAPTER_IDS);
export const supportsTally = (adapter: string) => builtins.has(adapter);
const nonTools = new Set(['agent_message', 'user_message', 'reasoning', 'error', 'agent_configuration', 'context_compaction', 'plan', 'plan_update']);
const readVerbs = new Set(['cat', 'sed', 'head', 'tail', 'nl', 'less', 'more', 'wc', 'grep', 'rg', 'awk', 'bat']);
export const safeName = (value: unknown) => typeof value === 'string' && name.safeParse(value).success ? value : null;
export const skillPathName = (path: string) => /(?:^|\/)skills\/([A-Za-z0-9_.-]+)\/(?:SKILL\.md|references\/[A-Za-z0-9_./-]+\.md)$/.exec(path)?.[1];
function editsInPlace(args: (string | null)[]) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--') break;
    if (!arg) continue;
    if (/^(?:--in-place(?:=|$)|-[^-efli]*i)/.test(arg)) return true;
    // The next word is an option argument for these flags when no value is attached.
    if (/^(?:--(?:expression|file|line-length)|-[^-efli]*[efl])$/.test(arg)) index++;
  }
  return false;
}

export function skillReads(command: unknown) {
  const skills = new Set<string>();
  for (const [program, ...args] of simpleInvocations(command)) {
    const verb = program?.split('/').at(-1);
    if (!verb || !readVerbs.has(verb) || verb === 'sed' && editsInPlace(args)) continue;
    for (const arg of args) {
      const skill = arg && skillPathName(arg);
      if (skill) skills.add(skill);
    }
  }
  return skills;
}
const bump = (map: Record<string, number>, key: string) => { map[key] = (map[key] ?? 0) + 1; };
function mcpKey(name: string) {
  const [prefix, server, ...tool] = name.split('__');
  return prefix === 'mcp' && server && tool.length ? `${server}:${tool.join('__')}` : null;
}
/** What a Skill tool's own arguments say was called. */
export const calledSkill = (input: Record<string, unknown>) => safeName(input.skill ?? input.name);
type Evidence = { type: string; child?: boolean; tool?: string; mcp?: string; called?: string; read: Set<string> };
/** One call by the agent's own name for the tool and its arguments; `key` is the name it is counted under. */
function callEvidence(name: string, input: unknown, key = name): Evidence {
  const kind = toolKind(name), path = kind === 'file' ? callPath(input) : undefined;
  const skill = typeof path === 'string' && skillPathName(path);
  return { type: key, tool: key, mcp: safeName(mcpKey(name)) ?? undefined,
    called: name.toLowerCase() === 'skill' ? calledSkill(object(input)) ?? undefined : undefined,
    read: kind === 'command' ? skillReads(callCommand(input)) : new Set(skill ? [skill] : []) };
}

export class TallyParser {
  private readonly items = new Map<string, Evidence>();
  private model: string | null = null;
  private partial = false;
  constructor(private readonly adapter: string, private readonly provider: string, private readonly session: string | null) {}

  observe(value: unknown) {
    if (!supportsTally(this.adapter)) return;
    const row = object(value);
    if (this.session && typeof row.session_id === 'string' && row.session_id !== this.session && !row.parent_tool_use_id) return;
    if (this.adapter === 'claude') this.observeClaude(row); else this.observeBridge(row);
  }

  private observeClaude(row: Record<string, unknown>) {
    if (row.type === 'system' && row.subtype === 'init') this.model ??= safeName(row.model);
    if (row.type !== 'assistant') return;
    const content = object(row.message).content;
    if (!Array.isArray(content)) return;
    for (const value of content) {
      const block = object(value), tool = safeName(block.name);
      if (block.type !== 'tool_use' || !tool) continue;
      this.keep(block.id, { ...callEvidence(tool, block.input), child: !!row.parent_tool_use_id });
    }
  }

  private observeBridge(row: Record<string, unknown>) {
    if (row.type === 'thread.started') this.model ??= safeName(row.model);
    if (row.type === 'tool.started') {
      const kind = safeName(row.tool), called = safeName(row.name) ?? kind;
      if (kind && called) this.keep(row.id, callEvidence(called, row.arguments, kind === 'dynamic_tool_call' ? called : kind));
      else this.partial = true;
    }
    // A call is said at its start: an end whose start is not here is a call this does not know.
    if (row.type === 'tool.completed' && (typeof row.id !== 'string' || !this.items.has(row.id))) this.partial = true;
    if (row.type !== 'item.started' && row.type !== 'item.completed') return;
    const item = object(row.item);
    if (item.type === 'agent_configuration') this.model ??= safeName(item.model);
    const type = safeName(item.type);
    if (!type || nonTools.has(type)) return;
    const server = safeName(item.server), operation = safeName(item.tool) ?? safeName(item.name);
    const qualified = server && operation ? `${server}:${operation}` : operation && (mcpKey(operation) ?? `unknown:${operation}`);
    const mcp = type === 'mcp_tool_call' ? safeName(qualified) ?? 'unknown:unknown' : undefined;
    this.keep(item.id, { type, tool: type, child: !!row.parent_tool_use_id || !!item.parent_tool_use_id, mcp,
      read: type === 'command_execution' ? skillReads(item.command) : new Set() });
  }

  private keep(id: unknown, item: Evidence) {
    if (typeof id !== 'string' || !id || id.length > 256) { this.partial = true; return; }
    const prior = this.items.get(id);
    if (!prior) {
      if (this.items.size >= 65_536) this.partial = true;
      else this.items.set(id, item);
      return;
    }
    if (prior.type !== item.type) { this.partial = true; return; }
    if ((!prior.mcp || prior.mcp.startsWith('unknown:')) && item.mcp && item.mcp !== 'unknown:unknown') prior.mcp = item.mcp;
    prior.called ??= item.called;
    prior.child ||= item.child;
    for (const name of item.read) prior.read.add(name);
  }

  finish(state: Tally['state'], evidence: Pick<Tally, 'outputs' | 'produced' | 'basis'> = { outputs: noOutputs(), produced: noProduced(), basis: [] }): Tally {
    const tools: Tally['tools'] = Object.create(null), mcp: Tally['mcp'] = Object.create(null);
    const skills: Tally['skills'] = Object.create(null);
    let subagentTools = 0;
    for (const item of this.items.values()) {
      if (item.child) { subagentTools++; continue; }
      if (item.mcp) bump(mcp, item.mcp);
      else if (item.tool) bump(tools, item.tool);
      if (item.called) (skills[item.called] ??= { call: 0, read: 0 }).call++;
      for (const skill of item.read) (skills[skill] ??= { call: 0, read: 0 }).read++;
    }
    return { v: TALLY_VERSION, provider: safeName(this.provider) ?? 'unknown', model: this.model, tools, mcp, skills,
      ...evidence, subagentTools, state: state === 'complete' && this.partial ? 'partial' : state };
  }
}
