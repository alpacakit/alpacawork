CREATE TABLE "automation_runs_new" (
  automation_id TEXT NOT NULL REFERENCES automations(id),
  number INTEGER NOT NULL CHECK(number>0),
  digest TEXT NOT NULL,
  activation_revision INTEGER,
  activation_epoch INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  mode TEXT NOT NULL CHECK(mode IN ('live','trial')),
  trigger_kind TEXT NOT NULL,
  trigger_ref TEXT NOT NULL,
  task_id TEXT,
  manual INTEGER NOT NULL DEFAULT 0 CHECK(manual IN (0,1)),
  state TEXT NOT NULL CHECK(state IN ('waiting','running','skipped','done','failed','stopped')),
  phase TEXT CHECK(phase IN ('condition','run','stopping')),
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
  error TEXT CHECK(error IS NULL OR json_valid(error)),
  failed_phase TEXT CHECK(failed_phase IN ('condition','run')),
  resolved_at TEXT,
  skip_day TEXT,
  attempt TEXT CHECK(attempt IS NULL OR json_valid(attempt)), project_task_id TEXT REFERENCES tasks(id),
  PRIMARY KEY(automation_id,number),
  FOREIGN KEY(automation_id,digest) REFERENCES automation_versions(automation_id,digest),
  CHECK(state='running' OR phase IS NULL),
  CHECK((state IN ('waiting','running'))=(finished_at IS NULL))
) STRICT;
--> statement-breakpoint
INSERT INTO "automation_runs_new" (
  automation_id,number,digest,activation_revision,activation_epoch,version,mode,trigger_kind,trigger_ref,task_id,manual,state,phase,
  at,last_at,count,folded_matches,expires_at,started_at,phase_started_at,run_started_at,finished_at,reason_kind,reason,
  condition_result,summary,notify,error,failed_phase,resolved_at,skip_day,attempt,project_task_id
)
SELECT
  automation_id,number,digest,activation_revision,activation_epoch,version,mode,trigger_kind,trigger_ref,task_id,manual,state,
  CASE phase WHEN 'trigger' THEN 'condition' ELSE phase END,
  at,last_at,count,folded_matches,expires_at,started_at,phase_started_at,run_started_at,finished_at,reason_kind,reason,
  trigger_result,summary,notify,error,
  CASE failed_phase WHEN 'trigger' THEN 'condition' ELSE failed_phase END,
  resolved_at,skip_day,attempt,project_task_id
FROM "automation_runs";
--> statement-breakpoint
DROP TABLE "automation_runs";
--> statement-breakpoint
ALTER TABLE "automation_runs_new" RENAME TO "automation_runs";
--> statement-breakpoint
CREATE INDEX automation_run_timeline ON automation_runs(at DESC,automation_id,number DESC);
--> statement-breakpoint
CREATE INDEX automation_run_owner_timeline ON automation_runs(automation_id,at DESC,number DESC,mode);
--> statement-breakpoint
CREATE INDEX automation_running ON automation_runs(at) WHERE state='running';
--> statement-breakpoint
CREATE INDEX automation_running_owner ON automation_runs(automation_id) WHERE state='running';
--> statement-breakpoint
CREATE INDEX automation_stopping ON automation_runs(automation_id,at) WHERE state='running' AND phase='stopping';
--> statement-breakpoint
CREATE INDEX automation_event_task ON automation_runs(task_id,at DESC,automation_id,number DESC)
  WHERE task_id IS NOT NULL AND mode='live';
--> statement-breakpoint
CREATE INDEX automation_live_finish ON automation_runs(automation_id,finished_at DESC,number DESC)
  WHERE mode='live' AND finished_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_live_notification ON automation_runs(automation_id,finished_at DESC) WHERE mode='live' AND notify=1;
--> statement-breakpoint
CREATE INDEX automation_unresolved_failure ON automation_runs(automation_id,finished_at DESC,number DESC)
  WHERE mode='live' AND state='failed' AND resolved_at IS NULL;
--> statement-breakpoint
CREATE INDEX automation_first_unresolved_failure ON automation_runs(automation_id,number)
  WHERE mode='live' AND state='failed' AND resolved_at IS NULL;
--> statement-breakpoint
CREATE INDEX automation_done_notification ON automation_runs(finished_at DESC) WHERE mode='live' AND notify=1 AND state='done';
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
