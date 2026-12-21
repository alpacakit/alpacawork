ALTER TABLE run_attempts ADD COLUMN resume_evidence TEXT CHECK(resume_evidence IS NULL OR json_type(resume_evidence)='object');
--> statement-breakpoint
ALTER TABLE run_attempts ADD COLUMN resume_spawn INTEGER CHECK(resume_spawn IN (0,1));
--> statement-breakpoint
ALTER TABLE run_attempts ADD COLUMN resume_input INTEGER CHECK(resume_input IN (0,1));
--> statement-breakpoint
ALTER TABLE run_attempts ADD COLUMN resume_due_at TEXT CHECK(resume_due_at IS NULL OR resume_evidence IS NOT NULL);
--> statement-breakpoint
CREATE INDEX run_attempts_resume_due ON run_attempts(resume_due_at) WHERE resume_due_at IS NOT NULL;
--> statement-breakpoint
CREATE TABLE resume_acceptances (
  failure_log_id TEXT PRIMARY KEY REFERENCES task_log(id),
  request_id TEXT NOT NULL UNIQUE REFERENCES requests(id),
  source_run_no INTEGER NOT NULL REFERENCES runs(id),
  scope TEXT CHECK(scope IS NULL OR json_type(scope)='array')
) STRICT;
--> statement-breakpoint
CREATE INDEX task_log_scope_epoch ON task_log(task_id,ordinal DESC)
  WHERE kind IN ('moved','archived','restored','deleted') OR json_extract(entry,'$.stage.action') IN ('hold','unhold','stop');
--> statement-breakpoint
-- Rebuild requests so a seat's own continuation past a usage limit is its own purpose, written by that seat without a wait cycle.
-- Preserves rowid, all rows, indexes and triggers verbatim; triggers elsewhere that name requests are dropped and recreated around the rename.
DROP TRIGGER return_delivery_insert;
--> statement-breakpoint
DROP TRIGGER task_dialogues_insert;
--> statement-breakpoint
DROP TRIGGER task_dialogues_update;
--> statement-breakpoint
DROP TRIGGER runs_witness_insert;
--> statement-breakpoint
DROP TRIGGER runs_witness_update;
--> statement-breakpoint
DROP TRIGGER task_request_reference;
--> statement-breakpoint
DROP TRIGGER returns_insert;
--> statement-breakpoint
DROP TRIGGER coordinator_refusals_insert;
--> statement-breakpoint
DROP TRIGGER coordinator_refusals_update;
--> statement-breakpoint
CREATE TABLE requests_new (
  id TEXT PRIMARY KEY, task_id TEXT REFERENCES tasks(external_id), placement_id TEXT,
  placement_revision INTEGER, task_hash TEXT,
  conversation_id TEXT REFERENCES coordinator_conversations(id), wait_cycle_id TEXT REFERENCES wait_cycles(id),
  head_run_id INTEGER REFERENCES runs(id), about_run_id INTEGER REFERENCES runs(id),
  answers_question TEXT REFERENCES task_log(id),
  mode TEXT NOT NULL CHECK(mode IN ('continue','new')), body TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('instruction','review_send_back','return_continuation','resume_continuation')),
  author TEXT NOT NULL CHECK(json_valid(author)),
  submitted_at TEXT NOT NULL,
  delivery_state TEXT NOT NULL CHECK(delivery_state IN ('queued','waiting_for_run','waiting_for_session','recorded_unconfirmed','aborted')),
  reply_to TEXT REFERENCES requests(id) CHECK(reply_to IS NULL OR conversation_id IS NOT NULL), ai_stack TEXT CHECK(ai_stack IS NULL OR json_valid(ai_stack)), ai_explicit INTEGER NOT NULL DEFAULT 0 CHECK(ai_explicit IN (0,1)), ai_prefix TEXT CHECK(ai_prefix IS NULL OR json_valid(ai_prefix)), reason TEXT CHECK(reason IS NULL OR
  (task_id IS NOT NULL AND purpose IN ('instruction','review_send_back') AND json_type(reason) = 'object')), coordinator_turn_no INTEGER CHECK(coordinator_turn_no IS NULL OR (coordinator_turn_no > 0 AND conversation_id IS NOT NULL)), coordinator_input TEXT CHECK(coordinator_input IS NULL OR json_valid(coordinator_input)), coordinator_files_expired_at TEXT, coordinator_tasks_set INTEGER NOT NULL DEFAULT 0
  CHECK(coordinator_tasks_set IN (0,1) AND (coordinator_tasks_set=0 OR coordinator_turn_no IS NOT NULL)), model_pick TEXT CHECK (model_pick IS NULL OR json_valid(model_pick)),
  FOREIGN KEY(task_id,placement_id) REFERENCES placements(task_id,id),
  CHECK((conversation_id IS NULL) = (task_id IS NOT NULL)),
  CHECK(task_id IS NULL OR (placement_id IS NOT NULL AND placement_revision IS NOT NULL AND task_hash IS NOT NULL)),
  CHECK(conversation_id IS NULL OR
    (placement_id IS NULL AND placement_revision IS NULL AND task_hash IS NULL AND purpose = 'instruction' AND json_extract(author,'$.kind') IS 'human')),
  CHECK((purpose IN ('instruction','review_send_back') AND json_extract(author,'$.kind') IS 'placement') = (wait_cycle_id IS NOT NULL)),
  CHECK(purpose IN ('instruction','review_send_back') OR json_extract(author,'$.kind') IS 'placement'),
  FOREIGN KEY(task_id,head_run_id) REFERENCES runs(task_id,id),
  FOREIGN KEY(task_id,about_run_id) REFERENCES runs(task_id,id),
  CHECK(about_run_id IS NULL OR (purpose = 'review_send_back' AND about_run_id IS head_run_id))
) STRICT;
--> statement-breakpoint
INSERT INTO requests_new(rowid, id, task_id, placement_id, placement_revision, task_hash, conversation_id, wait_cycle_id, head_run_id, about_run_id, answers_question, mode, body, purpose, author, submitted_at, delivery_state, reply_to, ai_stack, ai_explicit, ai_prefix, reason, coordinator_turn_no, coordinator_input, coordinator_files_expired_at, coordinator_tasks_set, model_pick) SELECT rowid, id, task_id, placement_id, placement_revision, task_hash, conversation_id, wait_cycle_id, head_run_id, about_run_id, answers_question, mode, body, purpose, author, submitted_at, delivery_state, reply_to, ai_stack, ai_explicit, ai_prefix, reason, coordinator_turn_no, coordinator_input, coordinator_files_expired_at, coordinator_tasks_set, model_pick FROM requests;
--> statement-breakpoint
DROP TABLE requests;
--> statement-breakpoint
ALTER TABLE requests_new RENAME TO requests;
--> statement-breakpoint
CREATE INDEX requests_task ON requests(task_id,delivery_state);
--> statement-breakpoint
CREATE INDEX requests_cycle ON requests(wait_cycle_id);
--> statement-breakpoint
CREATE INDEX requests_conversation ON requests(conversation_id,submitted_at);
--> statement-breakpoint
CREATE INDEX requests_message ON requests(json_extract(author,'$.message'))
  WHERE json_extract(author,'$.message') IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX coordinator_request_turn_no ON requests(conversation_id,coordinator_turn_no)
  WHERE coordinator_turn_no IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER requests_open_cycle BEFORE INSERT ON requests WHEN NEW.wait_cycle_id IS NOT NULL BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM wait_cycles c JOIN placements sender
    ON sender.id=json_extract(NEW.author,'$.placementId')
    WHERE c.id=NEW.wait_cycle_id AND c.closed_at IS NULL AND c.task_id=sender.task_id)
    THEN RAISE(ABORT,'request wait cycle mismatch') END;
END;
--> statement-breakpoint
CREATE TRIGGER coordinator_turn_insert AFTER INSERT ON requests
  WHEN NEW.coordinator_turn_no IS NOT NULL AND NEW.delivery_state <> 'aborted' BEGIN
    UPDATE coordinator_conversations SET visible_turns=visible_turns+1 WHERE id=NEW.conversation_id;
END;
--> statement-breakpoint
CREATE TRIGGER coordinator_turn_delivery AFTER UPDATE OF delivery_state ON requests
  WHEN NEW.coordinator_turn_no IS NOT NULL AND (NEW.delivery_state='aborted') <> (OLD.delivery_state='aborted') BEGIN
    UPDATE coordinator_conversations SET visible_turns=visible_turns+CASE WHEN NEW.delivery_state='aborted' THEN -1 ELSE 1 END
      WHERE id=NEW.conversation_id;
END;
--> statement-breakpoint
CREATE TRIGGER coordinator_turn_delete AFTER DELETE ON requests
  WHEN OLD.coordinator_turn_no IS NOT NULL AND OLD.delivery_state <> 'aborted' BEGIN
    UPDATE coordinator_conversations SET visible_turns=visible_turns-1 WHERE id=OLD.conversation_id;
END;
--> statement-breakpoint
CREATE UNIQUE INDEX requests_id_task ON requests(id, task_id);
--> statement-breakpoint
CREATE TRIGGER requests_head_insert BEFORE INSERT ON requests WHEN NEW.head_run_id IS NOT NULL BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM runs WHERE id = NEW.head_run_id
    AND (task_id = NEW.task_id AND placement_id IS NEW.placement_id OR conversation_id = NEW.conversation_id))
    THEN RAISE(ABORT,'request head mismatch') END;
END;
--> statement-breakpoint
CREATE INDEX "requests_automation_run" ON "requests"(json_extract("author",'$.automationId'),json_extract("author",'$.runNumber'),"task_id","submitted_at") WHERE "task_id" IS NOT NULL AND json_extract("author",'$.kind')='automation';
--> statement-breakpoint
CREATE INDEX "requests_automation_actor_run" ON "requests"(json_extract("author",'$.runId'),"task_id","submitted_at") WHERE "task_id" IS NOT NULL AND json_extract("author",'$.kind')='automation' AND json_extract("author",'$.runId') IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER record_changes_requests_i AFTER INSERT ON requests BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('requests', 'I', NULL, NEW.id, NULL, json_array(NEW.task_id, NEW.conversation_id)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_requests_d AFTER DELETE ON requests BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('requests', 'D', OLD.id, NULL, json_array(OLD.task_id, OLD.conversation_id), NULL); END;
--> statement-breakpoint
CREATE TRIGGER requests_answer_insert BEFORE INSERT ON requests WHEN NEW.answers_question IS NOT NULL BEGIN
  SELECT CASE WHEN NEW.purpose <> 'instruction' OR NOT EXISTS (
    SELECT 1 FROM task_log l JOIN tasks t ON t.id=l.task_id
    WHERE l.id=NEW.answers_question AND l.kind='asked' AND t.external_id=NEW.task_id)
    THEN RAISE(ABORT,'instruction answer must name its own Task question') END;
END;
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
CREATE TRIGGER record_changes_requests_u AFTER UPDATE ON requests WHEN OLD.rowid IS NOT NEW.rowid OR OLD.task_id IS NOT NEW.task_id OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.id IS NOT NEW.id OR OLD.about_run_id IS NOT NEW.about_run_id OR OLD.answers_question IS NOT NEW.answers_question OR OLD.author IS NOT NEW.author OR OLD.body IS NOT NEW.body OR OLD.head_run_id IS NOT NEW.head_run_id OR OLD.mode IS NOT NEW.mode OR OLD.placement_id IS NOT NEW.placement_id OR OLD.placement_revision IS NOT NEW.placement_revision OR OLD.purpose IS NOT NEW.purpose OR OLD.reason IS NOT NEW.reason OR OLD.reply_to IS NOT NEW.reply_to OR OLD.submitted_at IS NOT NEW.submitted_at OR OLD.task_hash IS NOT NEW.task_hash OR OLD.wait_cycle_id IS NOT NEW.wait_cycle_id OR OLD.delivery_state IS NOT NEW.delivery_state OR OLD.coordinator_files_expired_at IS NOT NEW.coordinator_files_expired_at OR OLD.coordinator_tasks_set IS NOT NEW.coordinator_tasks_set OR OLD.coordinator_input IS NOT NEW.coordinator_input OR OLD.coordinator_turn_no IS NOT NEW.coordinator_turn_no OR OLD.ai_stack IS NOT NEW.ai_stack OR OLD.model_pick IS NOT NEW.model_pick OR OLD.ai_explicit IS NOT NEW.ai_explicit OR OLD.ai_prefix IS NOT NEW.ai_prefix BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('requests', CASE WHEN OLD.rowid IS NOT NEW.rowid OR OLD.id IS NOT NEW.id OR OLD.about_run_id IS NOT NEW.about_run_id OR OLD.answers_question IS NOT NEW.answers_question OR OLD.author IS NOT NEW.author OR OLD.body IS NOT NEW.body OR OLD.head_run_id IS NOT NEW.head_run_id OR OLD.mode IS NOT NEW.mode OR OLD.placement_id IS NOT NEW.placement_id OR OLD.placement_revision IS NOT NEW.placement_revision OR OLD.purpose IS NOT NEW.purpose OR OLD.reason IS NOT NEW.reason OR OLD.reply_to IS NOT NEW.reply_to OR OLD.submitted_at IS NOT NEW.submitted_at OR OLD.task_hash IS NOT NEW.task_hash OR OLD.wait_cycle_id IS NOT NEW.wait_cycle_id OR OLD.model_pick IS NOT NEW.model_pick OR OLD.ai_explicit IS NOT NEW.ai_explicit OR OLD.ai_prefix IS NOT NEW.ai_prefix THEN 'X' ELSE 'U' END, OLD.id, NEW.id, json_array(OLD.task_id, OLD.conversation_id), json_array(NEW.task_id, NEW.conversation_id)); END;
--> statement-breakpoint
CREATE INDEX requests_task_admission ON requests(task_id) WHERE task_id IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER return_delivery_insert BEFORE INSERT ON return_deliveries BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM returns r JOIN requests q ON q.id = NEW.wake_request_id
    WHERE r.id = NEW.return_id AND q.task_id = r.to_task_id)
    THEN RAISE(ABORT,'return delivery destination mismatch') END;
END;
--> statement-breakpoint
CREATE TRIGGER task_dialogues_insert BEFORE INSERT ON task_dialogues BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM requests WHERE id = NEW.request_id AND conversation_id IS NOT NULL)
    THEN RAISE(ABORT,'dialogue requires a screen Request') END;
END;
--> statement-breakpoint
CREATE TRIGGER task_dialogues_update BEFORE UPDATE ON task_dialogues BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM requests WHERE id = NEW.request_id AND conversation_id IS NOT NULL)
    THEN RAISE(ABORT,'dialogue requires a screen Request') END;
END;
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
CREATE TRIGGER task_request_reference BEFORE INSERT ON task_log
WHEN NEW.request_id IS NOT NULL BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM requests q JOIN tasks t ON t.external_id=q.task_id
    WHERE q.id=NEW.request_id AND t.id=NEW.task_id AND q.purpose IN ('instruction','review_send_back'))
    THEN RAISE(ABORT,'request reference must belong to the same Task and an explicit instruction') END;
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
CREATE TRIGGER coordinator_refusals_insert BEFORE INSERT ON coordinator_refusals BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM requests WHERE id = NEW.request_id AND conversation_id IS NOT NULL)
    THEN RAISE(ABORT,'refusal requires a screen Request') END;
END;
--> statement-breakpoint
CREATE TRIGGER coordinator_refusals_update BEFORE UPDATE ON coordinator_refusals BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM requests WHERE id = NEW.request_id AND conversation_id IS NOT NULL)
    THEN RAISE(ABORT,'refusal requires a screen Request') END;
END;
