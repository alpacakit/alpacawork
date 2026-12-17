import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitingScreenText } from '../src/messages.js';

test('the waiting screen shows the server inline or on its own line and keeps the local wording', () => {
  const text = {
    starting: 'Starting alpacawork',
    startingHint: 'It will open automatically when it’s ready.',
    connecting: 'Connecting to {server}',
    connectingHint: 'alpacawork will open once the connection is made.',
  };
  assert.deepEqual(waitingScreenText(text, 'desk.example:8443'), {
    title: 'Connecting to desk.example:8443',
    hint: 'alpacawork will open once the connection is made.',
    address: '',
  });
  assert.deepEqual(waitingScreenText({ ...text, connecting: 'Connecting to another PC' }, 'desk.example:8443'), {
    title: 'Connecting to another PC',
    hint: 'alpacawork will open once the connection is made.',
    address: 'desk.example:8443',
  });
  assert.deepEqual(waitingScreenText(text, ''), {
    title: text.starting,
    hint: text.startingHint,
    address: '',
  });
});
