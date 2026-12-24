-- The application validates the reason using the authorized caller before writing history.
DROP VIEW change_history_search_terms;
--> statement-breakpoint
CREATE TABLE change_history_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('check', 'automation', 'project-policy', 'model-rule', 'git')),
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
  reason_id INTEGER REFERENCES change_reasons(id),
  before_model_version_id INTEGER REFERENCES model_rule_versions(id),
  after_model_version_id INTEGER REFERENCES model_rule_versions(id),
  CHECK(kind = 'model-rule' OR (before_model_version_id IS NULL AND after_model_version_id IS NULL)),
  CHECK(kind <> 'git' OR reason_id IS NULL),
  FOREIGN KEY(target_id, before_version_id) REFERENCES automation_state_versions(target_id, id),
  FOREIGN KEY(target_id, after_version_id) REFERENCES automation_state_versions(target_id, id),
  CHECK(source_key IS NULL OR kind = 'git'),
  CHECK(CASE kind
    WHEN 'check' THEN after_check_seq IS NOT NULL AND before_version_id IS NULL AND after_version_id IS NULL AND task_version_id IS NULL AND git_json IS NULL
    WHEN 'automation' THEN after_version_id IS NOT NULL AND before_check_seq IS NULL AND after_check_seq IS NULL AND task_version_id IS NULL AND git_json IS NULL
    WHEN 'project-policy' THEN task_version_id IS NOT NULL AND before_check_seq IS NULL AND after_check_seq IS NULL AND before_version_id IS NULL AND after_version_id IS NULL AND git_json IS NULL
    WHEN 'model-rule' THEN after_model_version_id IS NOT NULL
      AND before_check_seq IS NULL AND after_check_seq IS NULL AND before_version_id IS NULL
      AND after_version_id IS NULL AND task_version_id IS NULL AND git_json IS NULL
    WHEN 'git' THEN git_json IS NOT NULL AND before_check_seq IS NULL AND after_check_seq IS NULL AND before_version_id IS NULL AND after_version_id IS NULL AND task_version_id IS NULL
  END)
) STRICT;
--> statement-breakpoint
INSERT INTO change_history_new
SELECT * FROM change_history ORDER BY seq;
--> statement-breakpoint
DROP TABLE change_history;
--> statement-breakpoint
ALTER TABLE change_history_new RENAME TO change_history;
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
-- The timeline can receive observations of earlier Git operations after new settings have been saved.
CREATE INDEX change_history_project_timeline ON change_history(project, at DESC, seq DESC);
--> statement-breakpoint
CREATE INDEX change_history_kind_timeline ON change_history(kind, at DESC, seq DESC);
--> statement-breakpoint
CREATE INDEX change_history_target_timeline ON change_history(kind, target_id, at DESC, seq DESC);
--> statement-breakpoint
-- Search only the labels and references already present in the timeline. The index is rebuildable from this view.
CREATE VIEW change_history_search_terms AS
SELECT seq, title, target_id, json_extract(git_json, '$.ref') AS git_ref,
       json_extract(git_json, '$.branch') AS git_branch
FROM change_history;
--> statement-breakpoint
CREATE TRIGGER change_history_search_insert AFTER INSERT ON change_history
BEGIN
  INSERT INTO change_history_search(rowid, title, target_id, git_ref, git_branch)
  SELECT seq, title, target_id, git_ref, git_branch FROM change_history_search_terms WHERE seq=NEW.seq;
END;
--> statement-breakpoint
CREATE INDEX change_history_project_kind_timeline ON change_history(project, kind, at DESC, seq DESC);
--> statement-breakpoint
CREATE INDEX change_history_reason ON change_history(reason_id) WHERE reason_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX change_history_model_version ON change_history(after_model_version_id) WHERE after_model_version_id IS NOT NULL;
--> statement-breakpoint
