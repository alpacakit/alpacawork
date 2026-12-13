import type { Config, RunHandler, TriggerContext, TriggerHandler } from 'alpacawork';

import { words } from './words.ts';

export const config = {
  on: { event: 'task.message', where: { by: 'human', type: 'instruction' } },
  limits: { perDay: 40, aiCallsPerDay: 80, tasksPerRun: 1, tasksPerDay: 3, timeoutMinutes: 10, waitForPrevious: false },
  uses: { ai: { judge: { agent: 'claude', model: 'haiku', effort: 'low' }, worker: { agent: 'claude', model: 'opus', effort: 'low' } } },
} satisfies Config;

function instructionPrefix(value: string) {
  const bytes = new TextEncoder().encode(value);
  if (bytes.length <= 12288) return { text: value, truncated: false };
  let end = 12288;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), truncated: true };
}

const memoryPath = 'memory.md';

function readMemory(content: string) {
  const sections = content.split(/^## /m).slice(1);
  const ids = new Set<string>();
  const repeats = new Set<string>();
  const items = [];
  let invalid = 0;
  for (const section of sections) {
    const [id, kind, state, lasting, sources, lastSeen, rule, quote, ...extra] = section.trimEnd().split(/\r?\n/);
    const refs = sources?.startsWith('- 出た所: ') ? sources.slice('- 出た所: '.length).split(/, */) : [];
    const occurrences = refs.map(ref => /^(T[1-9][0-9]*) ([^,\s]+)$/.exec(ref));
    const at = lastSeen?.slice('- 最後に出た日時: '.length);
    if (!id || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || !kind || !['- 種類: check', '- 種類: snippet'].includes(kind) ||
      !state || !['- 状態: 基準待ち', '- 状態: 登録済み', '- 状態: 見送り'].includes(state) ||
      !lasting || !['- 明示: はい', '- 明示: いいえ'].includes(lasting) ||
      !lastSeen?.startsWith('- 最後に出た日時: ') || !at || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z$/.test(at) || !Number.isFinite(Date.parse(at)) ||
      !rule?.startsWith('- 内容: ') || !quote?.startsWith('- 引用: ') || extra.length ||
      !occurrences.length || occurrences.some(occurrence => occurrence === null)) {
      invalid++;
      continue;
    }
    if (ids.has(id)) repeats.add(id);
    ids.add(id);
    const unique = new Map<string, string>();
    for (const occurrence of occurrences) if (occurrence && !unique.has(occurrence[2]))
      unique.set(occurrence[2], occurrence[1]);
    const taskCount = new Set(unique.values()).size;
    const ready = state === '- 状態: 基準待ち' && (kind === '- 種類: check'
      ? lasting === '- 明示: はい' || taskCount >= 2
      : taskCount >= 3);
    items.push({ id, refs: unique, ready });
  }
  const valid = items.filter(item => !repeats.has(item.id));
  return { invalid: invalid + items.length - valid.length, items: valid };
}

async function activeRegistration(context: TriggerContext<typeof config>) {
  const { tasks } = await context.tasks.list({ createdByThis: true, state: ['todo', 'doing', 'error'], limit: 1 });
  return tasks[0]?.id;
}

const withInvalidCount = (reason: string, invalid: number) =>
  invalid ? reason + ' ' + words.invalid.replace('{count}', String(invalid)) : reason;

/** @triggerDescription */
export const trigger: TriggerHandler<typeof config> = async (event, context) => {
  const instruction = event.description.trim();
  if ([...instruction].length < 30 || /^\d+\s*[-：:.、)\s]+[^\n。.!?！？]{1,25}$/.test(instruction))
    return { run: false, reason: words.short };
  const sample = instructionPrefix(instruction);
  // Bound serialized data too, even when escaping the text would otherwise exceed the request budget.
  const data = new TextEncoder().encode(JSON.stringify(sample)).length <= 14000
    ? sample : instructionPrefix([...instruction].slice(0, 2000).join(''));
  const { z } = context;
  const result = await context.ai.ask({ ai: 'judge', prompt: words.prompt, data: {
    text: data.text, ...(data.truncated || data.text !== instruction ? { truncated: true } : {}),
  }, schema: z.object({ found: z.enum(['none', 'check', 'snippet', 'both']), lasting: z.boolean(),
    quote: z.string().max(600), why: z.string().max(300) }) });
  if (result.found === 'none') return { run: false, reason: words.none };

  const saved = await context.ai.ask({ ai: 'judge', folder: true, prompt: words.memoryPrompt,
    data: { occurrence: event.task.id + ' ' + event.ref, at: event.at, candidate: result,
      text: [...data.text].slice(0, 1500).join('') }, schema: z.object({ saved: z.boolean() }) });
  const file = await context.folder.get({ path: memoryPath });
  const { items, invalid } = readMemory(file.content ?? '');
  const skip = (reason: string) => ({ run: false, reason: withInvalidCount(reason, invalid) });
  if (!saved.saved) return skip(words.nothingToSave);
  if (!items.some(item => item.refs.has(event.ref))) return skip(words.notSaved);
  const ready = items.filter(item => item.ready).map(item => item.id);
  if (!ready.length) return skip(words.saved);
  const active = await activeRegistration(context);
  if (active) return skip(words.active.replace('{task}', active));
  const { today } = await context.automation.get();
  if (today.tasksCreated >= config.limits.tasksPerDay) return skip(words.limit);
  return { run: true, reason: withInvalidCount(words.found, invalid), data: { ready, invalid } };
};

/** @runDescription */
export const run: RunHandler<typeof config> = async (_event, context) => {
  const { ready, invalid } = context.z.object({ ready: context.z.array(context.z.string()).min(1),
    invalid: context.z.number().int().nonnegative() }).parse(context.triggerData);
  const done = (reason: string) => ({ summary: withInvalidCount(reason, invalid) });
  const active = await activeRegistration(context);
  if (active) return done(words.active.replace('{task}', active));
  const { location } = await context.folder.list();
  if (!location) throw new Error('The registration task requires an automation folder');
  const path = location.path + '/' + memoryPath;
  try {
    const task = await context.tasks.create({
      ai: 'worker', awaitReview: false, title: words.title,
      instruction: words.request + '\n\n' + location.projectId + ' ' + path + '\n' + ready.join(', '),
    });
    return done(words.requested + ' (' + task.id + ')');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'limit') return done(words.limit);
    throw error;
  }
};
