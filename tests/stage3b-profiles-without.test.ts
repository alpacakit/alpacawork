import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentProfile, parseAgentsSettings } from '../apps/backend/test-dist/agents-settings.js';
import { controlTreeSchema } from '../packages/contract/dist/control-contract.js';
import { offeredChoices } from '../packages/contract/dist/agent-selection.js';

test('the profile API retains model-specific choices without sharing mutable settings', () => {
  const settings = parseAgentsSettings(`agents:
  grok:
    params: { model: [reasoning, fixed], effort: [high] }
    without: { fixed: [effort] }
`);
  const profile = controlTreeSchema.shape.profiles.element.parse(agentProfile(settings, 'grok'));
  assert.equal(offeredChoices(profile.offer, 'fixed').find(choice => choice.key === 'effort')!.active, false);
  assert.equal(offeredChoices(profile.offer, 'reasoning').find(choice => choice.key === 'effort')!.active, true);
  settings.agents.grok!.without!.fixed!.pop();
  assert.equal(offeredChoices(profile.offer, 'fixed').find(choice => choice.key === 'effort')!.active, false);
});
