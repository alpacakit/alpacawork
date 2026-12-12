import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'run.state_changed', where: { to: 'failed', role: 'owner' } },
  limits: { perDay: 10 },
} satisfies Config;

/** Add a note to a task when its responsible AI run fails. */
export const run: RunHandler<typeof config> = async (event, context) => {
  await context.tasks.comment({ taskId: event.task.id, title: 'AI run failed',
    description: 'Run ' + event.run.id + ' failed. Read its history to see what happened.' });
  return { summary: 'Recorded the failed run.' };
};
