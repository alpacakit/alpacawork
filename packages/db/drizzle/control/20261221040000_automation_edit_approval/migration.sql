-- Add hierarchical automation edit approval settings (global, project, individual automation),
-- record approval changes, and remove AI automatic review storage and run kind.
ALTER TABLE "automations" ADD COLUMN edit_approval TEXT
  CHECK(edit_approval IS NULL OR edit_approval IN ('manual','auto'));
--> statement-breakpoint
CREATE TABLE "automation_approval_settings" (
  scope TEXT PRIMARY KEY,
  project_task_id TEXT UNIQUE REFERENCES tasks(id),
  edit_approval TEXT NOT NULL CHECK(edit_approval IN ('manual','auto')),
  updated_at TEXT NOT NULL,
  CHECK((scope = 'global' AND project_task_id IS NULL) OR (scope = project_task_id AND project_task_id IS NOT NULL))
) STRICT;
--> statement-breakpoint
DROP INDEX automation_change_version;
--> statement-breakpoint
DROP INDEX automation_change_message;
--> statement-breakpoint
DROP INDEX automation_change_enabled;
--> statement-breakpoint
ALTER TABLE "automation_changes" RENAME TO automation_changes_previous;
--> statement-breakpoint
CREATE TABLE "automation_changes" (
  automation_id TEXT NOT NULL REFERENCES automations(id),
  revision INTEGER NOT NULL CHECK(revision>0),
  kind TEXT NOT NULL CHECK(kind IN ('created','saved','enabled','disabled','restored','deleted','renamed','hook_created','hook_rotated','hook_deleted','approval_changed')),
  actor TEXT NOT NULL CHECK(actor IN ('human','coordinator','system','automation')),
  digest TEXT NOT NULL,
  acknowledgement TEXT CHECK(acknowledgement IS NULL OR json_valid(acknowledgement)),
  message_id TEXT REFERENCES requests(id),
  badge_match TEXT CHECK(badge_match IN ('match','mismatch','no_badge')),
  at TEXT NOT NULL,
  CHECK((kind='created')=(revision=1)),
  CHECK((message_id IS NULL)=(badge_match IS NULL)),
  FOREIGN KEY(automation_id,digest) REFERENCES automation_versions(automation_id,digest),
  PRIMARY KEY(automation_id,revision)
) STRICT;
--> statement-breakpoint
INSERT INTO automation_changes(automation_id,revision,kind,actor,digest,acknowledgement,message_id,badge_match,at)
SELECT automation_id,revision,kind,actor,digest,acknowledgement,message_id,badge_match,at FROM automation_changes_previous;
--> statement-breakpoint
DROP TABLE automation_changes_previous;
--> statement-breakpoint
CREATE INDEX automation_change_version ON automation_changes(automation_id,digest,revision) WHERE kind IN ('created','saved');
--> statement-breakpoint
CREATE INDEX automation_change_message ON automation_changes(message_id) WHERE message_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_change_enabled ON automation_changes(automation_id) WHERE kind='enabled';
--> statement-breakpoint
ALTER TABLE "automation_versions" DROP COLUMN review;
--> statement-breakpoint
DROP TABLE "automation_save_requests";
--> statement-breakpoint
DELETE FROM "run_inputs" WHERE instruction_run_no IN (
  SELECT id FROM "runs" WHERE json_extract(record,'$.automation.kind') IS 'review'
) OR attempt_id IN (
  SELECT attempt_id FROM "run_attempts" WHERE run_no IN (
    SELECT id FROM "runs" WHERE json_extract(record,'$.automation.kind') IS 'review'
  )
);
--> statement-breakpoint
DELETE FROM "run_commands" WHERE instruction_run_no IN (
  SELECT id FROM "runs" WHERE json_extract(record,'$.automation.kind') IS 'review'
);
--> statement-breakpoint
DELETE FROM "run_attempts" WHERE run_no IN (
  SELECT id FROM "runs" WHERE json_extract(record,'$.automation.kind') IS 'review'
);
--> statement-breakpoint
DELETE FROM "run_usage_observations" WHERE run_no IN (
  SELECT id FROM "runs" WHERE json_extract(record,'$.automation.kind') IS 'review'
);
--> statement-breakpoint
DELETE FROM "analysis_run_skills" WHERE run_id IN (
  SELECT id FROM "runs" WHERE json_extract(record,'$.automation.kind') IS 'review'
);
--> statement-breakpoint
DELETE FROM "run_git_observations" WHERE run_id IN (
  SELECT id FROM "runs" WHERE json_extract(record,'$.automation.kind') IS 'review'
);
--> statement-breakpoint
DROP TRIGGER "task_log_references";
--> statement-breakpoint
DROP TRIGGER "requests_head_insert";
--> statement-breakpoint
DROP TRIGGER "returns_insert";
--> statement-breakpoint
CREATE TABLE "runs_new" (
  id INTEGER PRIMARY KEY CHECK(id > 0),
  record TEXT NOT NULL CHECK(json_valid(record)), prompt TEXT NOT NULL DEFAULT '',
  result TEXT, result_state TEXT NOT NULL DEFAULT 'pending'
    CHECK(result_state IN ('present','pending','missing','too_large','unreadable')),
  state TEXT GENERATED ALWAYS AS (json_extract(record,'$.state')) STORED,
  session_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.session.id')) STORED,
  caller_run TEXT GENERATED ALWAYS AS (json_extract(record,'$.caller.run')) STORED,
  task_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.task')) VIRTUAL REFERENCES tasks(external_id),
  placement_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.placementId')) VIRTUAL REFERENCES placements(id),
  request_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.requestId')) VIRTUAL REFERENCES requests(id),
  resumes_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.resumes')) VIRTUAL,
  into_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.into')) VIRTUAL,
  conversation_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.conversationId')) VIRTUAL,
  attempt INTEGER GENERATED ALWAYS AS (coalesce(json_extract(record,'$.attempt'),0)) VIRTUAL,
  automation_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.automation.automationId')) VIRTUAL,
  automation_run_number INTEGER GENERATED ALWAYS AS (json_extract(record,'$.automation.runNumber')) VIRTUAL,
  automation_preview_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.automation.previewId')) VIRTUAL,
  automation_operation_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.automation.operationId')) VIRTUAL,
  UNIQUE(task_id,id),
  UNIQUE(request_id,attempt),
  CHECK(attempt >= 0),
  CHECK(json_extract(record,'$.id') IS ('R' || id)),
  CHECK(
    (json_type(record,'$.role') IS 'text' AND json_extract(record,'$.role') IN ('owner','worker')
      AND task_id IS NOT NULL AND placement_id IS NOT NULL AND request_id IS NOT NULL
      AND conversation_id IS NULL
      AND json_extract(record,'$.automation') IS NULL
      AND automation_id IS NULL AND automation_run_number IS NULL AND automation_preview_id IS NULL AND automation_operation_id IS NULL)
    OR
    (json_extract(record,'$.role') IS 'coordinator'
      AND task_id IS NULL AND placement_id IS NULL AND caller_run IS NULL AND request_id IS NOT NULL
      AND conversation_id IS NOT NULL
      AND json_extract(record,'$.automation') IS NULL
      AND automation_id IS NULL AND automation_run_number IS NULL AND automation_preview_id IS NULL AND automation_operation_id IS NULL)
    OR
    (json_extract(record,'$.role') IS 'automation'
      AND task_id IS NULL AND placement_id IS NULL AND caller_run IS NULL AND request_id IS NULL
      AND conversation_id IS NULL AND resumes_id IS NULL AND into_id IS NULL AND attempt = 0
      AND json_type(record,'$.automation') IS 'object'
      AND json_type(record,'$.automation.kind') IS 'text'
      AND json_extract(record,'$.automation.kind') IN ('agent','coordinator')
      AND json_type(record,'$.automation.operationId') IS 'text' AND length(automation_operation_id) > 0
      AND (
        (automation_preview_id IS NULL
          AND json_type(record,'$.automation.automationId') IS 'text'
          AND automation_id IS NOT NULL AND length(automation_id) > 0
          AND json_type(record,'$.automation.runNumber') IS 'integer'
          AND automation_run_number IS NOT NULL AND automation_run_number > 0)
        OR
        (automation_run_number IS NULL
          AND json_type(record,'$.automation.previewId') IS 'text'
          AND automation_preview_id IS NOT NULL AND length(automation_preview_id) > 0
          AND (automation_id IS NULL OR (json_type(record,'$.automation.automationId') IS 'text' AND length(automation_id) > 0)))
      )
      AND json_type(record,'$.automation.deadlineAt') IS 'text'
      AND length(json_extract(record,'$.automation.deadlineAt')) > 0)
  )
) STRICT;
--> statement-breakpoint
INSERT INTO "runs_new"(id, record, prompt, result, result_state)
SELECT id, record, prompt, result, result_state FROM "runs"
WHERE json_extract(record,'$.automation.kind') IS NOT 'review';
--> statement-breakpoint
DROP TABLE "runs";
--> statement-breakpoint
ALTER TABLE "runs_new" RENAME TO "runs";
--> statement-breakpoint
CREATE INDEX runs_state ON runs(state);
--> statement-breakpoint
CREATE INDEX runs_session ON runs(session_id);
--> statement-breakpoint
CREATE INDEX runs_caller ON runs(caller_run);
--> statement-breakpoint
CREATE INDEX runs_task ON runs(task_id,state,result_state,id);
--> statement-breakpoint
CREATE INDEX runs_placement ON runs(placement_id);
--> statement-breakpoint
CREATE INDEX runs_conversation ON runs(conversation_id);
--> statement-breakpoint
CREATE INDEX coordinator_active_runs ON runs(conversation_id,id)
  WHERE conversation_id IS NOT NULL AND state IN ('queued','running','needs_review');
--> statement-breakpoint
CREATE INDEX coordinator_rate_limit_runs ON runs(conversation_id,
  coalesce(unixepoch(json_extract(record,'$.availability.resetsAt'),'subsec'),unixepoch(json_extract(record,'$.ended_at'),'subsec')+3600))
  WHERE conversation_id IS NOT NULL AND state='failed' AND json_extract(record,'$.availability') IS NOT NULL;
--> statement-breakpoint
CREATE INDEX coordinator_successful_runs ON runs(conversation_id,unixepoch(json_extract(record,'$.started_at'),'subsec'))
  WHERE conversation_id IS NOT NULL AND state='succeeded';
--> statement-breakpoint
CREATE INDEX coordinator_retry_runs ON runs(conversation_id,json_extract(record,'$.message.retryOf'))
  WHERE conversation_id IS NOT NULL AND json_extract(record,'$.message.retryOf') IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER runs_witness_insert BEFORE INSERT ON runs BEGIN
  SELECT CASE WHEN NEW.placement_id IS NOT NULL AND
    (SELECT task_id FROM placements WHERE id = NEW.placement_id) IS NOT NEW.task_id
    THEN RAISE(ABORT,'run placement witness mismatch') END;
  SELECT CASE WHEN NEW.request_id IS NOT NULL AND
    (SELECT task_id FROM requests WHERE id = NEW.request_id) IS NOT NEW.task_id
    THEN RAISE(ABORT,'run request witness mismatch') END;
  SELECT CASE WHEN NEW.request_id IS NOT NULL AND
    (SELECT placement_id FROM requests WHERE id = NEW.request_id) IS NOT NEW.placement_id
    THEN RAISE(ABORT,'run request placement mismatch') END;
  SELECT CASE WHEN NEW.request_id IS NOT NULL AND
    (SELECT conversation_id FROM requests WHERE id = NEW.request_id) IS NOT NEW.conversation_id
    THEN RAISE(ABORT,'run conversation witness mismatch') END;
  SELECT CASE WHEN EXISTS (SELECT 1 FROM requests WHERE id=NEW.request_id AND wait_cycle_id IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM requests q JOIN wait_cycles c ON c.id=q.wait_cycle_id
      JOIN runs caller ON caller.id=CAST(substr(NEW.caller_run,2) AS INTEGER)
      WHERE q.id=NEW.request_id AND 'R' || caller.id=NEW.caller_run AND caller.task_id=c.task_id
      AND caller.placement_id IS json_extract(q.author,'$.placementId'))
    THEN RAISE(ABORT,'run requester seat mismatch') END;
  SELECT CASE WHEN NEW.resumes_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM runs WHERE id = CAST(substr(NEW.resumes_id,2) AS INTEGER) AND 'R' || id = NEW.resumes_id AND conversation_id IS NEW.conversation_id)
    THEN RAISE(ABORT,'run resume witness mismatch') END;
  SELECT CASE WHEN NEW.caller_run IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM runs WHERE id = CAST(substr(NEW.caller_run,2) AS INTEGER) AND 'R' || id = NEW.caller_run)
    THEN RAISE(ABORT,'run caller missing') END;
END;
--> statement-breakpoint
CREATE TRIGGER runs_witness_update BEFORE UPDATE OF id,record ON runs BEGIN
  SELECT CASE WHEN NEW.id IS NOT OLD.id OR NEW.task_id IS NOT OLD.task_id
    OR NEW.placement_id IS NOT OLD.placement_id OR NEW.request_id IS NOT OLD.request_id
    OR NEW.attempt IS NOT OLD.attempt
    OR (NEW.resumes_id IS NOT OLD.resumes_id AND NOT (OLD.state='queued' AND NEW.state='queued'))
    OR NEW.caller_run IS NOT OLD.caller_run
    OR NEW.conversation_id IS NOT OLD.conversation_id
    OR json_extract(NEW.record,'$.role') IS NOT json_extract(OLD.record,'$.role')
    OR json_type(NEW.record,'$.automation') IS NOT json_type(OLD.record,'$.automation')
    OR (json_extract(NEW.record,'$.automation') IS NOT json_extract(OLD.record,'$.automation') AND (
      json_type(NEW.record,'$.automation') != 'object'
      OR (SELECT count(*) FROM json_each(NEW.record,'$.automation')) != (SELECT count(*) FROM json_each(OLD.record,'$.automation'))
      OR EXISTS (
        SELECT 1 FROM json_each(NEW.record,'$.automation') n
        LEFT JOIN json_each(OLD.record,'$.automation') o ON o.key = n.key
        WHERE o.key IS NULL OR o.type IS NOT n.type OR o.value IS NOT n.value
      )
    ))
    OR json_extract(NEW.record,'$.created_at') IS NOT json_extract(OLD.record,'$.created_at')
    THEN RAISE(ABORT,'run ownership is immutable') END;
  SELECT CASE WHEN NEW.placement_id IS NOT NULL AND
    (SELECT task_id FROM placements WHERE id = NEW.placement_id) IS NOT NEW.task_id
    THEN RAISE(ABORT,'run placement witness mismatch') END;
  SELECT CASE WHEN NEW.request_id IS NOT NULL AND
    (SELECT task_id FROM requests WHERE id = NEW.request_id) IS NOT NEW.task_id
    THEN RAISE(ABORT,'run request witness mismatch') END;
  SELECT CASE WHEN json_extract(NEW.record,'$.supersededBy') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM runs successor WHERE 'R'||successor.id=json_extract(NEW.record,'$.supersededBy')
      AND successor.request_id=NEW.request_id AND successor.attempt>NEW.attempt)
    THEN RAISE(ABORT,'run successor must share its request') END;
  SELECT CASE WHEN NEW.into_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM runs WHERE id = CAST(substr(NEW.into_id,2) AS INTEGER) AND 'R' || id = NEW.into_id)
    THEN RAISE(ABORT,'run joined target missing') END;
END;
--> statement-breakpoint
CREATE TRIGGER run_event_state_change AFTER UPDATE OF record ON runs
WHEN NEW.task_id IS NOT NULL AND OLD.state<>NEW.state AND (
  (NEW.state='running' AND NEW.attempt=0)
  OR NEW.state='succeeded'
  OR (NEW.state='failed' AND json_extract(NEW.record,'$.supersededBy') IS NULL)
  OR (NEW.state='cancelled' AND json_extract(NEW.record,'$.reason') IN ('stopped','scope_invalidated'))
)
BEGIN
  INSERT INTO run_events(id,event_sequence,run_id,"to",at)
  SELECT coalesce(json_extract(NEW.record,'$.firstRunId'),'R'||NEW.id)||'.'||state."to", sequence+1, NEW.id, state."to",
    json_extract(NEW.record,CASE WHEN NEW.state='running' THEN '$.started_at' ELSE '$.ended_at' END)
  FROM automation_event_tail CROSS JOIN (
    SELECT CASE NEW.state WHEN 'cancelled' THEN 'stopped' ELSE NEW.state END AS "to"
  ) state;
END;
--> statement-breakpoint
CREATE TRIGGER record_changes_runs_i AFTER INSERT ON runs BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('runs', 'I', NULL, 'R' || NEW.id, NULL, json_array(NEW.task_id, NEW.conversation_id)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_runs_u AFTER UPDATE ON runs WHEN OLD.rowid IS NOT NEW.rowid OR OLD.task_id IS NOT NEW.task_id OR OLD.id IS NOT NEW.id OR OLD.placement_id IS NOT NEW.placement_id OR OLD.request_id IS NOT NEW.request_id OR OLD.caller_run IS NOT NEW.caller_run OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.attempt IS NOT NEW.attempt OR OLD.record IS NOT NEW.record OR OLD.result IS NOT NEW.result OR OLD.result_state IS NOT NEW.result_state OR OLD.state IS NOT NEW.state OR OLD.into_id IS NOT NEW.into_id BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('runs', CASE WHEN OLD.id IS NOT NEW.id OR OLD.placement_id IS NOT NEW.placement_id OR OLD.request_id IS NOT NEW.request_id OR OLD.caller_run IS NOT NEW.caller_run OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.attempt IS NOT NEW.attempt THEN 'X' ELSE 'U' END, 'R' || OLD.id, 'R' || NEW.id, json_array(OLD.task_id, OLD.conversation_id), json_array(NEW.task_id, NEW.conversation_id)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_runs_d AFTER DELETE ON runs BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('runs', 'D', 'R' || OLD.id, NULL, json_array(OLD.task_id, OLD.conversation_id), NULL); END;
--> statement-breakpoint
CREATE TRIGGER task_log_references BEFORE INSERT ON task_log BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM json_each(NEW.entry,'$.runIds') ref
    WHERE NOT EXISTS (SELECT 1 FROM runs WHERE id=CAST(substr(ref.value,2) AS INTEGER) AND 'R' || id=ref.value AND task_id IS NOT NULL))
    THEN RAISE(ABORT,'log run must be a Task Run') END;
  SELECT CASE WHEN EXISTS (SELECT 1 FROM json_each(NEW.entry,'$.formerAncestors') ref
    WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE external_id=ref.value))
    THEN RAISE(ABORT,'log former ancestor missing') END;
END;
--> statement-breakpoint
CREATE TRIGGER requests_head_insert BEFORE INSERT ON requests WHEN NEW.head_run_id IS NOT NULL BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM runs WHERE id = NEW.head_run_id
    AND (task_id = NEW.task_id AND placement_id IS NEW.placement_id OR conversation_id = NEW.conversation_id))
    THEN RAISE(ABORT,'request head mismatch') END;
END;
--> statement-breakpoint
CREATE TRIGGER returns_insert BEFORE INSERT ON returns BEGIN
  SELECT CASE WHEN NEW.request_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM requests WHERE id = NEW.request_id AND task_id IS NOT NULL AND wait_cycle_id IS NOT NULL)
    THEN RAISE(ABORT,'return closes no placement request') END;
  SELECT CASE WHEN NEW.request_id IS NOT NULL AND NEW.to_task_id IS NOT
    (SELECT c.task_id FROM requests q JOIN wait_cycles c ON c.id=q.wait_cycle_id WHERE q.id=NEW.request_id)
    THEN RAISE(ABORT,'return requester seat mismatch') END;
  SELECT CASE WHEN NEW.boundary_run_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM runs r JOIN requests q ON q.task_id = r.task_id WHERE q.id = NEW.request_id AND r.id = NEW.boundary_run_id)
    THEN RAISE(ABORT,'return run is not of its request task') END;
  SELECT CASE WHEN NEW.outcome = 'question' AND NOT EXISTS (SELECT 1 FROM task_log
    WHERE id = NEW.cause_log_id AND kind = 'asked' AND json_extract(entry,'$.askedTo') = NEW.to_task_id)
    THEN RAISE(ABORT,'question return destination mismatch') END;
  SELECT CASE WHEN NEW.outcome = 'answer' AND NOT EXISTS (SELECT 1 FROM task_log l JOIN tasks t ON t.id = l.task_id
    WHERE l.id = NEW.cause_log_id AND l.kind IN ('answered','question_expired') AND t.external_id = NEW.to_task_id)
    THEN RAISE(ABORT,'answer return destination mismatch') END;
  SELECT CASE WHEN NEW.outcome = 'urgent' AND NOT EXISTS (SELECT 1 FROM task_log
    WHERE id = NEW.cause_log_id AND json_extract(entry,'$.urgentReason') IS NOT NULL)
    THEN RAISE(ABORT,'urgent return has no urgent reason') END;
  SELECT CASE WHEN NEW.outcome = 'handover' AND NOT EXISTS (SELECT 1 FROM task_log l JOIN tasks t ON t.id = l.task_id
    WHERE l.id = NEW.cause_log_id AND l.kind = 'responsible_changed' AND t.external_id = NEW.to_task_id)
    THEN RAISE(ABORT,'handover return destination mismatch') END;
  SELECT CASE WHEN NEW.outcome = 'child_added' AND NOT EXISTS (SELECT 1 FROM task_log l JOIN tasks child ON child.id = l.task_id
    JOIN tasks parent ON parent.id = child.parent_id
    WHERE l.id = NEW.cause_log_id AND l.kind = 'created' AND parent.external_id = NEW.to_task_id)
    THEN RAISE(ABORT,'child return destination mismatch') END;
END;
--> statement-breakpoint
ALTER TABLE "automation_state_versions" ADD COLUMN edit_approval TEXT
  CHECK(edit_approval IS NULL OR edit_approval IN ('manual','auto'));
--> statement-breakpoint
CREATE TABLE "automation_approval_versions" (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT NOT NULL CHECK(length(target_id) > 0),
  edit_approval TEXT CHECK(edit_approval IS NULL OR edit_approval IN ('manual','auto')),
  UNIQUE(target_id, id)
) STRICT;
--> statement-breakpoint
CREATE TRIGGER automation_approval_versions_update BEFORE UPDATE ON automation_approval_versions
BEGIN SELECT RAISE(ABORT,'automation approval versions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER automation_approval_versions_delete BEFORE DELETE ON automation_approval_versions
BEGIN SELECT RAISE(ABORT,'automation approval versions are immutable'); END;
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
  git_json TEXT CHECK(git_json IS NULL OR json_valid(git_json)),
  source_key TEXT,
  reason_id INTEGER REFERENCES change_reasons(id),
  before_model_version_id INTEGER REFERENCES model_rule_versions(id),
  after_model_version_id INTEGER REFERENCES model_rule_versions(id),
  before_approval_version_id INTEGER,
  after_approval_version_id INTEGER,
  CHECK(kind = 'model-rule' OR (before_model_version_id IS NULL AND after_model_version_id IS NULL)),
  CHECK(kind = 'automation-approval' OR (before_approval_version_id IS NULL AND after_approval_version_id IS NULL)),
  CHECK(kind <> 'git' OR reason_id IS NULL),
  FOREIGN KEY(target_id, before_version_id) REFERENCES automation_state_versions(target_id, id),
  FOREIGN KEY(target_id, after_version_id) REFERENCES automation_state_versions(target_id, id),
  FOREIGN KEY(target_id, before_approval_version_id) REFERENCES automation_approval_versions(target_id, id),
  FOREIGN KEY(target_id, after_approval_version_id) REFERENCES automation_approval_versions(target_id, id),
  CHECK(source_key IS NULL OR kind = 'git'),
  CHECK(CASE kind
    WHEN 'check' THEN after_check_seq IS NOT NULL AND before_version_id IS NULL AND after_version_id IS NULL AND task_version_id IS NULL AND git_json IS NULL
    WHEN 'automation' THEN after_version_id IS NOT NULL AND before_check_seq IS NULL AND after_check_seq IS NULL AND task_version_id IS NULL AND git_json IS NULL
    WHEN 'automation-approval' THEN after_approval_version_id IS NOT NULL AND reason_id IS NOT NULL
      AND before_check_seq IS NULL AND after_check_seq IS NULL AND before_version_id IS NULL
      AND after_version_id IS NULL AND task_version_id IS NULL AND git_json IS NULL
    WHEN 'project-policy' THEN task_version_id IS NOT NULL AND before_check_seq IS NULL AND after_check_seq IS NULL AND before_version_id IS NULL AND after_version_id IS NULL AND git_json IS NULL
    WHEN 'model-rule' THEN after_model_version_id IS NOT NULL AND reason_id IS NOT NULL
      AND before_check_seq IS NULL AND after_check_seq IS NULL AND before_version_id IS NULL
      AND after_version_id IS NULL AND task_version_id IS NULL AND git_json IS NULL
    WHEN 'git' THEN git_json IS NOT NULL AND before_check_seq IS NULL AND after_check_seq IS NULL AND before_version_id IS NULL AND after_version_id IS NULL AND task_version_id IS NULL
  END)
) STRICT;
--> statement-breakpoint
INSERT INTO change_history_new(seq, at, kind, target_id, project, title, action, actor, task, minor,
  before_check_seq, after_check_seq, before_version_id, after_version_id, task_version_id, git_json, source_key,
  reason_id, before_model_version_id, after_model_version_id)
SELECT seq, at, kind, target_id, project, title, action, actor, task, minor,
  before_check_seq, after_check_seq, before_version_id, after_version_id, task_version_id, git_json, source_key,
  reason_id, before_model_version_id, after_model_version_id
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
CREATE INDEX change_history_project_timeline ON change_history(project, at DESC, seq DESC);
--> statement-breakpoint
CREATE INDEX change_history_kind_timeline ON change_history(kind, at DESC, seq DESC);
--> statement-breakpoint
CREATE INDEX change_history_target_timeline ON change_history(kind, target_id, at DESC, seq DESC);
--> statement-breakpoint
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
CREATE TRIGGER change_history_requires_reason BEFORE INSERT ON change_history
WHEN NEW.kind <> 'git' AND NEW.reason_id IS NULL
BEGIN SELECT RAISE(ABORT,'configuration history requires a change reason'); END;
