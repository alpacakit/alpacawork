import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'task.state_changed', where: { to: 'done' } },
  limits: { perDay: 20 },
  uses: { destinations: ['slack'] },
} satisfies Config;

const escapeSlack = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * Post completed tasks to Slack.
 *
 * Share the task identifier and title with the team.
 *
 * @returns A summary of the delivery.
 */
export const run: RunHandler<typeof config> = async (event, context) => {
  const response = await context.destinations.send({
    to: 'slack',
    body: { text: `Completed ${event.task.id}: ${escapeSlack(event.task.title)}` },
  });
  if (response.preview) return { summary: 'Prepared the Slack message.' };
  if (response.status >= 400) throw new Error(`Slack returned HTTP ${response.status}`);
  return { summary: `Slack returned HTTP ${response.status}.` };
};
