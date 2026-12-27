-- The same digest may have many names. Pin the settings visible at the time of a screen change.
ALTER TABLE automation_changes ADD COLUMN state_version_id INTEGER REFERENCES automation_state_versions(id);
--> statement-breakpoint
-- A scheduled version can inherit a workspace timezone that changes independently.
ALTER TABLE automation_changes ADD COLUMN schedule_timezone TEXT;
