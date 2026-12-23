-- One table for the settings a project can decide for itself: the workspace-wide row and one row per project.
-- A NULL column means that scope decides nothing and the value comes from further up. The automation edit approval
-- settings move here.
CREATE TABLE scoped_settings (
  scope TEXT PRIMARY KEY,
  project_task_id TEXT UNIQUE REFERENCES tasks(id),
  automation_edit_approval TEXT CHECK(automation_edit_approval IN ('manual','auto')),
  push_review INTEGER CHECK(push_review IN (0,1)),
  push_question INTEGER CHECK(push_question IN (0,1)),
  push_followup INTEGER CHECK(push_followup IN (0,1)),
  push_done INTEGER CHECK(push_done IN (0,1)),
  push_stopped INTEGER CHECK(push_stopped IN (0,1)),
  run_minutes REAL CHECK(run_minutes >= 0 AND run_minutes < 9e999),
  automatic_per_placement INTEGER CHECK(automatic_per_placement BETWEEN 0 AND 9007199254740991),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
  updated_at TEXT NOT NULL,
  CHECK((scope = 'global' AND project_task_id IS NULL) OR (scope = project_task_id AND project_task_id IS NOT NULL))
) STRICT;
--> statement-breakpoint
CREATE TRIGGER scoped_settings_project_insert BEFORE INSERT ON scoped_settings
WHEN NEW.project_task_id IS NOT NULL BEGIN
  SELECT CASE WHEN (SELECT kind FROM tasks WHERE id = NEW.project_task_id) IS NOT 'project'
    THEN RAISE(ABORT,'scoped settings belong to a project') END;
END;
--> statement-breakpoint
CREATE TRIGGER scoped_settings_scope_update BEFORE UPDATE OF scope, project_task_id ON scoped_settings
BEGIN SELECT RAISE(ABORT,'scoped settings scope is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER scoped_settings_revision_update BEFORE UPDATE ON scoped_settings
WHEN NEW.revision IS NOT OLD.revision + 1
BEGIN SELECT RAISE(ABORT,'scoped settings revision advances by one per save'); END;
--> statement-breakpoint
INSERT INTO scoped_settings(scope, project_task_id, automation_edit_approval, updated_at)
SELECT scope, project_task_id, edit_approval, updated_at FROM automation_approval_settings
WHERE NOT (scope = 'global' AND edit_approval = 'manual');
--> statement-breakpoint
DROP TABLE automation_approval_settings;
