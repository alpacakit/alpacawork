import { pathToFileURL } from 'node:url';
import { skipsRunCliRedirect } from '@alpacawork/core/package-version';
import { main } from './cli.js';

export { main };

// Kept only in the executable entry; importing main through the launcher is inert.
if (import.meta.main) {
  const runCli = process.env.ALPACAWORK_RUN_CLI;
  const redirect = runCli && pathToFileURL(runCli).href;
  const shouldRedirect = !!runCli && redirect !== import.meta.url && !skipsRunCliRedirect(process.argv.slice(2));
  process.exitCode = shouldRedirect ? await (await import(redirect!)).main() : await main();
}
