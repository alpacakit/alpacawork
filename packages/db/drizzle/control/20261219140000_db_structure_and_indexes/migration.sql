-- Add missing FK and query indexes across dependencies, change history, file reservations, and CLI migration receipts.
CREATE INDEX task_dependencies_after ON task_dependencies(after_task_id);
--> statement-breakpoint
CREATE INDEX change_history_project_kind_timeline ON change_history(project, kind, at DESC, seq DESC);
--> statement-breakpoint
CREATE INDEX file_path_reservations_operation ON file_path_reservations(operation_id);
--> statement-breakpoint
CREATE INDEX cli_operations_migration_open ON cli_operations(committed_at DESC) WHERE operation='migration/open';
--> statement-breakpoint
-- Rebuild task_log to remove redundant UNIQUE(task_id, id) (id is already PRIMARY KEY and no FK references (task_id, id)).
-- Preserves rowid, all existing rows, secondary indexes, triggers, and referencing views/triggers verbatim.
DROP TRIGGER run_event_state_change;
--> statement-breakpoint
DROP VIEW automation_event_tail;
--> statement-breakpoint
DROP TRIGGER task_log_question_insert;
--> statement-breakpoint
DROP TRIGGER requests_answer_insert;
--> statement-breakpoint
DROP TRIGGER log_texts_insert;
--> statement-breakpoint
DROP TRIGGER returns_insert;
--> statement-breakpoint
CREATE TABLE task_log_new (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), ordinal INTEGER NOT NULL,
  entry TEXT CHECK(entry IS NULL OR (json_valid(entry) AND json_extract(entry,'$.id') IS id
    AND json_extract(entry,'$.kind') IS NOT NULL
    AND json_extract(entry,'$.kind') NOT IN ('request_accepted','review_sent_back')
    AND json_type(entry,'$.startsEstimateRound') IS NULL)),
  request_id TEXT UNIQUE REFERENCES requests(id),
  note_title TEXT CHECK(note_title IS NULL OR length(trim(note_title)) > 0),
  note_description TEXT CHECK(note_description IS NULL OR (length(trim(note_description)) > 0 AND note_title IS NOT NULL)),
  kind TEXT GENERATED ALWAYS AS (json_extract(entry,'$.kind')) VIRTUAL,
  at TEXT GENERATED ALWAYS AS (json_extract(entry,'$.at')) VIRTUAL, event_sequence INTEGER CHECK(event_sequence > 0),
  CHECK((entry IS NOT NULL AND request_id IS NULL AND note_title IS NULL AND note_description IS NULL)
    OR (entry IS NULL AND request_id IS NOT NULL AND request_id = id)),
  UNIQUE(task_id,ordinal)
) STRICT;
--> statement-breakpoint
INSERT INTO task_log_new(rowid, id, task_id, ordinal, entry, request_id, note_title, note_description, event_sequence)
SELECT rowid, id, task_id, ordinal, entry, request_id, note_title, note_description, event_sequence FROM task_log;
--> statement-breakpoint
DROP TABLE task_log;
--> statement-breakpoint
ALTER TABLE task_log_new RENAME TO task_log;
--> statement-breakpoint
CREATE INDEX automation_task_origin ON task_log(json_extract(entry,'$.origin.automationId'),json_extract(entry,'$.origin.runNumber'))
  WHERE ordinal=0 AND json_extract(entry,'$.actor.kind')='automation';
--> statement-breakpoint
CREATE INDEX "task_log_automation_run" ON "task_log"(json_extract("entry",'$.actor.runId'),"ordinal","task_id") WHERE json_extract("entry",'$.actor.kind')='automation' AND json_extract("entry",'$.actor.runId') IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX task_log_event_sequence ON task_log(event_sequence);
--> statement-breakpoint
CREATE INDEX task_log_handoffs ON task_log(julianday(at) DESC,task_id) WHERE json_extract(entry,'$.toState') IN ('done','waiting');
--> statement-breakpoint
CREATE INDEX task_log_message ON task_log(json_extract(entry,'$.actor.message'))
  WHERE json_extract(entry,'$.actor.message') IS NOT NULL;
--> statement-breakpoint
CREATE INDEX task_log_questions ON task_log(task_id,json_extract(entry,'$.askedTo')) WHERE json_extract(entry,'$.kind')='asked';
--> statement-breakpoint
CREATE TRIGGER task_log_update BEFORE UPDATE ON task_log WHEN OLD.event_sequence IS NOT NULL
BEGIN SELECT RAISE(ABORT,'task log is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER task_log_delete BEFORE DELETE ON task_log
BEGIN SELECT RAISE(ABORT,'task log is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER task_request_reference BEFORE INSERT ON task_log
WHEN NEW.request_id IS NOT NULL BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM requests q JOIN tasks t ON t.external_id=q.task_id
    WHERE q.id=NEW.request_id AND t.id=NEW.task_id AND q.purpose <> 'return_continuation')
    THEN RAISE(ABORT,'request reference must belong to the same Task and an explicit instruction') END;
END;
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
CREATE TRIGGER task_log_event_sequence_insert BEFORE INSERT ON task_log WHEN NEW.event_sequence IS NOT NULL
BEGIN SELECT RAISE(ABORT,'task log event sequence is assigned on insert'); END;
--> statement-breakpoint
CREATE TRIGGER task_log_event_sequence_assign AFTER INSERT ON task_log BEGIN
  UPDATE task_log SET event_sequence=(SELECT sequence+1 FROM automation_event_tail) WHERE id=NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_log_i AFTER INSERT ON task_log BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_log', 'I', NULL, NEW.id, NULL, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_log_u AFTER UPDATE ON task_log WHEN OLD.rowid IS NOT NEW.rowid OR OLD.task_id IS NOT NEW.task_id OR OLD.id IS NOT NEW.id OR OLD.ordinal IS NOT NEW.ordinal OR OLD.entry IS NOT NEW.entry OR OLD.request_id IS NOT NEW.request_id OR OLD.note_title IS NOT NEW.note_title OR OLD.note_description IS NOT NEW.note_description OR OLD.event_sequence IS NOT NEW.event_sequence BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_log', CASE WHEN OLD.rowid IS NOT NEW.rowid OR OLD.id IS NOT NEW.id OR OLD.ordinal IS NOT NEW.ordinal OR OLD.entry IS NOT NEW.entry OR OLD.request_id IS NOT NEW.request_id OR OLD.note_title IS NOT NEW.note_title OR OLD.note_description IS NOT NEW.note_description THEN 'X' ELSE 'U' END, OLD.id, NEW.id, OLD.task_id, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_log_d AFTER DELETE ON task_log BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_log', 'D', OLD.id, NULL, OLD.task_id, NULL); END;
--> statement-breakpoint
CREATE VIEW automation_event_tail AS SELECT max(
  coalesce((SELECT max(event_sequence) FROM task_log),0),
  coalesce((SELECT max(event_sequence) FROM run_events),0)
) AS sequence;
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
CREATE TRIGGER task_log_question_insert BEFORE INSERT ON task_log_question BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM task_log closing JOIN task_log question ON question.task_id = closing.task_id
    WHERE closing.id = NEW.log_id AND closing.kind IN ('answered','question_withdrawn','question_expired')
    AND json_extract(closing.entry,'$.questionId') = NEW.question_log_id
    AND question.id = NEW.question_log_id AND question.kind = 'asked')
    THEN RAISE(ABORT,'question closing mismatch') END;
END;
--> statement-breakpoint
CREATE TRIGGER requests_answer_insert BEFORE INSERT ON requests WHEN NEW.answers_question IS NOT NULL BEGIN
  SELECT CASE WHEN NEW.purpose <> 'instruction' OR NOT EXISTS (
    SELECT 1 FROM task_log l JOIN tasks t ON t.id=l.task_id
    WHERE l.id=NEW.answers_question AND l.kind='asked' AND t.external_id=NEW.task_id)
    THEN RAISE(ABORT,'instruction answer must name its own Task question') END;
END;
--> statement-breakpoint
CREATE TRIGGER log_texts_insert BEFORE INSERT ON log_texts BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM task_log WHERE id = NEW.log_id AND kind = 'answered')
    THEN RAISE(ABORT,'only an answer keeps its text') END;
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
-- Rebuild coordinator_refusals to add an explicit INTEGER PRIMARY KEY (rowid alias) and index task_uuid FK.
CREATE TABLE coordinator_refusals_new (
  id INTEGER PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES requests(id), task_uuid TEXT NOT NULL REFERENCES tasks(id),
  refused_at TEXT NOT NULL, problem_json TEXT CHECK(problem_json IS NULL OR json_valid(problem_json)),
  code_only TEXT,
  CHECK((problem_json IS NULL AND code_only IS NOT NULL) OR (problem_json IS NOT NULL AND code_only IS NULL))
) STRICT;
--> statement-breakpoint
INSERT INTO coordinator_refusals_new(id, request_id, task_uuid, refused_at, problem_json, code_only)
SELECT rowid, request_id, task_uuid, refused_at, problem_json, code_only FROM coordinator_refusals;
--> statement-breakpoint
DROP TABLE coordinator_refusals;
--> statement-breakpoint
ALTER TABLE coordinator_refusals_new RENAME TO coordinator_refusals;
--> statement-breakpoint
CREATE INDEX coordinator_refusals_request ON coordinator_refusals(request_id);
--> statement-breakpoint
CREATE INDEX coordinator_refusals_task ON coordinator_refusals(task_uuid);
--> statement-breakpoint
CREATE TRIGGER coordinator_refusals_insert BEFORE INSERT ON coordinator_refusals BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM requests WHERE id = NEW.request_id AND conversation_id IS NOT NULL)
    THEN RAISE(ABORT,'refusal requires a screen Request') END;
END;
--> statement-breakpoint
CREATE TRIGGER coordinator_refusals_update BEFORE UPDATE ON coordinator_refusals BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM requests WHERE id = NEW.request_id AND conversation_id IS NOT NULL)
    THEN RAISE(ABORT,'refusal requires a screen Request') END;
END;
--> statement-breakpoint
CREATE TRIGGER record_changes_coordinator_refusals_i AFTER INSERT ON coordinator_refusals BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('coordinator_refusals', 'I', NULL, json_array(NEW.request_id, NEW.task_uuid), NULL, NEW.task_uuid); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_coordinator_refusals_u AFTER UPDATE ON coordinator_refusals WHEN OLD.rowid IS NOT NEW.rowid OR OLD.id IS NOT NEW.id OR OLD.request_id IS NOT NEW.request_id OR OLD.task_uuid IS NOT NEW.task_uuid OR OLD.refused_at IS NOT NEW.refused_at OR OLD.problem_json IS NOT NEW.problem_json OR OLD.code_only IS NOT NEW.code_only BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('coordinator_refusals', 'U', json_array(OLD.request_id, OLD.task_uuid), json_array(NEW.request_id, NEW.task_uuid), OLD.task_uuid, NEW.task_uuid); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_coordinator_refusals_d AFTER DELETE ON coordinator_refusals BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('coordinator_refusals', 'D', json_array(OLD.request_id, OLD.task_uuid), NULL, OLD.task_uuid, NULL); END;
--> statement-breakpoint
-- Rebuild model_rule_versions to enforce project FK to tasks(external_id) and project ID format.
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
-- Enforce immutability on requests.ai_explicit and requests.ai_prefix, matching record_changes_requests_u.
DROP TRIGGER requests_immutable;
--> statement-breakpoint
CREATE TRIGGER requests_immutable BEFORE UPDATE ON requests WHEN
  NEW.id IS NOT OLD.id OR NEW.task_id IS NOT OLD.task_id OR NEW.placement_id IS NOT OLD.placement_id
  OR NEW.placement_revision IS NOT OLD.placement_revision OR NEW.task_hash IS NOT OLD.task_hash
  OR NEW.conversation_id IS NOT OLD.conversation_id OR NEW.wait_cycle_id IS NOT OLD.wait_cycle_id
  OR NEW.reply_to IS NOT OLD.reply_to OR NEW.head_run_id IS NOT OLD.head_run_id OR NEW.mode IS NOT OLD.mode OR NEW.body IS NOT OLD.body
  OR NEW.answers_question IS NOT OLD.answers_question
  OR NEW.about_run_id IS NOT OLD.about_run_id OR NEW.purpose IS NOT OLD.purpose OR NEW.author IS NOT OLD.author OR NEW.submitted_at IS NOT OLD.submitted_at
  OR NEW.reason IS NOT OLD.reason OR NEW.model_pick IS NOT OLD.model_pick OR NEW.ai_explicit IS NOT OLD.ai_explicit OR NEW.ai_prefix IS NOT OLD.ai_prefix
BEGIN SELECT RAISE(ABORT,'request ownership is immutable'); END;
--> statement-breakpoint
DROP TRIGGER record_changes_requests_u;
--> statement-breakpoint
CREATE TRIGGER record_changes_requests_u AFTER UPDATE ON requests WHEN OLD.rowid IS NOT NEW.rowid OR OLD.task_id IS NOT NEW.task_id OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.id IS NOT NEW.id OR OLD.about_run_id IS NOT NEW.about_run_id OR OLD.answers_question IS NOT NEW.answers_question OR OLD.author IS NOT NEW.author OR OLD.body IS NOT NEW.body OR OLD.head_run_id IS NOT NEW.head_run_id OR OLD.mode IS NOT NEW.mode OR OLD.placement_id IS NOT NEW.placement_id OR OLD.placement_revision IS NOT NEW.placement_revision OR OLD.purpose IS NOT NEW.purpose OR OLD.reason IS NOT NEW.reason OR OLD.reply_to IS NOT NEW.reply_to OR OLD.submitted_at IS NOT NEW.submitted_at OR OLD.task_hash IS NOT NEW.task_hash OR OLD.wait_cycle_id IS NOT NEW.wait_cycle_id OR OLD.delivery_state IS NOT NEW.delivery_state OR OLD.coordinator_files_expired_at IS NOT NEW.coordinator_files_expired_at OR OLD.coordinator_tasks_set IS NOT NEW.coordinator_tasks_set OR OLD.coordinator_input IS NOT NEW.coordinator_input OR OLD.coordinator_turn_no IS NOT NEW.coordinator_turn_no OR OLD.ai_stack IS NOT NEW.ai_stack OR OLD.model_pick IS NOT NEW.model_pick OR OLD.ai_explicit IS NOT NEW.ai_explicit OR OLD.ai_prefix IS NOT NEW.ai_prefix BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('requests', CASE WHEN OLD.rowid IS NOT NEW.rowid OR OLD.id IS NOT NEW.id OR OLD.about_run_id IS NOT NEW.about_run_id OR OLD.answers_question IS NOT NEW.answers_question OR OLD.author IS NOT NEW.author OR OLD.body IS NOT NEW.body OR OLD.head_run_id IS NOT NEW.head_run_id OR OLD.mode IS NOT NEW.mode OR OLD.placement_id IS NOT NEW.placement_id OR OLD.placement_revision IS NOT NEW.placement_revision OR OLD.purpose IS NOT NEW.purpose OR OLD.reason IS NOT NEW.reason OR OLD.reply_to IS NOT NEW.reply_to OR OLD.submitted_at IS NOT NEW.submitted_at OR OLD.task_hash IS NOT NEW.task_hash OR OLD.wait_cycle_id IS NOT NEW.wait_cycle_id OR OLD.model_pick IS NOT NEW.model_pick OR OLD.ai_explicit IS NOT NEW.ai_explicit OR OLD.ai_prefix IS NOT NEW.ai_prefix THEN 'X' ELSE 'U' END, OLD.id, NEW.id, json_array(OLD.task_id, OLD.conversation_id), json_array(NEW.task_id, NEW.conversation_id)); END;
