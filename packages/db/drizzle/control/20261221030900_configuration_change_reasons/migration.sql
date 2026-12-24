-- Keep existing model-version IDs and legacy reasons. New versions resolve their reason from the history effect.
CREATE TABLE model_rule_versions_new (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('order', 'policy')),
  project TEXT REFERENCES tasks(external_id) CHECK (project IS NULL OR project GLOB 'P[1-9]*'),
  role TEXT CHECK (role IN ('owner', 'make', 'review', 'coordinator', '*')),
  work TEXT,
  target TEXT CHECK (target IS NULL OR json_valid(target)),
  version INTEGER NOT NULL CHECK (version > 0),
  content TEXT NOT NULL CHECK (json_valid(content)),
  state TEXT NOT NULL CHECK (state IN ('normal', 'trial', 'temporary')),
  expires_at TEXT,
  return_version INTEGER CHECK (return_version > 0 AND return_version < version),
  trial TEXT CHECK (trial IS NULL OR json_valid(trial)),
  origin TEXT NOT NULL CHECK (origin IN ('user', 'approved', 'automatic')),
  reason TEXT,
  change_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK ((kind = 'order' AND role IS NOT NULL AND work IS NOT NULL) OR
         (kind = 'policy' AND role IS NULL AND work IS NULL AND target IS NULL)),
  CHECK ((state = 'normal' AND expires_at IS NULL AND return_version IS NULL AND trial IS NULL) OR
         (state <> 'normal' AND expires_at IS NOT NULL AND expires_at > created_at AND
          (state = 'trial') = (trial IS NOT NULL)))
) STRICT;
--> statement-breakpoint
INSERT INTO model_rule_versions_new(id, kind, project, role, work, target, version, content, state, expires_at, return_version, trial, origin, reason, change_id, created_at)
SELECT id, kind, project, role, work, target, version, content, state, expires_at, return_version, trial, origin, reason, change_id, created_at FROM model_rule_versions;
--> statement-breakpoint
DROP TABLE model_rule_versions;
--> statement-breakpoint
ALTER TABLE model_rule_versions_new RENAME TO model_rule_versions;
--> statement-breakpoint
CREATE UNIQUE INDEX model_rule_versions_key ON model_rule_versions
  (kind, coalesce(project, ''), coalesce(role, ''), coalesce(work, ''), coalesce(target, ''), version);
--> statement-breakpoint
CREATE INDEX model_rule_versions_project ON model_rule_versions (project);
--> statement-breakpoint
CREATE TRIGGER model_rule_versions_update BEFORE UPDATE ON model_rule_versions
  BEGIN SELECT RAISE(ABORT, 'model rule versions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER model_rule_versions_delete BEFORE DELETE ON model_rule_versions
  BEGIN SELECT RAISE(ABORT, 'model rule versions are immutable'); END;
--> statement-breakpoint
CREATE TABLE change_operations (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(length(kind) > 0)
) STRICT;
--> statement-breakpoint
CREATE TABLE change_reasons (
  id INTEGER PRIMARY KEY,
  operation_id INTEGER NOT NULL REFERENCES change_operations(id),
  source TEXT NOT NULL CHECK(source IN ('user', 'system')),
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 1000)
) STRICT;
--> statement-breakpoint
CREATE INDEX change_reasons_operation ON change_reasons(operation_id);
--> statement-breakpoint
CREATE TRIGGER change_operations_update BEFORE UPDATE ON change_operations
BEGIN SELECT RAISE(ABORT,'change operations are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER change_operations_delete BEFORE DELETE ON change_operations
BEGIN SELECT RAISE(ABORT,'change operations are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER change_reasons_update BEFORE UPDATE ON change_reasons
BEGIN SELECT RAISE(ABORT,'change reasons are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER change_reasons_delete BEFORE DELETE ON change_reasons
BEGIN SELECT RAISE(ABORT,'change reasons are immutable'); END;
--> statement-breakpoint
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
    WHEN 'model-rule' THEN after_model_version_id IS NOT NULL AND reason_id IS NOT NULL
      AND before_check_seq IS NULL AND after_check_seq IS NULL AND before_version_id IS NULL
      AND after_version_id IS NULL AND task_version_id IS NULL AND git_json IS NULL
    WHEN 'git' THEN git_json IS NOT NULL AND before_check_seq IS NULL AND after_check_seq IS NULL AND before_version_id IS NULL AND after_version_id IS NULL AND task_version_id IS NULL
  END)
) STRICT;
--> statement-breakpoint
INSERT INTO change_history_new(seq, at, kind, target_id, project, title, action, actor, task, minor,
  before_check_seq, after_check_seq, before_version_id, after_version_id, task_version_id, git_json, source_key)
SELECT seq, at, kind, target_id, project, title, action, actor, task, minor,
  before_check_seq, after_check_seq, before_version_id, after_version_id, task_version_id, git_json, source_key
FROM change_history ORDER BY seq;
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
-- Existing rows retain their original facts. Every subsequent configuration change must have a reason.
CREATE TRIGGER change_history_requires_reason BEFORE INSERT ON change_history
WHEN NEW.kind <> 'git' AND NEW.reason_id IS NULL
BEGIN SELECT RAISE(ABORT,'configuration history requires a change reason'); END;
--> statement-breakpoint
-- A save has a reservation and, after review, may have a matching final receipt.
-- A reservation occupied by an unrelated operation has no reliable owner to infer.
CREATE TEMP TABLE configuration_operation_id_check (valid INTEGER NOT NULL CHECK(valid=1));
--> statement-breakpoint
INSERT INTO configuration_operation_id_check
SELECT NOT EXISTS (
  SELECT 1 FROM automation_save_requests a
  WHERE EXISTS (SELECT 1 FROM file_operations f WHERE f.op_id=a.op_id)
     OR EXISTS (
       SELECT 1 FROM cli_operations c
       WHERE c.op_id=a.op_id AND (c.operation NOT IN ('automation/new','automation/save') OR c.fingerprint<>a.fingerprint)
     )
);
--> statement-breakpoint
DROP TABLE configuration_operation_id_check;
