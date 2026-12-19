-- Rebuild the check catalog event table to admit a restored snapshot event. Existing rows, indexes and
-- immutability triggers are preserved verbatim.
DROP TRIGGER check_catalog_events_update;
--> statement-breakpoint
DROP TRIGGER check_catalog_events_delete;
--> statement-breakpoint
DROP INDEX check_catalog_entry;
--> statement-breakpoint
DROP INDEX check_catalog_project_revision;
--> statement-breakpoint
ALTER TABLE check_catalog_events RENAME TO check_catalog_events_previous;
--> statement-breakpoint
CREATE TABLE check_catalog_events (
  seq INTEGER PRIMARY KEY,
  project_task_id TEXT REFERENCES tasks(id),
  entry TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('folder', 'added', 'changed', 'deleted', 'promoted', 'followed', 'overridden', 'unfollowed', 'restored')),
  definition TEXT CHECK(definition IS NULL OR json_valid(definition)),
  at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK(json_valid(actor)),
  source_task_id TEXT REFERENCES tasks(id),
  run_id INTEGER REFERENCES runs(id)
) STRICT;
--> statement-breakpoint
INSERT INTO check_catalog_events(seq, project_task_id, entry, kind, definition, at, actor, source_task_id, run_id)
SELECT seq, project_task_id, entry, kind, definition, at, actor, source_task_id, run_id FROM check_catalog_events_previous;
--> statement-breakpoint
DROP TABLE check_catalog_events_previous;
--> statement-breakpoint
CREATE INDEX check_catalog_entry ON check_catalog_events(entry, seq DESC);
--> statement-breakpoint
CREATE INDEX check_catalog_project_revision ON check_catalog_events(project_task_id, seq DESC);
--> statement-breakpoint
CREATE TRIGGER check_catalog_events_update BEFORE UPDATE ON check_catalog_events
BEGIN SELECT RAISE(ABORT,'check_catalog_events are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER check_catalog_events_delete BEFORE DELETE ON check_catalog_events
BEGIN SELECT RAISE(ABORT,'check_catalog_events are immutable'); END;
--> statement-breakpoint
CREATE UNIQUE INDEX automation_external_identity ON automations(external_id, id);
--> statement-breakpoint
CREATE TABLE automation_state_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT NOT NULL,
  automation_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  latest_digest TEXT NOT NULL,
  live_digest TEXT,
  deleted INTEGER NOT NULL CHECK(deleted IN (0, 1)),
  UNIQUE(target_id, id),
  FOREIGN KEY(target_id, automation_id) REFERENCES automations(external_id, id),
  FOREIGN KEY(automation_id, latest_digest) REFERENCES automation_versions(automation_id, digest),
  FOREIGN KEY(automation_id, live_digest) REFERENCES automation_versions(automation_id, digest),
  CHECK(deleted = 0 OR live_digest IS NULL)
) STRICT;
--> statement-breakpoint
CREATE TRIGGER automation_state_versions_update BEFORE UPDATE ON automation_state_versions
BEGIN SELECT RAISE(ABORT,'automation state versions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER automation_state_versions_delete BEFORE DELETE ON automation_state_versions
BEGIN SELECT RAISE(ABORT,'automation state versions are immutable'); END;
--> statement-breakpoint
CREATE TABLE change_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('check', 'automation', 'project-policy', 'git')),
  target_id TEXT NOT NULL CHECK(length(target_id) > 0),
  project TEXT,
  title TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('created', 'updated', 'removed', 'restored', 'activated', 'deactivated', 'referenced', 'committed', 'merged')),
  actor TEXT,
  task TEXT,
  minor INTEGER NOT NULL DEFAULT 0 CHECK(minor IN (0, 1)),
  before_check_seq INTEGER REFERENCES check_catalog_events(seq),
  after_check_seq INTEGER REFERENCES check_catalog_events(seq),
  before_version_id INTEGER,
  after_version_id INTEGER,
  task_version_id INTEGER REFERENCES task_value_versions(id),
  git_json TEXT CHECK(git_json IS NULL OR json_valid(git_json)),
  source_key TEXT,
  FOREIGN KEY(target_id, before_version_id) REFERENCES automation_state_versions(target_id, id),
  FOREIGN KEY(target_id, after_version_id) REFERENCES automation_state_versions(target_id, id),
  CHECK(source_key IS NULL OR kind = 'git'),
  CHECK(CASE kind
    WHEN 'check' THEN after_check_seq IS NOT NULL AND before_version_id IS NULL AND after_version_id IS NULL AND task_version_id IS NULL AND git_json IS NULL
    WHEN 'automation' THEN after_version_id IS NOT NULL AND before_check_seq IS NULL AND after_check_seq IS NULL AND task_version_id IS NULL AND git_json IS NULL
    WHEN 'project-policy' THEN task_version_id IS NOT NULL AND before_check_seq IS NULL AND after_check_seq IS NULL AND before_version_id IS NULL AND after_version_id IS NULL AND git_json IS NULL
    WHEN 'git' THEN git_json IS NOT NULL AND before_check_seq IS NULL AND after_check_seq IS NULL AND before_version_id IS NULL AND after_version_id IS NULL AND task_version_id IS NULL
  END)
) STRICT;
--> statement-breakpoint
CREATE INDEX change_history_at ON change_history(at DESC, seq DESC);
--> statement-breakpoint
CREATE INDEX change_history_target ON change_history(kind, target_id, seq DESC);
--> statement-breakpoint
CREATE INDEX change_history_task_version ON change_history(task_version_id) WHERE task_version_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX change_history_task ON change_history(task, seq DESC) WHERE task IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX change_history_source_key ON change_history(source_key) WHERE source_key IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER change_history_update BEFORE UPDATE ON change_history
BEGIN SELECT RAISE(ABORT,'change history is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER change_history_delete BEFORE DELETE ON change_history
BEGIN SELECT RAISE(ABORT,'change history is immutable'); END;
--> statement-breakpoint
-- Derived index of completed Run Git evidence file stamps; rebuildable from Run files and source_key deduplication.
CREATE TABLE run_git_observations (
  run_id INTEGER PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  snapshot TEXT NOT NULL CHECK(length(snapshot) > 0)
) STRICT;
