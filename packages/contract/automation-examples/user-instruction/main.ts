import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'request', where: { by: 'user' } },
  limits: { perDay: 10 },
} satisfies Config;

/** Record that a task received a direct instruction. */
export const run: RunHandler<typeof config> = event => {
  return { summary: 'A direct instruction arrived for ' + event.task.id + '.' };
};
