import { inertFixtureLaunch } from '../../tests/helpers/agent-stub.ts';
import { RunStore } from "@alpacawork/runs";
import { ControlStore } from "@alpacawork/db";

/**
 * An instruction to T111's owner whose body says more than its first line (`request:review-instruction`), with the Run
 * it started and that Run's hand-off: a History row that opens, its words going to its body.
 */
export const instructionText = 'Review the revised result';
export function seedInstruction(root: string, note?: { title: string; description: string | null }) {
  const store = new ControlStore(root);
  const id = 'review-instruction';
  try { store.write(db => {
    const runs = new RunStore(root, { busyTimeoutMs: 1000 }, false, db);
    try { runs.write(tx => {
      const placement = tx.responsiblePlacement('T111')!;
      const prior = tx.requests().find(request => request.taskId === 'T111')!;
      tx.insertRequest({ id, taskId: 'T111', placementId: placement.id, placementRevision: placement.revision,
        taskHash: prior.taskHash, headRunId: tx.conversationHead(placement.id)?.id ?? null, waitCycleId: null,
        mode: 'new', body: `${instructionText}\nThe complete send-back`, purpose: 'review_send_back', author: { kind: 'human' },
        submittedAt: '2026-10-19T09:00:00.000Z', deliveryState: 'queued' });
      const run = tx.create({ task: 'T111', placementId: placement.id, requestId: id, agent: 'codex', role: 'owner',
        resumes: null, continues: false, session: null, caller: null, cwd: root,
        launch: inertFixtureLaunch('codex') }, 'fixture instruction');
      const running = { ...run, state: 'running' as const, started_at: run.created_at }; tx.update(running);
      const endedAt = new Date(Date.parse(run.created_at) + 1).toISOString();
      tx.finish({ ...running, state: 'succeeded', ended_at: endedAt }, { state: 'present', text: 'fixture reply' });
      db.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry)
        SELECT ?,t.id,(SELECT count(*) FROM task_log WHERE task_id=t.id),? FROM tasks t WHERE external_id='T111'`)
        .run(`${id}-handoff`,JSON.stringify({ id: `${id}-handoff`, kind: 'reported', at: endedAt, title: 'Fixture handoff',
          description: null, actor: { kind: 'placement', placementId: placement.id }, fromState: 'doing', toState: 'waiting', runId: run.id }));
      db.prepare(`INSERT INTO task_log(id,task_id,ordinal,request_id,note_title,note_description)
        SELECT ?,t.id,(SELECT count(*) FROM task_log WHERE task_id=t.id),?,?,? FROM tasks t WHERE external_id='T111'`)
        .run(id,id,note?.title ?? null,note?.description ?? null);
      db.prepare("UPDATE tasks SET revision=revision+1 WHERE external_id='T111'").run();
    }); } finally { runs.close(); }
  }); } finally { store.close(); }
}
