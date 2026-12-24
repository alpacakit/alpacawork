-- One table for the policy every agent follows: the global one (no project) and each project's own, a row per saved
-- text. The latest revision is the policy in effect; an empty text means none. A project's policy was a value of the
-- project's own Task, and its history pointed at the replaced value; both move here with every text they had.
CREATE TABLE policy_versions (
  id INTEGER PRIMARY KEY,
  project TEXT REFERENCES tasks(external_id) CHECK(project IS NULL OR project GLOB 'P[1-9]*'),
  revision INTEGER NOT NULL CHECK(revision > 0),
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX policy_versions_revision ON policy_versions(coalesce(project,''), revision);
--> statement-breakpoint
-- task_value_versions keeps the text a change replaced, so a change's own text is the next change's, or the current value.
CREATE TABLE policy_texts AS
WITH versions AS (
  SELECT v.id, v.task_id, v.replaced_at, v.value,
    row_number() OVER own AS place, lead(v.id) OVER own AS next_id, lead(v.value) OVER own AS next_value
  FROM task_value_versions v JOIN tasks t ON t.id = v.task_id AND t.kind = 'project'
  WHERE v.field_id = 'project_policy' WINDOW own AS (PARTITION BY v.task_id ORDER BY v.id)
), texts AS (
  SELECT v.task_id, v.place, v.id AS task_version_id, v.replaced_at AS created_at,
    CASE WHEN v.next_id IS NULL THEN c.value ELSE v.next_value END AS value
  FROM versions v LEFT JOIN task_values c ON c.task_id = v.task_id AND c.field_id = 'project_policy'
  UNION ALL
  SELECT v.task_id, 0, NULL, t.created_at, v.value FROM versions v JOIN tasks t ON t.id = v.task_id
  WHERE v.place = 1 AND v.value IS NOT NULL
  UNION ALL
  SELECT c.task_id, 0, NULL, t.created_at, c.value FROM task_values c JOIN tasks t ON t.id = c.task_id AND t.kind = 'project'
  WHERE c.field_id = 'project_policy' AND NOT EXISTS (SELECT 1 FROM versions v WHERE v.task_id = c.task_id)
)
SELECT row_number() OVER (ORDER BY t.number, x.place) AS id, t.external_id AS project,
  row_number() OVER (PARTITION BY x.task_id ORDER BY x.place) AS revision,
  coalesce(x.value ->> '$', '') AS text, x.created_at, x.task_version_id
FROM texts x JOIN tasks t ON t.id = x.task_id;
--> statement-breakpoint
INSERT INTO policy_versions(id, project, revision, text, created_at)
SELECT id, project, revision, text, created_at FROM policy_texts ORDER BY id;
--> statement-breakpoint
CREATE TRIGGER policy_versions_update BEFORE UPDATE ON policy_versions
BEGIN SELECT RAISE(ABORT,'policy versions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER policy_versions_delete BEFORE DELETE ON policy_versions
BEGIN SELECT RAISE(ABORT,'policy versions are immutable'); END;
--> statement-breakpoint
DROP TRIGGER change_history_search_insert;
--> statement-breakpoint
DROP TABLE change_history_search;
--> statement-breakpoint
DROP VIEW change_history_search_terms;
--> statement-breakpoint
CREATE TABLE change_history_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('check', 'automation', 'automation-approval', 'policy', 'model-rule', 'git')),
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
  before_policy_version_id INTEGER REFERENCES policy_versions(id),
  after_policy_version_id INTEGER REFERENCES policy_versions(id),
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
  CHECK(kind = 'policy' OR (before_policy_version_id IS NULL AND after_policy_version_id IS NULL)),
  CHECK(kind = 'model-rule' OR (before_model_version_id IS NULL AND after_model_version_id IS NULL)),
  CHECK(kind = 'git' OR (deliverable_version_id IS NULL AND deliverable_part IS NULL AND run_id IS NULL)),
  CHECK(git_branch IS NULL OR (kind = 'git' AND action = 'committed')),
  CHECK(CASE kind
    WHEN 'check' THEN after_check_seq IS NOT NULL
    WHEN 'automation' THEN after_version_id IS NOT NULL
    WHEN 'automation-approval' THEN after_approval_version_id IS NOT NULL
    WHEN 'policy' THEN after_policy_version_id IS NOT NULL
    WHEN 'model-rule' THEN after_model_version_id IS NOT NULL
    WHEN 'git' THEN reason_id IS NULL AND CASE action
      WHEN 'referenced' THEN deliverable_version_id IS NOT NULL AND deliverable_part IS NOT NULL AND run_id IS NULL
      ELSE action IN ('committed', 'created', 'merged') AND run_id IS NOT NULL
        AND deliverable_version_id IS NULL AND deliverable_part IS NULL
    END
  END)
) STRICT;
--> statement-breakpoint
-- A policy entry whose text did not move fails the check above and stops the migration.
INSERT INTO change_history_new(seq,at,kind,target_id,project,title,action,actor,task,minor,
  before_check_seq,after_check_seq,before_version_id,after_version_id,before_policy_version_id,after_policy_version_id,reason_id,
  before_model_version_id,after_model_version_id,before_approval_version_id,after_approval_version_id,
  deliverable_version_id,deliverable_part,run_id,git_branch)
SELECT h.seq,h.at,CASE h.kind WHEN 'project-policy' THEN 'policy' ELSE h.kind END,h.target_id,h.project,h.title,h.action,h.actor,h.task,h.minor,
  h.before_check_seq,h.after_check_seq,h.before_version_id,h.after_version_id,b.id,a.id,h.reason_id,
  h.before_model_version_id,h.after_model_version_id,h.before_approval_version_id,h.after_approval_version_id,
  h.deliverable_version_id,h.deliverable_part,h.run_id,h.git_branch
FROM change_history h LEFT JOIN policy_texts a ON a.task_version_id = h.task_version_id
  LEFT JOIN policy_texts b ON b.project = a.project AND b.revision = a.revision - 1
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
CREATE UNIQUE INDEX change_history_policy_version ON change_history(after_policy_version_id) WHERE after_policy_version_id IS NOT NULL;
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
--> statement-breakpoint
DROP TABLE policy_texts;
--> statement-breakpoint
DELETE FROM task_values WHERE field_id = 'project_policy';
--> statement-breakpoint
DROP TRIGGER task_value_versions_delete;
--> statement-breakpoint
DELETE FROM task_value_versions WHERE field_id = 'project_policy';
--> statement-breakpoint
CREATE TRIGGER task_value_versions_delete BEFORE DELETE ON task_value_versions
BEGIN SELECT RAISE(ABORT,'a value version is fixed as written'); END;
--> statement-breakpoint
DELETE FROM field_defs WHERE id = 'project_policy';
