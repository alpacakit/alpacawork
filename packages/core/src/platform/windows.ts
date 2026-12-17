import { windowsCommands } from './windows-commands.js';
import { windowsFiles } from './windows-files.js';
import { windowsRun } from './windows-run.js';
import { windowsService } from './windows-service.js';
import { windowsPaths, windowsUser } from './windows-user.js';
import type { HostAdapter } from './types.js';
import { spawnSync } from 'node:child_process';
import { POWER_SHELL_TIMEOUT_MS, powerShellArgs, powerShellExecutable } from './windows-native.js';

const decode = `
  Add-Type -AssemblyName PresentationCore
  $stream = [IO.File]::OpenRead($env:ALPACAWORK_IMAGE_PATH)
  try {
    $decoder = [Windows.Media.Imaging.BitmapDecoder]::Create($stream, 'PreservePixelFormat', 'None')
    if ($decoder.Frames.Count -eq 0) { exit 1 }
    foreach ($frame in $decoder.Frames) {
      $stride = [int][Math]::Ceiling(([long]$frame.PixelWidth * $frame.Format.BitsPerPixel) / 8)
      $pixels = [byte[]]::new($stride * $frame.PixelHeight)
      $frame.CopyPixels($pixels, $stride, 0)
    }
  } finally { $stream.Dispose() }
`;

export const windowsAdapter: HostAdapter = {
  target: 'win32-x64', telemetry: null,
  commands: windowsCommands, files: windowsFiles, paths: windowsPaths, user: windowsUser,
  decodeImage(absolute) {
    const plan = windowsCommands.plan(powerShellExecutable(), powerShellArgs(decode),
      { ...process.env, ALPACAWORK_IMAGE_PATH: absolute });
    return spawnSync(plan.command, plan.args, { ...plan, timeout: POWER_SHELL_TIMEOUT_MS, stdio: 'ignore' }).status === 0;
  },
  folderDialog: () => null,
  run: windowsRun,
  service: windowsService,
};
