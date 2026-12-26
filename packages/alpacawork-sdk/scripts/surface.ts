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
  automationOperate: 'automation/operate',
  taskCreate: 'sdk/task/create',
  taskRequest: 'sdk/task/request',
  taskCreateAndRequest: 'sdk/task/create-and-request',
  taskStop: 'sdk/task/stop',
  taskComment: 'sdk/task/comment',
  taskAnswer: 'sdk/task/answer',
  taskGet: 'sdk/task/get',
  taskList: 'sdk/task/list',
  runGetById: 'sdk/run/get',
  settingsGet: 'sdk/settings/get',
  settingsSet: 'sdk/settings/set',
} as const;

export type AutomationOperation = keyof typeof automationCommands;
