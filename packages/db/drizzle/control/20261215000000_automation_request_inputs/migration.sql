-- task_id and saved_at intentionally copy immutable requests facts (written in one tx) for indexed latest-read and purge RETURNING task_id.
CREATE TABLE automation_task_inputs_next (
  request_id TEXT PRIMARY KEY REFERENCES requests(id),
  task_id TEXT NOT NULL REFERENCES tasks(external_id),
  data TEXT NOT NULL CHECK(json_valid(data)),
  saved_at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
INSERT INTO automation_task_inputs_next (request_id, task_id, data, saved_at)
SELECT req.id, old.task_id, old.data, old.saved_at
FROM automation_task_inputs old
JOIN requests req ON req.id = (
  SELECT r.id
  FROM requests r
  WHERE r.task_id = old.task_id
  ORDER BY r.submitted_at ASC, r.rowid ASC
  LIMIT 1
);
--> statement-breakpoint
DROP TABLE automation_task_inputs;
--> statement-breakpoint
ALTER TABLE automation_task_inputs_next RENAME TO automation_task_inputs;
--> statement-breakpoint
CREATE INDEX automation_task_inputs_task ON automation_task_inputs(task_id, saved_at);
--> statement-breakpoint
DROP TRIGGER requests_immutable;
--> statement-breakpoint
UPDATE requests
SET body = body || ' --request ' || id
WHERE id IN (SELECT request_id FROM automation_task_inputs)
  AND body LIKE '%alpacawork automation input --task ' || task_id;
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
UPDATE automation_operations
SET name = 'tasks.createAndRequest'
WHERE name = 'tasks.create' AND request_id IS NOT NULL;
--> statement-breakpoint
UPDATE automation_operation_data
SET data = CASE
  WHEN json_type(data, '$.result.id') IS NOT NULL THEN
    json_set(
      json_remove(data, '$.result.id', '$.input.request'),
      '$.result.taskId',
      json_extract(data, '$.result.id')
    )
  ELSE
    json_remove(data, '$.input.request')
END
WHERE operation_id IN (
  SELECT id FROM automation_operations
  WHERE name IN ('tasks.create', 'tasks.createAndRequest')
)
  AND (
    json_type(data, '$.result.id') IS NOT NULL
    OR json_type(data, '$.input.request') IS NOT NULL
  );
