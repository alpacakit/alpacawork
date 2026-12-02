CREATE TABLE result_decisions (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(external_id),
  source_id TEXT NOT NULL, at TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('request','answer','release','stop','review','own_done','standalone')),
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('user','coordinator','agent')),
  actor_task_id TEXT, actor_placement_id TEXT, actor_run_id TEXT,
  actor_context TEXT CHECK(actor_context IS NULL OR json_type(actor_context)='object'),
  subject_request_id TEXT, subject_run_id TEXT, subject_log_id TEXT, question_id TEXT,
  code TEXT NOT NULL CHECK(code IN ('adopted','fix','redo','dropped','continue','later')),
  cause TEXT, aspects TEXT NOT NULL CHECK(json_type(aspects) = 'array'), note TEXT,
  UNIQUE(source_id, task_id)
) STRICT;
--> statement-breakpoint
CREATE INDEX result_decisions_task ON result_decisions(task_id,at,id);
--> statement-breakpoint
CREATE INDEX result_decisions_actor_task ON result_decisions(actor_task_id);
--> statement-breakpoint
SELECT alpacawork_data_migration('result-decisions-v1');
--> statement-breakpoint
DROP TRIGGER requests_immutable;
--> statement-breakpoint
UPDATE requests SET reason=CASE WHEN json_type(reason,'$.placed') IS NULL THEN NULL ELSE json_remove(reason,'$.taken') END
WHERE json_type(reason,'$.taken') IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER requests_immutable BEFORE UPDATE ON requests WHEN
  NEW.id IS NOT OLD.id OR NEW.task_id IS NOT OLD.task_id OR NEW.placement_id IS NOT OLD.placement_id
  OR NEW.placement_revision IS NOT OLD.placement_revision OR NEW.task_hash IS NOT OLD.task_hash
  OR NEW.conversation_id IS NOT OLD.conversation_id OR NEW.wait_cycle_id IS NOT OLD.wait_cycle_id
  OR NEW.reply_to IS NOT OLD.reply_to OR NEW.head_run_id IS NOT OLD.head_run_id OR NEW.mode IS NOT OLD.mode OR NEW.body IS NOT OLD.body
  OR NEW.answers_question IS NOT OLD.answers_question
  OR NEW.about_run_id IS NOT OLD.about_run_id OR NEW.purpose IS NOT OLD.purpose OR NEW.author IS NOT OLD.author OR NEW.submitted_at IS NOT OLD.submitted_at
  OR NEW.reason IS NOT OLD.reason
BEGIN SELECT RAISE(ABORT,'request ownership is immutable'); END;
--> statement-breakpoint
DROP TRIGGER task_log_update;
--> statement-breakpoint
UPDATE task_log SET entry=CASE WHEN json_type(entry,'$.reason.placed') IS NULL AND json_type(entry,'$.reason.trigger') IS NULL
  THEN json_remove(entry,'$.reason') ELSE json_remove(entry,'$.reason.taken') END
WHERE json_type(entry,'$.reason.taken') IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER task_log_update BEFORE UPDATE ON task_log
BEGIN SELECT RAISE(ABORT,'task log is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER result_decisions_update BEFORE UPDATE ON result_decisions
BEGIN SELECT RAISE(ABORT,'result decisions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER result_decisions_delete BEFORE DELETE ON result_decisions
BEGIN SELECT RAISE(ABORT,'result decisions are immutable'); END;
