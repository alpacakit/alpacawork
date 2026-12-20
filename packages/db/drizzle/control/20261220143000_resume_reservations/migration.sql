ALTER TABLE run_attempts ADD COLUMN resume_evidence TEXT CHECK(resume_evidence IS NULL OR json_type(resume_evidence)='object');
--> statement-breakpoint
ALTER TABLE run_attempts ADD COLUMN resume_spawn INTEGER CHECK(resume_spawn IN (0,1));
--> statement-breakpoint
ALTER TABLE run_attempts ADD COLUMN resume_input INTEGER CHECK(resume_input IN (0,1));
--> statement-breakpoint
CREATE TABLE resume_acceptances (
  failure_log_id TEXT PRIMARY KEY REFERENCES task_log(id),
  request_id TEXT NOT NULL UNIQUE REFERENCES requests(id),
  source_run_no INTEGER NOT NULL REFERENCES runs(id),
  scope TEXT CHECK(scope IS NULL OR json_type(scope)='array')
) STRICT;
--> statement-breakpoint
CREATE TABLE resume_reservations (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(external_id),
  failure_log_id TEXT NOT NULL REFERENCES task_log(id),
  source_run_no INTEGER NOT NULL REFERENCES runs(id),
  placement_revision INTEGER NOT NULL CHECK(placement_revision>0),
  scope TEXT NOT NULL CHECK(json_type(scope)='array'),
  author TEXT NOT NULL CHECK(json_type(author)='object'),
  time_kind TEXT NOT NULL CHECK(time_kind IN ('release','custom')),
  due_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','accepted','cancelled','skipped')),
  reason TEXT,
  accepted_request TEXT UNIQUE REFERENCES resume_acceptances(request_id),
  CHECK(state<>'accepted' OR accepted_request IS NOT NULL),
  CHECK(state<>'pending' OR accepted_request IS NULL AND reason IS NULL),
  CHECK((state='skipped')=(reason IS NOT NULL))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX resume_pending_task ON resume_reservations(task_id) WHERE state='pending';
--> statement-breakpoint
CREATE INDEX resume_due ON resume_reservations(due_at,id) WHERE state='pending';
--> statement-breakpoint
CREATE INDEX resume_task_history ON resume_reservations(task_id,failure_log_id);
--> statement-breakpoint
CREATE INDEX task_log_scope_epoch ON task_log(task_id,ordinal DESC)
  WHERE kind IN ('moved','archived','restored','deleted') OR json_extract(entry,'$.stage.action') IN ('hold','unhold','stop');
--> statement-breakpoint
CREATE INDEX requests_task_admission ON requests(task_id) WHERE task_id IS NOT NULL;
