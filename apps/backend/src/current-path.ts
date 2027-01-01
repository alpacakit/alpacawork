/**
 * The PATH of a server that outlives the one it was started with. The installed service starts `serve` with the PATH of
 * the day it was installed; a command the user installs later is in a folder that PATH may not have, though every new
 * terminal finds it. Each refresh asks for the PATH a terminal opened now would have and puts its other folders after
 * the server's own, in the server's environment, where every reader looks: the agent checks and the launches alike.
 *
 * The folders are added to the PATH the server started with, not to the last result: some tools give every terminal a
 * folder of its own, which would otherwise pile up.
 */
import { extendPath, platform } from '@alpacawork/core';
import { PATH_READ_MS } from '@alpacawork/contract';
import { terminalPath } from './agents/probe.js';

export function pathRefresher(env: NodeJS.ProcessEnv,
  read: (env: NodeJS.ProcessEnv) => Promise<string> = env => terminalPath(env, PATH_READ_MS)): () => Promise<void> {
  const started = platform.commands.path(env);
  let reading: Promise<void> | undefined;
  return () => reading ??= (async () => {
    try { env.PATH = extendPath(started, await read({ ...env, PATH: started })); }
    // The PATH in use still works. Only a command installed since is missed, and the next refresh looks again.
    catch (error) { console.error('Cannot read the current PATH', error); }
    finally { reading = undefined; }
  })();
}
