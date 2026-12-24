import { join } from 'node:path';
import type { Environment } from './types.js';

export const configDirectory = (env: Environment, home: string): string =>
  join(env.XDG_CONFIG_HOME || join(home, '.config'), 'alpacawork');

export const claudeManagedPaths = (directory: string): string[] =>
  ['managed-settings.json', 'managed-settings.d', 'managed-mcp.json', 'CLAUDE.md'].map(name => join(directory, name));

export const grokManagedPaths = (): string[] =>
  ['managed_config.toml', 'requirements.toml'].map(name => join('/etc/grok', name));
