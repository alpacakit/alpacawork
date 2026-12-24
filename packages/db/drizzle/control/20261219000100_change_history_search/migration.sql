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
CREATE VIRTUAL TABLE change_history_search USING fts5(
  title, target_id, git_ref, git_branch,
  content='change_history_search_terms', content_rowid='seq', tokenize='trigram'
);
--> statement-breakpoint
CREATE TRIGGER change_history_search_insert AFTER INSERT ON change_history
BEGIN
  INSERT INTO change_history_search(rowid, title, target_id, git_ref, git_branch)
  SELECT seq, title, target_id, git_ref, git_branch FROM change_history_search_terms WHERE seq=NEW.seq;
END;
