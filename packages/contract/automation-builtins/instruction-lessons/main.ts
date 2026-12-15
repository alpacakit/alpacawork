import type { Config, RunHandler, TriggerHandler } from 'alpacawork';

import { words } from './words.ts';

export const config = {
  on: { event: 'task.message', where: { by: 'human', type: 'instruction', role: 'user' } },
  // Count instructions even while an earlier proposal task is still active or failed.
  limits: { perDay: 40, aiCallsPerDay: 40, tasksPerRun: 1, waitForPrevious: false },
  uses: { ai: {
    reader: { agent: 'claude', model: 'haiku', effort: 'low' },
    worker: { agent: 'claude', model: 'opus', effort: 'medium' },
  } },
} satisfies Config;

/** @triggerDescription */
export const trigger: TriggerHandler<typeof config> = async event => {
  if (event.descriptionTruncated) return { run: false, reason: words.truncated };
  if (event.description.length < 40) return { run: false, reason: words.tooShort };
  return { run: true, reason: words.longEnough };
};

type Rule = { rule: string; count: number; tasks: string[]; askedIn: string | null };
const PATH = 'rules.json';

/** @runDescription */
export const run: RunHandler<typeof config> = async (event, aw) => {
  const { z } = aw;

  // 1. Read memory (empty when absent).
  const file = await aw.folder.get({ path: PATH });
  const rules: Rule[] = JSON.parse(file.content ?? '[]');

  // 2. Ask the AI to answer only; the program owns memory writes.
  const { reply } = await aw.agent.run({
    ai: 'reader',
    prompt: words.prompt,
    data: { instruction: event.description, known: rules.map(r => r.rule) },
    schema: z.object({
      found: z.array(z.object({ rule: z.string(), known: z.number().int().nullable() })),
    }),
  });
  if (reply.found.length === 0) return { summary: words.none };

  // 3. Tally in code and save with digest verification (isolated overlay during preview).
  const knownCount = rules.length;
  for (const { rule, known } of reply.found) {
    const hit = known !== null && known >= 0 && known < knownCount ? rules[known] : undefined;
    if (!hit) rules.push({ rule, count: 1, tasks: [event.task.id], askedIn: null });
    else {
      hit.count += 1;
      // Keep only the 5 most recent task IDs so rules.json stays bounded.
      hit.tasks = [...hit.tasks.filter(id => id !== event.task.id), event.task.id].slice(-5);
    }
  }
  const saved = await aw.folder.put({
    path: PATH, content: JSON.stringify(rules, null, 2), expectedDigest: file.digest,
  });

  // 4. Propose a task only for rules that reached 3 occurrences and were not asked yet.
  const ripe = rules.filter(r => r.count >= 3 && r.askedIn === null);
  if (ripe.length === 0) return { summary: words.counted.replace('{count}', String(reply.found.length)) };
  const { taskId } = await aw.tasks.createAndRequest({
    title: words.title,
    instruction: words.instruction,
    data: { rules: ripe.map(({ rule, count, tasks }) => ({ rule, count, tasks })) },
    ai: 'worker',
    awaitReview: true,
  });

  // 5. Mark rules as asked only after task creation succeeded.
  for (const r of ripe) r.askedIn = taskId;
  await aw.folder.put({
    path: PATH, content: JSON.stringify(rules, null, 2), expectedDigest: saved.digest,
  });
  return { summary: words.asked.replace('{taskId}', taskId), notify: true };
};
