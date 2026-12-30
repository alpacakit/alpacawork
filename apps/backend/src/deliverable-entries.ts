import { runIdOf } from '@alpacawork/contract/run';
import type { CommandInput } from '@alpacawork/contract/commands';
import type { DeliverableOverviewTurn } from '@alpacawork/contract';
import { ControlStore } from '@alpacawork/db';
import { partPictureSize } from './control/deliverable-blobs.js';
import { prepareVersion } from './control/deliverable-versions.js';
import { readCheckItemHistory, readDeliverableChecks } from './control/deliverable-checks-read.js';
import { deliverableVersionSources, itemChangesSincePreviousTurn, owner, taskTurnVersions } from './control/deliverable-reads.js';
import { compareDeliverableVersions, listDeliverables, listDeliverableVersions, readDeliverable, writeDeliverable } from './control/deliverables.js';
import { reportedTask } from './control/report.js';
import { requireCaller, type Context, type ServerCommand, type JsonCommandName } from './entries.js';

const numberOf = (id: string) => Number(id.slice(1).split('@')[0]);
const versionOf = (id: string) => Number(id.split('@')[1]);

const publicEvent = (row: Record<string, unknown>) => ({ ...row, run_id: runIdOf(row.run_id) });

function publicPart(root: string, { part_id, source_version_id, source_number, source_deliverable, ...part }: Record<string, unknown>) {
  return { ...part, pixels: partPictureSize(root, part), source_version: source_number == null ? null : 'D' + source_deliverable + '@' + source_number };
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
      if (input.item) return readCheckItemHistory(store, caller, reportedTask(input, caller), input.item, input.at);
      if (!input.id) {
        const task = reportedTask(input, caller);
        const items = listDeliverables(store, caller, task, input);
        const publicItems = items.map(item => ({ ...item, id: 'D' + item.id }));
        if (!input.turns) return publicItems;
        if (!items.length || !context.versionTurns) return { items: publicItems.map(item => ({ ...item, turnVersions: [] })), heads: [] };
        const versions = store.read(db => deliverableVersionSources(db, items.map(item => item.id)));
        const turns = await context.versionTurns(task, versions);
        const byDeliverable = store.read(db => taskTurnVersions(db, versions, turns));
        const heads = new Map<number, Exclude<DeliverableOverviewTurn, { number: null }>>();
        for (const turn of turns.values()) if (turn.number !== null) heads.set(turn.number, turn);
        return { items: publicItems.map((item, index) => ({ ...item, turnVersions: byDeliverable.get(items[index]!.id) ?? [] })),
          heads: [...heads.values()] };
      }
      const id = numberOf(input.id);
      if (input.checks) return readDeliverableChecks(store, caller, id, input.all);
      if (input.versions) {
        const versions = listDeliverableVersions(store, caller, id, {
          before: input.before, limit: input.limit, selected: input.selected,
          only: input.only === 'marked' || input.only === 'verdict' ? input.only : undefined,
        });
        if (!versions.length) return [];
        const task = store.read(db => owner(db, id));
        const turns = await context.versionTurns?.(task, versions);
        return versions.map(({ key, run_id, ...version }) => {
          const turn = turns?.get(key);
          return { ...version, run_id: runIdOf(run_id),
            turn: !turn ? null : turn.number === null ? { number: null } : { number: turn.number, from: turn.from, live: turn.live } };
        });
      }
      if (input.from && input.to) {
        const comparison = compareDeliverableVersions(store, caller, id, input.from, input.to,
          input.only === 'changed' ? { only: 'changed' } : {});
        return { ...comparison, id: input.id, parts: comparison.parts.map(pair => ({
          ...pair,
          from: pair.from && publicPart(root, pair.from),
          to: pair.to && publicPart(root, pair.to),
          ...('earlier' in pair ? { earlier: pair.earlier && { ...pair.earlier, part: publicPart(root, pair.earlier.part) } } : {}),
        })) };
      }
      const frame = readDeliverable(store, caller, id, input.id.includes('@') ? versionOf(input.id) : input.version);
      let version: Record<string, unknown> | null = null;
      let itemChanges: ReturnType<typeof itemChangesSincePreviousTurn>;
      if (frame.version) {
        const current = frame.version.number;
        const run_id = runIdOf(frame.version.run_id);
        version = { ...frame.version, run_id, turn: null };
        if (run_id && context.versionTurns) {
          const versions = store.read(db => deliverableVersionSources(db, [id]));
          const turns = await context.versionTurns(String(frame.deliverable.task_id), versions);
          const source = versions.find(candidate => candidate.number === current);
          const turn = source && turns.get(source.key);
          if (turn) {
            version.turn = { number: turn.number };
            itemChanges = store.read(db => itemChangesSincePreviousTurn(db, frame.parts, current, turn, versions, turns));
          }
        }
      }
      return { ...frame, parts: frame.parts.map(part => publicPart(root, part)), deliverable: { ...frame.deliverable, id: 'D' + id, created_run: runIdOf(frame.deliverable.created_run) },
        version, itemChanges, verdicts: frame.verdicts.map(publicEvent), addresses: frame.addresses.map(publicEvent) };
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
