import type { DatabaseSync } from 'node:sqlite';
import {
  automationOnEvent, automationTriggerMatches, automationTriggers, type ProgramAutomationEvent, type ProgramAutomationOn,
} from '@alpacawork/contract/automation-program';
import { taskEventTail } from '../control/task-history.js';
import { bundleRecordMatch, bundleScheduleTimes, signalFilterMiss } from './bundle-events.js';
import { bundleLimit, readBundleEvent, settleBundleRun, touchBundleRun, type BundleRefusal } from './bundle-runs.js';
import type { BundleAutomation, RunnableConfig } from './bundle-store.js';
import type { TaskEvent } from './events.js';
import { touch } from '@alpacawork/db';

type Position = {
  next: string | null; after: number | null;
};
type Scan = {
  db: DatabaseSync; root: string; automation: BundleAutomation; version: { digest: string; config: RunnableConfig }; now: Date;
  start: number; tail: number; tallySince: number | null;
  read: (sequence: number) => TaskEvent[];
  admit: (event: ProgramAutomationEvent, refusal?: BundleRefusal | null) => void;
};
type Reader = {
  start?: (db: DatabaseSync, config: RunnableConfig, now: Date) => Partial<Position>;
  /** Moves a start still to come to where the workspace's time zone, which has changed, puts it. */
  timezoneChanged?: (context: Scan) => void;
  scan: (context: Scan) => void;
};

const readers: Record<ReturnType<typeof automationOnEvent>['source'], Reader> = {
  schedule: {
    start: (_db, config, now) => ({ next: bundleScheduleTimes(config, now)[0] ?? null }),
    timezoneChanged: ({ db, automation, version, now }) => {
      if (!automation.nextAt || automation.nextAt <= now.toISOString()) return;
      const next = bundleScheduleTimes(version.config, now)[0];
      if (next && db.prepare('UPDATE automations SET next_at=? WHERE id=? AND live_digest=? AND next_at<>?')
        .run(next, automation.uuid, version.digest, next).changes) touch(db, { kind: 'automation', id: automation.id });
    },
    scan: ({ db, automation, version, now, admit }) => {
      const scheduledAt = automation.nextAt;
      if (!scheduledAt || scheduledAt > now.toISOString()) return;
      const next = bundleScheduleTimes(version.config, now)[0];
      if (!next) return;
      const on = version.config.on;
      const event = automationOnEvent(on).manual?.(scheduledAt);
      if (!event) throw new Error('A schedule reader requires an event for its due time');
      if (!db.prepare('UPDATE automations SET next_at=? WHERE id=? AND live_digest=? AND next_at=?')
        .run(next, automation.uuid, version.digest, scheduledAt).changes) return;
      const due = { ...event, manual: false };
      if (automationTriggerMatches(automationTriggers(on)[0]!, due)) admit(due);
    },
  },
  task_event: {
    start: db => ({ after: taskEventTail(db) }),
    scan: ({ db, automation, version, now, read, start, tail, tallySince, admit }) => {
      const owner = automation.uuid, after = automation.eventAfter ?? tail;
      const deferred = db.prepare('SELECT event_sequence FROM automation_pending_skill_events WHERE automation_id=? ORDER BY event_sequence')
        .all(owner).map(row => Number(row.event_sequence));
      const fresh = Array.from({ length: Math.max(0, tail - Math.max(start, after)) }, (_, index) => Math.max(start, after) + index + 1);
      for (const sequence of new Set([...deferred, ...fresh])) {
        const inScope = (record: number) => read(record).filter(event => automation.project === null || event.project === automation.project);
        const found = bundleRecordMatch(db, version.config.on, inScope(sequence), tallySince, now);
        if (found.match === 'pending') {
          // Preserve this automation's ordering while the shared cursor and other readers move on.
          for (let later = sequence; later <= tail; later++)
            if (inScope(later).length)
              db.prepare('INSERT OR IGNORE INTO automation_pending_skill_events(automation_id,event_sequence) VALUES (?,?)').run(owner, later);
          break;
        }
        if (found.match === 'match' || found.match === 'unavailable') admit(found.event,
          found.match === 'unavailable' ? { kind: 'skill_usage_unavailable', reason: 'Could not confirm the skills used for this event' } : null);
        db.prepare('DELETE FROM automation_pending_skill_events WHERE automation_id=? AND event_sequence=?').run(owner, sequence);
        db.prepare('UPDATE automations SET event_after=max(event_after,?) WHERE id=? AND live_digest=?').run(sequence, owner, version.digest);
      }
    },
  },
  signal: {
    scan: ({ db, root, automation, version, now }) => {
      const owner = automation.uuid, at = now.toISOString();
      const row = db.prepare("SELECT number,digest,expires_at FROM automation_runs WHERE automation_id=? AND state='waiting'").get(owner);
      if (!row) return;
      const number = Number(row.number);
      if (String(row.expires_at) <= at || row.digest !== version.digest) {
        settleBundleRun(db, root, automation, number, now, { state: 'skipped',
          kind: row.digest === version.digest ? 'signal_expired' : 'definition_changed', reason: 'The pending signal is no longer current' });
        return;
      }
      const event = readBundleEvent(db, { uuid: owner, number });
      if (!event) {
        settleBundleRun(db, root, automation, number, now, { state: 'failed', kind: 'signal_data_missing',
          reason: 'The saved signal data is missing', failedPhase: 'condition' });
        return;
      }
      if (!automationTriggerMatches(automationTriggers(version.config.on)[0]!, event)) {
        settleBundleRun(db, root, automation, number, now, { state: 'skipped', ...signalFilterMiss });
        return;
      }
      const refusal = bundleLimit(db, automation, version.config, now);
      if (refusal?.kind === 'cooldown' || refusal?.kind === 'previous_task_active' || refusal?.kind === 'previous_task_failed') return;
      if (refusal) {
        settleBundleRun(db, root, automation, number, now, { state: 'skipped', ...refusal });
        return;
      }
      if (db.prepare("SELECT 1 FROM automation_runs WHERE automation_id=? AND state='running'").get(owner)) return;
      db.prepare("UPDATE automation_runs SET state='running',phase='condition',expires_at=NULL,version=version+1 WHERE automation_id=? AND number=?")
        .run(owner, number);
      // The slot timer starts when the coalesced signal can enter the queue.
      db.prepare("UPDATE automation_runs SET phase_started_at=? WHERE automation_id=? AND number=?").run(at, owner, number);
      touchBundleRun(db, automation, number);
    },
  },
  // Its Run hands a reply over as it arrives.
  reply: { scan: () => undefined },
  // A value on its way is handed over where it passes, so nothing is read later.
  value: { scan: () => undefined },
};

export const bundleEventReader = (on: ProgramAutomationOn): Reader => readers[automationOnEvent(on).source];

export function startingBundlePosition(reader: Reader, db: DatabaseSync, config: RunnableConfig, now: Date): Position {
  return { next: null, after: null, ...reader.start?.(db, config, now) };
}
