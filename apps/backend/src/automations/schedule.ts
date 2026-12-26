import { Cron } from 'croner';

/** Croner interprets the same five-field expression for admission, previews and scheduling. */
export function nextAutomationTimes(cron: string, timezone: string, after: Date, count = 1, before?: Date): string[] {
  const expression = cron.trim();
  if (expression.split(/\s+/).length !== 5) throw new Error('Cron requires five fields');
  return new Cron(expression, { timezone, stopAt: before }).nextRuns(count, after).map(time => time.toISOString());
}
