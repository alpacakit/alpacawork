import { deepFreeze } from '@alpacawork/core/freeze';
import type { AgentModelLists } from './agent-model-list.js';

/** Offline model lists shipped with this release. */
export const BUNDLED_AGENT_MODELS: AgentModelLists = deepFreeze<AgentModelLists>({
  claude: { recommendedModel: 'opus', fetchedAt: null, status: null, models: [
    {id: 'opus', aliases: ['claude-opus-5-5'], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}}},
    {id: 'fable', aliases: ['claude-fable-5-2'], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}}},
    {id: 'sonnet', aliases: ['claude-sonnet-5-5'], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}}},
    {id: 'haiku', aliases: ['claude-haiku-5-5'], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}}},
  ] },
  codex: { recommendedModel: 'gpt-6.2-sol', fetchedAt: null, status: null, models: [
    {id: 'gpt-6.3-astra', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], recommended: 'medium'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6.2-astra', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'low'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6.2-sol', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'low'}, fast: {values: ['fast', 'ultrafast'], recommended: null}}},
    {id: 'gpt-6.1-terra', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'low'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6.1-sol', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'low'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6-astra', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'medium'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6-sol', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'medium'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6-luna', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-5.6-luna', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}, fast: {values: ['fast'], recommended: null}}},
  ] },
  agy: { recommendedModel: 'gemini-4-hydrogen', fetchedAt: null, status: null, models: [
    {id: 'gemini-4-neon', aliases: [], options: {effort: {values: ['high', 'xhigh', 'medium', 'low'], recommended: 'medium'}}},
    {id: 'gemini-4-carbon', aliases: [], options: {effort: {values: ['medium', 'high', 'low'], recommended: 'medium'}}},
    {id: 'gemini-helium', aliases: [], options: {effort: {values: ['high', 'xhigh', 'medium', 'low'], recommended: 'medium'}}},
    {id: 'gemini-4-hydrogen', aliases: [], options: {effort: {values: ['high', 'xhigh', 'medium', 'low'], recommended: 'medium'}}},
    {id: 'gemini-pro-orchestrator-neon', aliases: [], options: {}},
    {id: 'gemini-pro-orchestrator', aliases: [], options: {}},
    {id: 'claude-opus-5-5', aliases: [], options: {effort: {values: ['low', 'medium', 'high'], recommended: 'medium'}}},
    {id: 'claude-sonnet-5-5', aliases: [], options: {effort: {values: ['low', 'medium', 'high'], recommended: 'medium'}}},
  ] },
  grok: { recommendedModel: 'grok-4.7', fetchedAt: null, status: null, models: [
    {id: 'grok-4.7', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh'], recommended: null}}},
    {id: 'grok-4.7-build-fast', aliases: [], options: {}},
    {id: 'grok-4.6', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh'], recommended: null}}},
    {id: 'grok-4.5', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh'], recommended: null}}},
  ] },
});
