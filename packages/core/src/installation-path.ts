import { join } from 'node:path';
import { PROBLEM_CODE, Problem } from './errors.js';
import { platform, userConfigDirectory } from './platform/index.js';
import type { Environment } from './platform/types.js';

export function absolutePath(value: string): string {
  if (!platform.paths.isValidAbsolute(value))
    throw new Problem(PROBLEM_CODE.invalidInput, `Expected an absolute non-root path: ${value}`, undefined,
      { reason: { kind: 'installation_path_invalid', path: value } });
  return value;
}

export function installationPath(env: Environment): string {
  return absolutePath(join(userConfigDirectory(env), 'installation.json'));
}
