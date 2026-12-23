-- A Git entry points at the one record it came from, a deliverable part or a Run, in place of a copy of it.
-- Its target is the commit's SHA or the pull request's address; kind, link and status are read from the source.
DROP TRIGGER change_history_search_insert;
--> statement-breakpoint
DROP TABLE change_history_search;
--> statement-breakpoint
DROP VIEW change_history_search_terms;
--> statement-breakpoint
CREATE TABLE change_history_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('check', 'automation', 'automation-approval', 'project-policy', 'model-rule', 'git')),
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
  reason_id INTEGER REFERENCES change_reasons(id),
  before_model_version_id INTEGER REFERENCES model_rule_versions(id),
  after_model_version_id INTEGER REFERENCES model_rule_versions(id),
  before_approval_version_id INTEGER,
  after_approval_version_id INTEGER,
  deliverable_version_id INTEGER,
  deliverable_part TEXT,
  run_id INTEGER REFERENCES runs(id),
  git_branch TEXT,
  FOREIGN KEY(target_id, before_version_id) REFERENCES automation_state_versions(target_id, id),
  FOREIGN KEY(target_id, after_version_id) REFERENCES automation_state_versions(target_id, id),
  FOREIGN KEY(target_id, before_approval_version_id) REFERENCES automation_approval_versions(target_id, id),
  FOREIGN KEY(target_id, after_approval_version_id) REFERENCES automation_approval_versions(target_id, id),
  FOREIGN KEY(deliverable_version_id, deliverable_part) REFERENCES version_parts(version_id, label),
  CHECK(kind = 'check' OR (before_check_seq IS NULL AND after_check_seq IS NULL)),
  CHECK(kind = 'automation' OR (before_version_id IS NULL AND after_version_id IS NULL)),
  CHECK(kind = 'automation-approval' OR (before_approval_version_id IS NULL AND after_approval_version_id IS NULL)),
  CHECK(kind = 'project-policy' OR task_version_id IS NULL),
  CHECK(kind = 'model-rule' OR (before_model_version_id IS NULL AND after_model_version_id IS NULL)),
  CHECK(kind = 'git' OR (deliverable_version_id IS NULL AND deliverable_part IS NULL AND run_id IS NULL)),
  CHECK(git_branch IS NULL OR (kind = 'git' AND action = 'committed')),
  CHECK(CASE kind
    WHEN 'check' THEN after_check_seq IS NOT NULL
    WHEN 'automation' THEN after_version_id IS NOT NULL
    WHEN 'automation-approval' THEN after_approval_version_id IS NOT NULL
    WHEN 'project-policy' THEN task_version_id IS NOT NULL
    WHEN 'model-rule' THEN after_model_version_id IS NOT NULL
    WHEN 'git' THEN reason_id IS NULL AND CASE action
      WHEN 'referenced' THEN deliverable_version_id IS NOT NULL AND deliverable_part IS NOT NULL AND run_id IS NULL
      ELSE action IN ('committed', 'created', 'merged') AND run_id IS NOT NULL
        AND deliverable_version_id IS NULL AND deliverable_part IS NULL
    END
  END)
) STRICT;
--> statement-breakpoint
-- A Git entry that names neither a saved part nor a Run fails the checks above and stops the migration.
INSERT INTO change_history_new(seq,at,kind,target_id,project,title,action,actor,task,minor,
  before_check_seq,after_check_seq,before_version_id,after_version_id,task_version_id,reason_id,
  before_model_version_id,after_model_version_id,before_approval_version_id,after_approval_version_id,
  deliverable_version_id,deliverable_part,run_id,git_branch)
SELECT h.seq,h.at,h.kind,coalesce(h.git_json->>'$.ref',h.target_id),h.project,h.title,h.action,h.actor,h.task,h.minor,
  h.before_check_seq,h.after_check_seq,h.before_version_id,h.after_version_id,h.task_version_id,h.reason_id,
  h.before_model_version_id,h.after_model_version_id,h.before_approval_version_id,h.after_approval_version_id,
  v.id,h.git_json->>'$.part',
  -- run-git:R<number>:<action>:<reference>
  CAST(substr(h.source_key,length('run-git:R')+1) AS INTEGER),h.git_json->>'$.branch'
FROM change_history h LEFT JOIN deliverable_versions v
  ON v.deliverable_id=CAST(substr(h.git_json->>'$.deliverable',2) AS INTEGER) AND v.number=h.git_json->>'$.version'
ORDER BY h.seq;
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
CREATE UNIQUE INDEX change_history_run_git ON change_history(run_id, action, target_id) WHERE run_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX change_history_deliverable_git ON change_history(deliverable_version_id, deliverable_part)
  WHERE deliverable_version_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX change_history_project_timeline ON change_history(project, at DESC, seq DESC);
--> statement-breakpoint
CREATE INDEX change_history_kind_timeline ON change_history(kind, at DESC, seq DESC);
--> statement-breakpoint
CREATE INDEX change_history_target_timeline ON change_history(kind, target_id, at DESC, seq DESC);
--> statement-breakpoint
CREATE INDEX change_history_project_kind_timeline ON change_history(project, kind, at DESC, seq DESC);
--> statement-breakpoint
CREATE INDEX change_history_reason ON change_history(reason_id) WHERE reason_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX change_history_model_version ON change_history(after_model_version_id) WHERE after_model_version_id IS NOT NULL;
--> statement-breakpoint
CREATE VIEW change_history_search_terms AS
SELECT seq, title, target_id, git_branch FROM change_history;
--> statement-breakpoint
CREATE VIRTUAL TABLE change_history_search USING fts5(
  title, target_id, git_branch,
  content='change_history_search_terms', content_rowid='seq', tokenize='trigram'
);
--> statement-breakpoint
INSERT INTO change_history_search(change_history_search) VALUES('rebuild');
--> statement-breakpoint
CREATE TRIGGER change_history_search_insert AFTER INSERT ON change_history
BEGIN
  INSERT INTO change_history_search(rowid, title, target_id, git_branch)
  VALUES (NEW.seq, NEW.title, NEW.target_id, NEW.git_branch);
END;
--> statement-breakpoint
CREATE TRIGGER change_history_update BEFORE UPDATE ON change_history
BEGIN SELECT RAISE(ABORT,'change history is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER change_history_delete BEFORE DELETE ON change_history
BEGIN SELECT RAISE(ABORT,'change history is immutable'); END;
