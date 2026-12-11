/** Client endpoint and installation facts share one user config directory. */
import { join } from 'node:path';
import { platform } from '@alpacawork/core';

export function userConfigDirectory(env: Readonly<Record<string, string | undefined>>): string {
  return join(env.XDG_CONFIG_HOME || join(platform.user.home(env), '.config'), 'alpacawork');
}
/** What this PC keeps that is neither a setting nor data: telemetry marks and write pins. */
export function userStateDirectory(env: Readonly<Record<string, string | undefined>>): string {
  return join(env.XDG_STATE_HOME || join(platform.user.home(env), '.local', 'state'), 'alpacawork');
}
