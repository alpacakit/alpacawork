-- Who started a run by hand (a test run, or one run now), as the actor of that write: a person, or the coordinator with
-- the user's words it acted on. NULL for a run its trigger started, and for every run saved before this.
ALTER TABLE automation_runs ADD COLUMN started_by TEXT CHECK(started_by IS NULL OR json_valid(started_by));
