import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAnswerJson } from '@alpacawork/backend/test-dist/automations/answer-json.js';

test('an AI reply is read as JSON with or without a code fence around all of it', () => {
  const body = { state: 'ok', findings: [] };
  const plain = JSON.stringify(body), pretty = JSON.stringify(body, null, 2);
  for (const reply of [plain, `\n  ${plain}\n`, '```json\n' + pretty + '\n```', '```\n' + plain + '\n```', '```JSON\n' + plain + '\n```'])
    assert.deepEqual(parseAnswerJson(reply), body);
  assert.throws(() => parseAnswerJson('Here it is: ' + plain), 'a reply that wraps JSON in other words is not guessed at');
});
