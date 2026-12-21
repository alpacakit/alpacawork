import { deepFreeze } from '@alpacawork/core/freeze';
import type { AgentModelLists } from './agent-model-list.js';

/** Offline model lists shipped with this release. */
export const BUNDLED_AGENT_MODELS: AgentModelLists = deepFreeze<AgentModelLists>({
  claude: { recommendedModel: 'opus', fetchedAt: null, sources: {}, models: [
    {id: 'opus', name: 'Claude Opus 5.5', aliases: ['claude-opus-5-5'], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}}},
    {id: 'fable', name: 'Claude Fable 5.2', aliases: ['claude-fable-5-2'], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}}},
    {id: 'sonnet', name: 'Claude Sonnet 5.5', aliases: ['claude-sonnet-5-5'], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}}},
    {id: 'haiku', name: 'Claude Haiku 5.5', aliases: ['claude-haiku-5-5'], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}}},
  ] },
  codex: { recommendedModel: 'gpt-6.2-sol', fetchedAt: null, sources: {}, models: [
    {id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], recommended: 'medium'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'low'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'low'}, fast: {values: ['fast', 'ultrafast'], recommended: null}}},
    {id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'low'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'low'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6-astra', name: 'GPT-6-Astra', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'medium'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6-sol', name: 'GPT-6-Sol', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], recommended: 'medium'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-6-luna', name: 'GPT-6-Luna', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}, fast: {values: ['fast'], recommended: null}}},
    {id: 'gpt-5.6-luna', name: 'GPT-5.6-Luna', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh', 'max'], recommended: 'medium'}, fast: {values: ['fast'], recommended: null}}},
  ] },
  agy: { recommendedModel: 'gemini-4-hydrogen', fetchedAt: null, sources: {}, models: [
    {id: 'gemini-4-neon', name: 'Gemini Neon', aliases: [], options: {effort: {values: ['high', 'xhigh', 'medium', 'low'], recommended: 'medium'}}},
    {id: 'gemini-4-carbon', name: 'Gemini Carbon', aliases: [], options: {effort: {values: ['medium', 'high', 'low'], recommended: 'medium'}}},
    {id: 'gemini-helium', name: 'Gemini Helium', aliases: [], options: {effort: {values: ['high', 'xhigh', 'medium', 'low'], recommended: 'medium'}}},
    {id: 'gemini-4-hydrogen', name: 'Gemini Hydrogen', aliases: [], options: {effort: {values: ['high', 'xhigh', 'medium', 'low'], recommended: 'medium'}}},
    {id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', aliases: [], options: {}},
    {id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)', aliases: [], options: {}},
    {id: 'claude-opus-5-5', name: 'Claude Opus 5.5', aliases: [], options: {effort: {values: ['low', 'medium', 'high'], recommended: 'medium'}}},
    {id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', aliases: [], options: {effort: {values: ['low', 'medium', 'high'], recommended: 'medium'}}},
  ] },
  grok: { recommendedModel: 'grok-4.7', fetchedAt: null, sources: {}, models: [
    {id: 'grok-4.7', name: 'grok-4.7', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh'], recommended: null}}},
    {id: 'grok-4.7-build-fast', name: 'grok-4.7-build-fast', aliases: [], options: {}},
    {id: 'grok-4.6', name: 'grok-4.6', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh'], recommended: null}}},
    {id: 'grok-4.5', name: 'grok-4.5', aliases: [], options: {effort: {values: ['low', 'medium', 'high', 'xhigh'], recommended: null}}},
  ] },
});
