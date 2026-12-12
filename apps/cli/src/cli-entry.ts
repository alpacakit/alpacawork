import { fileURLToPath, pathToFileURL } from 'node:url';
import { sameCliVersion } from '@alpacawork/core/package-version';
import { main } from './cli.js';

export { main };

// Kept only in the executable entry; importing main through the launcher is inert.
if (import.meta.main) {
  const runCli = process.env.ALPACAWORK_RUN_CLI;
  const redirect = runCli && pathToFileURL(runCli).href;
  const shouldRedirect = !!runCli && redirect !== import.meta.url && sameCliVersion(runCli, fileURLToPath(import.meta.url));
  process.exitCode = shouldRedirect ? await (await import(redirect!)).main() : await main();
}
