UPDATE "automation_operations" SET "name" = 'agent.run' WHERE "name" = 'ai.ask';
--> statement-breakpoint
UPDATE "automation_runs" SET "reason_kind" = 'limit:agent.run' WHERE "reason_kind" = 'limit:ai.ask';
--> statement-breakpoint
UPDATE "automation_versions"
SET "ai_uses" = json_object(
  'named',
  json(coalesce(
    (
      SELECT json_group_object(
        e.key,
        json((
          SELECT json_group_array(DISTINCT
            CASE v.value
              WHEN 'ai.ask' THEN 'agent.run'
              WHEN 'trigger.ai.ask' THEN 'trigger.agent.run'
              WHEN 'run.ai.ask' THEN 'run.agent.run'
              WHEN 'tasks.create' THEN 'tasks.createAndRequest'
              ELSE v.value
            END
          )
          FROM json_each(e.value) v
        ))
      )
      FROM json_each("automation_versions"."ai_uses") e
    ),
    '{}'
  )),
  'default',
  json('[]')
)
WHERE json_type("ai_uses", '$.named') IS NOT 'object';
--> statement-breakpoint
DROP INDEX IF EXISTS "automation_ai_cost";
--> statement-breakpoint
DROP INDEX IF EXISTS "automation_ai_local_day";
--> statement-breakpoint
CREATE INDEX "automation_ai_cost" ON "automation_operations"("project_task_id","at") WHERE "name" IN ('agent.run','coordinator.run') AND "cost_usd" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "automation_operations_local_day" ON "automation_operations"("automation_id","local_day") WHERE "preview_id" IS NULL AND "trial"=0;
--> statement-breakpoint
CREATE INDEX "task_log_automation_run" ON "task_log"(json_extract("entry",'$.actor.runId'),"ordinal","task_id") WHERE json_extract("entry",'$.actor.kind')='automation' AND json_extract("entry",'$.actor.runId') IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "requests_automation_run" ON "requests"(json_extract("author",'$.automationId'),json_extract("author",'$.runNumber'),"task_id","submitted_at") WHERE "task_id" IS NOT NULL AND json_extract("author",'$.kind')='automation';
--> statement-breakpoint
CREATE INDEX "requests_automation_actor_run" ON "requests"(json_extract("author",'$.runId'),"task_id","submitted_at") WHERE "task_id" IS NOT NULL AND json_extract("author",'$.kind')='automation' AND json_extract("author",'$.runId') IS NOT NULL;
--> statement-breakpoint
UPDATE "automation_run_data"
SET "event" = json_set("event", '$.descriptionTruncated', json('false'))
WHERE "event" IS NOT NULL
  AND json_extract("event", '$.kind') IN ('task.message', 'task.state_changed', 'run.state_changed')
  AND json_type("event", '$.descriptionTruncated') IS NULL;
--> statement-breakpoint
UPDATE "automation_previews"
SET "event" = json_set("event", '$.descriptionTruncated', json('false'))
WHERE json_extract("event", '$.kind') IN ('task.message', 'task.state_changed', 'run.state_changed')
  AND json_type("event", '$.descriptionTruncated') IS NULL;
--> statement-breakpoint
UPDATE automation_previews
SET result = json_set(result, '$.operations', json((
  SELECT json_group_array(json(
    CASE WHEN json_extract(op.value, '$.name') = 'ai.ask' THEN json_set(op.value, '$.name', 'agent.run')
    ELSE op.value END
  ) ORDER BY op.key)
  FROM json_each(result, '$.operations') op
)))
WHERE json_type(result, '$.operations') = 'array'
  AND EXISTS (
    SELECT 1 FROM json_each(result, '$.operations') op
    WHERE json_extract(op.value, '$.name') = 'ai.ask'
  );
