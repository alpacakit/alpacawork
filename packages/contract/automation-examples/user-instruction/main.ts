import type { Config, RunInput, RunResult } from 'alpacawork';

export const config = {
  on: { event: 'task.message', where: { by: 'human', type: 'instruction', role: 'user' } },
  limits: { perDay: 10 },
} satisfies Config;

/** Record that a task received a direct instruction. */
export function run({ event }: RunInput<typeof config>): RunResult {
  return { summary: 'A direct instruction arrived for ' + event.task.id + '.' };
}
