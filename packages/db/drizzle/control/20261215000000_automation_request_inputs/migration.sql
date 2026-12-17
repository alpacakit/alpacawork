CREATE UNIQUE INDEX requests_id_task ON requests(id, task_id);
--> statement-breakpoint
-- task_id supports task-scoped lookup and purge notifications. The composite FK keeps it consistent with the request.
-- NULL data marks purged input. saved_at records when the input was saved and starts its retention period.
CREATE TABLE automation_task_inputs_next (
  request_id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL,
  data TEXT CHECK(data IS NULL OR json_valid(data)),
  saved_at TEXT NOT NULL,
  FOREIGN KEY(request_id, task_id) REFERENCES requests(id, task_id)
) STRICT;
--> statement-breakpoint
INSERT INTO automation_task_inputs_next (request_id, task_id, data, saved_at)
SELECT (
    SELECT CASE WHEN count(DISTINCT o.request_id) = 1 THEN min(o.request_id) END
    FROM automation_operations o
    JOIN requests r ON r.id = o.request_id AND r.task_id = old.task_id
    WHERE o.requested_task_id = old.task_id
      AND o.name IN ('tasks.create', 'tasks.createAndRequest')
      AND o.outcome = 'done'
  ),
  old.task_id, old.data, old.saved_at
FROM automation_task_inputs old;
--> statement-breakpoint
DROP TABLE automation_task_inputs;
--> statement-breakpoint
ALTER TABLE automation_task_inputs_next RENAME TO automation_task_inputs;
--> statement-breakpoint
CREATE INDEX automation_task_inputs_task ON automation_task_inputs(task_id, saved_at);
--> statement-breakpoint
CREATE INDEX automation_task_inputs_saved ON automation_task_inputs(saved_at) WHERE data IS NOT NULL;
--> statement-breakpoint
UPDATE automation_operations
SET name = 'tasks.createAndRequest'
WHERE name = 'tasks.create'
  AND (request_id IS NOT NULL OR EXISTS (
    SELECT 1 FROM automation_operation_data d
    WHERE d.operation_id = automation_operations.id
      AND json_extract(d.data, '$.input.request') IS NOT 0
  ));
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
--> statement-breakpoint
UPDATE automation_previews
SET result = json_set(result, '$.operations', json((
  SELECT json_group_array(json(
    CASE WHEN json_extract(op.value, '$.name') = 'tasks.create' THEN
      json_set(
        CASE WHEN json_type(op.value, '$.result.id') IS NOT NULL THEN
          json_set(json_remove(op.value, '$.input.request', '$.result.id'),
            '$.result.taskId', op.value -> '$.result.id')
        ELSE json_remove(op.value, '$.input.request')
        END,
        '$.name', CASE WHEN json_extract(op.value, '$.input.request') IS 0
          THEN 'tasks.create' ELSE 'tasks.createAndRequest' END
      )
    ELSE op.value END
  ) ORDER BY op.key)
  FROM json_each(result, '$.operations') op
)))
WHERE json_type(result, '$.operations') = 'array'
  AND EXISTS (
    SELECT 1 FROM json_each(result, '$.operations') op
    WHERE json_extract(op.value, '$.name') = 'tasks.create'
  );
