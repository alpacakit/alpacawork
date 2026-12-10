CREATE TABLE automations_new (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE CHECK(number BETWEEN 1 AND 999999999),
  external_id TEXT GENERATED ALWAYS AS ('A' || number) VIRTUAL UNIQUE,
  project_task_id TEXT REFERENCES tasks(id),
  name TEXT NOT NULL CHECK(length(trim(name))>0),
  latest_digest TEXT NOT NULL,
  live_digest TEXT,
  enabled INTEGER GENERATED ALWAYS AS (live_digest IS NOT NULL) VIRTUAL,
  revision INTEGER NOT NULL CHECK(revision>0),
  activation_revision INTEGER,
  activation_epoch INTEGER,
  builtin TEXT,
  disabled_reason TEXT CHECK(disabled_reason IN ('consecutive_failures','program_contract_changed','ai_unavailable')),
  next_at TEXT,
  event_after INTEGER CHECK(event_after>=0),
  next_run_number INTEGER NOT NULL DEFAULT 1 CHECK(next_run_number>0),
  deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)),
  total_calls INTEGER NOT NULL DEFAULT 0 CHECK(total_calls>=0),
  total_duration_ms INTEGER NOT NULL DEFAULT 0 CHECK(total_duration_ms>=0),
  total_tokens INTEGER NOT NULL DEFAULT 0 CHECK(total_tokens>=0),
  FOREIGN KEY(id,latest_digest) REFERENCES automation_versions(automation_id,digest) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(id,live_digest) REFERENCES automation_versions(automation_id,digest) DEFERRABLE INITIALLY DEFERRED,
  CHECK((live_digest IS NULL)=(activation_revision IS NULL) AND (live_digest IS NULL)=(activation_epoch IS NULL)),
  CHECK(enabled=0 OR (deleted=0 AND disabled_reason IS NULL)),
  CHECK(enabled=1 OR (next_at IS NULL AND event_after IS NULL))
) STRICT;
--> statement-breakpoint
INSERT INTO automations_new(id,number,project_task_id,name,latest_digest,live_digest,revision,activation_revision,activation_epoch,builtin,disabled_reason,next_at,event_after,next_run_number,deleted,
  total_calls,total_duration_ms,total_tokens)
SELECT id,number,project_task_id,name,latest_digest,live_digest,revision,activation_revision,activation_epoch,builtin,disabled_reason,next_at,event_after,next_run_number,deleted,
  total_calls,total_duration_ms,total_tokens
FROM automations;
--> statement-breakpoint
DROP TABLE automations;
--> statement-breakpoint
ALTER TABLE automations_new RENAME TO automations;
--> statement-breakpoint
ALTER TABLE automation_runs ADD COLUMN project_task_id TEXT REFERENCES tasks(id);
--> statement-breakpoint
UPDATE automation_runs
SET project_task_id=(SELECT a.project_task_id FROM automations a WHERE a.id=automation_runs.automation_id);
--> statement-breakpoint
CREATE INDEX automation_run_project_time ON automation_runs(automation_id,project_task_id,at DESC,number DESC);
--> statement-breakpoint
DROP INDEX automation_daily_skip;
--> statement-breakpoint
CREATE UNIQUE INDEX automation_daily_skip ON automation_runs(automation_id,coalesce(project_task_id,''),skip_day,reason_kind) WHERE skip_day IS NOT NULL;
--> statement-breakpoint
UPDATE automations
SET project_task_id=NULL
WHERE id=(
  SELECT id FROM automations WHERE builtin='instruction-lessons'
  ORDER BY deleted ASC, enabled DESC, number ASC LIMIT 1
);
--> statement-breakpoint
UPDATE automations
SET deleted=1, live_digest=NULL, activation_revision=NULL, activation_epoch=NULL,
  disabled_reason=NULL, next_at=NULL, event_after=NULL, builtin=NULL
WHERE builtin='instruction-lessons' AND project_task_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX automation_builtin ON automations(coalesce(project_task_id,''),builtin) WHERE builtin IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_due ON automations(next_at) WHERE enabled=1 AND next_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_events ON automations(project_task_id,event_after) WHERE enabled=1 AND event_after IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_project ON automations(project_task_id,number);
--> statement-breakpoint
CREATE INDEX automation_active_project ON automations(project_task_id,number) WHERE enabled=1 AND deleted=0;
--> statement-breakpoint
CREATE INDEX automation_active_number ON automations(number) WHERE enabled=1 AND deleted=0;
--> statement-breakpoint
CREATE TABLE automation_operations_new (
  id TEXT PRIMARY KEY,
  project_task_id TEXT REFERENCES tasks(id),
  automation_id TEXT REFERENCES automations(id),
  run_number INTEGER,
  preview_id TEXT,
  ordinal INTEGER NOT NULL,
  name TEXT NOT NULL,
  at TEXT NOT NULL,
  local_day TEXT NOT NULL,
  workspace_day TEXT NOT NULL,
  target TEXT CHECK(target IS NULL OR json_valid(target)),
  outcome TEXT NOT NULL CHECK(outcome IN ('running','done','failed')),
  code TEXT,
  requested_task_id TEXT,
  request_id TEXT,
  urgent INTEGER NOT NULL DEFAULT 0 CHECK(urgent IN (0,1)),
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_usd REAL,
  duration_ms INTEGER,
  call_id TEXT,
  trial INTEGER NOT NULL DEFAULT 0 CHECK(trial IN (0,1))
) STRICT;
--> statement-breakpoint
INSERT INTO automation_operations_new SELECT * FROM automation_operations;
--> statement-breakpoint
DROP TABLE automation_operations;
--> statement-breakpoint
ALTER TABLE automation_operations_new RENAME TO automation_operations;
--> statement-breakpoint
CREATE INDEX automation_ai_cost ON automation_operations(project_task_id,at) WHERE name='ai.ask' AND cost_usd IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_ai_local_day ON automation_operations(automation_id,local_day) WHERE preview_id IS NULL AND name='ai.ask' AND call_id IS NOT NULL AND trial=0;
--> statement-breakpoint
CREATE INDEX automation_live_operation_time ON automation_operations(automation_id,name,at) WHERE preview_id IS NULL AND trial=0 AND outcome='done';
--> statement-breakpoint
CREATE INDEX automation_operations_day ON automation_operations(workspace_day,name);
--> statement-breakpoint
CREATE INDEX automation_operations_preview ON automation_operations(preview_id,ordinal);
--> statement-breakpoint
CREATE INDEX automation_operations_run ON automation_operations(automation_id,run_number,ordinal);
--> statement-breakpoint
CREATE INDEX automation_operations_time ON automation_operations(at);
--> statement-breakpoint
CREATE INDEX automation_urgent_requests ON automation_operations(request_id) WHERE urgent=1;
--> statement-breakpoint
CREATE TABLE automation_previews_new (
  id TEXT PRIMARY KEY,
  project_task_id TEXT REFERENCES tasks(id),
  automation_id TEXT REFERENCES automations(id),
  digest TEXT NOT NULL,
  event TEXT NOT NULL CHECK(json_valid(event)),
  result TEXT CHECK(result IS NULL OR json_valid(result)),
  attempt TEXT CHECK(attempt IS NULL OR json_valid(attempt)),
  at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
INSERT INTO automation_previews_new SELECT * FROM automation_previews;
--> statement-breakpoint
DROP TABLE automation_previews;
--> statement-breakpoint
ALTER TABLE automation_previews_new RENAME TO automation_previews;
--> statement-breakpoint
CREATE INDEX automation_active_preview ON automation_previews(automation_id) WHERE result IS NULL AND attempt IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_recent_preview ON automation_previews(automation_id,digest,at DESC,id);
--> statement-breakpoint
CREATE INDEX automation_unattached_preview ON automation_previews(project_task_id,digest,at DESC,id) WHERE automation_id IS NULL;
--> statement-breakpoint
CREATE TABLE automation_bundles (
  digest TEXT PRIMARY KEY CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  contract_version INTEGER NOT NULL CHECK(contract_version>0),
  files TEXT NOT NULL CHECK(json_valid(files) AND json_type(files)='array')
) STRICT;
--> statement-breakpoint
INSERT INTO automation_bundles(digest,contract_version,files)
SELECT DISTINCT digest,contract_version,files FROM automation_versions;
--> statement-breakpoint
CREATE TABLE automation_versions_new (
  automation_id TEXT NOT NULL REFERENCES automations(id),
  digest TEXT NOT NULL REFERENCES automation_bundles(digest),
  saved_at TEXT NOT NULL,
  saved_by TEXT NOT NULL CHECK(json_valid(saved_by)),
  config TEXT NOT NULL CHECK(json_valid(config) AND json_type(config)='object'),
  docs TEXT NOT NULL CHECK(json_valid(docs) AND json_type(docs)='object'),
  parts TEXT NOT NULL CHECK(json_valid(parts) AND json_type(parts)='array'),
  ai_uses TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(ai_uses) AND json_type(ai_uses)='object'),
  direct_fetch INTEGER NOT NULL DEFAULT 0 CHECK(direct_fetch IN (0,1)),
  review TEXT NOT NULL CHECK(json_valid(review) AND json_type(review)='object'),
  PRIMARY KEY(automation_id,digest)
) STRICT;
--> statement-breakpoint
INSERT INTO automation_versions_new(automation_id,digest,saved_at,saved_by,config,docs,parts,ai_uses,direct_fetch,review)
SELECT automation_id,digest,saved_at,saved_by,config,docs,parts,ai_uses,direct_fetch,review FROM automation_versions;
--> statement-breakpoint
DROP TABLE automation_versions;
--> statement-breakpoint
ALTER TABLE automation_versions_new RENAME TO automation_versions;
--> statement-breakpoint
CREATE TABLE automation_changes_new (
  automation_id TEXT NOT NULL REFERENCES automations(id),
  revision INTEGER NOT NULL CHECK(revision>0),
  kind TEXT NOT NULL CHECK(kind IN ('created','saved','enabled','disabled','restored','deleted','renamed','hook_created','hook_rotated','hook_deleted')),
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
INSERT INTO automation_changes_new(automation_id,revision,kind,actor,digest,acknowledgement,message_id,badge_match,at)
SELECT automation_id,revision,kind,actor,digest,acknowledgement,message_id,badge_match,at FROM automation_changes;
--> statement-breakpoint
DROP TABLE automation_changes;
--> statement-breakpoint
ALTER TABLE automation_changes_new RENAME TO automation_changes;
--> statement-breakpoint
CREATE INDEX automation_change_version ON automation_changes(automation_id,digest,revision) WHERE kind IN ('created','saved');
--> statement-breakpoint
CREATE INDEX automation_change_message ON automation_changes(message_id) WHERE message_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_change_enabled ON automation_changes(automation_id) WHERE kind='enabled';
--> statement-breakpoint
CREATE TEMP TABLE global_automation_integrity (violations INTEGER CHECK(violations=0));
--> statement-breakpoint
INSERT INTO global_automation_integrity SELECT count(*) FROM pragma_foreign_key_check;
--> statement-breakpoint
DROP TABLE global_automation_integrity;
