import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'task.message', where: { by: 'human', type: 'instruction', role: 'user' } },
  limits: { perDay: 10 },
} satisfies Config;

/** Record that a task received a direct instruction. */
export const run: RunHandler<typeof config> = event => {
  return { summary: 'A direct instruction arrived for ' + event.task.id + '.' };
};
