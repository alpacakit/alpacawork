UPDATE runs
SET record = json_remove(record, '$.message.automation')
WHERE json_extract(record, '$.role') = 'coordinator'
  AND json_extract(record, '$.message.automation') = 'new';
