import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { parseSkillToken, type SkillInvocation } from '@alpacawork/contract/coordinator';
import { skillProvider } from './skill-catalog/providers.js';

export type SkillBody = { offset: number; text: string; skills: readonly string[]; invocation: SkillInvocation };
type PromptInput = { text: string; body?: SkillBody };

export function assertSkillInvocations(adapter: string, text: string, skills: readonly string[]): SkillInvocation | undefined {
  if (!skills.length) return;
  const provider = skillProvider(adapter);
  const words = new Set(text.split(/\s+/u));
  if (!provider || skills.some(name => !words.has(provider.invocation + name)))
    throw new Problem(PROBLEM_CODE.conflict, 'The message uses a different skill invocation than the selected coordinator. Check the skills and send it again.',
      undefined, { reason: { kind: 'skill_invocation_mismatch' } });
  if (provider.leadingCommand && skills.length > 1)
    throw new Problem(PROBLEM_CODE.invalidInput, 'The selected coordinator accepts one skill per message.',
      undefined, { reason: { kind: 'one_skill_command_per_message' } });
  return provider.invocation;
}

/** Render the selected skills for the receiving CLI, without rewriting quoted replies or request metadata. */
export function renderCoordinatorSkills(adapter: string, inputs: readonly PromptInput[]): { texts: string[]; command: string } {
  const provider = skillProvider(adapter);
  let command = '';
  const texts = inputs.map(({ text, body }) => {
    if (!body?.skills.length || text.slice(body.offset, body.offset + body.text.length) !== body.text) return text;
    const names = new Set(body.skills);
    const rewritten = body.text.replace(/\S+/gu, word => {
      const skill = parseSkillToken(word, names, body.invocation);
      if (!skill) return word;
      if (!provider) return skill.name;
      if (!provider.leadingCommand) return provider.invocation + skill.name;
      if (!command) {
        command = provider.invocation + skill.name;
        if (body.text.trim() === word) return '';
      }
      return skill.name;
    });
    return text.slice(0, body.offset) + rewritten + text.slice(body.offset + body.text.length);
  });
  return { texts, command };
}

/** The CLI consumes the leading command before passing its arguments on. */
export function withSkillCommand(prompt: string, command: string): string {
  return command ? `${command} ${prompt}` : prompt;
}
