-- An automation starts on an event (what it is about), an action (what happened) and who caused it. What was saved in
-- the earlier words is rewritten here, so nothing reads them any more. The only trigger saved until now is an
-- instruction from a person or the coordinator, which is a request that was sent.
ALTER TABLE automation_runs ADD COLUMN trigger_action TEXT;
--> statement-breakpoint
UPDATE automation_runs SET trigger_kind='request',trigger_action='sent' WHERE trigger_kind='task.message';
--> statement-breakpoint
-- The role of the AI asked is the one its placement had when the request was sent.
UPDATE automation_run_data SET event=json_object(
  'kind','request','action','sent','ref',event ->> '$.ref','at',event ->> '$.at','manual',json(event -> '$.manual'),
  'by',json_object('kind',event ->> '$.role'),
  'task',json_set(event -> '$.task',
    '$.projectId',(SELECT p.external_id FROM tasks t JOIN tasks p ON p.id=t.project_task_id WHERE t.external_id=event ->> '$.task.id'),
    '$.parentId',(SELECT p.external_id FROM tasks t JOIN tasks p ON p.id=t.parent_id AND p.kind='task' WHERE t.external_id=event ->> '$.task.id')),
  'title',event ->> '$.title','description',event ->> '$.description','descriptionTruncated',json(event -> '$.descriptionTruncated'),
  'request',json_object('to',coalesce((
    SELECT CASE json_extract(placed.entry,'$.placementEffect') WHEN 'member' THEN 'member' ELSE 'owner' END
    FROM task_log sent JOIN requests q ON q.id=sent.request_id JOIN task_log placed ON placed.task_id=sent.task_id
    WHERE sent.id=event ->> '$.ref' AND json_extract(placed.entry,'$.placementId')=q.placement_id
      AND json_extract(placed.entry,'$.placementEffect') IN ('member','responsible') AND placed.event_sequence<=sent.event_sequence
    ORDER BY placed.event_sequence DESC LIMIT 1),'owner')))
WHERE event ->> '$.kind'='task.message';
--> statement-breakpoint
UPDATE automation_versions SET config=json_set(config,'$.on',json('{"event":"request","where":{"by":["user","coordinator"]}}'))
WHERE config ->> '$.on.event'='task.message';
--> statement-breakpoint
-- A trial of an earlier contract can no longer turn an automation on.
DELETE FROM automation_previews;
