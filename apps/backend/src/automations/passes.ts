import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  automationBeforeEventSchema, automationTriggerMatches, automationTriggers, type ProgramBeforeEvent, type ProgramValue,
} from '@alpacawork/contract/automation-program';
import { runNumber } from '@alpacawork/contract';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import { savedTimeZone } from '../receiver/person-state.js';
import { bundleNowRead, bundleNowWrite, type BundleRuntime, type ValueOutcome } from './bundle-runtime.js';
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

/** An AI waits with its command open for what it writes; the rest waits before an AI or the user gets it. */
const COMMAND_VALUE_MS = 60_000, DELIVERED_VALUE_MS = 5 * 60_000;
const waitMs = ({ value }: ProgramBeforeEvent) => typeof value === 'string' ? DELIVERED_VALUE_MS : COMMAND_VALUE_MS;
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

const takes = (config: Pick<RunnableConfig, 'on'>, automationId: string, event: ProgramBeforeEvent) =>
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

function finish(db: DatabaseSync, id: string, state: 'passed' | 'rejected', reason: string | null = null): boolean {
  const ended = db.prepare("UPDATE automation_passes SET state=?,reason=?,finished_at=? WHERE id=? AND state='passing'")
    .run(state, reason, new Date().toISOString(), id).changes > 0;
  if (ended) touch(db, { kind: 'automation_pass', id });
  return ended;
}
const skipRest = (db: DatabaseSync, id: string, reasonKind: string) =>
  db.prepare("UPDATE automation_pass_steps SET outcome='skipped',reason_kind=? WHERE pass_id=? AND outcome IS NULL").run(reasonKind, id);

/** An automation that no longer takes the value was never on its way. */
function leaveOut(db: DatabaseSync, id: string, ordinal: number): void {
  db.prepare('DELETE FROM automation_pass_steps WHERE pass_id=? AND ordinal=?').run(id, ordinal);
  touch(db, { kind: 'automation_pass', id });
}

type OrderedWrite = <T>(work: () => T | Promise<T>) => Promise<T>;

/** Takes the open passes through their automations, one automation at a time each. */
export class PassEngine {
  private readonly under = new Map<string, { asIs: AbortController; work: Promise<void> }>();
  private closed = false;
  private opened: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(readonly root: string, private readonly runtime: Pick<BundleRuntime, 'passValue'>, private readonly orderedWrite: OrderedWrite,
    private readonly checks: { problem: PassProblem; /** The writer has had enough of its words back. */ sentBackEnough(db: DatabaseSync, pass: Pass): boolean; landing: PassLanding }) {}

  private write<T>(work: (db: DatabaseSync) => T) { return this.orderedWrite(() => bundleNowWrite(this.root, work)); }

  /**
   * What a stopped server left on its way goes on with what the automations had made of it. A reply is already written
   * down, so it arrives as it was written.
   */
  start() {
    this.opened = this.write(db => {
      for (const { id } of db.prepare("SELECT id FROM automation_passes WHERE state='passing'").all()) {
        if (passById(db, String(id))!.event.kind === 'reply') this.letAsIs(db, String(id), 'restarted');
        else {
          skipRest(db, String(id), 'restarted');
          finish(db, String(id), 'passed');
        }
      }
    }).then(() => this.scan()).catch(error => console.error('Values left on their way could not go on', error));
    this.timer = setInterval(() => this.kick(), 5_000);
    this.timer.unref();
  }

  /** Only after the ones a stopped server left are settled. */
  kick() { void this.opened?.then(() => this.scan()); }

  private scan() {
    if (this.closed) return;
    for (const { id } of bundleNowRead(this.root, db => db.prepare("SELECT id FROM automation_passes WHERE state='passing' ORDER BY at").all())) {
      const pass = String(id);
      if (this.under.has(pass)) continue;
      const asIs = new AbortController();
      const work = this.drive(pass, asIs.signal).catch(error => console.error('A value could not go through its automations', error))
        .finally(() => { this.under.delete(pass); });
      this.under.set(pass, { asIs, work });
    }
  }

  /**
   * Sends a value on its way and answers once it has passed, or after `holdMs` with the value still on it. Null when
   * nothing takes the value.
   */
  async carry(send: (db: DatabaseSync) => Pass | null, holdMs?: number): Promise<Pass | null> {
    await this.opened;
    const sent = await this.write(send);
    if (sent?.state !== 'passing') return sent;
    this.scan();
    const work = this.under.get(sent.id)?.work;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await (holdMs === undefined ? work : Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, holdMs); })])
      .finally(() => clearTimeout(timer)));
    const pass = bundleNowRead(this.root, db => passById(db, sent.id));
    if (pass?.state === 'passing' && this.closed) throw new Problem(PROBLEM_CODE.unavailable, 'Serve is quiescing', undefined, { reason: { kind: 'serve_quiescing' } });
    return pass;
  }

  /** Whoever calls it holds the turn to write: a command does. */
  passAsIs(id: string): boolean {
    const passed = bundleNowWrite(this.root, db => this.letAsIs(db, id, 'passed_as_is'));
    if (passed) this.under.get(id)?.asIs.abort();
    return passed;
  }

  /** The value goes on as it was written, whatever the automations made of it so far. */
  private letAsIs(db: DatabaseSync, id: string, reasonKind: 'passed_as_is' | 'restarted' | 'landing_failed'): boolean {
    const pass = passById(db, id);
    if (pass?.state !== 'passing') return false;
    db.prepare(`UPDATE automation_pass_steps SET outcome='skipped',reason_kind=? WHERE pass_id=? AND (outcome IS NULL OR outcome='changed')`).run(reasonKind, id);
    db.prepare('UPDATE automation_passes SET as_is=1,value=? WHERE id=?').run(JSON.stringify(pass.event.value), id);
    finish(db, id, 'passed');
    this.checks.landing({ ...pass, value: pass.event.value })(db);
    return true;
  }

  /** The value has been through all of its automations. One that cannot arrive as they left it arrives as it was written. */
  private async land(pass: Pass): Promise<void> {
    try {
      const arrive = await this.orderedWrite(() => this.checks.landing(pass));
      await this.write(db => { if (finish(db, pass.id, 'passed')) arrive(db); });
    } catch (error) {
      console.error('A changed value could not arrive', error);
      await this.write(db => this.letAsIs(db, pass.id, 'landing_failed'));
    }
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await this.opened;
    await Promise.allSettled([...this.under.values()].map(({ work }) => work));
  }

  private async drive(id: string, asIs: AbortSignal): Promise<void> {
    while (!this.closed) {
      const next = await this.write(db => {
        const pass = passById(db, id);
        if (pass?.state !== 'passing') return null;
        const step = passSteps(db, id).find(each => each.outcome === null);
        if (!step) return { passed: pass } as const;
        const event = { ...pass.event, value: pass.value } as ProgramBeforeEvent;
        const program = activeBundlePrograms(db, this.root, savedTimeZone(this.root), 'before').find(({ automation }) => automation.id === step.automation.id);
        // Its filters are asked again: an automation before it may have changed the words they look for.
        if (program && takes(program.version.config, step.automation.id, event)) return { pass, step, event };
        leaveOut(db, id, step.ordinal);
        return 'left_out' as const;
      });
      if (next === null) return;
      if (next === 'left_out') continue;
      if (next.passed) return this.land(next.passed);
      const { pass, step, event } = next;
      const outcome = await this.runtime.passValue({ passId: id, automation: step.automation.id, event, asIs,
        until: Date.parse(pass.at) + waitMs(event), problem: (db, value) => this.checks.problem(db, pass, value),
        admitted: (db, run) => {
          if (db.prepare('UPDATE automation_pass_steps SET run_number=?,at=? WHERE pass_id=? AND ordinal=?')
            .run(run, new Date().toISOString(), id, step.ordinal).changes) touch(db, { kind: 'automation_pass', id });
        } }).catch((error): ValueOutcome => {
        console.error('An automation could not take a value', error);
        return { state: 'failed', kind: 'program_start_failed' };
      });
      if (this.closed) return;
      await this.write(db => this.record(db, id, step.ordinal, event.value, outcome));
    }
  }

  private record(db: DatabaseSync, id: string, ordinal: number, received: ProgramValue, answered: ValueOutcome | null): void {
    const pass = passById(db, id);
    if (pass?.state !== 'passing') return;
    if (answered === null) return leaveOut(db, id, ordinal);
    const outcome: ValueOutcome = answered.state === 'rejected' && this.checks.sentBackEnough(db, pass)
      ? { state: 'skipped', kind: 'reject_limit' } : answered;
    const changed = outcome.state === 'returned' && !sameValue(outcome.value, received);
    db.prepare('UPDATE automation_pass_steps SET outcome=?,reason_kind=? WHERE pass_id=? AND ordinal=?')
      .run(outcome.state === 'returned' ? changed ? 'changed' : 'unchanged' : outcome.state, 'kind' in outcome ? outcome.kind : null, id, ordinal);
    if (changed) db.prepare('UPDATE automation_passes SET value=? WHERE id=?').run(JSON.stringify(outcome.value), id);
    touch(db, { kind: 'automation_pass', id });
    if (outcome.state !== 'rejected') return;
    db.prepare('DELETE FROM automation_pass_steps WHERE pass_id=? AND outcome IS NULL').run(id);
    finish(db, id, 'rejected', outcome.reason);
  }
}
