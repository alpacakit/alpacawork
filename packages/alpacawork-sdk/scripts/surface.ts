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
  coordinatorGetContext: 'coordinator/context/get',
} as const;

export type AutomationOperation = keyof typeof automationCommands;
