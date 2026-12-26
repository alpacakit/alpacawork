import { type ProgramAutomationEvent } from '@alpacawork/contract/automation-program';
import { touch, type ChangeLog } from '@alpacawork/db';
import { savedTimeZone } from '../receiver/person-state.js';
import { readTallyScope } from '../analysis/tally-scope.js';
import { systemChangeReason } from '../control/change-history-record.js';
import { taskEventTail } from '../control/task-history.js';
import { advanceEvents, eventCursor, readTaskEvents, type TaskEvent } from './events.js';
import { bundleEventReader } from './bundle-readers.js';
import { bundleNowWrite } from './bundle-runtime.js';
import { bundleLimit, enqueueBundleRun, pruneBundleHistory } from './bundle-runs.js';
import {
  activeBundlePrograms, AUTOMATION_SYSTEM_REASONS, bundleLifecycle, isCurrentAutomationContract, listBundleAutomations,
} from './bundle-store.js';

const EVENT_BATCH = 128;
type OrderedWrite = <T>(work: () => T | Promise<T>) => Promise<T>;

export class BundleEngine {
  private lastPrune = 0;
  private scheduled = false;
  private closed = false;
  /** The workspace's time zone the saved start times were last worked out in; none before the first scan. */
  private timezone: string | undefined;
  private unsubscribe: (() => void) | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(readonly root: string, readonly orderedWrite: OrderedWrite, readonly wakeRuntime: () => void,
    readonly now = () => new Date()) {}

  start(log: ChangeLog) {
    this.unsubscribe = log.subscribe(() => this.kick());
    this.timer = setInterval(() => this.kick(), 1_000);
    this.timer.unref();
    this.kick();
  }

  close() { this.closed = true; this.unsubscribe?.(); clearInterval(this.timer); }
  tallied() { this.kick(); }

  kick(): void {
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    const timer = setTimeout(() => {
      void this.scan().catch(error => console.error('Automation event scan failed', error))
        .finally(() => { this.scheduled = false; });
    }, 25);
    timer.unref();
  }

  async scan() {
    if (this.closed) return;
    const now = this.now();
    const tallySince = readTallyScope(this.root);
    this.timezone = await this.orderedWrite(() => bundleNowWrite(this.root, db => {
      const timezone = savedTimeZone(this.root), timezoneChanged = timezone !== this.timezone;
      const active = activeBundlePrograms(db, this.root, timezone);
      const start = eventCursor(db), tail = Math.min(taskEventTail(db), start + EVENT_BATCH);
      const events = new Map<number, TaskEvent[]>();
      for (const { automation, version } of active) {
        if (!isCurrentAutomationContract(version.contractVersion)) {
          bundleLifecycle(db, this.root, automation, { kind: 'disabled', disabledReason: AUTOMATION_SYSTEM_REASONS.programContractChanged },
            systemChangeReason(AUTOMATION_SYSTEM_REASONS.programContractChanged), { kind: 'system' }, now);
          continue;
        }
        const context = { db, root: this.root, automation, version, now, start, tail, tallySince,
          read: (sequence: number) => {
            if (!events.has(sequence)) events.set(sequence, readTaskEvents(db, sequence));
            return events.get(sequence)!;
          },
          admit: (event: ProgramAutomationEvent, refusal?: ReturnType<typeof bundleLimit>) => {
            enqueueBundleRun(db, this.root, automation, version.digest, event, 'live', now, refusal ?? bundleLimit(db, automation, version.config, now));
          },
        };
        const reader = bundleEventReader(version.config.on);
        if (timezoneChanged) reader.timezoneChanged?.(context);
        reader.scan(context);
      }
      // Every automation that names no time zone is shown in the workspace's, whether it is on or not.
      if (timezoneChanged && this.timezone !== undefined)
        for (const { id } of listBundleAutomations(db, null)) touch(db, { kind: 'automation', id });
      if (tail > start) advanceEvents(db, tail);
      if (now.getTime() - this.lastPrune >= 60 * 60_000) {
        pruneBundleHistory(db, now);
        this.lastPrune = now.getTime();
      }
      return timezone;
    }));
    this.wakeRuntime();
  }
}
