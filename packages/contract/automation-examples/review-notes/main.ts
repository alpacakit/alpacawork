import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'task.message', where: { by: 'human', type: 'send_back' } },
  limits: { perDay: 20, tasksPerRun: 1 },
} satisfies Config;

const notebook = 'Skill review notes';

/**
 * Add a review note to the shared notebook task.
 *
 * Record the feedback and the skills used on the task.
 *
 * @returns The notebook task identifier.
 */
export const run: RunHandler<typeof config> = async (event, context) => {
  const { task: source } = await context.tasks.get({ taskId: event.task.id });
  const found = await context.tasks.list({ createdByThis: true, title: notebook });
  const targetId = found.tasks[0]?.id ?? (await context.tasks.create({ title: notebook })).taskId;
  const skills = source.skills?.names.join(', ').slice(0, 400) || 'Unavailable';
  await context.tasks.comment({
    taskId: targetId,
    title: `Review note for ${source.id}`,
    description: [event.description.slice(0, 3000), `Skills: ${skills}`].join('\n\n'),
  });
  return { summary: `Added a review note to ${targetId}.` };
};
