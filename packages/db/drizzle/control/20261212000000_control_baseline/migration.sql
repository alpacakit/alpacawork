CREATE TABLE task_sequence (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), next_number INTEGER NOT NULL CHECK(next_number > 0)) STRICT;
--> statement-breakpoint
CREATE TABLE run_sequence (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), next_number INTEGER NOT NULL CHECK(next_number > 0)) STRICT;
--> statement-breakpoint
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('task','project')),
  number INTEGER NOT NULL UNIQUE CHECK(number > 0), external_id TEXT GENERATED ALWAYS AS (CASE kind WHEN 'task' THEN 'T' WHEN 'project' THEN 'P' END || number) STORED UNIQUE,
  parent_id TEXT REFERENCES tasks(id) DEFERRABLE INITIALLY DEFERRED, project_task_id TEXT REFERENCES tasks(id),
  title TEXT NOT NULL, lifecycle TEXT NOT NULL CHECK(lifecycle IN ('active','archived','deleted')),
  base_state TEXT NOT NULL CHECK(base_state IN ('todo','doing','error','waiting','done','stopped')),
  hold INTEGER NOT NULL CHECK(hold IN (0,1)),
  state TEXT GENERATED ALWAYS AS (CASE WHEN hold=1 THEN 'held' ELSE base_state END) VIRTUAL,
  user_requested INTEGER NOT NULL DEFAULT 0 CHECK(user_requested IN (0,1)),
  settings TEXT CHECK(settings IS NULL OR json_valid(settings)),
  revision INTEGER NOT NULL CHECK(revision > 0), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, analysis_subject TEXT
  CHECK(analysis_subject IS NULL OR (kind = 'task' AND json_type(analysis_subject) = 'object')),
  CHECK(parent_id IS NULL OR parent_id <> id),
  CHECK((kind = 'project') = (project_task_id IS NULL)),
  CHECK(kind = 'project' OR (parent_id IS NOT NULL AND settings IS NULL)),
  CHECK(kind = 'task' OR (user_requested = 0 AND base_state = 'todo' AND hold=0)),
  CHECK(base_state <> 'waiting' OR user_requested = 1)
) STRICT;
--> statement-breakpoint
CREATE TABLE task_dependencies (
  task_id TEXT NOT NULL REFERENCES tasks(external_id),
  after_task_id TEXT NOT NULL REFERENCES tasks(external_id),
  PRIMARY KEY(task_id, after_task_id)
) STRICT;
--> statement-breakpoint
CREATE TABLE task_log (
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
  UNIQUE(task_id,ordinal), UNIQUE(task_id,id)
) STRICT;
--> statement-breakpoint
CREATE TABLE task_log_question (
  log_id TEXT PRIMARY KEY REFERENCES task_log(id),
  question_log_id TEXT NOT NULL UNIQUE REFERENCES task_log(id)
) STRICT;
--> statement-breakpoint
CREATE TABLE log_texts (
  log_id TEXT PRIMARY KEY REFERENCES task_log(id),
  text TEXT NOT NULL CHECK(length(CAST(text AS BLOB)) BETWEEN 1 AND 1048576)
) STRICT;
--> statement-breakpoint
CREATE TABLE agents (id TEXT PRIMARY KEY, created_at TEXT NOT NULL) STRICT;
--> statement-breakpoint
CREATE TABLE placements (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(external_id),
  agent_id TEXT NOT NULL REFERENCES agents(id), profile_key TEXT NOT NULL,
  responsible INTEGER NOT NULL CHECK(responsible IN (0,1)), revision INTEGER NOT NULL CHECK(revision > 0),
  started_at TEXT NOT NULL, ended_at TEXT, ai_prefix TEXT CHECK(ai_prefix IS NULL OR json_valid(ai_prefix)),
  UNIQUE(task_id,id)
) STRICT;
--> statement-breakpoint
CREATE TABLE wait_cycles (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(external_id),
  opened_at TEXT NOT NULL, closed_at TEXT,
  CHECK(closed_at IS NULL OR closed_at >= opened_at)
) STRICT;
--> statement-breakpoint
CREATE TABLE coordinator_conversations (
  id TEXT PRIMARY KEY, started_at TEXT NOT NULL, cleared_at TEXT,
  memo_text TEXT, memo_updated_at TEXT, memo_through_turn_no INTEGER, visible_turns INTEGER NOT NULL DEFAULT 0 CHECK(visible_turns >= 0)) STRICT;
--> statement-breakpoint
CREATE TABLE requests (
  id TEXT PRIMARY KEY, task_id TEXT REFERENCES tasks(external_id), placement_id TEXT,
  placement_revision INTEGER, task_hash TEXT,
  conversation_id TEXT REFERENCES coordinator_conversations(id), wait_cycle_id TEXT REFERENCES wait_cycles(id),
  head_run_id INTEGER REFERENCES runs(id), about_run_id INTEGER REFERENCES runs(id),
  answers_question TEXT REFERENCES task_log(id),
  mode TEXT NOT NULL CHECK(mode IN ('continue','new')), body TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('instruction','review_send_back','return_continuation')),
  author TEXT NOT NULL CHECK(json_valid(author)),
  submitted_at TEXT NOT NULL,
  delivery_state TEXT NOT NULL CHECK(delivery_state IN ('queued','waiting_for_run','waiting_for_session','recorded_unconfirmed','aborted')),
  reply_to TEXT REFERENCES requests(id) CHECK(reply_to IS NULL OR conversation_id IS NOT NULL), ai_stack TEXT CHECK(ai_stack IS NULL OR json_valid(ai_stack)), ai_explicit INTEGER NOT NULL DEFAULT 0 CHECK(ai_explicit IN (0,1)), ai_prefix TEXT CHECK(ai_prefix IS NULL OR json_valid(ai_prefix)), reason TEXT CHECK(reason IS NULL OR
  (task_id IS NOT NULL AND purpose <> 'return_continuation' AND json_type(reason) = 'object')), coordinator_turn_no INTEGER CHECK(coordinator_turn_no IS NULL OR (coordinator_turn_no > 0 AND conversation_id IS NOT NULL)), coordinator_input TEXT CHECK(coordinator_input IS NULL OR json_valid(coordinator_input)), coordinator_files_expired_at TEXT, coordinator_tasks_set INTEGER NOT NULL DEFAULT 0
  CHECK(coordinator_tasks_set IN (0,1) AND (coordinator_tasks_set=0 OR coordinator_turn_no IS NOT NULL)),
  FOREIGN KEY(task_id,placement_id) REFERENCES placements(task_id,id),
  CHECK((conversation_id IS NULL) = (task_id IS NOT NULL)),
  CHECK(task_id IS NULL OR (placement_id IS NOT NULL AND placement_revision IS NOT NULL AND task_hash IS NOT NULL)),
  CHECK(conversation_id IS NULL OR
    (placement_id IS NULL AND placement_revision IS NULL AND task_hash IS NULL AND purpose = 'instruction' AND json_extract(author,'$.kind') IS 'human')),
  CHECK((purpose <> 'return_continuation' AND json_extract(author,'$.kind') IS 'placement') = (wait_cycle_id IS NOT NULL)),
  CHECK(purpose <> 'return_continuation' OR json_extract(author,'$.kind') IS 'placement'),
  FOREIGN KEY(task_id,head_run_id) REFERENCES runs(task_id,id),
  FOREIGN KEY(task_id,about_run_id) REFERENCES runs(task_id,id),
  CHECK(about_run_id IS NULL OR (purpose = 'review_send_back' AND about_run_id IS head_run_id))
) STRICT;
--> statement-breakpoint
CREATE TABLE task_stop_epochs (
  task_id TEXT PRIMARY KEY REFERENCES tasks(external_id), stop_id TEXT NOT NULL REFERENCES task_log(id)
) STRICT;
--> statement-breakpoint
CREATE TABLE task_start_grants (
  request_id TEXT PRIMARY KEY REFERENCES requests(id),
  path TEXT NOT NULL CHECK(json_valid(path)), intent TEXT CHECK(intent IS NULL OR json_valid(intent))
) STRICT;
--> statement-breakpoint
CREATE TABLE returns (
  id TEXT PRIMARY KEY, request_id TEXT REFERENCES requests(id),
  to_task_id TEXT NOT NULL REFERENCES tasks(external_id),
  outcome TEXT NOT NULL CHECK(outcome IN ('succeeded','failed','stopped','needs_review','closed','moved','question','urgent','answer','handover','child_added','work_changed')),
  boundary_run_id INTEGER REFERENCES runs(id), cause_log_id TEXT REFERENCES task_log(id), hold_reason TEXT, created_at TEXT NOT NULL,
  CHECK((request_id IS NULL) = (outcome IN ('question','urgent','answer','handover','child_added','work_changed'))),
  CHECK(outcome IN ('succeeded','failed','stopped','needs_review','closed','moved') OR cause_log_id IS NOT NULL)
) STRICT;
--> statement-breakpoint
CREATE TABLE return_deliveries (
  return_id TEXT NOT NULL REFERENCES returns(id), wake_request_id TEXT NOT NULL REFERENCES requests(id),
  reserved_at TEXT NOT NULL, received_at TEXT, consumed_at TEXT, released_at TEXT, release_reason TEXT,
  PRIMARY KEY(return_id,wake_request_id),
  CHECK((released_at IS NULL) = (release_reason IS NULL)),
  CHECK(consumed_at IS NULL OR received_at IS NOT NULL), CHECK(consumed_at IS NULL OR released_at IS NULL)
) STRICT;
--> statement-breakpoint
CREATE TABLE return_resolutions (
  return_id TEXT PRIMARY KEY REFERENCES returns(id),
  reason TEXT NOT NULL CHECK(reason IN ('question_closed','seat_finished','origin_stopped','migrated_handled')), at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE TABLE cli_operations (
  op_id TEXT PRIMARY KEY, operation TEXT NOT NULL,
  fingerprint TEXT NOT NULL, status INTEGER NOT NULL, response_json TEXT NOT NULL CHECK(json_valid(response_json)),
  committed_at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE TABLE task_dialogues (
  task_uuid TEXT NOT NULL REFERENCES tasks(id), request_id TEXT NOT NULL REFERENCES requests(id),
  PRIMARY KEY(task_uuid,request_id)
) STRICT;
--> statement-breakpoint
CREATE TABLE coordinator_refusals (
  request_id TEXT NOT NULL REFERENCES requests(id), task_uuid TEXT NOT NULL REFERENCES tasks(id),
  refused_at TEXT NOT NULL, problem_json TEXT CHECK(problem_json IS NULL OR json_valid(problem_json)),
  code_only TEXT,
  CHECK((problem_json IS NULL AND code_only IS NOT NULL) OR (problem_json IS NOT NULL AND code_only IS NULL))
) STRICT;
--> statement-breakpoint
CREATE TABLE file_operations (
  id TEXT PRIMARY KEY, op_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK(kind IN ('put','delete','move')),
  task_uuid TEXT REFERENCES tasks(id), source_path TEXT, destination_path TEXT,
  old_digest TEXT, new_digest TEXT, stage_path TEXT, tombstone_path TEXT,
  fingerprint TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('prepared','published','needs_review')),
  result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json))
) STRICT;
--> statement-breakpoint
CREATE TABLE file_path_reservations (
  path TEXT PRIMARY KEY, operation_id TEXT NOT NULL REFERENCES file_operations(id)
) STRICT;
--> statement-breakpoint
CREATE TABLE workspace_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL UNIQUE) STRICT;
--> statement-breakpoint
CREATE TABLE run_attempts (
 run_no INTEGER PRIMARY KEY REFERENCES runs(id), attempt_id TEXT NOT NULL UNIQUE,
 launch_json TEXT NOT NULL CHECK(json_valid(launch_json)), next_seq INTEGER NOT NULL DEFAULT 1, last_digest TEXT,
 claimed INTEGER NOT NULL DEFAULT 0, spawn_intent INTEGER NOT NULL DEFAULT 0, started_json TEXT CHECK(started_json IS NULL OR json_valid(started_json)),
 completed_digest TEXT, diagnostic TEXT CHECK(diagnostic IS NULL OR json_valid(diagnostic)), dirty INTEGER NOT NULL DEFAULT 0,
 acked_seq INTEGER NOT NULL DEFAULT 0 CHECK(acked_seq>=0 AND acked_seq<next_seq)
) STRICT;
--> statement-breakpoint
CREATE TABLE run_inputs (
 input_id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES run_attempts(attempt_id), instruction_run_no INTEGER NOT NULL REFERENCES runs(id),
 content_digest TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('reserved','attempted','taken','not_sent','uncertain','resolved')),
 initial INTEGER NOT NULL CHECK(initial IN (0,1)), receipt_json TEXT CHECK(receipt_json IS NULL OR json_valid(receipt_json))
) STRICT;
--> statement-breakpoint
CREATE TABLE control_migration_sources (
  id TEXT PRIMARY KEY, metadata TEXT NOT NULL CHECK(json_valid(metadata)), evidence_digest TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE TABLE control_migration_evidence (
  source_id TEXT NOT NULL REFERENCES control_migration_sources(id) DEFERRABLE INITIALLY DEFERRED,
  table_name TEXT NOT NULL, source_rowid TEXT NOT NULL, cells TEXT NOT NULL CHECK(json_valid(cells)),
  PRIMARY KEY(source_id,table_name,source_rowid)
) STRICT;
--> statement-breakpoint
CREATE TABLE "run_commands" (
 attempt_id TEXT NOT NULL REFERENCES run_attempts(attempt_id), seq INTEGER NOT NULL CHECK(seq>0), command_id TEXT NOT NULL UNIQUE,
 type TEXT NOT NULL CHECK(type IN ('input','cancel-input','stop')), input_id TEXT, instruction_run_no INTEGER REFERENCES runs(id),
 operation_id TEXT, text TEXT, content_digest TEXT, published INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(attempt_id,seq)
) STRICT;
--> statement-breakpoint
CREATE TABLE field_defs (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 40),
  definition TEXT NOT NULL CHECK(json_valid(definition) AND json_extract(definition,'$.id') IS id),
  updated_at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE TABLE project_fields (
  project_task_id TEXT NOT NULL REFERENCES tasks(id),
  position INTEGER NOT NULL CHECK(position >= 0),
  field_id TEXT NOT NULL CHECK(length(field_id) BETWEEN 1 AND 40),
  PRIMARY KEY(project_task_id, position), UNIQUE(project_task_id, field_id)
) STRICT;
--> statement-breakpoint
CREATE TABLE task_values (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  field_id TEXT NOT NULL CHECK(length(field_id) BETWEEN 1 AND 40),
  value TEXT NOT NULL CHECK(json_valid(value)),
  PRIMARY KEY(task_id, field_id)
) STRICT;
--> statement-breakpoint
CREATE TABLE "runs" (
  id INTEGER PRIMARY KEY CHECK(id > 0),
  record TEXT NOT NULL CHECK(json_valid(record)), prompt TEXT NOT NULL DEFAULT '',
  result TEXT, result_state TEXT NOT NULL DEFAULT 'pending'
    CHECK(result_state IN ('present','pending','missing','too_large','unreadable')),
  state TEXT GENERATED ALWAYS AS (json_extract(record,'$.state')) STORED,
  session_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.session.id')) STORED,
  caller_run TEXT GENERATED ALWAYS AS (json_extract(record,'$.caller.run')) STORED,
  task_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.task')) VIRTUAL REFERENCES tasks(external_id),
  placement_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.placementId')) VIRTUAL REFERENCES placements(id),
  request_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.requestId')) VIRTUAL REFERENCES requests(id),
  resumes_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.resumes')) VIRTUAL,
  into_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.into')) VIRTUAL,
  conversation_id TEXT GENERATED ALWAYS AS (json_extract(record,'$.conversationId')) VIRTUAL,
  attempt INTEGER GENERATED ALWAYS AS (coalesce(json_extract(record,'$.attempt'),0)) VIRTUAL,
  UNIQUE(task_id,id),
  UNIQUE(request_id,attempt),
  CHECK(attempt >= 0),
  CHECK(json_extract(record,'$.id') = 'R' || id),
  CHECK((json_extract(record,'$.role') = 'coordinator') = (task_id IS NULL)),
  CHECK((task_id IS NULL) = (conversation_id IS NOT NULL)),
  CHECK(task_id IS NOT NULL OR (placement_id IS NULL AND caller_run IS NULL AND request_id IS NOT NULL))
) STRICT;
--> statement-breakpoint
CREATE TABLE compactions (
  id TEXT PRIMARY KEY, run_no INTEGER NOT NULL UNIQUE REFERENCES runs(id), focus TEXT,
  state TEXT NOT NULL CHECK(state IN ('pending','sent','compacted','failed','unknown','dropped')),
  attempt_id TEXT REFERENCES run_attempts(attempt_id) DEFERRABLE INITIALLY DEFERRED, message TEXT, ended_at TEXT,
  CHECK(CASE state WHEN 'pending' THEN attempt_id IS NULL AND ended_at IS NULL
    WHEN 'sent' THEN attempt_id IS NOT NULL AND ended_at IS NULL WHEN 'dropped' THEN ended_at IS NOT NULL
    ELSE attempt_id IS NOT NULL AND ended_at IS NOT NULL END)
) STRICT;
--> statement-breakpoint
CREATE TABLE task_value_versions (
  id INTEGER PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  field_id TEXT NOT NULL CHECK(length(field_id) BETWEEN 1 AND 40),
  replaced_at TEXT NOT NULL,
  value TEXT CHECK(value IS NULL OR json_valid(value))
, change_log_id TEXT REFERENCES task_log(id)) STRICT;
--> statement-breakpoint
CREATE TABLE task_value_versions_since (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE TABLE coordinator_resets (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES coordinator_conversations(id),
  reason TEXT NOT NULL CHECK(json_valid(reason)), requested_at TEXT NOT NULL,
  before_request_id TEXT REFERENCES requests(id), start_run_no INTEGER REFERENCES runs(id),
  memo_text TEXT, memo_updated_at TEXT,
  CHECK((start_run_no IS NULL) = (before_request_id IS NULL))
) STRICT;
--> statement-breakpoint
CREATE TABLE coordinator_reset_ops (
  id TEXT PRIMARY KEY, reset_id TEXT NOT NULL REFERENCES coordinator_resets(id)
) STRICT;
--> statement-breakpoint
CREATE TABLE result_decisions (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(external_id),
  source_id TEXT NOT NULL, at TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('request','answer','release','stop','review','own_done','standalone')),
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('user','coordinator','agent')),
  actor_task_id TEXT, actor_placement_id TEXT, actor_run_id INTEGER REFERENCES runs(id),
  actor_context TEXT CHECK(actor_context IS NULL OR json_type(actor_context)='object'),
  subject_request_id TEXT, subject_run_id INTEGER REFERENCES runs(id), subject_log_id TEXT, question_id TEXT,
  code TEXT NOT NULL CHECK(code IN ('adopted','fix','redo','dropped','continue','later')),
  cause TEXT, aspects TEXT NOT NULL CHECK(json_type(aspects) = 'array'), note TEXT,
  FOREIGN KEY(actor_task_id,actor_run_id) REFERENCES runs(task_id,id),
  FOREIGN KEY(task_id,subject_run_id) REFERENCES runs(task_id,id),
  CHECK(actor_run_id IS NULL OR actor_task_id IS NOT NULL),
  UNIQUE(source_id, task_id)
) STRICT;
--> statement-breakpoint
CREATE TABLE run_usage_observations (
  run_no INTEGER PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  evidence TEXT NOT NULL CHECK(json_valid(evidence))
) STRICT;
--> statement-breakpoint
CREATE TABLE check_catalog_events (
  seq INTEGER PRIMARY KEY,
  project_task_id TEXT REFERENCES tasks(id),
  entry TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('folder', 'added', 'changed', 'deleted', 'promoted', 'followed', 'overridden', 'unfollowed')),
  definition TEXT CHECK(definition IS NULL OR json_valid(definition)),
  at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK(json_valid(actor)),
  source_task_id TEXT REFERENCES tasks(id),
  run_id INTEGER REFERENCES runs(id)
) STRICT;
--> statement-breakpoint
CREATE TABLE checklist_events (
  seq INTEGER PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  item INTEGER NOT NULL CHECK(item > 0),
  kind TEXT NOT NULL CHECK(kind IN ('added', 'ok', 'ng', 'reopened', 'excluded')),
  at TEXT NOT NULL,
  run_id INTEGER REFERENCES runs(id),
  because TEXT,
  detail TEXT NOT NULL CHECK(json_valid(detail))
) STRICT;
--> statement-breakpoint
CREATE TABLE checklist_reviews (
  request_id TEXT NOT NULL REFERENCES requests(id),
  item INTEGER NOT NULL CHECK(item > 0),
  version INTEGER NOT NULL CHECK(version > 0),
  generation INTEGER NOT NULL CHECK(generation >= 0),
  PRIMARY KEY(request_id, item)
) STRICT;
--> statement-breakpoint
CREATE TABLE checklist_submissions (
  log_id TEXT NOT NULL REFERENCES task_log(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  through INTEGER NOT NULL CHECK(through >= 0),
  PRIMARY KEY(log_id, task_id)
) STRICT;
--> statement-breakpoint
CREATE TABLE run_events (
  id TEXT PRIMARY KEY,
  event_sequence INTEGER NOT NULL UNIQUE CHECK(event_sequence > 0),
  run_id INTEGER NOT NULL REFERENCES runs(id),
  "to" TEXT NOT NULL CHECK("to" IN ('running','succeeded','failed','stopped')),
  at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_cursor (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  event_sequence INTEGER NOT NULL CHECK(event_sequence >= 0)
) STRICT;
--> statement-breakpoint
CREATE TABLE analysis_run_skills (
  run_id INTEGER PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  parser_version INTEGER NOT NULL CHECK(parser_version > 0),
  state TEXT NOT NULL CHECK(state IN ('complete','partial','unsupported')),
  names TEXT NOT NULL CHECK(json_valid(names) AND json_type(names)='array'),
  observed_at INTEGER NOT NULL CHECK(observed_at>=0)
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_pending_skill_events (
  automation_id TEXT NOT NULL REFERENCES automations(id),
  event_sequence INTEGER NOT NULL CHECK(event_sequence>0),
  PRIMARY KEY(automation_id,event_sequence)
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_secrets (
  automation_id TEXT PRIMARY KEY REFERENCES automations(id),
  hook_token TEXT NOT NULL CHECK(length(hook_token)=43 AND hook_token NOT GLOB '*[^A-Za-z0-9_-]*')
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_destinations (
  project_task_id TEXT NOT NULL REFERENCES tasks(id),
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version>0),
  PRIMARY KEY(project_task_id,name)
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_destination_secrets (
  project_task_id TEXT NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version>0),
  restore_id TEXT NOT NULL,
  url TEXT NOT NULL,
  header TEXT CHECK(header IS NULL OR json_valid(header)),
  signing_key TEXT NOT NULL,
  PRIMARY KEY(project_task_id,name),
  FOREIGN KEY(project_task_id,name) REFERENCES automation_destinations(project_task_id,name)
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_runs (
  automation_id TEXT NOT NULL REFERENCES automations(id),
  number INTEGER NOT NULL CHECK(number>0),
  digest TEXT NOT NULL,
  activation_revision INTEGER,
  activation_epoch INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  mode TEXT NOT NULL CHECK(mode IN ('live','trial')),
  trigger_kind TEXT NOT NULL,
  trigger_ref TEXT NOT NULL,
  task_id TEXT,
  manual INTEGER NOT NULL DEFAULT 0 CHECK(manual IN (0,1)),
  state TEXT NOT NULL CHECK(state IN ('waiting','running','skipped','done','failed','stopped')),
  phase TEXT CHECK(phase IN ('trigger','run','stopping')),
  at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1 CHECK(count>0),
  folded_matches TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(folded_matches)),
  expires_at TEXT,
  started_at TEXT,
  phase_started_at TEXT,
  run_started_at TEXT,
  finished_at TEXT,
  reason_kind TEXT,
  reason TEXT,
  trigger_result TEXT CHECK(trigger_result IS NULL OR json_valid(trigger_result)),
  summary TEXT,
  notify INTEGER NOT NULL DEFAULT 0 CHECK(notify IN (0,1)),
  error TEXT CHECK(error IS NULL OR json_valid(error)),
  failed_phase TEXT CHECK(failed_phase IN ('trigger','run')),
  resolved_at TEXT,
  skip_day TEXT,
  attempt TEXT CHECK(attempt IS NULL OR json_valid(attempt)), project_task_id TEXT REFERENCES tasks(id),
  PRIMARY KEY(automation_id,number),
  FOREIGN KEY(automation_id,digest) REFERENCES automation_versions(automation_id,digest),
  CHECK(state='running' OR phase IS NULL),
  CHECK((state IN ('waiting','running'))=(finished_at IS NULL))
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_run_data (
  automation_id TEXT NOT NULL,
  run_number INTEGER NOT NULL,
  event TEXT CHECK(event IS NULL OR json_valid(event)),
  report TEXT,
  output TEXT CHECK(output IS NULL OR json_valid(output)),
  saved_at TEXT NOT NULL,
  PRIMARY KEY(automation_id,run_number),
  FOREIGN KEY(automation_id,run_number) REFERENCES automation_runs(automation_id,number) ON DELETE CASCADE
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_signal_items (
  automation_id TEXT NOT NULL,
  run_number INTEGER NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence>0),
  item TEXT NOT NULL CHECK(json_valid(item)),
  PRIMARY KEY(automation_id,run_number,sequence),
  FOREIGN KEY(automation_id,run_number) REFERENCES automation_runs(automation_id,number) ON DELETE CASCADE
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_trigger_receipts (
  op_id TEXT PRIMARY KEY REFERENCES cli_operations(op_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  automation_id TEXT NOT NULL REFERENCES automations(id)
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_signal_receipts (
  automation_id TEXT NOT NULL REFERENCES automations(id),
  key TEXT NOT NULL,
  id TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL,
  run_number INTEGER NOT NULL,
  at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('accepted','coalesced','skipped')),
  reason_kind TEXT,
  settled_at TEXT,
  PRIMARY KEY(automation_id,key)
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_operation_data (
  operation_id TEXT PRIMARY KEY REFERENCES automation_operations(id) ON DELETE CASCADE,
  data TEXT NOT NULL CHECK(json_valid(data))
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_task_inputs (
  task_id TEXT PRIMARY KEY REFERENCES tasks(external_id),
  data TEXT NOT NULL CHECK(json_valid(data)),
  saved_at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE TABLE automation_save_requests (
  op_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  automation_id TEXT NOT NULL REFERENCES automations(id),
  digest TEXT NOT NULL,
  FOREIGN KEY(automation_id,digest) REFERENCES automation_versions(automation_id,digest)
) STRICT;
--> statement-breakpoint
CREATE TABLE "automations" (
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
CREATE TABLE "automation_operations" (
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
CREATE TABLE "automation_previews" (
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
CREATE TABLE automation_bundles (
  digest TEXT PRIMARY KEY CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  contract_version INTEGER NOT NULL CHECK(contract_version>0),
  files TEXT NOT NULL CHECK(json_valid(files) AND json_type(files)='array')
) STRICT;
--> statement-breakpoint
CREATE TABLE "automation_versions" (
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
CREATE TABLE "automation_changes" (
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
CREATE VIEW automation_event_tail AS SELECT max(
  coalesce((SELECT max(event_sequence) FROM task_log),0),
  coalesce((SELECT max(event_sequence) FROM run_events),0)
) AS sequence;
--> statement-breakpoint
CREATE INDEX tasks_parent ON tasks(parent_id);
--> statement-breakpoint
CREATE INDEX tasks_project ON tasks(project_task_id,id,external_id,revision);
--> statement-breakpoint
CREATE INDEX task_log_message ON task_log(json_extract(entry,'$.actor.message'))
  WHERE json_extract(entry,'$.actor.message') IS NOT NULL;
--> statement-breakpoint
CREATE INDEX task_log_handoffs ON task_log(julianday(at) DESC,task_id) WHERE json_extract(entry,'$.toState') IN ('done','waiting');
--> statement-breakpoint
CREATE UNIQUE INDEX placements_one_responsible ON placements(task_id) WHERE ended_at IS NULL AND responsible = 1;
--> statement-breakpoint
CREATE UNIQUE INDEX placements_one_active_person ON placements(task_id,agent_id) WHERE ended_at IS NULL;
--> statement-breakpoint
CREATE INDEX wait_cycles_task ON wait_cycles(task_id);
--> statement-breakpoint
CREATE UNIQUE INDEX wait_cycles_one_open ON wait_cycles(task_id) WHERE closed_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX coordinator_conversations_one_open ON coordinator_conversations((cleared_at IS NULL)) WHERE cleared_at IS NULL;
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
CREATE UNIQUE INDEX returns_close ON returns(request_id) WHERE request_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX returns_notice ON returns(cause_log_id,outcome) WHERE request_id IS NULL;
--> statement-breakpoint
CREATE INDEX returns_destination ON returns(to_task_id,id,hold_reason);
--> statement-breakpoint
CREATE INDEX return_deliveries_marks ON return_deliveries(return_id,received_at,consumed_at,released_at);
--> statement-breakpoint
CREATE UNIQUE INDEX return_delivery_active ON return_deliveries(return_id) WHERE released_at IS NULL;
--> statement-breakpoint
CREATE INDEX task_dialogues_request ON task_dialogues(request_id);
--> statement-breakpoint
CREATE INDEX coordinator_refusals_request ON coordinator_refusals(request_id);
--> statement-breakpoint
CREATE INDEX file_operations_moved ON file_operations(source_path) WHERE kind='move' AND state='published';
--> statement-breakpoint
CREATE INDEX run_attempts_dirty ON run_attempts(run_no) WHERE dirty=1;
--> statement-breakpoint
CREATE INDEX run_attempts_open ON run_attempts(run_no) WHERE completed_digest IS NULL OR diagnostic IS NOT NULL OR acked_seq<next_seq-1;
--> statement-breakpoint
CREATE UNIQUE INDEX run_inputs_reservation ON run_inputs(instruction_run_no) WHERE state<>'not_sent';
--> statement-breakpoint
CREATE INDEX run_inputs_attempt ON run_inputs(attempt_id,state);
--> statement-breakpoint
CREATE INDEX run_inputs_instruction ON run_inputs(instruction_run_no);
--> statement-breakpoint
CREATE INDEX run_inputs_uncertain ON run_inputs(instruction_run_no,attempt_id) WHERE state='uncertain';
--> statement-breakpoint
CREATE INDEX run_commands_unpublished ON run_commands(type) WHERE published=0;
--> statement-breakpoint
CREATE INDEX task_log_questions ON task_log(task_id,json_extract(entry,'$.askedTo')) WHERE json_extract(entry,'$.kind')='asked';
--> statement-breakpoint
CREATE INDEX runs_state ON runs(state);
--> statement-breakpoint
CREATE INDEX runs_session ON runs(session_id);
--> statement-breakpoint
CREATE INDEX runs_caller ON runs(caller_run);
--> statement-breakpoint
CREATE INDEX runs_task ON runs(task_id,state,result_state,id);
--> statement-breakpoint
CREATE INDEX runs_placement ON runs(placement_id);
--> statement-breakpoint
CREATE INDEX runs_conversation ON runs(conversation_id);
--> statement-breakpoint
CREATE INDEX compactions_attempt ON compactions(attempt_id) WHERE attempt_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX task_value_versions_task ON task_value_versions(task_id, replaced_at);
--> statement-breakpoint
CREATE INDEX task_value_versions_change ON task_value_versions(change_log_id) WHERE change_log_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX task_value_versions_order ON task_value_versions(task_id, field_id, id);
--> statement-breakpoint
CREATE UNIQUE INDEX coordinator_request_turn_no ON requests(conversation_id,coordinator_turn_no)
  WHERE coordinator_turn_no IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX coordinator_pending_reset ON coordinator_resets(conversation_id) WHERE start_run_no IS NULL;
--> statement-breakpoint
CREATE INDEX coordinator_started_reset ON coordinator_resets(conversation_id,start_run_no) WHERE start_run_no IS NOT NULL;
--> statement-breakpoint
CREATE INDEX coordinator_reset_before ON coordinator_resets(before_request_id) WHERE before_request_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX coordinator_active_runs ON runs(conversation_id,id)
  WHERE conversation_id IS NOT NULL AND state IN ('queued','running','needs_review');
--> statement-breakpoint
CREATE INDEX coordinator_rate_limit_runs ON runs(conversation_id,
  coalesce(unixepoch(json_extract(record,'$.availability.resetsAt'),'subsec'),unixepoch(json_extract(record,'$.ended_at'),'subsec')+3600))
  WHERE conversation_id IS NOT NULL AND state='failed' AND json_extract(record,'$.availability') IS NOT NULL;
--> statement-breakpoint
CREATE INDEX coordinator_successful_runs ON runs(conversation_id,unixepoch(json_extract(record,'$.started_at'),'subsec'))
  WHERE conversation_id IS NOT NULL AND state='succeeded';
--> statement-breakpoint
CREATE INDEX coordinator_retry_runs ON runs(conversation_id,json_extract(record,'$.message.retryOf'))
  WHERE conversation_id IS NOT NULL AND json_extract(record,'$.message.retryOf') IS NOT NULL;
--> statement-breakpoint
CREATE INDEX coordinator_delivery_diagnostics ON run_attempts(run_no) WHERE diagnostic IS NOT NULL;
--> statement-breakpoint
CREATE INDEX coordinator_delivery_inputs ON run_inputs(attempt_id) WHERE state IN ('reserved','attempted','uncertain');
--> statement-breakpoint
CREATE INDEX result_decisions_task ON result_decisions(task_id,at,id);
--> statement-breakpoint
CREATE INDEX result_decisions_actor_task ON result_decisions(actor_task_id);
--> statement-breakpoint
CREATE INDEX check_catalog_entry ON check_catalog_events(entry, seq DESC);
--> statement-breakpoint
CREATE INDEX check_catalog_project_revision ON check_catalog_events(project_task_id, seq DESC);
--> statement-breakpoint
CREATE INDEX checklist_events_task ON checklist_events(task_id, seq);
--> statement-breakpoint
CREATE INDEX checklist_events_item ON checklist_events(task_id, item, seq);
--> statement-breakpoint
CREATE UNIQUE INDEX checklist_item_identity ON checklist_events(task_id, item) WHERE kind='added';
--> statement-breakpoint
CREATE UNIQUE INDEX checklist_trial_identity ON checklist_events(json_extract(detail, '$.trial.id'))
  WHERE json_type(detail, '$.trial.id') = 'text';
--> statement-breakpoint
CREATE UNIQUE INDEX task_log_event_sequence ON task_log(event_sequence);
--> statement-breakpoint
CREATE INDEX automation_task_origin ON task_log(json_extract(entry,'$.origin.automationId'),json_extract(entry,'$.origin.runNumber'))
  WHERE ordinal=0 AND json_extract(entry,'$.actor.kind')='automation';
--> statement-breakpoint
CREATE INDEX run_events_recent ON run_events(julianday(at),event_sequence);
--> statement-breakpoint
CREATE INDEX automation_run_timeline ON automation_runs(at DESC,automation_id,number DESC);
--> statement-breakpoint
CREATE INDEX automation_run_owner_timeline ON automation_runs(automation_id,at DESC,number DESC,mode);
--> statement-breakpoint
CREATE INDEX automation_running ON automation_runs(at) WHERE state='running';
--> statement-breakpoint
CREATE INDEX automation_running_owner ON automation_runs(automation_id) WHERE state='running';
--> statement-breakpoint
CREATE INDEX automation_stopping ON automation_runs(automation_id,at) WHERE state='running' AND phase='stopping';
--> statement-breakpoint
CREATE INDEX automation_event_task ON automation_runs(task_id,at DESC,automation_id,number DESC)
  WHERE task_id IS NOT NULL AND mode='live';
--> statement-breakpoint
CREATE INDEX automation_live_finish ON automation_runs(automation_id,finished_at DESC,number DESC)
  WHERE mode='live' AND finished_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_live_notification ON automation_runs(automation_id,finished_at DESC) WHERE mode='live' AND notify=1;
--> statement-breakpoint
CREATE INDEX automation_unresolved_failure ON automation_runs(automation_id,finished_at DESC,number DESC)
  WHERE mode='live' AND state='failed' AND resolved_at IS NULL;
--> statement-breakpoint
CREATE INDEX automation_first_unresolved_failure ON automation_runs(automation_id,number)
  WHERE mode='live' AND state='failed' AND resolved_at IS NULL;
--> statement-breakpoint
CREATE INDEX automation_done_notification ON automation_runs(finished_at DESC) WHERE mode='live' AND notify=1 AND state='done';
--> statement-breakpoint
CREATE INDEX automation_run_recent ON automation_runs(automation_id,last_at) WHERE mode='live';
--> statement-breakpoint
CREATE UNIQUE INDEX automation_waiting_signal ON automation_runs(automation_id) WHERE state='waiting';
--> statement-breakpoint
CREATE INDEX automation_live_start ON automation_runs(automation_id,run_started_at) WHERE mode='live' AND run_started_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_trigger_receipts_owner ON automation_trigger_receipts(automation_id);
--> statement-breakpoint
CREATE INDEX automation_receipt_time ON automation_signal_receipts(automation_id,at);
--> statement-breakpoint
CREATE INDEX automation_run_project_time ON automation_runs(automation_id,project_task_id,at DESC,number DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX automation_daily_skip ON automation_runs(automation_id,coalesce(project_task_id,''),skip_day,reason_kind) WHERE skip_day IS NOT NULL;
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
CREATE INDEX automation_active_preview ON automation_previews(automation_id) WHERE result IS NULL AND attempt IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_recent_preview ON automation_previews(automation_id,digest,at DESC,id);
--> statement-breakpoint
CREATE INDEX automation_unattached_preview ON automation_previews(project_task_id,digest,at DESC,id) WHERE automation_id IS NULL;
--> statement-breakpoint
CREATE INDEX automation_change_version ON automation_changes(automation_id,digest,revision) WHERE kind IN ('created','saved');
--> statement-breakpoint
CREATE INDEX automation_change_message ON automation_changes(message_id) WHERE message_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_change_enabled ON automation_changes(automation_id) WHERE kind='enabled';
--> statement-breakpoint
CREATE TRIGGER control_migration_sources_update BEFORE UPDATE ON control_migration_sources BEGIN
  SELECT RAISE(ABORT,'migration snapshot is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER control_migration_evidence_insert BEFORE INSERT ON control_migration_evidence
WHEN EXISTS (SELECT 1 FROM control_migration_sources WHERE id=NEW.source_id) BEGIN
  SELECT RAISE(ABORT,'migration snapshot is sealed'); END;
--> statement-breakpoint
CREATE TRIGGER control_migration_evidence_update BEFORE UPDATE ON control_migration_evidence BEGIN
  SELECT RAISE(ABORT,'migration snapshot is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER tasks_parent_cycle BEFORE UPDATE OF parent_id ON tasks WHEN NEW.parent_id IS NOT NULL BEGIN
  SELECT CASE WHEN EXISTS (
    WITH RECURSIVE ancestors(id) AS (
      SELECT NEW.parent_id UNION ALL SELECT t.parent_id FROM tasks t JOIN ancestors a ON t.id=a.id WHERE t.parent_id IS NOT NULL
    ) SELECT 1 FROM ancestors WHERE id=NEW.id
  ) THEN RAISE(ABORT,'task parent cycle') END;
END;
--> statement-breakpoint
CREATE TRIGGER tasks_shape_insert BEFORE INSERT ON tasks BEGIN
  SELECT CASE WHEN NEW.kind = 'project' AND NEW.parent_id IS NOT NULL
    AND (SELECT kind FROM tasks WHERE id = NEW.parent_id) IS NOT 'project'
    THEN RAISE(ABORT,'project parent must be a project') END;
  SELECT CASE WHEN NEW.kind = 'task' AND (SELECT kind FROM tasks WHERE id = NEW.project_task_id) IS NOT 'project'
    THEN RAISE(ABORT,'task project must be a project') END;
  SELECT CASE WHEN NEW.kind = 'task' AND NEW.parent_id IS NOT NEW.project_task_id AND NOT EXISTS
    (SELECT 1 FROM tasks WHERE id = NEW.parent_id AND kind = 'task' AND project_task_id = NEW.project_task_id)
    THEN RAISE(ABORT,'task parent must be its project or a task of that project') END;
END;
--> statement-breakpoint
CREATE TRIGGER tasks_shape_update BEFORE UPDATE OF kind,project_task_id,parent_id ON tasks BEGIN
  SELECT CASE WHEN NEW.kind IS NOT OLD.kind OR NEW.project_task_id IS NOT OLD.project_task_id
    THEN RAISE(ABORT,'task kind and project are immutable') END;
  SELECT CASE WHEN NEW.kind = 'project' AND NEW.parent_id IS NOT OLD.parent_id
    THEN RAISE(ABORT,'project parent is immutable') END;
  SELECT CASE WHEN NEW.kind = 'task' AND NEW.parent_id IS NOT NEW.project_task_id AND NOT EXISTS
    (SELECT 1 FROM tasks WHERE id = NEW.parent_id AND kind = 'task' AND project_task_id = NEW.project_task_id)
    THEN RAISE(ABORT,'task parent must be its project or a task of that project') END;
END;
--> statement-breakpoint
CREATE TRIGGER task_request_reference BEFORE INSERT ON task_log
WHEN NEW.request_id IS NOT NULL BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM requests q JOIN tasks t ON t.external_id=q.task_id
    WHERE q.id=NEW.request_id AND t.id=NEW.task_id AND q.purpose <> 'return_continuation')
    THEN RAISE(ABORT,'request reference must belong to the same Task and an explicit instruction') END;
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
CREATE TRIGGER log_texts_update BEFORE UPDATE ON log_texts BEGIN SELECT RAISE(ABORT,'log text is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER placements_task_kind BEFORE INSERT ON placements BEGIN
  SELECT CASE WHEN (SELECT kind FROM tasks WHERE external_id = NEW.task_id) = 'project'
    THEN RAISE(ABORT,'a project has no placements') END;
END;
--> statement-breakpoint
CREATE TRIGGER wait_cycles_insert BEFORE INSERT ON wait_cycles BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM tasks WHERE external_id = NEW.task_id AND kind = 'task')
    THEN RAISE(ABORT,'a wait cycle belongs to a task') END;
END;
--> statement-breakpoint
CREATE TRIGGER wait_cycles_update BEFORE UPDATE ON wait_cycles BEGIN
  SELECT CASE WHEN NEW.id IS NOT OLD.id OR NEW.task_id IS NOT OLD.task_id OR NEW.opened_at IS NOT OLD.opened_at
    OR OLD.closed_at IS NOT NULL OR NEW.closed_at IS NULL
    THEN RAISE(ABORT,'a wait cycle only closes, and only once') END;
END;
--> statement-breakpoint
CREATE TRIGGER requests_answer_insert BEFORE INSERT ON requests WHEN NEW.answers_question IS NOT NULL BEGIN
  SELECT CASE WHEN NEW.purpose <> 'instruction' OR NOT EXISTS (
    SELECT 1 FROM task_log l JOIN tasks t ON t.id=l.task_id
    WHERE l.id=NEW.answers_question AND l.kind='asked' AND t.external_id=NEW.task_id)
    THEN RAISE(ABORT,'instruction answer must name its own Task question') END;
END;
--> statement-breakpoint
CREATE TRIGGER requests_open_cycle BEFORE INSERT ON requests WHEN NEW.wait_cycle_id IS NOT NULL BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM wait_cycles c JOIN placements sender
    ON sender.id=json_extract(NEW.author,'$.placementId')
    WHERE c.id=NEW.wait_cycle_id AND c.closed_at IS NULL AND c.task_id=sender.task_id)
    THEN RAISE(ABORT,'request wait cycle mismatch') END;
END;
--> statement-breakpoint
CREATE TRIGGER return_delivery_insert BEFORE INSERT ON return_deliveries BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM returns r JOIN requests q ON q.id = NEW.wake_request_id
    WHERE r.id = NEW.return_id AND q.task_id = r.to_task_id)
    THEN RAISE(ABORT,'return delivery destination mismatch') END;
END;
--> statement-breakpoint
CREATE TRIGGER return_resolution_insert BEFORE INSERT ON return_resolutions BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM return_deliveries WHERE return_id = NEW.return_id AND consumed_at IS NOT NULL)
    THEN RAISE(ABORT,'a consumed return cannot be resolved') END;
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
CREATE TRIGGER returns_hold_insert BEFORE INSERT ON returns
WHEN NEW.hold_reason IS NOT NULL AND CASE WHEN json_valid(NEW.hold_reason) THEN
  json_type(NEW.hold_reason)<>'object' OR (SELECT count(*) FROM json_each(NEW.hold_reason))<>2 OR
  json_type(NEW.hold_reason,'$.code') IS NOT 'text' OR length(trim(json_extract(NEW.hold_reason,'$.code')))=0 OR
  json_type(NEW.hold_reason,'$.reason') IS NULL OR json_type(NEW.hold_reason,'$.reason') NOT IN ('object','null')
  ELSE 1 END
BEGIN SELECT RAISE(ABORT,'invalid return hold'); END;
--> statement-breakpoint
CREATE TRIGGER returns_hold_update BEFORE UPDATE OF hold_reason ON returns
WHEN NEW.hold_reason IS NOT NULL AND CASE WHEN json_valid(NEW.hold_reason) THEN
  json_type(NEW.hold_reason)<>'object' OR (SELECT count(*) FROM json_each(NEW.hold_reason))<>2 OR
  json_type(NEW.hold_reason,'$.code') IS NOT 'text' OR length(trim(json_extract(NEW.hold_reason,'$.code')))=0 OR
  json_type(NEW.hold_reason,'$.reason') IS NULL OR json_type(NEW.hold_reason,'$.reason') NOT IN ('object','null')
  ELSE 1 END
BEGIN SELECT RAISE(ABORT,'invalid return hold'); END;
--> statement-breakpoint
CREATE TRIGGER project_fields_project BEFORE INSERT ON project_fields
WHEN (SELECT kind FROM tasks WHERE id=NEW.project_task_id) IS NOT 'project'
BEGIN SELECT RAISE(ABORT,'only a project has a schema'); END;
--> statement-breakpoint
CREATE TRIGGER control_migration_sources_delete BEFORE DELETE ON control_migration_sources BEGIN
  SELECT RAISE(ABORT,'migration snapshot is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER control_migration_evidence_delete BEFORE DELETE ON control_migration_evidence BEGIN
  SELECT RAISE(ABORT,'migration snapshot is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER log_texts_delete BEFORE DELETE ON log_texts BEGIN SELECT RAISE(ABORT,'log text is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER log_texts_insert BEFORE INSERT ON log_texts BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM task_log WHERE id = NEW.log_id AND kind = 'answered')
    THEN RAISE(ABORT,'only an answer keeps its text') END;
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
CREATE TRIGGER requests_head_insert BEFORE INSERT ON requests WHEN NEW.head_run_id IS NOT NULL BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM runs WHERE id = NEW.head_run_id
    AND (task_id = NEW.task_id AND placement_id IS NEW.placement_id OR conversation_id = NEW.conversation_id))
    THEN RAISE(ABORT,'request head mismatch') END;
END;
--> statement-breakpoint
CREATE TRIGGER returns_ownership BEFORE UPDATE OF request_id,boundary_run_id ON returns
WHEN NEW.request_id IS NOT OLD.request_id OR NEW.boundary_run_id IS NOT OLD.boundary_run_id BEGIN
  SELECT RAISE(ABORT,'return ownership is immutable');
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
CREATE TRIGGER task_value_versions_replace BEFORE INSERT ON task_value_versions
WHEN EXISTS (SELECT 1 FROM task_value_versions WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT,'a value version is fixed as written'); END;
--> statement-breakpoint
CREATE TRIGGER task_value_versions_update BEFORE UPDATE ON task_value_versions
BEGIN SELECT RAISE(ABORT,'a value version is fixed as written'); END;
--> statement-breakpoint
CREATE TRIGGER task_value_versions_delete BEFORE DELETE ON task_value_versions
BEGIN SELECT RAISE(ABORT,'a value version is fixed as written'); END;
--> statement-breakpoint
CREATE TRIGGER task_log_delete BEFORE DELETE ON task_log
BEGIN SELECT RAISE(ABORT,'task log is immutable'); END;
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
CREATE TRIGGER result_decisions_update BEFORE UPDATE ON result_decisions
BEGIN SELECT RAISE(ABORT,'result decisions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER result_decisions_delete BEFORE DELETE ON result_decisions
BEGIN SELECT RAISE(ABORT,'result decisions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER check_catalog_events_update BEFORE UPDATE ON check_catalog_events
BEGIN SELECT RAISE(ABORT,'check_catalog_events are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER check_catalog_events_delete BEFORE DELETE ON check_catalog_events
BEGIN SELECT RAISE(ABORT,'check_catalog_events are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_events_update BEFORE UPDATE ON checklist_events
BEGIN SELECT RAISE(ABORT,'checklist_events are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_events_delete BEFORE DELETE ON checklist_events
BEGIN SELECT RAISE(ABORT,'checklist_events are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_reviews_update BEFORE UPDATE ON checklist_reviews
BEGIN SELECT RAISE(ABORT,'checklist_reviews are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_reviews_delete BEFORE DELETE ON checklist_reviews
BEGIN SELECT RAISE(ABORT,'checklist_reviews are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_submissions_update BEFORE UPDATE ON checklist_submissions
BEGIN SELECT RAISE(ABORT,'checklist_submissions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_submissions_delete BEFORE DELETE ON checklist_submissions
BEGIN SELECT RAISE(ABORT,'checklist_submissions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER task_log_update BEFORE UPDATE ON task_log WHEN OLD.event_sequence IS NOT NULL
BEGIN SELECT RAISE(ABORT,'task log is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER task_log_event_sequence_insert BEFORE INSERT ON task_log WHEN NEW.event_sequence IS NOT NULL
BEGIN SELECT RAISE(ABORT,'task log event sequence is assigned on insert'); END;
--> statement-breakpoint
CREATE TRIGGER task_log_event_sequence_assign AFTER INSERT ON task_log BEGIN
  UPDATE task_log SET event_sequence=(SELECT sequence+1 FROM automation_event_tail) WHERE id=NEW.id;
END;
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
INSERT INTO task_sequence VALUES (1,1);
--> statement-breakpoint
INSERT INTO run_sequence VALUES (1,1);
--> statement-breakpoint
INSERT INTO workspace_identity VALUES (1, lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-a'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))));
--> statement-breakpoint
INSERT INTO task_value_versions_since(singleton, at) VALUES (1, strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000+00:00');
--> statement-breakpoint
INSERT INTO automation_cursor SELECT 1,sequence FROM automation_event_tail;
--> statement-breakpoint
PRAGMA user_version=16;
--> statement-breakpoint
CREATE TABLE deliverables (
  id INTEGER PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  note TEXT NOT NULL DEFAULT '',
  for_item INTEGER REFERENCES checklist_events(seq),
  created_at TEXT NOT NULL,
  created_run INTEGER REFERENCES runs(id),
  dropped_at TEXT,
  drop_reason TEXT,
  CHECK((dropped_at IS NULL) = (drop_reason IS NULL))
) STRICT;
--> statement-breakpoint
CREATE TABLE deliverable_versions (
  id INTEGER PRIMARY KEY,
  deliverable_id INTEGER NOT NULL REFERENCES deliverables(id),
  number INTEGER NOT NULL CHECK(number > 0),
  based_on INTEGER REFERENCES deliverable_versions(id),
  created_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('run','person','import')),
  run_id INTEGER REFERENCES runs(id),
  change TEXT,
  UNIQUE(deliverable_id, number),
  CHECK((number = 1) = (based_on IS NULL)),
  CHECK((source = 'run') = (run_id IS NOT NULL))
) STRICT;
--> statement-breakpoint
CREATE TABLE blobs (
  digest TEXT PRIMARY KEY CHECK(length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
  bytes INTEGER NOT NULL CHECK(bytes >= 0),
  stored_at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE TABLE deliverable_parts (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('file','commit','pr','url')),
  blob TEXT REFERENCES blobs(digest),
  path TEXT,
  ref TEXT,
  repo TEXT,
  source_version_id INTEGER,
  source_label TEXT,
  area_x INTEGER, area_y INTEGER, area_w INTEGER, area_h INTEGER,
  CHECK((kind = 'file') = (blob IS NOT NULL) AND (kind = 'file') = (path IS NOT NULL)),
  CHECK((kind != 'file') = (ref IS NOT NULL) AND (kind = 'commit') = (repo IS NOT NULL)),
  FOREIGN KEY(source_version_id,source_label) REFERENCES version_parts(version_id,label),
  CHECK((source_version_id IS NULL) = (source_label IS NULL)),
  CHECK((area_x IS NULL AND area_y IS NULL AND area_w IS NULL AND area_h IS NULL)
     OR (source_version_id IS NOT NULL AND area_x IS NOT NULL AND area_y IS NOT NULL
         AND area_w IS NOT NULL AND area_h IS NOT NULL AND area_x >= 0 AND area_y >= 0 AND area_w > 0 AND area_h > 0))
) STRICT;
--> statement-breakpoint
CREATE TABLE version_parts (
  version_id INTEGER NOT NULL REFERENCES deliverable_versions(id),
  role TEXT NOT NULL CHECK(role IN ('whole','change')),
  label TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  part_id INTEGER NOT NULL REFERENCES deliverable_parts(id),
  PRIMARY KEY(version_id,label)
) STRICT;
--> statement-breakpoint
CREATE TABLE verdict_versions (
  event_seq INTEGER NOT NULL REFERENCES checklist_events(seq),
  version_id INTEGER NOT NULL REFERENCES deliverable_versions(id),
  role TEXT NOT NULL CHECK(role IN ('subject','evidence')),
  PRIMARY KEY(event_seq,version_id)
) STRICT;
--> statement-breakpoint
CREATE TABLE version_addresses (
  version_id INTEGER NOT NULL REFERENCES deliverable_versions(id),
  event_seq INTEGER NOT NULL REFERENCES checklist_events(seq),
  PRIMARY KEY(version_id,event_seq)
) STRICT;
--> statement-breakpoint
CREATE TABLE deliverable_checks (
  item_seq INTEGER NOT NULL REFERENCES checklist_events(seq),
  deliverable_id INTEGER NOT NULL REFERENCES deliverables(id),
  linked_at TEXT NOT NULL,
  linked_run INTEGER REFERENCES runs(id),
  PRIMARY KEY(item_seq,deliverable_id)
) STRICT;
--> statement-breakpoint
CREATE INDEX deliverables_task ON deliverables(task_id,for_item);
--> statement-breakpoint
CREATE UNIQUE INDEX deliverables_task_name ON deliverables(task_id,name) WHERE for_item IS NULL AND dropped_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX deliverables_item_name ON deliverables(for_item,name) WHERE for_item IS NOT NULL AND dropped_at IS NULL;
--> statement-breakpoint
CREATE INDEX deliverable_versions_run ON deliverable_versions(run_id) WHERE run_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX verdict_versions_version ON verdict_versions(version_id);
--> statement-breakpoint
CREATE INDEX version_addresses_event ON version_addresses(event_seq);
--> statement-breakpoint
CREATE INDEX deliverable_checks_deliverable ON deliverable_checks(deliverable_id);
--> statement-breakpoint
CREATE TRIGGER deliverable_versions_update BEFORE UPDATE ON deliverable_versions BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER deliverable_versions_delete BEFORE DELETE ON deliverable_versions BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER deliverable_parts_update BEFORE UPDATE ON deliverable_parts BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER deliverable_parts_delete BEFORE DELETE ON deliverable_parts BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER version_parts_update BEFORE UPDATE ON version_parts BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER version_parts_delete BEFORE DELETE ON version_parts BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER verdict_versions_update BEFORE UPDATE ON verdict_versions BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER verdict_versions_delete BEFORE DELETE ON verdict_versions BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER version_addresses_update BEFORE UPDATE ON version_addresses BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER version_addresses_delete BEFORE DELETE ON version_addresses BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER blobs_update BEFORE UPDATE ON blobs BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER blobs_delete BEFORE DELETE ON blobs BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER deliverables_delete BEFORE DELETE ON deliverables BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER deliverable_checks_update BEFORE UPDATE ON deliverable_checks BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER deliverables_identity BEFORE UPDATE OF id,task_id,for_item,created_at,created_run ON deliverables BEGIN
  SELECT RAISE(ABORT,'Immutable deliverable identity');
END;
--> statement-breakpoint
CREATE TRIGGER deliverables_item BEFORE INSERT ON deliverables WHEN NEW.for_item IS NOT NULL BEGIN
  SELECT RAISE(ABORT,'Invalid checklist item') WHERE NOT EXISTS
    (SELECT 1 FROM checklist_events WHERE seq=NEW.for_item AND kind='added' AND task_id=NEW.task_id);
END;
--> statement-breakpoint
CREATE TRIGGER deliverable_versions_base BEFORE INSERT ON deliverable_versions BEGIN
  SELECT RAISE(ABORT,'Deliverable was dropped') WHERE EXISTS
    (SELECT 1 FROM deliverables WHERE id=NEW.deliverable_id AND dropped_at IS NOT NULL);
  SELECT RAISE(ABORT,'Invalid version number') WHERE NEW.number !=
    (SELECT coalesce(max(number),0)+1 FROM deliverable_versions WHERE deliverable_id=NEW.deliverable_id);
  SELECT RAISE(ABORT,'Invalid base version') WHERE NEW.based_on IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM deliverable_versions WHERE id=NEW.based_on AND deliverable_id=NEW.deliverable_id);
END;
--> statement-breakpoint
CREATE TRIGGER deliverable_parts_source BEFORE INSERT ON deliverable_parts WHEN NEW.source_version_id IS NOT NULL BEGIN
  SELECT RAISE(ABORT,'Invalid source part') WHERE NOT EXISTS
    (SELECT 1 FROM version_parts WHERE version_id=NEW.source_version_id AND role='whole' AND label=NEW.source_label);
END;
--> statement-breakpoint
CREATE TRIGGER deliverable_checks_target BEFORE INSERT ON deliverable_checks BEGIN
  SELECT RAISE(ABORT,'Invalid checklist relationship') WHERE NOT EXISTS (
    SELECT 1 FROM checklist_events e JOIN tasks a ON a.id=e.task_id
    JOIN deliverables d ON d.id=NEW.deliverable_id JOIN tasks b ON b.id=d.task_id
    WHERE e.seq=NEW.item_seq AND e.kind IN ('added') AND coalesce(a.project_task_id,a.id)=coalesce(b.project_task_id,b.id));
END;
--> statement-breakpoint
CREATE TRIGGER verdict_versions_target BEFORE INSERT ON verdict_versions BEGIN
  SELECT RAISE(ABORT,'Invalid checklist relationship') WHERE NOT EXISTS (
    SELECT 1 FROM checklist_events e JOIN tasks a ON a.id=e.task_id
    JOIN deliverables d ON d.id=(SELECT deliverable_id FROM deliverable_versions WHERE id=NEW.version_id) JOIN tasks b ON b.id=d.task_id
    WHERE e.seq=NEW.event_seq AND e.kind IN ('ok','ng') AND coalesce(a.project_task_id,a.id)=coalesce(b.project_task_id,b.id));
END;
--> statement-breakpoint
CREATE TRIGGER version_addresses_target BEFORE INSERT ON version_addresses BEGIN
  SELECT RAISE(ABORT,'Invalid checklist relationship') WHERE NOT EXISTS (
    SELECT 1 FROM checklist_events e JOIN tasks a ON a.id=e.task_id
    JOIN deliverables d ON d.id=(SELECT deliverable_id FROM deliverable_versions WHERE id=NEW.version_id) JOIN tasks b ON b.id=d.task_id
    WHERE e.seq=NEW.event_seq AND e.kind IN ('ng') AND coalesce(a.project_task_id,a.id)=coalesce(b.project_task_id,b.id));
END;
