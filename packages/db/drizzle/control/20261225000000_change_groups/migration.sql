-- The change history also holds what changes in files: a skill or a watched file or folder (one row per day), and what a
-- work copy has not committed yet. Those rows follow the files, so they are rewritten. A commit
-- found in a work copy has no Run behind it until the Run that made it records it. Every other row stays as written.
-- A group names what a reader wants to see together.
DROP TRIGGER change_history_search_insert;
--> statement-breakpoint
DROP TABLE change_history_search;
--> statement-breakpoint
DROP VIEW change_history_search_terms;
--> statement-breakpoint
CREATE TABLE change_history_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('check', 'automation', 'automation-approval', 'policy', 'model-rule', 'skill', 'file', 'git')),
  target_id TEXT NOT NULL CHECK(length(target_id) > 0),
  project TEXT,
  title TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('created', 'updated', 'removed', 'restored', 'activated', 'deactivated', 'referenced', 'committed', 'merged', 'uncommitted')),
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
  work_copy TEXT,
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
  CHECK(work_copy IS NULL OR (kind = 'git' AND action IN ('committed', 'uncommitted'))),
  CHECK(CASE kind
    WHEN 'check' THEN after_check_seq IS NOT NULL
    WHEN 'automation' THEN after_version_id IS NOT NULL
    WHEN 'automation-approval' THEN after_approval_version_id IS NOT NULL
    WHEN 'policy' THEN after_policy_version_id IS NOT NULL
    WHEN 'model-rule' THEN after_model_version_id IS NOT NULL
    WHEN 'skill' THEN reason_id IS NULL AND action IN ('created', 'updated', 'removed')
    WHEN 'file' THEN reason_id IS NULL AND action IN ('created', 'updated', 'removed')
    WHEN 'git' THEN reason_id IS NULL AND CASE action
      WHEN 'referenced' THEN deliverable_version_id IS NOT NULL AND deliverable_part IS NOT NULL AND run_id IS NULL
      WHEN 'uncommitted' THEN work_copy IS NOT NULL AND deliverable_version_id IS NULL AND deliverable_part IS NULL AND run_id IS NULL
      ELSE action IN ('committed', 'created', 'merged') AND deliverable_version_id IS NULL AND deliverable_part IS NULL
        AND (run_id IS NOT NULL OR (action = 'committed' AND work_copy IS NOT NULL))
    END
  END)
) STRICT;
--> statement-breakpoint
INSERT INTO change_history_new(seq,at,kind,target_id,project,title,action,actor,task,minor,before_check_seq,after_check_seq,before_version_id,after_version_id,before_policy_version_id,after_policy_version_id,reason_id,before_model_version_id,after_model_version_id,before_approval_version_id,after_approval_version_id,deliverable_version_id,deliverable_part,run_id,git_branch)
SELECT seq,at,kind,target_id,project,title,action,actor,task,minor,before_check_seq,after_check_seq,before_version_id,after_version_id,before_policy_version_id,after_policy_version_id,reason_id,before_model_version_id,after_model_version_id,before_approval_version_id,after_approval_version_id,deliverable_version_id,deliverable_part,run_id,git_branch FROM change_history ORDER BY seq;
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
CREATE TRIGGER change_history_search_delete AFTER DELETE ON change_history
BEGIN
  INSERT INTO change_history_search(change_history_search, rowid, title, target_id, git_branch)
  VALUES ('delete', OLD.seq, OLD.title, OLD.target_id, OLD.git_branch);
END;
--> statement-breakpoint
CREATE TRIGGER change_history_search_update AFTER UPDATE OF git_branch ON change_history
WHEN NEW.git_branch IS NOT OLD.git_branch
BEGIN
  INSERT INTO change_history_search(change_history_search, rowid, title, target_id, git_branch)
  VALUES ('delete', OLD.seq, OLD.title, OLD.target_id, OLD.git_branch);
  INSERT INTO change_history_search(rowid, title, target_id, git_branch)
  VALUES (NEW.seq, NEW.title, NEW.target_id, NEW.git_branch);
END;
--> statement-breakpoint
CREATE TRIGGER change_history_update BEFORE UPDATE ON change_history
WHEN (OLD.kind NOT IN ('skill', 'file') AND OLD.action <> 'uncommitted'
    AND NOT (OLD.action = 'committed' AND OLD.run_id IS NULL AND OLD.work_copy IS NOT NULL))
  OR NEW.seq <> OLD.seq OR NEW.title <> OLD.title OR NEW.target_id <> OLD.target_id
BEGIN SELECT RAISE(ABORT,'change history is immutable'); END;
--> statement-breakpoint
-- A commit goes when an amended one replaces it.
CREATE TRIGGER change_history_delete BEFORE DELETE ON change_history
WHEN OLD.kind NOT IN ('skill', 'file') AND OLD.action NOT IN ('uncommitted', 'committed')
BEGIN SELECT RAISE(ABORT,'change history is immutable'); END;
--> statement-breakpoint
CREATE UNIQUE INDEX change_history_uncommitted ON change_history(target_id) WHERE action = 'uncommitted';
--> statement-breakpoint
CREATE INDEX change_history_commit ON change_history(substr(target_id, 1, 7)) WHERE action = 'committed';
--> statement-breakpoint
-- records: which of alpacawork's own records it shows; paths: files and folders as entered. The built-in one has no name.
CREATE TABLE change_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT CHECK(name IS NULL OR length(name) > 0),
  records TEXT NOT NULL CHECK(json_valid(records)),
  paths TEXT NOT NULL CHECK(json_valid(paths)),
  widget INTEGER NOT NULL CHECK(widget IN (0, 1)),
  seen_at INTEGER NOT NULL
) STRICT;
--> statement-breakpoint
INSERT INTO change_groups(name, records, paths, widget, seen_at)
VALUES (NULL, '["policy","check","automation","model-rule","skill","instructions"]', '[]', 1, CAST(unixepoch('subsec') * 1000 AS INTEGER));
--> statement-breakpoint
-- A place watched for a group, by the path its files are known by, and since when.
CREATE TABLE change_places (path TEXT PRIMARY KEY, since INTEGER NOT NULL) STRICT, WITHOUT ROWID;
--> statement-breakpoint
-- What each watched file outside Git held when last looked at.
CREATE TABLE change_place_files (path TEXT PRIMARY KEY, digest TEXT NOT NULL) STRICT, WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX change_place_files_digest ON change_place_files(digest);
--> statement-breakpoint
CREATE TABLE change_contents (digest TEXT PRIMARY KEY, body BLOB NOT NULL) STRICT;
--> statement-breakpoint
-- The files a rewritten row is about. Outside Git, what each held before the day's first change and holds now.
CREATE TABLE change_files (
  seq INTEGER NOT NULL REFERENCES change_history(seq) ON DELETE CASCADE,
  path TEXT NOT NULL,
  before_digest TEXT,
  after_digest TEXT,
  PRIMARY KEY(seq, path)
) STRICT, WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX change_files_before ON change_files(before_digest) WHERE before_digest IS NOT NULL;
--> statement-breakpoint
CREATE INDEX change_files_after ON change_files(after_digest) WHERE after_digest IS NOT NULL;
--> statement-breakpoint
-- Who changed a rewritten row's files, and when: one stretch per writer.
CREATE TABLE change_times (
  seq INTEGER NOT NULL REFERENCES change_history(seq) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  at INTEGER NOT NULL,
  actor TEXT,
  task TEXT,
  PRIMARY KEY(seq, started_at)
) STRICT, WITHOUT ROWID;
--> statement-breakpoint
-- A work copy's last read commit log line, and what it had not committed in each place when last looked at.
CREATE TABLE change_copies (copy TEXT PRIMARY KEY, log_line TEXT) STRICT, WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE change_copy_places (copy TEXT NOT NULL, place TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY(copy, place)) STRICT, WITHOUT ROWID;
--> statement-breakpoint
-- The commit a recorded reference (a short SHA or a pull request's address) stands for in a local repository.
CREATE TABLE git_refs (ref TEXT PRIMARY KEY, repo TEXT NOT NULL, sha TEXT NOT NULL, patch_id TEXT, replaced_by TEXT) STRICT, WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX git_refs_patch ON git_refs(patch_id) WHERE patch_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE git_ref_files (ref TEXT NOT NULL REFERENCES git_refs(ref) ON DELETE CASCADE, path TEXT NOT NULL, PRIMARY KEY(ref, path)) STRICT, WITHOUT ROWID;
