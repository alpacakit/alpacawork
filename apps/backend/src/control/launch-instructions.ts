/**
 * The system instructions of an owner's or a member's agent: its role, the reply language, the project policy chain,
 * and the rule to read skills again after a compaction. Each launch gives them anew from the records as they are
 * then (launch-agent), so a compaction, which summarizes the requests (start-text), keeps them. A continued request
 * carries the policy chain again only when it changed, for an agent that keeps the instructions its conversation
 * started with (Codex on resume) or a request taken in by a working agent.
 */
import type { TaskContexts } from './task-context.js';
import { policyChain } from './project-settings.js';
import { languageLine } from '../receiver/person-state.js';
import { PROTOCOL_LIMITS } from '@alpacawork/contract/run-protocol';

type InstructionSource = { tree: Parameters<typeof policyChain>[0]; contexts: TaskContexts };
const section = (heading: string, lines: readonly string[]) => `## ${heading}\n${lines.join('\n')}\n\n`;

/**
 * Each project's summary and full policy under its name, from the root to the Task's own project, and the command that
 * reads them instead; null without a policy. `lead` opens the section.
 */
export function policySections(source: InstructionSource, taskId: string, lead = 'Listed from the root project down.'):
  { full: string; short: string } | null {
  const chain = policyChain(source.tree, source.contexts, taskId);
  if (!chain.length) return null;
  return {
    full: section('Project policy', [lead, ...chain.map(link => {
      const summary = link.summary && `Summary: ${link.summary}`;
      const body = [summary, link.policy].filter(Boolean).join('\n\n');
      return `\n### ${link.title} (${link.project})\n${body}`;
    })]),
    short: section('Project policy', [`Too large to include. Read the policies of ` +
      `${chain.map(link => link.project).join(', ')} with alpacawork task get --task <project ID>.`]),
  };
}
const policySection = (source: InstructionSource, taskId: string, room: number): string => {
  const policy = policySections(source, taskId);
  return !policy ? '' : Buffer.byteLength(policy.full) <= room ? policy.full : policy.short;
};
/** Within `limit` bytes; a policy chain that does not fit becomes the command that reads it. */
export function launchInstructions(source: InstructionSource, taskId: string, responsible: boolean,
  replyLanguage: string | null, limit: number = PROTOCOL_LIMITS.instructions): string {
  const role = responsible ? `You are the owner of task ${taskId} in alpacawork.\n`
    : `You are a member of task ${taskId} in alpacawork. Do not change the task's values, state, questions or placements. ` +
      'Put anything you need decided in your final reply, with your result and what you verified.\n';
  const head = role + (replyLanguage ? languageLine(replyLanguage) : '') +
    'After every compaction of this conversation, before you continue the work, read again the skills you are ' +
    'still using, as when you first opened them: each SKILL.md to the end, then each file it tells you to read ' +
    'for your role and for what you are doing now, to the end. A compaction drops those files. A SKILL.md shown ' +
    'to you afterwards does not include them, and is cut short when it is long: read the rest of every cut one, ' +
    'from the last words it shows (search the file for them; do not guess a line number). Reading again is not ' +
    'starting again: do not repeat one-time actions (setup, creating files, sending messages) that the skills ' +
    'had you take.\n\n';
  return head + policySection(source, taskId, limit - Buffer.byteLength(head));
}
