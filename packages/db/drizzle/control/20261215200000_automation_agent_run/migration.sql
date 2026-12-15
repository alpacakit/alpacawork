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
);
--> statement-breakpoint
DROP INDEX IF EXISTS "automation_ai_cost";
--> statement-breakpoint
DROP INDEX IF EXISTS "automation_ai_local_day";
--> statement-breakpoint
CREATE INDEX "automation_ai_cost" ON "automation_operations"("project_task_id","at") WHERE "name" IN ('agent.run','coordinator.run') AND "cost_usd" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "automation_ai_local_day" ON "automation_operations"("automation_id","local_day") WHERE "preview_id" IS NULL AND "name" IN ('agent.run','coordinator.run') AND "call_id" IS NOT NULL AND "trial"=0;
