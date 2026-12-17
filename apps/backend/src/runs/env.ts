import { platform } from '@alpacawork/core';
import { BASE_AGENT_ENVIRONMENT_NAMES, agentEnvironmentNamesSchema } from '@alpacawork/contract/agent-environment';

const BASIC = new Set([...BASE_AGENT_ENVIRONMENT_NAMES, ...platform.run.environment]);
/** One implementation for serve → manager and manager → agent. Values are read here, never persisted. */
export function agentEnvironment(source: Readonly<Record<string, string | undefined>>, path: string,
  serverOrigin: string | undefined, names: readonly string[]): Record<string, string> {
  const keyOf = platform.commands.environmentKey;
  const allowed = new Set(agentEnvironmentNamesSchema.parse(names).map(keyOf)), env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    const key = keyOf(name);
    if (value !== undefined && (BASIC.has(key) || allowed.has(key) || key.startsWith('LC_'))) env[key] = value;
  }
  env.PATH = path;
  if (serverOrigin !== undefined) env.ALPACAWORK_SERVER = serverOrigin;
  return Object.fromEntries(Object.entries(platform.commands.childEnvironment(env, source))
    .filter((entry): entry is [string, string] => entry[1] !== undefined));
}
