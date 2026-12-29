import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  automationBeforeEventSchema, automationTriggerMatches, automationTriggers, type ProgramBeforeEvent, type ProgramValue,
} from '@alpacawork/contract/automation-program';
import { runNumber } from '@alpacawork/contract';
import { touch } from '@alpacawork/db';
import { savedTimeZone } from '../receiver/person-state.js';
import { activeBundlePrograms, isCurrentAutomationContract, type RunnableConfig } from './bundle-store.js';

/**
 * One value on its way through the automations that change it. The value keeps what each of them returned, one after
 * another, and whoever is waiting for it reads the result by its `ref`: the ID of the record the words belong to.
 */
export type Pass = {
  id: string; ref: string; event: ProgramBeforeEvent; value: ProgramValue;
  state: 'passing' | 'passed' | 'rejected'; asIs: boolean; reason: string | null; at: string; taskId: string | null;
};
export type PassStep = {
  ordinal: number; automation: { id: string; name: string }; run: number | null; at: string | null;
  outcome: 'changed' | 'unchanged' | 'declined' | 'skipped' | 'failed' | 'rejected' | null; reasonKind: string | null;
};
/** What the place a value goes to says against it, such as its length. */
export type PassProblem = (db: DatabaseSync, pass: Pass, value: ProgramValue) => string | null;

/**
 * What has to happen where a value arrives once it has passed. It is made ready outside the write, and its answer runs
 * in the write that ends the pass. A value that goes on as it was written needs nothing made ready, so it lands at once.
 */
export type PassLanding = (pass: Pass) => (db: DatabaseSync) => void;

export const sameValue = (a: ProgramValue, b: ProgramValue): boolean => JSON.stringify(a) === JSON.stringify(b);

const decodePass = (row: Record<string, SQLOutputValue>): Pass => ({
  id: String(row.id), ref: String(row.ref), event: automationBeforeEventSchema.parse(JSON.parse(String(row.event))),
  value: JSON.parse(String(row.value)) as ProgramValue, state: row.state as Pass['state'], asIs: row.as_is === 1,
  reason: row.reason === null ? null : String(row.reason), at: String(row.at), taskId: row.task_id === null ? null : String(row.task_id),
});
export function passOf(db: DatabaseSync, ref: string): Pass | null {
  const row = db.prepare('SELECT * FROM automation_passes WHERE ref=?').get(ref);
  return row ? decodePass(row) : null;
}
export const passById = (db: DatabaseSync, id: string): Pass | null => {
  const row = db.prepare('SELECT * FROM automation_passes WHERE id=?').get(id);
  return row ? decodePass(row) : null;
};
export const passSteps = (db: DatabaseSync, id: string): PassStep[] => db.prepare(`SELECT s.*,a.external_id,a.name FROM automation_pass_steps s
  JOIN automations a ON a.id=s.automation_id WHERE s.pass_id=? ORDER BY s.ordinal`).all(id).map(row => ({
  ordinal: Number(row.ordinal), automation: { id: String(row.external_id), name: String(row.name) },
  run: row.run_number === null ? null : Number(row.run_number), at: row.at === null ? null : String(row.at),
  outcome: row.outcome as PassStep['outcome'], reasonKind: row.reason_kind === null ? null : String(row.reason_kind),
}));

/** The automations that changed a value, as an AI is told of them. */
export const changedBy = (db: DatabaseSync, pass: Pass): string => {
  const names = passSteps(db, pass.id).filter(({ outcome }) => outcome === 'changed').map(({ automation }) => `${automation.id} ${JSON.stringify(automation.name)}`);
  return `${names.length > 1 ? 'Automations' : 'Automation'} ${names.join(', ')}`;
};

/** Whether an automation takes the value as it now is. */
export const takes = (config: Pick<RunnableConfig, 'on'>, automationId: string, event: ProgramBeforeEvent) =>
  !(event.by.kind === 'automation' && event.by.automationId === automationId)
  && automationTriggers(config.on).some(trigger => automationTriggerMatches(trigger, event));

/** Sends a value on its way through the automations that take it, or null when none does and it goes on as it is. */
export function startPass(db: DatabaseSync, root: string, ref: string, event: ProgramBeforeEvent, writer: string | null = null): Pass | null {
  const project = event.task?.projectId ?? null;
  const programs = activeBundlePrograms(db, root, savedTimeZone(root), 'before').filter(({ automation, version }) =>
    (automation.project === null || automation.project === project) && isCurrentAutomationContract(version.contractVersion)
    && takes(version.config, automation.id, event));
  if (!programs.length) return null;
  const everywhereFirst = [...programs.filter(each => each.automation.project === null), ...programs.filter(each => each.automation.project !== null)];
  const id = randomUUID(), value = JSON.stringify(event.value);
  db.prepare(`INSERT INTO automation_passes(id,ref,kind,action,task_id,writer_run_id,event,value,state,at) VALUES (?,?,?,?,?,?,?,?,'passing',?)`)
    .run(id, ref, event.kind, event.action, event.task?.id ?? null, writer === null ? null : runNumber(writer), JSON.stringify(event), value, new Date().toISOString());
  const step = db.prepare('INSERT INTO automation_pass_steps(pass_id,ordinal,automation_id) VALUES (?,?,?)');
  everywhereFirst.forEach(({ automation }, index) => step.run(id, index + 1, automation.uuid));
  touch(db, { kind: 'automation_pass', id });
  return passById(db, id);
}
