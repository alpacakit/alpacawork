/** Launch the real manager with a clock controlled by this fixture's workspace. */
import { platform } from '@alpacawork/core';
import { fileURLToPath } from 'node:url';

export function installInputManagerClock() {
  const spawn = platform.run.transferManagerLock;
  platform.run.transferManagerLock = (command, args, options, lock, unit) => spawn.call(platform.run, command,
    args[0]?.endsWith('/run-manager.js')
      ? [fileURLToPath(new URL('./input-clock-manager.ts', import.meta.url)), ...args.slice(1)] : args,
    options, lock, unit);
  return () => { platform.run.transferManagerLock = spawn; };
}
