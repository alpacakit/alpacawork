import { join } from 'node:path';

export const claudeManagedPaths = (directory: string): string[] =>
  ['managed-settings.json', 'managed-settings.d', 'managed-mcp.json', 'CLAUDE.md'].map(name => join(directory, name));

export const grokManagedPaths = (): string[] =>
  ['managed_config.toml', 'requirements.toml'].map(name => join('/etc/grok', name));
