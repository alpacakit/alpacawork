import type { BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';
import { resolveAgentSetting, type ResolvedAgentSetting } from '@alpacawork/contract/agent-settings';

/** A built-in adapter's setting with nothing chosen by the user. */
export const defaultAgentSetting = (id: BuiltinAdapterId): ResolvedAgentSetting => resolveAgentSetting(id, {});
