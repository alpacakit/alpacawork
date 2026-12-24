/**
 * The system instructions of an owner's or a member's agent: its role, the reply language, the policy chain,
 * and the rule to read skills again after a compaction. Each launch gives them anew from the records as they are
 * then (launch-agent), so a compaction, which summarizes the requests (start-text), keeps them. A continued request
 * carries the policy chain again only when it changed, for an agent that keeps the instructions its conversation
 * started with (Codex on resume) or a request taken in by a working agent.
 */
import { policyChain, type PolicySource } from './project-settings.js';
import { languageLine } from '../receiver/person-state.js';
import { PROTOCOL_LIMITS } from '@alpacawork/contract/run-protocol';

const section = (heading: string, lines: readonly string[]) => `## ${heading}\n${lines.join('\n')}\n\n`;

const CHAIN_ORDER = 'Listed from the global policy down to the project of this work; where two conflict, follow the one listed later.';
/**
 * The global policy, then each project's summary and full policy under its name, from the root to the Task's own
 * project, and the commands that read them instead; null without a policy. `lead` opens the section.
 */
export function policySections(source: PolicySource, taskId: string, lead = ''):
  { full: string; short: string } | null {
  const chain = policyChain(source, taskId);
  if (!chain.length) return null;
  return {
    full: section('Policy', [lead + CHAIN_ORDER, ...chain.map(link => {
      const summary = link.summary && `Summary: ${link.summary}`;
      const body = [summary, link.policy].filter(Boolean).join('\n\n');
      return `\n### ${link.title}${link.project === null ? '' : ` (${link.project})`}\n${body}`;
    })]),
    short: section('Policy', ['Too large to include. Read each of these; where two conflict, follow the one listed later.',
      ...chain.map(link => `- ${[link.summary ? `${link.title} (${link.summary})` : link.title,
        link.policy && `alpacawork policy get${link.project === null ? '' : ` --project ${link.project}`}`].filter(Boolean).join(': ')}`)]),
  };
}
const policySection = (source: PolicySource, taskId: string, room: number): string => {
  const policy = policySections(source, taskId);
  return !policy ? '' : Buffer.byteLength(policy.full) <= room ? policy.full : policy.short;
};
const COMPACTION_RULE =
  'After every compaction of this conversation, before you continue the work, read again the skills you are ' +
  'still using, as when you first opened them: each SKILL.md to the end, then each file it tells you to read ' +
  'for your role and for what you are doing now, to the end. A compaction drops those files. A SKILL.md shown ' +
  'to you afterwards does not include them, and is cut short when it is long: read the rest of every cut one, ' +
  'from the last words it shows (search the file for them; do not guess a line number). Reading again is not ' +
  'starting again: do not repeat one-time actions (setup, creating files, sending messages) that the skills ' +
  'had you take.\n\n';

/** Within `limit` bytes; a policy chain that does not fit becomes the command that reads it. */
export function launchInstructions(source: PolicySource, taskId: string, responsible: boolean,
  replyLanguage: string | null, limit: number = PROTOCOL_LIMITS.instructions): string {
  const role = responsible ? `You are the owner of task ${taskId} in alpacawork.\n`
    : `You are a member of task ${taskId} in alpacawork. Do not change the task's values, state, questions or placements. ` +
      'Put anything you need decided in your final reply, with your result and what you verified.\n';
  const head = role + (replyLanguage ? languageLine(replyLanguage) : '') + COMPACTION_RULE;
  return head + policySection(source, taskId, limit - Buffer.byteLength(head));
}

/** System instructions for an automation `coordinator.run` Run: coordinator differences + policy chain. */
export function automationCoordinatorInstructions(source: PolicySource, projectId: string,
  replyLanguage: string | null, limit: number = PROTOCOL_LIMITS.instructions): string {
  const head =
    `You are acting as the coordinator for project ${projectId} in alpacawork, launched by an automation (coordinator.run).\n` +
    (replyLanguage ? languageLine(replyLanguage) : '') +
    COMPACTION_RULE +
    '## Differences from the screen coordinator\n' +
    '- The prompt comes from an automation, not from the user. Never quote it as the user\'s words, never pass `--quote` or `--from-user`, never write it into "User instructions", and never start a request with user quotes.\n' +
    '- No user is present to answer questions. Write anything you want to ask, clarify, or report (including any refused action or task limit refusal) in your final reply and finish.\n' +
    '- Do not write coordinator memos or snippets.\n' +
    '- Skip `alpacawork settings get` and `settings set` (both are refused); use the reply language already given in your instructions, or reply in the language of the prompt if none is given.\n' +
    `- The target project is fixed to ${projectId}. Create tasks directly under ${projectId} with \`--parent ${projectId} --no-from-user\`. Your allowed write operations are: creating top-level tasks under ${projectId}, assigning a responsible agent (choose from enabled workspace agents following the policy), requesting work on tasks directly created by this automation, and commenting on those tasks or the trigger task. All other writes are refused.\n` +
    '- Reference `data` is for you only and is not attached to tasks you create; put any details an owner needs into the request text.\n\n';
  return head + policySection(source, projectId, limit - Buffer.byteLength(head));
}
