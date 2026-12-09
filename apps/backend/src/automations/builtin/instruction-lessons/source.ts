import type { AutomationAi, AutomationConfig } from '@alpacawork/contract/automation-program';
import { instructionLessonsWords } from './words.js';

export const instructionJudge = { agent: 'claude', model: 'haiku', effort: 'low' } satisfies AutomationAi;

export function instructionLessons(locale: keyof typeof instructionLessonsWords, worker: AutomationAi | null) {
  const { name, trigger, run, ...words } = instructionLessonsWords[locale];
  const config = {
    on: { event: 'task.message', where: { by: 'human', type: 'instruction' } },
    limits: { perDay: 40, aiCallsPerDay: 40, tasksPerRun: 1, timeoutMinutes: 10, waitForPrevious: false },
    uses: { ai: { judge: instructionJudge, ...(worker && { worker }) } },
  } satisfies AutomationConfig;
  const source = `import type { Config, RunInput, RunResult, TriggerInput, TriggerResult } from 'alpacawork';

export const config = ${JSON.stringify(config, null, 2)} satisfies Config;
const words = ${JSON.stringify(words, null, 2)};

function instructionPrefix(value: string) {
  const bytes = new TextEncoder().encode(value);
  if (bytes.length <= 12288) return { text: value, truncated: false };
  let end = 12288;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), truncated: true };
}

async function atLimit(alp: TriggerInput['alp']) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const { tasks } = await alp.tasks.list({ createdByThis: true, since: today.toISOString(), limit: 3 });
  return tasks.length === 3;
}

/** ${trigger} */
export async function trigger({ event, alp }: TriggerInput): Promise<TriggerResult> {
  const instruction = event.kind === 'task.message' ? event.description.trim() : '';
  if ([...instruction].length < 30 || /^\\d+\\s*[-：:.、)\\s]+[^\\n。.!?！？]{1,25}$/.test(instruction))
    return { run: false, reason: words.short };
  if (await atLimit(alp)) return { run: false, reason: words.limit };
  const sample = instructionPrefix(instruction);
  // Bound serialized data too, even when escaping the text would otherwise exceed the request budget.
  const data = new TextEncoder().encode(JSON.stringify(sample)).length <= 14000
    ? sample : instructionPrefix([...instruction].slice(0, 2000).join(''));
  const { z } = alp;
  const result = await alp.ai.ask({ ai: 'judge', prompt: words.prompt, data: {
    text: data.text, ...(data.truncated || data.text !== instruction ? { truncated: true } : {}),
  }, schema: z.object({ found: z.enum(['none', 'check', 'snippet', 'both']), lasting: z.boolean(),
    quote: z.string().max(600), why: z.string().max(300) }) });
  return result.found === 'none' ? { run: false, reason: words.none } : { run: true, reason: words.found, context: result };
}

/** ${run} */
export async function run({ event, context, alp }: RunInput): Promise<RunResult> {
  if (await atLimit(alp)) return { summary: words.limit };
  if (event.kind !== 'task.message') return { summary: words.none };
  const task = await alp.tasks.create({
    ai: 'worker', awaitReview: false, title: words.title + ' (' + event.task.id + ')',
    instruction: words.request + '\\n\\n' + event.task.id,
    data: { task: event.task.id, instruction: instructionPrefix(event.description).text, candidate: context },
  });
  return { summary: words.requested + ' (' + task.id + ')' };
}
`;
  return { name, files: [{ path: 'main.ts', source }] };
}
