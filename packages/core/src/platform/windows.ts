import { windowsCommands } from './windows-commands.js';
import { windowsFiles } from './windows-files.js';
import { windowsRun } from './windows-run.js';
import { windowsService } from './windows-service.js';
import { windowsPaths, windowsUser } from './windows-user.js';
import type { HostAdapter } from './types.js';

export const windowsAdapter: HostAdapter = {
  target: 'win32-x64', telemetry: null,
  commands: windowsCommands, files: windowsFiles, paths: windowsPaths, user: windowsUser,
  decodeImage: null,
  folderDialog: () => null,
  run: windowsRun,
  service: windowsService,
};
