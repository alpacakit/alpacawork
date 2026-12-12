import type { Config, RunInput, RunResult, TriggerInput, TriggerResult } from 'alpacawork';

import { words } from './words.ts';

export const config = {
  on: { event: 'task.message', where: { by: 'human', type: 'instruction' } },
  limits: { perDay: 40, aiCallsPerDay: 40, tasksPerRun: 1, timeoutMinutes: 10, waitForPrevious: false },
  uses: { ai: { judge: { agent: 'claude', model: 'haiku', effort: 'low' }, worker: { agent: 'claude', model: 'opus', effort: 'low' } } },
} satisfies Config;

function instructionPrefix(value: string) {
  const bytes = new TextEncoder().encode(value);
  if (bytes.length <= 12288) return { text: value, truncated: false };
  let end = 12288;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), truncated: true };
}

async function atLimit(sdk: TriggerInput['sdk']) {
  const { tasks } = await sdk.tasks.list({ createdByThis: true, createdToday: true, limit: 3 });
  return tasks.length === 3;
}

/** @triggerDescription */
export async function trigger({ event, sdk }: TriggerInput): Promise<TriggerResult> {
  const instruction = event.kind === 'task.message' ? event.description.trim() : '';
  if ([...instruction].length < 30 || /^\d+\s*[-：:.、)\s]+[^\n。.!?！？]{1,25}$/.test(instruction))
    return { run: false, reason: words.short };
  if (await atLimit(sdk)) return { run: false, reason: words.limit };
  const sample = instructionPrefix(instruction);
  // Bound serialized data too, even when escaping the text would otherwise exceed the request budget.
  const data = new TextEncoder().encode(JSON.stringify(sample)).length <= 14000
    ? sample : instructionPrefix([...instruction].slice(0, 2000).join(''));
  const { z } = sdk;
  const result = await sdk.ai.ask({ ai: 'judge', prompt: words.prompt, data: {
    text: data.text, ...(data.truncated || data.text !== instruction ? { truncated: true } : {}),
  }, schema: z.object({ found: z.enum(['none', 'check', 'snippet', 'both']), lasting: z.boolean(),
    quote: z.string().max(600), why: z.string().max(300) }) });
  return result.found === 'none' ? { run: false, reason: words.none } : { run: true, reason: words.found, data: result };
}

/** @runDescription */
export async function run({ event, triggerData, sdk }: RunInput): Promise<RunResult> {
  if (await atLimit(sdk)) return { summary: words.limit };
  if (event.kind !== 'task.message') return { summary: words.none };
  const task = await sdk.tasks.create({
    ai: 'worker', awaitReview: false, title: words.title + ' (' + event.task.id + ')',
    instruction: words.request + '\n\n' + event.task.id,
    data: { task: event.task.id, instruction: instructionPrefix(event.description).text, candidate: triggerData },
  });
  return { summary: words.requested + ' (' + task.id + ')' };
}
