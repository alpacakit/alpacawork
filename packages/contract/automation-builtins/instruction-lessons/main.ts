import type { Config, RunHandler, TriggerHandler } from 'alpacawork';

import { words } from './words.ts';

export const config = {
  on: { event: 'task.message', where: { by: 'human', type: 'instruction' } },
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
  if ([...event.description.trim()].length < 30) return { run: false, reason: words.tooShort };
  return { run: true, reason: words.longEnough };
};

type Rule = { rule: string; count: number; tasks: string[]; askedIn: string | null };
const PATH = 'rules.json';
const MAX_RULE_CHARS = 240;
const MAX_RULES_BYTES = 60_000;
const encoder = new TextEncoder();

/** Drop oldest rules until serialized JSON stays under the 64 KiB file limit, keeping asked rules first. */
function serializeRules(rules: Rule[]): string {
  let content = JSON.stringify(rules, null, 2);
  while (encoder.encode(content).length > MAX_RULES_BYTES && rules.length > 0) {
    let dropIndex = rules.findIndex(r => r.askedIn === null && r.count < 3);
    if (dropIndex < 0) dropIndex = rules.findIndex(r => r.askedIn !== null);
    if (dropIndex < 0) dropIndex = 0;
    rules.splice(dropIndex, 1);
    content = JSON.stringify(rules, null, 2);
  }
  return content;
}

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
    data: {
      instruction: event.description,
      known: rules.map((r, index) => ({ index, rule: r.rule })),
    },
    schema: z.object({
      found: z.array(z.object({
        rule: z.string().min(1).max(MAX_RULE_CHARS),
        known: z.number().int().nullable(),
      })),
    }),
  });
  if (reply.found.length === 0) return { summary: words.none };

  // 3. Tally in code (deduplicating repeated known indices in one reply) and save with digest verification.
  const knownCount = rules.length;
  const seenKnown = new Set<number>();
  let counted = 0;
  for (const item of reply.found) {
    const rule = item.rule.trim();
    if (!rule) continue;
    if (item.known !== null && item.known >= 0 && item.known < knownCount) {
      if (seenKnown.has(item.known)) continue;
      seenKnown.add(item.known);
      const hit = rules[item.known]!;
      hit.count += 1;
      // Keep only the 5 most recent task IDs so rules.json stays bounded.
      hit.tasks = [...hit.tasks.filter(id => id !== event.task.id), event.task.id].slice(-5);
      counted += 1;
    } else {
      rules.push({ rule, count: 1, tasks: [event.task.id], askedIn: null });
      counted += 1;
    }
  }
  if (counted === 0) return { summary: words.none };
  const saved = await aw.folder.put({
    path: PATH, content: serializeRules(rules), expectedDigest: file.digest,
  });

  // 4. Propose a task only for rules that reached 3 occurrences and were not asked yet.
  const ripe = rules.filter(r => r.count >= 3 && r.askedIn === null);
  if (ripe.length === 0) return { summary: words.counted.replace('{count}', String(counted)) };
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
    path: PATH, content: serializeRules(rules), expectedDigest: saved.digest,
  });
  return { summary: words.asked.replace('{taskId}', taskId), notify: true };
};
