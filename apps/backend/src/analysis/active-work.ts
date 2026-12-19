import { userTurn } from '@alpacawork/contract';
import type { AnalysisWork } from '@alpacawork/contract/analysis';
import { byTaskNumber } from '@alpacawork/contract/moved';
import { terminal } from '@alpacawork/contract/task-policy';
import type { ProjectedSummaryReader, RecordsReader, TaskSummaryReader } from '../receiver/projection-contract.js';
import type { Slices } from './slices.js';

type WorkFrame = ProjectedSummaryReader & { readonly records: TaskSummaryReader & Pick<RecordsReader, 'shelf' | 'projectOf'> };
type ActiveWorkEntry = AnalysisWork & { readonly project: string };
const workByFrame = new WeakMap<WorkFrame, Promise<ActiveWorkEntry[]>>();

/** Same-frame reads share one scan: active work does not depend on the selected dates. */
async function activeWorkOf(frame: WorkFrame, slices: Slices): Promise<ActiveWorkEntry[]> {
  let work = workByFrame.get(frame);
  if (!work) {
    work = (async () => {
      const { records } = frame, shelf = records.shelf(), items: ActiveWorkEntry[] = [];
      for (const id of records.taskIds()) {
        if (slices.due) await slices.pause();
        const meta = records.summary(id);
        if (!meta?.analysisSubject || meta.lifecycle !== 'active' || terminal(meta.baseState)) continue;
        const project = records.projectOf(id);
        if (!shelf.listed.has(project)) continue;
        const reason = userTurn(frame.projectedSummary(id)?.row.ball ?? null)?.reason;
        items.push({ id, title: meta.title, state: meta.state, analysisSubject: meta.analysisSubject,
          userTurn: reason === 'review' || reason === 'question', project });
      }
      return items.sort((a, b) => Number(b.userTurn) - Number(a.userTurn) || byTaskNumber(b, a));
    })();
    workByFrame.set(frame, work);
    void work.catch(() => { if (workByFrame.get(frame) === work) workByFrame.delete(frame); });
  }
  return work;
}

/** The current work and the user's turn are both read from one published frame. */
export async function activeAnalysisWork(frame: WorkFrame, allows: (project: string) => boolean, slices: Slices): Promise<AnalysisWork[]> {
  const entries = await activeWorkOf(frame, slices);
  return entries.filter(({ project }) => allows(project)).map(({ project: _project, ...item }) => item);
}
