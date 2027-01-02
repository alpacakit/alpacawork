-- A new workspace starts with no work rows. model_row_tree gives four to every database it reaches, and only one just
-- created holds no project yet; a workspace already in use keeps its rows.
DROP TRIGGER model_rule_versions_delete;
--> statement-breakpoint
DELETE FROM model_rule_versions WHERE NOT EXISTS (SELECT 1 FROM tasks);
--> statement-breakpoint
CREATE TRIGGER model_rule_versions_delete BEFORE DELETE ON model_rule_versions
BEGIN SELECT RAISE(ABORT,'model rule versions are immutable'); END;
