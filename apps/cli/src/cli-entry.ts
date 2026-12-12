import { pathToFileURL } from 'node:url';
import { main } from './cli.js';

export { main };

// Kept only in the executable entry; importing main through the launcher is inert.
if (import.meta.main) {
  const runCli = process.env.ALPACAWORK_RUN_CLI;
  const redirect = runCli && pathToFileURL(runCli).href;
  process.exitCode = redirect && redirect !== import.meta.url ? await (await import(redirect)).main() : await main();
}
