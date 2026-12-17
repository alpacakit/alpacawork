import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitingScreenText } from '../src/messages.js';

test('the waiting screen distinguishes a local start from a remote connection and shows the remote address separately', () => {
  const text = {
    starting: 'Starting alpacawork',
    startingHint: 'It will open automatically when it’s ready.',
    connecting: 'Connecting to alpacawork',
    connectingHint: 'It will open automatically once connected.',
  };
  assert.deepEqual(waitingScreenText(text, ''), {
    title: text.starting,
    hint: text.startingHint,
    address: '',
  });
  assert.deepEqual(waitingScreenText(text, 'desk.example:8443'), {
    title: text.connecting,
    hint: text.connectingHint,
    address: 'desk.example:8443',
  });
});
