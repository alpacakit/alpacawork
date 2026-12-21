import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { parseSkillToken } from '@alpacawork/contract/coordinator';
import { CatalogUnavailable } from './skill-catalog/files.js';
import { skillProvider } from './skill-catalog/providers.js';

function invocationProvider(adapter: string) {
  try { return skillProvider(adapter); }
  catch (error) {
    if (!(error instanceof CatalogUnavailable)) throw error;
    return undefined;
  }
}

export function usesLeadingSkillCommand(adapter: string): boolean {
  return invocationProvider(adapter)?.leadingCommand === true;
}

/** Check the words the user sent and return the command that must lead the complete provider prompt, if any. */
export function assertSkillInvocations(adapter: string, text: string, skills: readonly string[]): string {
  if (!skills.length) return '';
  const provider = invocationProvider(adapter);
  const words = new Set(text.split(/\s+/u));
  if (!provider || skills.some(name => !words.has(provider.invocation + name)))
    throw new Problem(PROBLEM_CODE.conflict, 'The message uses a different skill invocation than the selected coordinator. Check the skills and send it again.',
      undefined, { reason: { kind: 'skill_invocation_mismatch' } });
  if (!provider.leadingCommand) return '';
  if (skills.length > 1) throw new Problem(PROBLEM_CODE.invalidInput, 'The selected coordinator accepts one skill per message.',
    undefined, { reason: { kind: 'one_skill_command_per_message' } });
  return provider.invocation + skills[0]!;
}

/** Moving a selected command keeps providers from treating the original label as a second invocation. */
export function skillCommandArguments(text: string, command: string): string {
  if (!command) return text;
  if (text.trim() === command) return '';
  const name = parseSkillToken(command)?.name ?? command;
  return text.replace(/\S+/gu, word => word === command ? name : word);
}

/** The CLI consumes the leading command before passing its arguments on. */
export function withSkillCommand(prompt: string, command: string): string {
  return command ? `${command} ${prompt}` : prompt;
}
