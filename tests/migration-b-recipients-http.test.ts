import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../e2e/server.ts';
import { commandFetch as fetch } from './helpers/command-fetch.ts';

test('a draft attachment note.txt is uploaded with Note bytes and removed before any message', async () => {
  const runtime = await start();
  try {
    const conversation = (await (await fetch(`${runtime.origin}/api/coordinator`)).json()).conversation;
    const requestId = crypto.randomUUID();
    const path = `${runtime.origin}/api/coordinator/attachments?conversationId=${conversation.id}&requestId=${requestId}&name=note.txt`;
    const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-alpacawork-op-id': crypto.randomUUID() }, body: Buffer.from('Note') });
    assert.equal(response.status, 200, await response.clone().text());
    const saved = await response.json();
    assert.equal(saved.path.split('/').at(-1), 'note.txt'); assert.equal(saved.size, 4);
    const file = `${runtime.origin}/api/coordinator/file?requestId=${requestId}&name=note.txt`;
    const bytes = await fetch(file); assert.equal(bytes.status, 200); assert.equal(await bytes.text(), 'Note');
    const removed = await fetch(path, { method: 'DELETE', headers: { 'x-alpacawork-op-id': crypto.randomUUID() } });
    assert.equal(removed.status, 200, await removed.text());
    assert.equal((await fetch(file)).status, 404);
  } finally { await runtime.stop(); }
});
