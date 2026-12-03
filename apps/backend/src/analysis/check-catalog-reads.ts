/** Project the catalog journal onto the lineages used by analysis. */
import type { DatabaseSync } from 'node:sqlite';
import type { ChecklistDefinition } from '@alpacawork/contract';
import type { AnalysisChecksView } from '@alpacawork/contract/analysis';
import { catalogEvents, replayCatalog, type Scope } from '../control/check-catalog-state.js';
import { iso } from './rules.js';

type Link = { from: number; until: number; check: string };
export type PriorLineages = ReadonlyMap<string, readonly Link[]>;

type CatalogSelection = { check: string; revision: number; project: string | null; global?: { check: string; revision: number } };
export function catalogSelection(definition: ChecklistDefinition): CatalogSelection | null {
  const source = definition.source;
  return source.kind === 'catalog' ? { check: source.check, revision: source.revision, project: source.project, global: source.global } : null;
}

/** The selected global version is fixed. Earlier local selections follow the promotion of their local definition. */
export function checkLineage(entry: { check: string; revision: number; global?: { check: string } }, prior: PriorLineages): string {
  return entry.global?.check ?? prior.get(entry.check)?.find(link => entry.revision >= link.from && entry.revision < link.until)?.check ?? entry.check;
}

type Change = AnalysisChecksView['changes'][number];
type Follow = { check: string; at: string; from: number; until: number };

export function readCheckCatalog(db: DatabaseSync, scopes: readonly Scope[], inHistory: (at: string) => boolean,
  directGlobal: ReadonlySet<string> | null) {
  const events = [...catalogEvents(db, scopes)].filter(event => event.kind !== 'folder').filter(event => inHistory(event.at))
    .map(event => ({ ...event, at: iso(Date.parse(event.at)) }));
  const prior = new Map<string, Link[]>(), restoredAt = new Map<string, number>();
  const open = new Map<string, Follow>(), follows = new Map<string, Follow[]>();
  const definitions = new Map<string, { path: string; text: string; at: string; addedAt: string }>();
  const globalPaths = new Map<number, string>(), registered = new Map<string | null, string>();
  for (const event of events) {
    const { check, revision, at } = event;
    switch (event.kind) {
      case 'followed': {
        const links = prior.get(check) ?? [];
        links.push({ from: restoredAt.get(check) ?? 0, until: revision, check: event.detail.global });
        prior.set(check, links);
        const follow = { check: event.detail.global, at, from: revision, until: Infinity };
        const intervals = follows.get(follow.check) ?? [];
        intervals.push(follow);
        follows.set(follow.check, intervals);
        open.set(check, follow);
        break;
      }
      case 'unfollowed': case 'deleted': {
        const follow = open.get(check);
        if (follow) follow.until = revision;
        open.delete(check);
        if (event.kind === 'unfollowed') restoredAt.set(check, revision);
        break;
      }
      case 'added': case 'changed': case 'promoted': {
        const { path, text } = event.detail;
        definitions.set(check, { path, text, at, addedAt: definitions.get(check)?.addedAt ?? at });
        if (event.scope.id === null) globalPaths.set(revision, path);
        const first = registered.get(event.scope.id);
        if (event.kind !== 'changed' && (!first || at < first)) registered.set(event.scope.id, at);
        break;
      }
    }
  }
  const latest = new Map<string, { project: string | null; path: string; text: string; deleted: boolean; at: string; addedAt: string }>();
  for (const entry of replayCatalog(events).entries.values()) {
    const key = checkLineage({ check: entry.id, revision: entry.revision, global: entry.link && { check: entry.link.global } }, prior);
    const saved = definitions.get(key);
    if (key !== entry.id || !saved) continue;
    const path = entry.definition?.path ?? saved.path, text = entry.definition?.text ?? saved.text;
    latest.set(key, { ...saved, project: entry.scope.id, path, text, deleted: !entry.definition });
  }
  const changes: Change[] = events.flatMap(event => {
    // A directly selected global entry is available throughout its catalog lifetime.
    if (directGlobal !== null && event.scope.id === null && !directGlobal.has(event.check) && !follows.get(event.check)?.some(follow =>
      event.revision < follow.until && (event.revision >= follow.from ||
        // Promotion precedes the project links in the same catalog operation.
        event.kind === 'promoted' && event.at === follow.at))) return [];
    const global = event.kind === 'followed' || event.kind === 'unfollowed' || event.kind === 'overridden'
      ? { check: event.detail.global } : undefined;
    return [{ check: checkLineage({ ...event, global }, prior), project: event.scope.id, at: event.at, kind: event.kind }];
  });
  return { latest, changes, prior, globalPaths, registered };
}
