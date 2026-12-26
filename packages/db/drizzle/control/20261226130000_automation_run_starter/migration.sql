-- Who started a run by hand (a test run, or one run now), and the Run that AI or the screen's coordinator worked in, from
-- which its task and role are read. Both are NULL for a run its trigger started.
ALTER TABLE automation_runs ADD COLUMN started_by TEXT CHECK(started_by IN ('user','coordinator','ai'));
--> statement-breakpoint
ALTER TABLE automation_runs ADD COLUMN started_by_run_id INTEGER REFERENCES runs(id)
  CHECK(CASE started_by WHEN 'ai' THEN started_by_run_id IS NOT NULL WHEN 'coordinator' THEN 1 ELSE started_by_run_id IS NULL END);
--> statement-breakpoint
-- Only a person could start a run by hand until now. Later skips of the day no longer fold into such a run.
UPDATE automation_runs SET started_by='user',skip_day=NULL WHERE manual=1 OR mode='trial';
--> statement-breakpoint
-- A run was started by hand exactly when someone is recorded as starting it.
ALTER TABLE automation_runs DROP COLUMN manual;
