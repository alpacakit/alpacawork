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

/** Drop oldest entries from the front until serialized JSON stays under the 64 KiB file limit. */
function fitRules(rules: Rule[]): { rules: Rule[]; content: string } {
  const kept = [...rules];
  let content = JSON.stringify(kept, null, 2);
  while (encoder.encode(content).length > MAX_RULES_BYTES && kept.length > 0) {
    kept.shift();
    content = JSON.stringify(kept, null, 2);
  }
  return { rules: kept, content };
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
      found: z.array(z.object({ rule: z.string(), known: z.number().int().nullable() })),
    }),
  });
  if (reply.found.length === 0) return { summary: words.none };

  // 3. Tally in code (normalizing rule text and moving counted rules to the end) and save under the 64 KiB limit.
  const knownCount = rules.length;
  const seenKnown = new Set<number>();
  const touched: Rule[] = [];
  const added: Rule[] = [];
  for (const item of reply.found) {
    const rule = [...item.rule.trim()].slice(0, MAX_RULE_CHARS).join('');
    if (!rule) continue;
    if (item.known !== null && item.known >= 0 && item.known < knownCount) {
      if (seenKnown.has(item.known)) continue;
      seenKnown.add(item.known);
      const hit = rules[item.known]!;
      hit.count += 1;
      // Keep only the 5 most recent task IDs so rules.json stays bounded.
      hit.tasks = [...hit.tasks.filter(id => id !== event.task.id), event.task.id].slice(-5);
      touched.push(hit);
    } else {
      added.push({ rule, count: 1, tasks: [event.task.id], askedIn: null });
    }
  }
  const counted = touched.length + added.length;
  if (counted === 0) return { summary: words.none };
  const ordered = [...rules.filter((_, index) => !seenKnown.has(index)), ...touched, ...added];
  const fitted = fitRules(ordered);
  const saved = await aw.folder.put({
    path: PATH, content: fitted.content, expectedDigest: file.digest,
  });

  // 4. Propose a task only for kept rules that reached 3 occurrences and were not asked yet.
  const ripe = fitted.rules.filter(r => r.count >= 3 && r.askedIn === null);
  if (ripe.length === 0) {
    return { summary: counted === 1 ? words.countedOne : words.counted.replace('{count}', String(counted)) };
  }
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
    path: PATH, content: fitRules(fitted.rules).content, expectedDigest: saved.digest,
  });
  return { summary: words.asked.replace('{taskId}', taskId), notify: true };
};
