-- A saved order names the AIs it runs on and nothing else. Exclusions stay with one request or placement.
DROP TRIGGER model_rule_versions_update;
UPDATE model_rule_versions SET content=json_remove(content, '$.exclude')
WHERE kind='order' AND json_type(content, '$.exclude') IS NOT NULL;
CREATE TRIGGER model_rule_versions_update BEFORE UPDATE ON model_rule_versions
BEGIN SELECT RAISE(ABORT,'model rule versions are immutable'); END;

DROP TRIGGER requests_immutable;
UPDATE requests SET model_pick=json_set(model_pick, '$.excluded', json((
  SELECT json_group_array(json(e.value) ORDER BY e.key) FROM json_each(requests.model_pick, '$.excluded') e
  WHERE e.value->>'$.excludedBy.source' NOT IN ('work', 'root'))))
WHERE EXISTS (SELECT 1 FROM json_each(requests.model_pick, '$.excluded') e
  WHERE e.value->>'$.excludedBy.source' IN ('work', 'root'));
CREATE TRIGGER requests_immutable BEFORE UPDATE ON requests WHEN
  NEW.id IS NOT OLD.id OR NEW.task_id IS NOT OLD.task_id OR NEW.placement_id IS NOT OLD.placement_id
  OR NEW.placement_revision IS NOT OLD.placement_revision OR NEW.task_hash IS NOT OLD.task_hash
  OR NEW.conversation_id IS NOT OLD.conversation_id OR NEW.wait_cycle_id IS NOT OLD.wait_cycle_id
  OR NEW.reply_to IS NOT OLD.reply_to OR NEW.head_run_id IS NOT OLD.head_run_id OR NEW.mode IS NOT OLD.mode OR NEW.body IS NOT OLD.body
  OR NEW.answers_question IS NOT OLD.answers_question
  OR NEW.about_run_id IS NOT OLD.about_run_id OR NEW.purpose IS NOT OLD.purpose OR NEW.author IS NOT OLD.author OR NEW.submitted_at IS NOT OLD.submitted_at
  OR NEW.reason IS NOT OLD.reason OR NEW.model_pick IS NOT OLD.model_pick OR NEW.ai_explicit IS NOT OLD.ai_explicit OR NEW.ai_prefix IS NOT OLD.ai_prefix
BEGIN SELECT RAISE(ABORT,'request ownership is immutable'); END;
