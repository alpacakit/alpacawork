-- The messages that followed up on an automation run's result, found from the run.
CREATE INDEX coordinator_result_messages ON runs(json_extract(record,'$.message.automation'),json_extract(record,'$.message.automationRun'))
  WHERE json_extract(record,'$.message.automationRun') IS NOT NULL;
