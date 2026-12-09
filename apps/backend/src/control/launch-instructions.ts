/**
 * The system instructions of an owner's or a member's agent: its role, the reply language, the project policy chain,
 * and what a compaction takes from it. Each launch gives them anew from the records as they are then (launch-agent),
 * so a compaction, which summarizes the requests (start-text), keeps them. A request carries none of them.
 */
import type { TaskContexts } from './task-context.js';
import { policyChain } from './project-settings.js';
import { languageLine } from '../receiver/person-state.js';
import { PROTOCOL_LIMITS } from '@alpacawork/contract/run-protocol';

type InstructionSource = { tree: Parameters<typeof policyChain>[0]; contexts: TaskContexts };
const section = (heading: string, lines: readonly string[]) => `## ${heading}\n${lines.join('\n')}\n\n`;

/**
 * Each project's summary and full policy under its name, from the root to the Task's own project; none without one.
 * When the chain does not fit in `room` bytes, the command that reads its projects.
 */
function policySection(source: InstructionSource, taskId: string, room: number): string {
  const chain = policyChain(source.tree, source.contexts, taskId);
  if (!chain.length) return '';
  const full = section('Project policy', ['Listed from the root project down.',
    ...chain.map(link => {
      const summary = link.summary && `Summary: ${link.summary}`;
      const body = [summary, link.policy].filter(Boolean).join('\n\n');
      return `\n### ${link.title} (${link.project})\n${body}`;
    })]);
  return Buffer.byteLength(full) <= room ? full : section('Project policy', [`Too large to include. Read the policies of ` +
    `${chain.map(link => link.project).join(', ')} with alpacawork task get --task <project ID>.`]);
}
/** Within `limit` bytes; a policy chain that does not fit becomes the command that reads it. */
export function launchInstructions(source: InstructionSource, taskId: string, responsible: boolean,
  replyLanguage: string | null, limit: number = PROTOCOL_LIMITS.instructions): string {
  const role = responsible ? `You are the owner of task ${taskId} in alpacawork.\n`
    : `You are a member of task ${taskId} in alpacawork. Do not change the task's values, state, questions or placements. ` +
      'Put anything you need decided in your final reply, with your result and what you verified.\n';
  const head = role + (replyLanguage ? languageLine(replyLanguage) : '') +
    'When this conversation is compacted, the text of skills you opened before may be gone from it. ' +
    'Open a skill again before you use it after a compaction.\n\n';
  return head + policySection(source, taskId, limit - Buffer.byteLength(head));
}
