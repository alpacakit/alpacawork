/** Read a synthetic workspace projection while its record reader is open. */
import { ChangeLog } from '@alpacawork/db';
import { projectedIndexSchema } from '@alpacawork/contract/control';
import { ProjectionOwner } from '@alpacawork/backend/test-dist/receiver/projection-owner.js';
import { ProjectedHistory } from '@alpacawork/backend/test-dist/receiver/task-reads.js';
import { projectedView } from './projected-view.ts';
import { ProjectedPages } from '@alpacawork/backend/test-dist/receiver/index-pages.js';

function projectionReads(owner: ProjectionOwner) {
  const frame = owner.current!, index = projectedIndexSchema.parse(JSON.parse(owner.index()));
  const histories = new ProjectedHistory(), pages = new ProjectedPages();
  return { frame, index, view: (id: string) => projectedView(frame, id),
    history: (id: string) => histories.read(frame, id),
    finished: (parent: string | null, scope: string | null = null) => pages.page(frame, 'finished', parent, scope),
    search: (text: string, scope: string | null = null) => pages.search(frame, text, scope) };
}

type ProjectionReads = ReturnType<typeof projectionReads>;
export function readWorkspaceProjection(root: string): Promise<Pick<ProjectionReads, 'index'>>;
export function readWorkspaceProjection<T>(root: string, read: (projection: ProjectionReads) => T): Promise<Awaited<T>>;
export async function readWorkspaceProjection<T>(root: string, read?: (projection: ProjectionReads) => T) {
  const owner = new ProjectionOwner({ root, generation: 'synthetic-projection', log: new ChangeLog(), locations: () => ({}),
    personal: async () => ({ person: { settings: null, notices: null, snippets: null, practice: null, coordinator: null },
      presence: { state: 'away', until: null }, host: null, coordinatorWork: null }), published: () => {} });
  try {
    await owner.start();
    const projection = projectionReads(owner);
    return read ? await read(projection) : { index: projection.index };
  } finally { await owner.close(); }
}
