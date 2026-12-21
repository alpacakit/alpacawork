import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseDocument } from 'yaml';
import { agentModelListsSchema, compileAgentSetting, modelListFor, selectionOffer, type AgentModelLists,
  type ModelSetting, type WrittenAgentSetting } from '@alpacawork/contract';

// Candidate defaults from the release before the discovered lists.
const former = {
  claude: { model: ['opus', 'fable', 'sonnet', 'haiku'], effort: ['medium', 'high', 'low', 'xhigh', 'max'] },
  codex: { model: ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-6-luna'],
    effort: ['high', 'low', 'medium', 'xhigh', 'max', 'ultra'], fast: ['-', 'fast'] },
  grok: { model: ['grok-4.7'], effort: ['-', 'high', 'low', 'medium', 'xhigh'] },
  agy: { model: ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-helium'], effort: ['medium', 'low', 'high', 'xhigh'] },
};
const adapters = { claude: 'claude', 'claude-chrome': 'claude', codex: 'codex', grok: 'grok', agy: 'agy' } as const;
const unique = (choices: (string | null)[]) => [...new Set(choices)].sort();

export function planAgentModelLists(source: string, catalogs: AgentModelLists) {
  const document = parseDocument(source);
  if (document.errors.length) throw document.errors[0];
  const config = document.toJS() as { agents?: Record<string, WrittenAgentSetting> };
  const changes = [];
  for (const [name, adapter] of Object.entries(adapters)) {
    const previous = config.agents?.[name];
    if (!previous) continue;
    if (previous.params && (previous.initialModel !== undefined || previous.models !== undefined))
      throw new Error(`Review mixed settings for ${name} before applying the patch`);
    const alreadyListed = previous.initialModel !== undefined || previous.models !== undefined;
    if (alreadyListed) continue;
    const params: Record<string, string[]> = { ...former[adapter], ...previous.params };
    const before = selectionOffer(compileAgentSetting(name, { ...previous, params }));
    const list = modelListFor(catalogs, name, adapter, previous.command)!;
    const initialModel = before.model?.initial ?? undefined;
    const byModel = new Map(list.models.map(model => [model.id, model]));
    const oldModels = new Set(before.model?.candidates.filter(value => value !== null));
    const models: Record<string, ModelSetting> = Object.fromEntries([...new Set([...byModel.keys(), ...oldModels])].map(model => {
      if (!oldModels.has(model)) return [model, { use: false }];
      const old = before.models[model] ?? [];
      const offered = byModel.get(model);
      const off = [...new Set(Object.entries(offered?.options ?? {}).flatMap(([key, option]) => {
        const choice = old.find(row => row.key === key && row.active);
        return option.values.filter(value => !choice?.candidates.includes(value));
      }))];
      const values = Object.fromEntries(old.filter(row => row.active && row.initial !== null &&
        (offered?.options[row.key]?.recommended !== row.initial || !offered)).map(row => [row.key, row.initial]));
      return [model, { ...values, ...(off.length > 0 && { off }) }];
    }));
    const { params: _params, without: _without, ...rest } = previous;
    const after = selectionOffer(compileAgentSetting(name, { ...rest, initialModel, models }, list));
    const differences = [...new Set([...(before.model?.candidates ?? []), ...(after.model?.candidates ?? [])])].flatMap(model => {
      if (model === null) return [];
      const old = before.model?.candidates.includes(model), current = after.model?.candidates.includes(model);
      if (!old || !current) return [{ model, before: !!old, after: !!current }];
      const prior = before.models[model]?.filter(choice => choice.active) ?? [];
      const next = after.models[model]?.filter(choice => choice.active) ?? [];
      return [...new Set([...prior, ...next].map(choice => choice.key))].flatMap(key => {
        const summarize = (choices: typeof prior) => {
          const row = choices.find(candidate => candidate.key === key);
          return row ? { initial: row.initial, choices: unique(row.candidates) } : { initial: null, choices: [null] };
        };
        const from = summarize(prior), to = summarize(next);
        return JSON.stringify(from) === JSON.stringify(to) ? [] : [{ model, key, before: from, after: to }];
      });
    });
    const path = ['agents', name];
    document.deleteIn([...path, 'params']);
    document.deleteIn([...path, 'without']);
    if (initialModel !== undefined) document.setIn([...path, 'initialModel'], initialModel);
    document.setIn([...path, 'models'], models);
    changes.push({ name, initialModel: { before: initialModel ?? null, after: after.model?.initial ?? null },
      order: { before: before.model?.candidates ?? [], after: after.model?.candidates ?? [] }, differences });
  }
  return { yaml: document.toString({ lineWidth: 0 }), changes };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [root, apply, ...extra] = process.argv.slice(2);
  if (!root || !isAbsolute(root) || apply !== undefined && apply !== '--apply' || extra.length)
    throw new Error('Usage: node scripts/data-patches/agent-model-lists.ts /absolute/workspace [--apply]');
  const file = join(root, 'config.yaml');
  const original = readFileSync(file, 'utf8');
  let catalogs: AgentModelLists = {};
  try {
    catalogs = agentModelListsSchema.parse(JSON.parse(readFileSync(join(root, '.alpacawork', 'agent-model-lists.json'), 'utf8')));
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const { yaml, changes } = planAgentModelLists(original, catalogs);
  if (apply && changes.length) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, yaml, { flag: 'wx', mode: statSync(file).mode & 0o777 });
      if (readFileSync(file, 'utf8') !== original) throw new Error('config.yaml changed during the patch');
      renameSync(temporary, file);
    } finally { rmSync(temporary, { force: true }); }
  }
  console.log(JSON.stringify({ workspace: root, applied: !!apply, changes }, null, 2));
}
