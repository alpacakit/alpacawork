import type { SystemVariableName } from '@alpacawork/contract/agent-variables';
import { prepareLaunchOptions, resolveLaunchArgv, type LaunchOptions } from '@alpacawork/contract/launch-options';

/** Admission and execution in one step: the system values given here are the ones available at admission. */
export function resolveLaunchOptions(ast: LaunchOptions, selection: Parameters<typeof resolveLaunchArgv>[1],
  system: Parameters<typeof resolveLaunchArgv>[2]): string[] {
  const available = Object.entries(system).filter(([, value]) => value != null && value !== '')
    .map(([name]) => name as SystemVariableName);
  return resolveLaunchArgv(prepareLaunchOptions(ast, selection, available), selection, system);
}
