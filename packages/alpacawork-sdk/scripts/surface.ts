/**
 * The one list of command IDs the SDK calls. The generator reads their registered method, path, input and output;
 * the contract test reads the same registration, so a changed server command changes or breaks this surface.
 */
export const automationCommands = {
  list: 'automation/list',
  get: 'automation/get',
  signal: 'automation/signal',
  runList: 'automation/run/list',
  runGet: 'automation/run/get',
  runStop: 'automation/run/stop',
} as const;

/** The generated result type of each command. */
export const automationResultTypes = {
  list: 'AutomationListResult',
  get: 'AutomationGetResult',
  signal: 'AutomationSignalResult',
  runList: 'AutomationRunListResult',
  runGet: 'AutomationRunGetResult',
  runStop: 'AutomationRunStopResult',
} as const;

export type AutomationOperation = keyof typeof automationCommands;
