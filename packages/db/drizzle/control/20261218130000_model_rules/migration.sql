CREATE TABLE model_rule_versions (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('order', 'policy')),
    project TEXT,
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
    reason TEXT NOT NULL,
    change_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    CHECK ((kind = 'order' AND role IS NOT NULL AND work IS NOT NULL) OR
           (kind = 'policy' AND role IS NULL AND work IS NULL AND target IS NULL)),
    CHECK ((state = 'normal' AND expires_at IS NULL AND return_version IS NULL AND trial IS NULL) OR
           (state <> 'normal' AND expires_at IS NOT NULL AND expires_at > created_at AND
            (state = 'trial') = (trial IS NOT NULL)))
  ) STRICT;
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
INSERT INTO model_rule_versions (kind, version, content, state, origin, reason, change_id, created_at)
    VALUES ('policy', 1, '{"exclude":[],"efforts":[],"works":["調べ物","設計","実装","文章","簡単な作業","ブラウザ"]}',
      'normal', 'automatic', 'Initial work types', 'initial-model-rules', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
--> statement-breakpoint
ALTER TABLE requests ADD COLUMN model_pick TEXT CHECK (model_pick IS NULL OR json_valid(model_pick));
--> statement-breakpoint
ALTER TABLE placements ADD COLUMN model_pick TEXT CHECK (model_pick IS NULL OR json_valid(model_pick));
--> statement-breakpoint
DROP TRIGGER record_changes_placements_u;
--> statement-breakpoint
CREATE TRIGGER record_changes_placements_u AFTER UPDATE ON placements WHEN OLD.rowid IS NOT NEW.rowid OR OLD.task_id IS NOT NEW.task_id OR OLD.id IS NOT NEW.id OR OLD.started_at IS NOT NEW.started_at OR OLD.agent_id IS NOT NEW.agent_id OR OLD.ai_prefix IS NOT NEW.ai_prefix OR OLD.ended_at IS NOT NEW.ended_at OR OLD.profile_key IS NOT NEW.profile_key OR OLD.responsible IS NOT NEW.responsible OR OLD.revision IS NOT NEW.revision OR OLD.model_pick IS NOT NEW.model_pick BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('placements', CASE WHEN OLD.id IS NOT NEW.id OR OLD.started_at IS NOT NEW.started_at THEN 'X' ELSE 'U' END, OLD.id, NEW.id, OLD.task_id, NEW.task_id); END;
--> statement-breakpoint
DROP TRIGGER record_changes_requests_u;
--> statement-breakpoint
CREATE TRIGGER record_changes_requests_u AFTER UPDATE ON requests WHEN OLD.rowid IS NOT NEW.rowid OR OLD.task_id IS NOT NEW.task_id OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.id IS NOT NEW.id OR OLD.about_run_id IS NOT NEW.about_run_id OR OLD.answers_question IS NOT NEW.answers_question OR OLD.author IS NOT NEW.author OR OLD.body IS NOT NEW.body OR OLD.head_run_id IS NOT NEW.head_run_id OR OLD.mode IS NOT NEW.mode OR OLD.placement_id IS NOT NEW.placement_id OR OLD.placement_revision IS NOT NEW.placement_revision OR OLD.purpose IS NOT NEW.purpose OR OLD.reason IS NOT NEW.reason OR OLD.reply_to IS NOT NEW.reply_to OR OLD.submitted_at IS NOT NEW.submitted_at OR OLD.task_hash IS NOT NEW.task_hash OR OLD.wait_cycle_id IS NOT NEW.wait_cycle_id OR OLD.delivery_state IS NOT NEW.delivery_state OR OLD.coordinator_files_expired_at IS NOT NEW.coordinator_files_expired_at OR OLD.coordinator_tasks_set IS NOT NEW.coordinator_tasks_set OR OLD.coordinator_input IS NOT NEW.coordinator_input OR OLD.coordinator_turn_no IS NOT NEW.coordinator_turn_no OR OLD.ai_stack IS NOT NEW.ai_stack OR OLD.ai_explicit IS NOT NEW.ai_explicit OR OLD.ai_prefix IS NOT NEW.ai_prefix OR OLD.model_pick IS NOT NEW.model_pick BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('requests', CASE WHEN OLD.rowid IS NOT NEW.rowid OR OLD.id IS NOT NEW.id OR OLD.about_run_id IS NOT NEW.about_run_id OR OLD.answers_question IS NOT NEW.answers_question OR OLD.author IS NOT NEW.author OR OLD.body IS NOT NEW.body OR OLD.head_run_id IS NOT NEW.head_run_id OR OLD.mode IS NOT NEW.mode OR OLD.placement_id IS NOT NEW.placement_id OR OLD.placement_revision IS NOT NEW.placement_revision OR OLD.purpose IS NOT NEW.purpose OR OLD.reason IS NOT NEW.reason OR OLD.reply_to IS NOT NEW.reply_to OR OLD.submitted_at IS NOT NEW.submitted_at OR OLD.task_hash IS NOT NEW.task_hash OR OLD.wait_cycle_id IS NOT NEW.wait_cycle_id OR OLD.model_pick IS NOT NEW.model_pick THEN 'X' ELSE 'U' END, OLD.id, NEW.id, json_array(OLD.task_id, OLD.conversation_id), json_array(NEW.task_id, NEW.conversation_id)); END;
--> statement-breakpoint
DROP TRIGGER requests_immutable;
--> statement-breakpoint
CREATE TRIGGER requests_immutable BEFORE UPDATE ON requests WHEN
  NEW.id IS NOT OLD.id OR NEW.task_id IS NOT OLD.task_id OR NEW.placement_id IS NOT OLD.placement_id
  OR NEW.placement_revision IS NOT OLD.placement_revision OR NEW.task_hash IS NOT OLD.task_hash
  OR NEW.conversation_id IS NOT OLD.conversation_id OR NEW.wait_cycle_id IS NOT OLD.wait_cycle_id
  OR NEW.reply_to IS NOT OLD.reply_to OR NEW.head_run_id IS NOT OLD.head_run_id OR NEW.mode IS NOT OLD.mode OR NEW.body IS NOT OLD.body
  OR NEW.answers_question IS NOT OLD.answers_question
  OR NEW.about_run_id IS NOT OLD.about_run_id OR NEW.purpose IS NOT OLD.purpose OR NEW.author IS NOT OLD.author OR NEW.submitted_at IS NOT OLD.submitted_at
  OR NEW.reason IS NOT OLD.reason OR NEW.model_pick IS NOT OLD.model_pick
BEGIN SELECT RAISE(ABORT,'request ownership is immutable'); END;
