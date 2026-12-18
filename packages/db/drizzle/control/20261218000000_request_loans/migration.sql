-- A grant belongs to the parent's Request. An instruction using it retains its caller and sender's original wait cycle.
ALTER TABLE requests ADD COLUMN lent_task_id TEXT REFERENCES tasks(external_id);
--> statement-breakpoint
ALTER TABLE requests ADD COLUMN loan_request_id TEXT REFERENCES requests(id);
--> statement-breakpoint
ALTER TABLE requests ADD COLUMN loan_ended_at TEXT CHECK(loan_ended_at IS NULL OR lent_task_id IS NOT NULL);
--> statement-breakpoint
-- Either side of an open loan ends it: its borrower (with the lent Task) and its lent Task.
CREATE INDEX requests_open_loans ON requests(task_id,lent_task_id) WHERE lent_task_id IS NOT NULL AND loan_ended_at IS NULL;
--> statement-breakpoint
CREATE INDEX requests_open_lent ON requests(lent_task_id) WHERE lent_task_id IS NOT NULL AND loan_ended_at IS NULL;
--> statement-breakpoint
CREATE INDEX requests_loan_uses ON requests(loan_request_id) WHERE loan_request_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX requests_borrowed_targets ON requests(task_id) WHERE loan_request_id IS NOT NULL;
--> statement-breakpoint
-- Loans by the placement that wrote them: a seat's few placements reach its loans without reading its wait cycles or
-- other seats' loans. It holds every column a lender's read takes from a loan, so SQLite finds it cheaper than reading
-- the table even where statistics say one placement wrote most loans.
CREATE INDEX requests_loans_by_placement
  ON requests(CAST(json_extract(author,'$.placementId') AS TEXT),loan_ended_at,id,lent_task_id) WHERE lent_task_id IS NOT NULL;
--> statement-breakpoint
-- The loans that ended, each with the placement that wrote it. Its lender is that placement's seat
-- (requests_open_cycle makes it the seat of its wait cycle, and placement_lender_kept keeps it there).
CREATE VIEW ended_loans AS SELECT id AS loan_id, CAST(json_extract(author,'$.placementId') AS TEXT) AS placement_id
  FROM requests WHERE lent_task_id IS NOT NULL AND loan_ended_at IS NOT NULL;
--> statement-breakpoint
-- Once a loan ended, its lender holds every Request the loan carried: the only record of it is the loan's end.
CREATE VIEW loan_handbacks AS SELECT used.id AS request_id, lender.task_id AS lender_task_id
  FROM requests used JOIN ended_loans loan ON loan.loan_id=used.loan_request_id JOIN placements lender ON lender.id=loan.placement_id;
--> statement-breakpoint
CREATE TRIGGER placement_lender_kept BEFORE UPDATE OF id,task_id ON placements
WHEN (NEW.id IS NOT OLD.id OR NEW.task_id IS NOT OLD.task_id) AND EXISTS
  (SELECT 1 FROM requests WHERE CAST(json_extract(author,'$.placementId') AS TEXT)=OLD.id AND lent_task_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'a placement that lent stays on its seat'); END;
--> statement-breakpoint
CREATE TRIGGER placement_lender_kept_delete BEFORE DELETE ON placements WHEN EXISTS
  (SELECT 1 FROM requests WHERE CAST(json_extract(author,'$.placementId') AS TEXT)=OLD.id AND lent_task_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'a placement that lent stays on its seat'); END;
--> statement-breakpoint
DROP INDEX returns_notice;
--> statement-breakpoint
CREATE UNIQUE INDEX returns_notice ON returns(cause_log_id,outcome,to_task_id) WHERE request_id IS NULL;
--> statement-breakpoint
CREATE TRIGGER request_loan_insert BEFORE INSERT ON requests
WHEN NEW.lent_task_id IS NOT NULL OR NEW.loan_request_id IS NOT NULL BEGIN
  SELECT CASE WHEN NEW.wait_cycle_id IS NULL OR NEW.purpose <> 'instruction'
    OR NEW.lent_task_id IS NOT NULL AND NEW.loan_request_id IS NOT NULL
    THEN RAISE(ABORT,'a loan grants an owner instruction without sublending') END;
  SELECT CASE WHEN NEW.loan_ended_at IS NOT NULL
    THEN RAISE(ABORT,'a loan ends only after its request was saved') END;
  SELECT CASE WHEN NEW.loan_request_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM requests loan JOIN wait_cycles sender ON sender.id=NEW.wait_cycle_id
    WHERE loan.id=NEW.loan_request_id AND loan.task_id=sender.task_id
      AND loan.lent_task_id=NEW.task_id AND loan.loan_ended_at IS NULL)
    THEN RAISE(ABORT,'instruction does not match its active loan') END;
END;
--> statement-breakpoint
CREATE TRIGGER request_loan_update BEFORE UPDATE OF lent_task_id,loan_request_id,loan_ended_at ON requests BEGIN
  SELECT CASE WHEN NEW.lent_task_id IS NOT OLD.lent_task_id OR NEW.loan_request_id IS NOT OLD.loan_request_id
    OR OLD.loan_ended_at IS NOT NULL AND NEW.loan_ended_at IS NOT OLD.loan_ended_at
    THEN RAISE(ABORT,'a loan keeps its origin and ends once') END;
END;
--> statement-breakpoint
DROP TRIGGER returns_insert;
--> statement-breakpoint
CREATE TRIGGER returns_insert BEFORE INSERT ON returns BEGIN
  SELECT CASE WHEN NEW.request_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM requests WHERE id = NEW.request_id AND task_id IS NOT NULL AND wait_cycle_id IS NOT NULL)
    THEN RAISE(ABORT,'return closes no placement request') END;
  SELECT CASE WHEN NEW.request_id IS NOT NULL AND NEW.to_task_id IS NOT
    coalesce((SELECT lender_task_id FROM loan_handbacks WHERE request_id=NEW.request_id),
      (SELECT c.task_id FROM requests q JOIN wait_cycles c ON c.id=q.wait_cycle_id WHERE q.id=NEW.request_id))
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
CREATE TRIGGER return_loan_update BEFORE UPDATE OF to_task_id ON returns WHEN NEW.to_task_id IS NOT OLD.to_task_id BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM loan_handbacks WHERE request_id=OLD.request_id AND lender_task_id=NEW.to_task_id)
    OR EXISTS (SELECT 1 FROM return_deliveries WHERE return_id=OLD.id AND released_at IS NULL)
    OR EXISTS (SELECT 1 FROM return_resolutions WHERE return_id=OLD.id)
    THEN RAISE(ABORT,'only an unprocessed loan result may move to the lender') END;
END;
--> statement-breakpoint
-- The Requests a settling verdict judged: those its seat held when it gave it. A seat's verdict on a result that closed
-- no Request it held judges only the result. Each Request is judged once.
CREATE TABLE result_decision_requests (
  request_id TEXT PRIMARY KEY REFERENCES requests(id),
  decision_id TEXT NOT NULL REFERENCES result_decisions(id)
) STRICT;
--> statement-breakpoint
CREATE TRIGGER result_decision_requests_update BEFORE UPDATE ON result_decision_requests
BEGIN SELECT RAISE(ABORT,'result decisions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER result_decision_requests_delete BEFORE DELETE ON result_decision_requests
BEGIN SELECT RAISE(ABORT,'result decisions are immutable'); END;
--> statement-breakpoint
-- The change journal sees the loan columns (receiver/workspace-records-sql.ts recordTableLedger).
DROP TRIGGER record_changes_requests_u;
--> statement-breakpoint
CREATE TRIGGER record_changes_requests_u AFTER UPDATE ON requests WHEN OLD.rowid IS NOT NEW.rowid OR OLD.task_id IS NOT NEW.task_id OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.id IS NOT NEW.id OR OLD.about_run_id IS NOT NEW.about_run_id OR OLD.answers_question IS NOT NEW.answers_question OR OLD.author IS NOT NEW.author OR OLD.body IS NOT NEW.body OR OLD.head_run_id IS NOT NEW.head_run_id OR OLD.mode IS NOT NEW.mode OR OLD.placement_id IS NOT NEW.placement_id OR OLD.placement_revision IS NOT NEW.placement_revision OR OLD.purpose IS NOT NEW.purpose OR OLD.reason IS NOT NEW.reason OR OLD.reply_to IS NOT NEW.reply_to OR OLD.submitted_at IS NOT NEW.submitted_at OR OLD.task_hash IS NOT NEW.task_hash OR OLD.wait_cycle_id IS NOT NEW.wait_cycle_id OR OLD.lent_task_id IS NOT NEW.lent_task_id OR OLD.loan_request_id IS NOT NEW.loan_request_id OR OLD.delivery_state IS NOT NEW.delivery_state OR OLD.loan_ended_at IS NOT NEW.loan_ended_at OR OLD.coordinator_files_expired_at IS NOT NEW.coordinator_files_expired_at OR OLD.coordinator_tasks_set IS NOT NEW.coordinator_tasks_set OR OLD.coordinator_input IS NOT NEW.coordinator_input OR OLD.coordinator_turn_no IS NOT NEW.coordinator_turn_no OR OLD.ai_stack IS NOT NEW.ai_stack OR OLD.ai_explicit IS NOT NEW.ai_explicit OR OLD.ai_prefix IS NOT NEW.ai_prefix BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('requests', CASE WHEN OLD.rowid IS NOT NEW.rowid OR OLD.id IS NOT NEW.id OR OLD.about_run_id IS NOT NEW.about_run_id OR OLD.answers_question IS NOT NEW.answers_question OR OLD.author IS NOT NEW.author OR OLD.body IS NOT NEW.body OR OLD.head_run_id IS NOT NEW.head_run_id OR OLD.mode IS NOT NEW.mode OR OLD.placement_id IS NOT NEW.placement_id OR OLD.placement_revision IS NOT NEW.placement_revision OR OLD.purpose IS NOT NEW.purpose OR OLD.reason IS NOT NEW.reason OR OLD.reply_to IS NOT NEW.reply_to OR OLD.submitted_at IS NOT NEW.submitted_at OR OLD.task_hash IS NOT NEW.task_hash OR OLD.wait_cycle_id IS NOT NEW.wait_cycle_id OR OLD.lent_task_id IS NOT NEW.lent_task_id OR OLD.loan_request_id IS NOT NEW.loan_request_id THEN 'X' ELSE 'U' END, OLD.id, NEW.id, json_array(OLD.task_id, OLD.conversation_id), json_array(NEW.task_id, NEW.conversation_id)); END;
