-- One value on its way to an AI, a chat or a task record, and the automations it goes through one by one.
-- `event` holds the value as it was written, and `value` the value so far, which is what goes on once it has passed.
-- What a pass is looked up by is read out of its event, so that the two cannot differ. `way` says what `ref` names: the
-- Run of a reply, the request or answer an AI is given, or the command that writes a record. Whoever types a command
-- chooses its ID, so the same one can name something of another way too.
-- The two long values stand last: what lists passes reads none of their pages.
CREATE TABLE automation_passes (
  id TEXT PRIMARY KEY,
  writer_run_id INTEGER REFERENCES runs(id),
  ref TEXT NOT NULL GENERATED ALWAYS AS (event ->> '$.ref') STORED,
  kind TEXT NOT NULL GENERATED ALWAYS AS (event ->> '$.kind') STORED,
  action TEXT NOT NULL GENERATED ALWAYS AS (event ->> '$.action') STORED,
  way TEXT NOT NULL GENERATED ALWAYS AS (CASE WHEN event ->> '$.kind'='reply' THEN 'reply'
    WHEN event ->> '$.action' IN ('sent','answered','sent_back') THEN 'delivery' ELSE 'record' END) STORED,
  task_id TEXT GENERATED ALWAYS AS (event ->> '$.task.id') STORED,
  changed INTEGER NOT NULL GENERATED ALWAYS AS (value IS NOT (event -> '$.value')) STORED,
  state TEXT NOT NULL CHECK(state IN ('passing','passed','rejected')),
  reason TEXT,
  at TEXT NOT NULL,
  finished_at TEXT,
  event TEXT NOT NULL CHECK(json_valid(event)),
  value TEXT NOT NULL CHECK(json_valid(value)),
  UNIQUE(way,ref),
  CHECK((state='passing')=(finished_at IS NULL)),
  CHECK((state='rejected')=(reason IS NOT NULL))
) STRICT;
--> statement-breakpoint
-- Written as a whole when the value sets out: a step without an outcome is still to come, or under way once it has `at`.
CREATE TABLE automation_pass_steps (
  pass_id TEXT NOT NULL REFERENCES automation_passes(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK(ordinal>0),
  automation_id TEXT NOT NULL REFERENCES automations(id),
  run_number INTEGER,
  at TEXT,
  outcome TEXT CHECK(outcome IN ('changed','unchanged','declined','skipped','failed','rejected')),
  reason_kind TEXT,
  PRIMARY KEY(pass_id,ordinal)
) STRICT;
--> statement-breakpoint
CREATE TABLE "automation_runs_new" (
  automation_id TEXT NOT NULL REFERENCES automations(id),
  number INTEGER NOT NULL CHECK(number>0),
  digest TEXT NOT NULL,
  activation_revision INTEGER,
  activation_epoch INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  mode TEXT NOT NULL CHECK(mode IN ('live','trial')),
  trigger_kind TEXT NOT NULL,
  trigger_action TEXT,
  trigger_ref TEXT NOT NULL,
  task_id TEXT,
  project_task_id TEXT REFERENCES tasks(id),
  started_by TEXT CHECK(started_by IN ('user','coordinator','ai')),
  started_by_run_id INTEGER REFERENCES runs(id)
    CHECK(CASE started_by WHEN 'ai' THEN started_by_run_id IS NOT NULL WHEN 'coordinator' THEN 1 ELSE started_by_run_id IS NULL END),
  state TEXT NOT NULL CHECK(state IN ('waiting','running','skipped','done','failed','stopped')),
  phase TEXT CHECK(phase IN ('condition','run','background','stopping')),
  at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1 CHECK(count>0),
  folded_matches TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(folded_matches)),
  expires_at TEXT,
  started_at TEXT,
  phase_started_at TEXT,
  run_started_at TEXT,
  finished_at TEXT,
  reason_kind TEXT,
  reason TEXT,
  condition_result TEXT CHECK(condition_result IS NULL OR json_valid(condition_result)),
  summary TEXT,
  notify INTEGER NOT NULL DEFAULT 0 CHECK(notify IN (0,1)),
  delivery TEXT CHECK(delivery IN ('list','urgent','task')),
  error TEXT CHECK(error IS NULL OR json_valid(error)),
  failed_phase TEXT CHECK(failed_phase IN ('condition','run')),
  resolved_at TEXT,
  skip_day TEXT,
  attempt TEXT CHECK(attempt IS NULL OR json_valid(attempt)),
  PRIMARY KEY(automation_id,number),
  FOREIGN KEY(automation_id,digest) REFERENCES automation_versions(automation_id,digest),
  CHECK(phase IS NULL OR state='running' OR (state='done' AND phase IN ('background','stopping') AND attempt IS NOT NULL)),
  CHECK((state IN ('waiting','running'))=(finished_at IS NULL))
) STRICT;
--> statement-breakpoint
INSERT INTO "automation_runs_new" (automation_id,number,digest,activation_revision,activation_epoch,version,mode,trigger_kind,trigger_action,trigger_ref,task_id,started_by,started_by_run_id,state,phase,at,last_at,count,folded_matches,expires_at,started_at,phase_started_at,run_started_at,finished_at,reason_kind,reason,condition_result,summary,notify,delivery,error,failed_phase,resolved_at,skip_day,attempt,project_task_id)
SELECT automation_id,number,digest,activation_revision,activation_epoch,version,mode,trigger_kind,trigger_action,trigger_ref,task_id,started_by,started_by_run_id,state,phase,at,last_at,count,folded_matches,expires_at,started_at,phase_started_at,run_started_at,finished_at,reason_kind,reason,condition_result,summary,notify,delivery,error,failed_phase,resolved_at,skip_day,attempt,project_task_id FROM automation_runs;
--> statement-breakpoint
DROP TABLE automation_runs;
--> statement-breakpoint
ALTER TABLE "automation_runs_new" RENAME TO automation_runs;
--> statement-breakpoint
CREATE INDEX automation_run_timeline ON automation_runs(at DESC,automation_id,number DESC);
--> statement-breakpoint
CREATE INDEX automation_run_owner_timeline ON automation_runs(automation_id,at DESC,number DESC,mode);
--> statement-breakpoint
CREATE INDEX automation_running ON automation_runs(at) WHERE state='running';
--> statement-breakpoint
CREATE INDEX automation_running_owner ON automation_runs(automation_id) WHERE state='running';
--> statement-breakpoint
CREATE INDEX automation_stopping ON automation_runs(automation_id,at) WHERE phase='stopping';
--> statement-breakpoint
CREATE INDEX automation_event_task ON automation_runs(task_id,at DESC,automation_id,number DESC)
  WHERE task_id IS NOT NULL AND mode='live';
--> statement-breakpoint
CREATE INDEX automation_live_finish ON automation_runs(automation_id,finished_at DESC,number DESC)
  WHERE mode='live' AND finished_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_unresolved_failure ON automation_runs(automation_id,finished_at DESC,number DESC)
  WHERE mode='live' AND state='failed' AND resolved_at IS NULL;
--> statement-breakpoint
CREATE INDEX automation_first_unresolved_failure ON automation_runs(automation_id,number)
  WHERE mode='live' AND state='failed' AND resolved_at IS NULL;
--> statement-breakpoint
CREATE INDEX automation_run_recent ON automation_runs(automation_id,last_at) WHERE mode='live';
--> statement-breakpoint
CREATE UNIQUE INDEX automation_waiting_signal ON automation_runs(automation_id) WHERE state='waiting';
--> statement-breakpoint
CREATE INDEX automation_live_start ON automation_runs(automation_id,run_started_at) WHERE mode='live' AND run_started_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_run_project_time ON automation_runs(automation_id,project_task_id,at DESC,number DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX automation_daily_skip ON automation_runs(automation_id,coalesce(project_task_id,''),skip_day,reason_kind) WHERE skip_day IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_run_delivery ON automation_runs(automation_id,number DESC,delivery) WHERE delivery IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_pass_open ON automation_passes(at) WHERE state='passing';
--> statement-breakpoint
CREATE INDEX automation_pass_task ON automation_passes(task_id,at DESC);
--> statement-breakpoint
CREATE INDEX automation_pass_writer ON automation_passes(writer_run_id) WHERE writer_run_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_pass_age ON automation_passes(finished_at) WHERE finished_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_run_attempt ON automation_runs(at) WHERE attempt IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_pass_step_run ON automation_pass_steps(automation_id,run_number) WHERE run_number IS NOT NULL;
--> statement-breakpoint
ALTER TABLE automation_run_data ADD COLUMN returned TEXT CHECK(returned IS NULL OR json_valid(returned));
