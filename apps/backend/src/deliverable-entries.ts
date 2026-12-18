import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { runIdOf } from '@alpacawork/contract/run';
import type { CommandInput } from '@alpacawork/contract/commands';
import { ControlStore } from '@alpacawork/db';
import { prepareVersion } from './control/deliverable-versions.js';
import { readCheckItemHistory, readDeliverableChecks } from './control/deliverable-checks-read.js';
import { owner } from './control/deliverable-reads.js';
import { compareDeliverableVersions, listDeliverables, listDeliverableVersions, readDeliverable, writeDeliverable } from './control/deliverables.js';
import { reportedTask } from './control/report.js';
import { requireCaller, type Context, type ServerCommand, type JsonCommandName } from './entries.js';

const numberOf = (id: string) => Number(id.slice(1).split('@')[0]);
const versionOf = (id: string) => Number(id.split('@')[1]);

const publicEvent = (row: Record<string, unknown>) => ({ ...row, run_id: runIdOf(row.run_id) });

async function resolveVersionTurns(store: ControlStore, context: Context, id: number, task: string) {
  if (!context.versionTurns) return undefined;
  // The page and selected version can each omit the version marked by a reply.
  const versions = store.read(db => db.prepare(
    'SELECT number,run_id,created_at FROM deliverable_versions WHERE deliverable_id=?',
  ).all(id).map(row => ({ number: Number(row.number), runId: runIdOf(row.run_id), at: String(row.created_at) })));
  try {
    return await context.versionTurns(task, versions);
  } catch (error) {
    if (error instanceof Problem && error.code === PROBLEM_CODE.unavailable) return undefined;
    throw error;
  }
}

function publicPart({ part_id, source_version_id, source_number, source_deliverable, ...part }: Record<string, unknown>) {
  return { ...part, source_version: source_number == null ? null : 'D' + source_deliverable + '@' + source_number };
}

export function publicReceipt(body: { id: number; number?: number; intervening?: { number: number; run: number | null }[] }) {
  const id = 'D' + body.id;
  return { ...body, id, ...(body.number && { version: id + '@' + body.number }),
    ...(body.intervening && { intervening: body.intervening.map(v => ({ ...v, run: runIdOf(v.run) })) }) };
}

type WriteName = 'deliverable/declare' | 'deliverable/add' | 'deliverable/update' | 'deliverable/drop';
type Mutation = Parameters<typeof writeDeliverable>[3];
function write<Name extends WriteName>(make: (input: CommandInput<Name>, context: Context, task: () => string) => Mutation):
  ServerCommand<CommandInput<Name>> {
  return {
    journaled: true, replayFromRun: true,
    act: (input, { caller, db }) => ({ action: { name: 'deliverable.write' },
      task: 'id' in input && input.id ? owner(db, numberOf(input.id)) : reportedTask('task' in input ? input : {}, caller) }),
    run: async (root, input, context) => {
      const caller = requireCaller(context);
      const mutation = make(input, context, () => reportedTask('task' in input ? input : {}, caller));
      const store = new ControlStore(root);
      try { return publicReceipt((await writeDeliverable(store, caller, context.opId!, mutation)).body); }
      finally { store.close(); }
    },
  };
}

export const deliverableCommands = {
  'deliverable/declare': write<'deliverable/declare'>(({ name, note }, _, task) => ({ kind: 'declare', task: task(), name, note })),
  'deliverable/update': write<'deliverable/update'>(({ id, ...fields }) => ({ kind: 'update', id: numberOf(id), ...fields })),
  'deliverable/drop': write<'deliverable/drop'>(({ id, reason }) => ({ kind: 'drop', id: numberOf(id), reason })),
  'deliverable/add': {
    ...write<'deliverable/add'>(({ id, new: name, note }, context, task) => {
      if (!context.preparedVersion) throw new Error('Missing prepared deliverable version');
      return { kind: 'add', target: id ? { id: numberOf(id) } : { task: task(), name: name!, note }, ...context.preparedVersion };
    }),
    uploads: input => input.parts?.filter(part => part.kind === 'file').length ?? 0,
    prepareWrite: async (root, { parts, basedOn, change, addresses, drop }, context) => {
      let index = 0;
      return { preparedVersion: prepareVersion(root, { change, addresses, drop, basedOn: basedOn ? versionOf(basedOn) : undefined,
        parts: parts?.map(part => part.kind === 'file' ? { ...part, bytes: context.uploads![index++]! } : part) }) };
    },
  },
  'deliverable/get': { run: async (root, input, context) => {
    const caller = requireCaller(context), store = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
    try {
      if (input.check) return readCheckItemHistory(store, caller, reportedTask(input, caller), input.check, input.at);
      if (!input.id) return listDeliverables(store, caller, reportedTask(input, caller), input)
        .map(item => ({ ...item, id: 'D' + item.id }));
      const id = numberOf(input.id);
      if (input.checks) return readDeliverableChecks(store, caller, id, input.all);
      if (input.versions) {
        const versions = listDeliverableVersions(store, caller, id, {
          before: input.before, limit: input.limit, selected: input.selected,
          only: input.only === 'marked' || input.only === 'verdict' ? input.only : undefined,
        });
        if (!versions.length) return [];
        const task = store.read(db => owner(db, id));
        const turns = await resolveVersionTurns(store, context, id, task);
        return versions.map(version => ({
          ...version, run_id: runIdOf(version.run_id), turn: turns?.get(version.number) ?? null,
        }));
      }
      if (input.from && input.to) {
        const comparison = compareDeliverableVersions(store, caller, id, input.from, input.to,
          input.only === 'changed' ? { only: 'changed' } : {});
        return { ...comparison, id: input.id, parts: comparison.parts.map(pair => ({
          ...pair,
          from: pair.from && publicPart(pair.from),
          to: pair.to && publicPart(pair.to),
          ...('earlier' in pair ? { earlier: pair.earlier && { ...pair.earlier, part: publicPart(pair.earlier.part) } } : {}),
        })) };
      }
      const frame = readDeliverable(store, caller, id, input.id.includes('@') ? versionOf(input.id) : input.version);
      let version: Record<string, unknown> | null = null;
      if (frame.version) {
        const runId = runIdOf(frame.version.run_id);
        const turns = await resolveVersionTurns(store, context, id, String(frame.deliverable.task_id));
        version = { ...frame.version, run_id: runId, turn: turns?.get(frame.version.number) ?? null };
      }
      return { ...frame, parts: frame.parts.map(publicPart), deliverable: { ...frame.deliverable, id: 'D' + id, created_run: runIdOf(frame.deliverable.created_run) },
        version, verdicts: frame.verdicts.map(publicEvent), addresses: frame.addresses.map(publicEvent) };
    } finally { store.close(); }
  } },
  'deliverable/export': { run: (root, { id }, context) => {
    const store = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
    try {
      const { parts } = readDeliverable(store, requireCaller(context), numberOf(id), versionOf(id));
      return { id, files: parts.filter(p => p.role === 'whole' && p.kind === 'file').map(({ label, path }) => ({ label, path })) };
    } finally { store.close(); }
  } },
} satisfies { [K in Extract<JsonCommandName, `deliverable/${string}`>]: ServerCommand<CommandInput<K>> };
