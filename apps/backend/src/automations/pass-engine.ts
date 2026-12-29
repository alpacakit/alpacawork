import type { DatabaseSync } from 'node:sqlite';
import type { ProgramBeforeEvent, ProgramValue } from '@alpacawork/contract/automation-program';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import { savedTimeZone } from '../receiver/person-state.js';
import { bundleNowRead, bundleNowWrite, type BundleRuntime, type ValueOutcome } from './bundle-runtime.js';
import { activeBundlePrograms } from './bundle-store.js';
import { dropChanges, passById, passSteps, sameValue, takes, type Pass, type PassLanding, type PassProblem } from './passes.js';

/** An AI waits with its command open for what it writes; the rest waits before an AI or the user gets it. */
const COMMAND_VALUE_MS = 60_000, DELIVERED_VALUE_MS = 5 * 60_000;
const waitMs = ({ value }: ProgramBeforeEvent) => typeof value === 'string' ? DELIVERED_VALUE_MS : COMMAND_VALUE_MS;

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
  private readonly under = new Map<string, { asWritten: AbortController; work: Promise<void> }>();
  /** Passes a command is about to record, and how many of its requests are. A server that starts has none. */
  private readonly using = new Map<string, number>();
  private closed = false;
  private opened: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(readonly root: string, private readonly runtime: Pick<BundleRuntime, 'passValue'>, private readonly orderedWrite: OrderedWrite,
    private readonly checks: { problem: PassProblem; /** The writer has had enough of its words back. */ sentBackEnough(db: DatabaseSync, pass: Pass): boolean; landing: PassLanding }) {}

  private write<T>(work: (db: DatabaseSync) => T) { return this.orderedWrite(() => bundleNowWrite(this.root, work)); }

  /**
   * The words a command is about to record stay on their way until their record stands in their place, so nothing is
   * told of them here: the record tells of itself, and `leave` of a command that wrote none.
   */
  private finish(db: DatabaseSync, id: string, state: 'passed' | 'rejected', reason: string | null = null): boolean {
    const ended = db.prepare("UPDATE automation_passes SET state=?,reason=?,finished_at=? WHERE id=? AND state='passing'")
      .run(state, reason, new Date().toISOString(), id).changes > 0;
    if (ended && !(state === 'passed' && this.inUse(id))) touch(db, { kind: 'automation_pass', id });
    return ended;
  }

  /**
   * What a stopped server left on its way goes on with what the automations had made of it. A reply is already written
   * down, so it arrives as it was written.
   */
  start() {
    this.opened = this.write(db => {
      for (const { id } of db.prepare("SELECT id FROM automation_passes WHERE state='passing'").all()) {
        if (passById(db, String(id))!.event.kind === 'reply') this.letAsWritten(db, String(id), 'restarted');
        else {
          skipRest(db, String(id), 'restarted');
          this.finish(db, String(id), 'passed');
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
      const asWritten = new AbortController();
      const work = this.drive(pass, asWritten.signal).catch(error => console.error('A value could not go through its automations', error))
        .finally(() => { this.under.delete(pass); });
      this.under.set(pass, { asWritten, work });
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

  inUse(id: string): boolean { return this.using.has(id); }
  /** Holds the words for one command, until it calls what is returned. */
  use(id: string): () => Promise<void> {
    this.using.set(id, (this.using.get(id) ?? 0) + 1);
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      const left = this.using.get(id)! - 1;
      if (left) this.using.set(id, left);
      else {
        this.using.delete(id);
        await this.leave(id).catch(error => console.error('Words that were not recorded could not be let go', error));
      }
    };
  }
  /** Words that passed and were not recorded are nowhere to be seen. */
  private async leave(id: string): Promise<void> {
    const unrecorded = (db: DatabaseSync) => !!db.prepare(`SELECT 1 FROM automation_passes p WHERE id=? AND state='passed'
      AND NOT EXISTS (SELECT 1 FROM task_log WHERE id=p.ref)`).get(id);
    if (bundleNowRead(this.root, unrecorded)) await this.write(db => { if (unrecorded(db)) touch(db, { kind: 'automation_pass', id }); });
  }

  /** Whoever calls it holds the turn to write: a command does. */
  passAsWritten(id: string): boolean {
    const passed = bundleNowWrite(this.root, db => this.letAsWritten(db, id, 'passed_as_written'));
    if (passed) this.under.get(id)?.asWritten.abort();
    return passed;
  }

  /** The value goes on as it was written, whatever the automations made of it so far. */
  private letAsWritten(db: DatabaseSync, id: string, reasonKind: Parameters<typeof dropChanges>[2]): boolean {
    const pass = passById(db, id);
    if (pass?.state !== 'passing') return false;
    const written = dropChanges(db, pass, reasonKind);
    this.finish(db, id, 'passed');
    this.checks.landing(written)(db);
    return true;
  }

  /** The value has been through all of its automations. One that cannot arrive as they left it arrives as it was written. */
  private async land(pass: Pass): Promise<void> {
    try {
      const arrive = await this.orderedWrite(() => this.checks.landing(pass));
      await this.write(db => { if (this.finish(db, pass.id, 'passed')) arrive(db); });
    } catch (error) {
      console.error('A changed value could not arrive', error);
      await this.write(db => this.letAsWritten(db, pass.id, 'landing_failed'));
    }
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await this.opened;
    await Promise.allSettled([...this.under.values()].map(({ work }) => work));
  }

  private async drive(id: string, asWritten: AbortSignal): Promise<void> {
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
      const outcome = await this.runtime.passValue({ automation: step.automation.id, event, asWritten,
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
    this.finish(db, id, 'rejected', outcome.reason);
  }
}
