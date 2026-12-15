CREATE TABLE `record_changes` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`tbl` text NOT NULL,
	`op` text NOT NULL,
	`old_pk` text,
	`new_pk` text,
	`old_link` text,
	`new_link` text
) STRICT;
--> statement-breakpoint
CREATE TRIGGER record_changes_tasks_i AFTER INSERT ON tasks BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('tasks', 'I', NULL, NEW.external_id, NULL, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_tasks_u AFTER UPDATE ON tasks WHEN OLD.id IS NOT NEW.id OR OLD.number IS NOT NEW.number OR OLD.external_id IS NOT NEW.external_id OR OLD.created_at IS NOT NEW.created_at OR OLD.kind IS NOT NEW.kind OR OLD.project_task_id IS NOT NEW.project_task_id OR OLD.parent_id IS NOT NEW.parent_id OR OLD.title IS NOT NEW.title OR OLD.lifecycle IS NOT NEW.lifecycle OR OLD.base_state IS NOT NEW.base_state OR OLD.hold IS NOT NEW.hold OR OLD.state IS NOT NEW.state OR OLD.user_requested IS NOT NEW.user_requested OR OLD.settings IS NOT NEW.settings OR OLD.analysis_subject IS NOT NEW.analysis_subject OR OLD.revision IS NOT NEW.revision OR OLD.updated_at IS NOT NEW.updated_at BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('tasks', 'U', OLD.external_id, NEW.external_id, NULL, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_tasks_d AFTER DELETE ON tasks BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('tasks', 'D', OLD.external_id, NULL, NULL, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_values_i AFTER INSERT ON task_values BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_values', 'I', NULL, json_array(NEW.task_id, NEW.field_id), NULL, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_values_u AFTER UPDATE ON task_values WHEN OLD.task_id IS NOT NEW.task_id OR OLD.field_id IS NOT NEW.field_id OR OLD.value IS NOT NEW.value BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_values', 'U', json_array(OLD.task_id, OLD.field_id), json_array(NEW.task_id, NEW.field_id), OLD.task_id, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_values_d AFTER DELETE ON task_values BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_values', 'D', json_array(OLD.task_id, OLD.field_id), NULL, OLD.task_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_dependencies_i AFTER INSERT ON task_dependencies BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_dependencies', 'I', NULL, json_array(NEW.task_id, NEW.after_task_id), NULL, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_dependencies_u AFTER UPDATE ON task_dependencies WHEN OLD.task_id IS NOT NEW.task_id OR OLD.after_task_id IS NOT NEW.after_task_id BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_dependencies', 'U', json_array(OLD.task_id, OLD.after_task_id), json_array(NEW.task_id, NEW.after_task_id), OLD.task_id, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_dependencies_d AFTER DELETE ON task_dependencies BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_dependencies', 'D', json_array(OLD.task_id, OLD.after_task_id), NULL, OLD.task_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_log_i AFTER INSERT ON task_log BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_log', 'I', NULL, NEW.id, NULL, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_log_u AFTER UPDATE ON task_log WHEN OLD.task_id IS NOT NEW.task_id OR OLD.rowid IS NOT NEW.rowid OR OLD.id IS NOT NEW.id OR OLD.ordinal IS NOT NEW.ordinal OR OLD.entry IS NOT NEW.entry OR OLD.request_id IS NOT NEW.request_id OR OLD.note_title IS NOT NEW.note_title OR OLD.note_description IS NOT NEW.note_description BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_log', 'U', OLD.id, NEW.id, OLD.task_id, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_log_d AFTER DELETE ON task_log BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_log', 'D', OLD.id, NULL, OLD.task_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_log_texts_i AFTER INSERT ON log_texts BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('log_texts', 'I', NULL, NEW.log_id, NULL, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_log_texts_u AFTER UPDATE ON log_texts WHEN OLD.log_id IS NOT NEW.log_id OR OLD.text IS NOT NEW.text BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('log_texts', 'U', OLD.log_id, NEW.log_id, NULL, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_log_texts_d AFTER DELETE ON log_texts BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('log_texts', 'D', OLD.log_id, NULL, NULL, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_result_decisions_i AFTER INSERT ON result_decisions BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('result_decisions', 'I', NULL, NEW.id, NULL, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_result_decisions_u AFTER UPDATE ON result_decisions WHEN OLD.task_id IS NOT NEW.task_id OR OLD.rowid IS NOT NEW.rowid OR OLD.actor_context IS NOT NEW.actor_context OR OLD.actor_kind IS NOT NEW.actor_kind OR OLD.actor_placement_id IS NOT NEW.actor_placement_id OR OLD.actor_run_id IS NOT NEW.actor_run_id OR OLD.actor_task_id IS NOT NEW.actor_task_id OR OLD.aspects IS NOT NEW.aspects OR OLD.at IS NOT NEW.at OR OLD.cause IS NOT NEW.cause OR OLD.code IS NOT NEW.code OR OLD.id IS NOT NEW.id OR OLD.note IS NOT NEW.note OR OLD.origin IS NOT NEW.origin OR OLD.question_id IS NOT NEW.question_id OR OLD.source_id IS NOT NEW.source_id OR OLD.subject_log_id IS NOT NEW.subject_log_id OR OLD.subject_request_id IS NOT NEW.subject_request_id OR OLD.subject_run_id IS NOT NEW.subject_run_id BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('result_decisions', 'U', OLD.id, NEW.id, OLD.task_id, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_result_decisions_d AFTER DELETE ON result_decisions BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('result_decisions', 'D', OLD.id, NULL, OLD.task_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_placements_i AFTER INSERT ON placements BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('placements', 'I', NULL, NEW.id, NULL, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_placements_u AFTER UPDATE ON placements WHEN OLD.task_id IS NOT NEW.task_id OR OLD.id IS NOT NEW.id OR OLD.started_at IS NOT NEW.started_at OR OLD.agent_id IS NOT NEW.agent_id OR OLD.ai_prefix IS NOT NEW.ai_prefix OR OLD.ended_at IS NOT NEW.ended_at OR OLD.profile_key IS NOT NEW.profile_key OR OLD.responsible IS NOT NEW.responsible OR OLD.revision IS NOT NEW.revision BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('placements', 'U', OLD.id, NEW.id, OLD.task_id, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_placements_d AFTER DELETE ON placements BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('placements', 'D', OLD.id, NULL, OLD.task_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_wait_cycles_i AFTER INSERT ON wait_cycles BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('wait_cycles', 'I', NULL, NEW.id, NULL, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_wait_cycles_u AFTER UPDATE ON wait_cycles WHEN OLD.task_id IS NOT NEW.task_id OR OLD.id IS NOT NEW.id OR OLD.opened_at IS NOT NEW.opened_at OR OLD.closed_at IS NOT NEW.closed_at BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('wait_cycles', 'U', OLD.id, NEW.id, OLD.task_id, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_wait_cycles_d AFTER DELETE ON wait_cycles BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('wait_cycles', 'D', OLD.id, NULL, OLD.task_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_requests_i AFTER INSERT ON requests BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('requests', 'I', NULL, NEW.id, NULL, json_array(NEW.task_id, NEW.conversation_id)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_requests_u AFTER UPDATE ON requests WHEN OLD.task_id IS NOT NEW.task_id OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.rowid IS NOT NEW.rowid OR OLD.id IS NOT NEW.id OR OLD.about_run_id IS NOT NEW.about_run_id OR OLD.answers_question IS NOT NEW.answers_question OR OLD.author IS NOT NEW.author OR OLD.body IS NOT NEW.body OR OLD.head_run_id IS NOT NEW.head_run_id OR OLD.mode IS NOT NEW.mode OR OLD.placement_id IS NOT NEW.placement_id OR OLD.placement_revision IS NOT NEW.placement_revision OR OLD.purpose IS NOT NEW.purpose OR OLD.reason IS NOT NEW.reason OR OLD.reply_to IS NOT NEW.reply_to OR OLD.submitted_at IS NOT NEW.submitted_at OR OLD.task_hash IS NOT NEW.task_hash OR OLD.wait_cycle_id IS NOT NEW.wait_cycle_id OR OLD.delivery_state IS NOT NEW.delivery_state OR OLD.coordinator_files_expired_at IS NOT NEW.coordinator_files_expired_at OR OLD.coordinator_tasks_set IS NOT NEW.coordinator_tasks_set OR OLD.coordinator_input IS NOT NEW.coordinator_input OR OLD.coordinator_turn_no IS NOT NEW.coordinator_turn_no OR OLD.ai_stack IS NOT NEW.ai_stack OR OLD.ai_explicit IS NOT NEW.ai_explicit OR OLD.ai_prefix IS NOT NEW.ai_prefix BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('requests', 'U', OLD.id, NEW.id, json_array(OLD.task_id, OLD.conversation_id), json_array(NEW.task_id, NEW.conversation_id)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_requests_d AFTER DELETE ON requests BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('requests', 'D', OLD.id, NULL, json_array(OLD.task_id, OLD.conversation_id), NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_runs_i AFTER INSERT ON runs BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('runs', 'I', NULL, 'R' || NEW.id, NULL, json_array(NEW.task_id, NEW.conversation_id)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_runs_u AFTER UPDATE ON runs WHEN OLD.task_id IS NOT NEW.task_id OR OLD.id IS NOT NEW.id OR OLD.placement_id IS NOT NEW.placement_id OR OLD.request_id IS NOT NEW.request_id OR OLD.caller_run IS NOT NEW.caller_run OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.attempt IS NOT NEW.attempt OR OLD.record IS NOT NEW.record OR OLD.result IS NOT NEW.result OR OLD.result_state IS NOT NEW.result_state OR OLD.state IS NOT NEW.state OR OLD.into_id IS NOT NEW.into_id BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('runs', 'U', 'R' || OLD.id, 'R' || NEW.id, json_array(OLD.task_id, OLD.conversation_id), json_array(NEW.task_id, NEW.conversation_id)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_runs_d AFTER DELETE ON runs BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('runs', 'D', 'R' || OLD.id, NULL, json_array(OLD.task_id, OLD.conversation_id), NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_run_usage_observations_i AFTER INSERT ON run_usage_observations BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('run_usage_observations', 'I', NULL, 'R' || NEW.run_no, NULL, 'R' || NEW.run_no); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_run_usage_observations_u AFTER UPDATE ON run_usage_observations WHEN OLD.run_no IS NOT NEW.run_no OR OLD.evidence IS NOT NEW.evidence BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('run_usage_observations', 'U', 'R' || OLD.run_no, 'R' || NEW.run_no, 'R' || OLD.run_no, 'R' || NEW.run_no); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_run_usage_observations_d AFTER DELETE ON run_usage_observations BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('run_usage_observations', 'D', 'R' || OLD.run_no, NULL, 'R' || OLD.run_no, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_run_attempts_i AFTER INSERT ON run_attempts BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('run_attempts', 'I', NULL, NEW.attempt_id, NULL, 'R' || NEW.run_no); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_run_attempts_u AFTER UPDATE ON run_attempts WHEN OLD.run_no IS NOT NEW.run_no OR OLD.attempt_id IS NOT NEW.attempt_id OR OLD.diagnostic IS NOT NEW.diagnostic BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('run_attempts', 'U', OLD.attempt_id, NEW.attempt_id, 'R' || OLD.run_no, 'R' || NEW.run_no); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_run_attempts_d AFTER DELETE ON run_attempts BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('run_attempts', 'D', OLD.attempt_id, NULL, 'R' || OLD.run_no, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_run_inputs_i AFTER INSERT ON run_inputs BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('run_inputs', 'I', NULL, NEW.input_id, NULL, NEW.attempt_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_run_inputs_u AFTER UPDATE ON run_inputs WHEN OLD.attempt_id IS NOT NEW.attempt_id OR OLD.input_id IS NOT NEW.input_id OR OLD.instruction_run_no IS NOT NEW.instruction_run_no OR OLD.content_digest IS NOT NEW.content_digest OR OLD.initial IS NOT NEW.initial OR OLD.state IS NOT NEW.state OR OLD.receipt_json IS NOT NEW.receipt_json BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('run_inputs', 'U', OLD.input_id, NEW.input_id, OLD.attempt_id, NEW.attempt_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_run_inputs_d AFTER DELETE ON run_inputs BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('run_inputs', 'D', OLD.input_id, NULL, OLD.attempt_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_returns_i AFTER INSERT ON returns BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('returns', 'I', NULL, NEW.id, NULL, json_array(NEW.to_task_id, NEW.request_id)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_returns_u AFTER UPDATE ON returns WHEN OLD.to_task_id IS NOT NEW.to_task_id OR OLD.id IS NOT NEW.id OR OLD.request_id IS NOT NEW.request_id OR OLD.boundary_run_id IS NOT NEW.boundary_run_id OR OLD.outcome IS NOT NEW.outcome OR OLD.cause_log_id IS NOT NEW.cause_log_id OR OLD.created_at IS NOT NEW.created_at OR OLD.hold_reason IS NOT NEW.hold_reason BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('returns', 'U', OLD.id, NEW.id, json_array(OLD.to_task_id, OLD.request_id), json_array(NEW.to_task_id, NEW.request_id)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_returns_d AFTER DELETE ON returns BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('returns', 'D', OLD.id, NULL, json_array(OLD.to_task_id, OLD.request_id), NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_return_deliveries_i AFTER INSERT ON return_deliveries BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('return_deliveries', 'I', NULL, json_array(NEW.return_id, NEW.wake_request_id), NULL, NEW.return_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_return_deliveries_u AFTER UPDATE ON return_deliveries WHEN OLD.return_id IS NOT NEW.return_id OR OLD.wake_request_id IS NOT NEW.wake_request_id OR OLD.reserved_at IS NOT NEW.reserved_at OR OLD.received_at IS NOT NEW.received_at OR OLD.consumed_at IS NOT NEW.consumed_at OR OLD.released_at IS NOT NEW.released_at OR OLD.release_reason IS NOT NEW.release_reason BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('return_deliveries', 'U', json_array(OLD.return_id, OLD.wake_request_id), json_array(NEW.return_id, NEW.wake_request_id), OLD.return_id, NEW.return_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_return_deliveries_d AFTER DELETE ON return_deliveries BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('return_deliveries', 'D', json_array(OLD.return_id, OLD.wake_request_id), NULL, OLD.return_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_return_resolutions_i AFTER INSERT ON return_resolutions BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('return_resolutions', 'I', NULL, NEW.return_id, NULL, NEW.return_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_return_resolutions_u AFTER UPDATE ON return_resolutions WHEN OLD.return_id IS NOT NEW.return_id OR OLD.reason IS NOT NEW.reason OR OLD.at IS NOT NEW.at BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('return_resolutions', 'U', OLD.return_id, NEW.return_id, OLD.return_id, NEW.return_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_return_resolutions_d AFTER DELETE ON return_resolutions BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('return_resolutions', 'D', OLD.return_id, NULL, OLD.return_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_dialogues_i AFTER INSERT ON task_dialogues BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_dialogues', 'I', NULL, json_array(NEW.task_uuid, NEW.request_id), NULL, NEW.task_uuid); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_dialogues_u AFTER UPDATE ON task_dialogues WHEN OLD.task_uuid IS NOT NEW.task_uuid OR OLD.request_id IS NOT NEW.request_id BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_dialogues', 'U', json_array(OLD.task_uuid, OLD.request_id), json_array(NEW.task_uuid, NEW.request_id), OLD.task_uuid, NEW.task_uuid); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_task_dialogues_d AFTER DELETE ON task_dialogues BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('task_dialogues', 'D', json_array(OLD.task_uuid, OLD.request_id), NULL, OLD.task_uuid, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_coordinator_refusals_i AFTER INSERT ON coordinator_refusals BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('coordinator_refusals', 'I', NULL, json_array(NEW.request_id, NEW.task_uuid), NULL, NEW.task_uuid); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_coordinator_refusals_u AFTER UPDATE ON coordinator_refusals WHEN OLD.request_id IS NOT NEW.request_id OR OLD.task_uuid IS NOT NEW.task_uuid OR OLD.refused_at IS NOT NEW.refused_at OR OLD.problem_json IS NOT NEW.problem_json OR OLD.code_only IS NOT NEW.code_only BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('coordinator_refusals', 'U', json_array(OLD.request_id, OLD.task_uuid), json_array(NEW.request_id, NEW.task_uuid), OLD.task_uuid, NEW.task_uuid); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_coordinator_refusals_d AFTER DELETE ON coordinator_refusals BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('coordinator_refusals', 'D', json_array(OLD.request_id, OLD.task_uuid), NULL, OLD.task_uuid, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_coordinator_conversations_i AFTER INSERT ON coordinator_conversations BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('coordinator_conversations', 'I', NULL, NEW.id, NULL, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_coordinator_conversations_u AFTER UPDATE ON coordinator_conversations WHEN OLD.id IS NOT NEW.id OR OLD.started_at IS NOT NEW.started_at OR OLD.cleared_at IS NOT NEW.cleared_at OR OLD.memo_text IS NOT NEW.memo_text OR OLD.memo_updated_at IS NOT NEW.memo_updated_at OR OLD.memo_through_turn_no IS NOT NEW.memo_through_turn_no BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('coordinator_conversations', 'U', OLD.id, NEW.id, NULL, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_coordinator_conversations_d AFTER DELETE ON coordinator_conversations BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('coordinator_conversations', 'D', OLD.id, NULL, NULL, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_checklist_events_i AFTER INSERT ON checklist_events BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('checklist_events', 'I', NULL, json_array(NEW.task_id, NEW.seq), NULL, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_checklist_events_u AFTER UPDATE ON checklist_events WHEN OLD.task_id IS NOT NEW.task_id OR OLD.seq IS NOT NEW.seq OR OLD.at IS NOT NEW.at OR OLD.because IS NOT NEW.because OR OLD.detail IS NOT NEW.detail OR OLD.item IS NOT NEW.item OR OLD.kind IS NOT NEW.kind OR OLD.run_id IS NOT NEW.run_id BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('checklist_events', 'U', json_array(OLD.task_id, OLD.seq), json_array(NEW.task_id, NEW.seq), OLD.task_id, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_checklist_events_d AFTER DELETE ON checklist_events BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('checklist_events', 'D', json_array(OLD.task_id, OLD.seq), NULL, OLD.task_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_verdict_versions_i AFTER INSERT ON verdict_versions BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('verdict_versions', 'I', NULL, json_array(NEW.event_seq, NEW.version_id), NULL, CAST(NEW.event_seq AS TEXT)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_verdict_versions_u AFTER UPDATE ON verdict_versions WHEN OLD.event_seq IS NOT NEW.event_seq OR OLD.role IS NOT NEW.role OR OLD.version_id IS NOT NEW.version_id BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('verdict_versions', 'U', json_array(OLD.event_seq, OLD.version_id), json_array(NEW.event_seq, NEW.version_id), CAST(OLD.event_seq AS TEXT), CAST(NEW.event_seq AS TEXT)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_verdict_versions_d AFTER DELETE ON verdict_versions BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('verdict_versions', 'D', json_array(OLD.event_seq, OLD.version_id), NULL, CAST(OLD.event_seq AS TEXT), NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_deliverable_versions_i AFTER INSERT ON deliverable_versions BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('deliverable_versions', 'I', NULL, CAST(NEW.id AS TEXT), NULL, CAST(NEW.deliverable_id AS TEXT)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_deliverable_versions_u AFTER UPDATE ON deliverable_versions WHEN OLD.deliverable_id IS NOT NEW.deliverable_id OR OLD.id IS NOT NEW.id OR OLD.number IS NOT NEW.number BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('deliverable_versions', 'U', CAST(OLD.id AS TEXT), CAST(NEW.id AS TEXT), CAST(OLD.deliverable_id AS TEXT), CAST(NEW.deliverable_id AS TEXT)); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_deliverable_versions_d AFTER DELETE ON deliverable_versions BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('deliverable_versions', 'D', CAST(OLD.id AS TEXT), NULL, CAST(OLD.deliverable_id AS TEXT), NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_deliverables_i AFTER INSERT ON deliverables BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('deliverables', 'I', NULL, CAST(NEW.id AS TEXT), NULL, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_deliverables_u AFTER UPDATE ON deliverables WHEN OLD.task_id IS NOT NEW.task_id OR OLD.id IS NOT NEW.id OR OLD.for_item IS NOT NEW.for_item OR OLD.dropped_at IS NOT NEW.dropped_at OR OLD.name IS NOT NEW.name BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('deliverables', 'U', CAST(OLD.id AS TEXT), CAST(NEW.id AS TEXT), OLD.task_id, NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_deliverables_d AFTER DELETE ON deliverables BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('deliverables', 'D', CAST(OLD.id AS TEXT), NULL, OLD.task_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_project_fields_i AFTER INSERT ON project_fields BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('project_fields', 'I', NULL, json_array(NEW.project_task_id, NEW.position), NULL, NEW.project_task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_project_fields_u AFTER UPDATE ON project_fields WHEN OLD.project_task_id IS NOT NEW.project_task_id OR OLD.position IS NOT NEW.position OR OLD.field_id IS NOT NEW.field_id BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('project_fields', 'U', json_array(OLD.project_task_id, OLD.position), json_array(NEW.project_task_id, NEW.position), OLD.project_task_id, NEW.project_task_id); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_project_fields_d AFTER DELETE ON project_fields BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('project_fields', 'D', json_array(OLD.project_task_id, OLD.position), NULL, OLD.project_task_id, NULL); END;
--> statement-breakpoint
CREATE TRIGGER record_changes_require_recursive_triggers BEFORE INSERT ON record_changes WHEN (SELECT recursive_triggers FROM pragma_recursive_triggers) = 0 BEGIN SELECT RAISE(ABORT, 'control writes need PRAGMA recursive_triggers=ON'); END;
