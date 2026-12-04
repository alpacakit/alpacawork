/** Public setup uses the same installation, skill writer and switch as managed updates; uninstall is its way out. */
import { codecs, defineEntry, defineEntryEndpoint, defineEntryNode, defineParameter, optional } from '@alpacakit/channels';
import { bindCliOptions, CLI_EXIT_CODE, defaultPolicy, withCliHelp, withCliOutput } from '@alpacawork/cli-kit';
import { existsSync } from 'node:fs';
import { uiLocaleFromEnvironment } from '@alpacawork/core/ui-language';
import { serverText } from '@alpacawork/i18n/server';
import { canonicalLanguageTag } from '@alpacawork/contract';
import { z } from 'zod';
import { errorBody, parseInput, Problem, PROBLEM_CODE, redactSecrets } from '@alpacawork/core';
import { setupLog, setupResult, openSetupBrowser, readSetupAgentReadiness } from './setup-output.js';
import type { Context } from '../entries.js';
import type { InstallationTerminal } from './confirmation.js';
import { inspectSetup, runInitialSetup, runSetup, type InstallationResult } from './public-setup.js';
import { initialSetupState } from './initial-setup-state.js';
import { runUninstall } from './uninstall.js';

const languageOption = defineParameter({ name: 'lang', description: 'Initial screen and AI reply language for a new workspace (BCP 47, for example ja-JP)', codec: codecs.string(), requirement: optional() });
function setupLanguage(value?: string) {
  if (value === undefined) return undefined;
  const language = canonicalLanguageTag(value);
  if (language === null) throw new Problem(PROBLEM_CODE.invalidInput, '--lang must be a BCP 47 language tag');
  return language;
}
function setupTerminal(env: NodeJS.ProcessEnv, output: InstallationTerminal['output'] = process.stdout): InstallationTerminal {
  return { input: process.stdin, output, env,
    discardPendingInput: () => { while (process.stdin.read() !== null) { /* One terminal reader. */ } } };
}

const entry = defineEntry({ name: 'setup', parameters: [defineParameter({ name: 'releases',
  description: 'Releases directory (default: recorded path or ~/.local/share/alpacawork/releases)',
  codec: codecs.string(), requirement: optional() }),
  defineParameter({ name: 'port', description: 'Loopback port, 1..65535 (default: the recorded port; an available port when new). Another free port replaces the recorded one after confirmation, while no agent is running', codec: codecs.string(), requirement: optional() }),
  defineParameter({ name: 'public-host', description: 'Public host[:port] behind a reverse proxy (default: the recorded host). Another value replaces the recorded one after confirmation', codec: codecs.string(), requirement: optional() }),
  defineParameter({ name: 'mcp', description: 'Enable (on) or disable (off) MCP for the private tailnet', codec: codecs.string(), requirement: optional() }),
  defineParameter({ name: 'confirm-private-tailnet', description: 'Confirm private access when setup cannot read Tailscale settings', codec: codecs.boolean(), requirement: optional() }),
  languageOption,
  defineParameter({ name: 'yes', description: 'Skip confirmation and apply setup', codec: codecs.boolean(), requirement: optional() }),
  defineParameter({ name: 'no-open', description: 'Do not open a browser after setup', codec: codecs.boolean(), requirement: optional() }),
], project: ({ values }) => values });
export const setupNode = defineEntryNode({ name: 'setup',
  description: 'Confirm installation, install managed skills and start the local server. On an installed PC, run it again to approve a changed port, public host, MCP setting or Node.js path; the service then also takes this terminal PATH',
  endpoints: [withCliOutput(defineEntryEndpoint(entry, { channels: [bindCliOptions(entry.parameters, { yes: ['-y', '--yes'] })], handler: async (values: { releases?: string; port?: string; 'public-host'?: string; mcp?: string; 'confirm-private-tailnet'?: boolean; lang?: string; yes?: boolean; 'no-open'?: boolean }, context: Context) => {
    if (!context.cli) throw new Error('Setup requires a local CLI');
    const language = setupLanguage(values.lang);
    const mcp = parseInput(z.object({ mcp: z.enum(['on', 'off']).optional() }), { mcp: values.mcp }).mcp;
    const env = { ...context.cli.env, ...(language ? { LC_ALL: language } : {}) };
    const locale = uiLocaleFromEnvironment(env);
    let readiness: ReturnType<typeof readSetupAgentReadiness> | undefined;
    const log = setupLog(env);
    const terminal = setupTerminal(env);
    let result: Awaited<ReturnType<typeof runSetup>>;
    try { result = await runSetup({ ...context.cli, env, language, onFailure: line => { log(line); process.stderr.write(line + '\n'); },
      onReady: url => { readiness = readSetupAgentReadiness(url); }, explicit: context.root,
      yes: values.yes === true, releases: values.releases, port: values.port === undefined ? undefined : Number(values.port), publicHost: values['public-host'],
      mcp: mcp === undefined ? undefined : mcp === 'on', confirmPrivateTailnet: values['confirm-private-tailnet'] === true }, log, terminal);
    } catch (error) {
      if (existsSync(log.path)) process.stderr.write(serverText(locale)('server:setup.log', { path: log.path }) + '\n');
      throw error;
    }
    const browserOpened = result.installed && !!result.url && await openSetupBrowser(result.url, env, { noOpen: values['no-open'] !== undefined });
    const summary = setupResult(result, (await readiness) ?? [], locale, browserOpened);
    if (summary) process.stdout.write(summary + '\n');
    return result;
  } }), () => null)] });

function desktopContext(context: Context) {
  if (!context.cli) throw new Error('Desktop commands require a local CLI');
  if (context.root !== undefined) throw new Problem(PROBLEM_CODE.invalidInput, 'Desktop commands use the selected installation without --workspace');
  return context.cli;
}

const desktopSetup = defineEntry({ name: 'setup', parameters: [languageOption], project: ({ values }) => values });
const desktopSetupEndpoint = defineEntryEndpoint(desktopSetup, { channels: [bindCliOptions(desktopSetup.parameters)],
  handler: async ({ lang }: { lang?: string }, context: Context): Promise<InstallationResult> => {
    let log: ReturnType<typeof setupLog> | undefined;
    try {
      const cli = desktopContext(context);
      const language = setupLanguage(lang);
      const env = { ...cli.env, ...(language ? { LC_ALL: language } : {}) };
      const setupLogger = setupLog(env);
      log = setupLogger;
      const progress = (line: string) => { process.stderr.write(redactSecrets(line) + '\n'); setupLogger(line); };
      const result = await runInitialSetup({ cwd: cli.cwd, env, language }, progress, setupTerminal(env, process.stderr));
      if (!result.installed) process.stderr.write(result.reason + '\n');
      return result;
    } catch (error) {
      const logPath = log?.path;
      const hasLog = logPath !== undefined && existsSync(logPath);
      if (hasLog) process.stderr.write(logPath + '\n');
      process.stderr.write(redactSecrets(JSON.stringify(errorBody(error))) + '\n');
      return { installed: false, reason: hasLog ? 'setup_logged' : 'setup_failed' };
    }
  },
});
const desktopStatus = defineEntry({ name: 'status', parameters: [], project: ({ values }) => values });
export const desktopNode = defineEntryNode({ name: 'desktop', description: 'Local desktop installation', children: [
  defineEntryNode({ name: 'setup', description: 'Set up a new local server or resume its first installation after approval', endpoints: [desktopSetupEndpoint] }),
  defineEntryNode({ name: 'status', description: 'Read the local desktop installation state', endpoints: [defineEntryEndpoint(desktopStatus, {
    channels: [bindCliOptions(desktopStatus.parameters)],
    handler: (_input: unknown, context: Context) => {
      const request = desktopContext(context);
      return { status: initialSetupState(inspectSetup(request), request.env).status };
    },
  })] }),
] });
export const desktopSetupPolicy = [desktopSetupEndpoint.handler, {
  ...defaultPolicy,
  exitCode: (value: unknown) => (value as InstallationResult).installed ? CLI_EXIT_CODE.success : CLI_EXIT_CODE.failure,
}] as const;

const uninstall = defineEntry({ name: 'uninstall', parameters: [
  defineParameter({ name: 'yes', description: 'Skip confirmation and uninstall', codec: codecs.boolean(), requirement: optional() }),
], project: ({ values }) => values });
export const uninstallNode = defineEntryNode({ name: 'uninstall',
  description: 'Remove alpacawork from this PC and keep the data folder',
  endpoints: [withCliHelp(defineEntryEndpoint(uninstall, { channels: [bindCliOptions(uninstall.parameters, { yes: ['-y', '--yes'] })], handler: (values: { yes?: boolean }, context: Context) => {
    if (!context.cli) throw new Error('Uninstall requires a local CLI');
    return runUninstall({ env: context.cli.env, explicit: context.root, yes: values.yes === true }, line => console.error(`uninstall: ${line}`));
  } }), () => [
    'Run it as yourself: not with sudo, not from an agent that alpacawork started.',
    'It lists what it removes and what stays, and starts on Enter. Any other key cancels and changes nothing.',
    'Without a terminal, or to skip the confirmation, add --yes (or -y): it prints the same list and goes ahead.',
    'Removes: the auto-start registration (stopped first), what alpacawork put in the releases folder,',
    '  alpacawork\'s settings, installation record and state, the managed skills in the skill record (with',
    '  local edits), and the links to them in agents\' own skills folders.',
    'Keeps: the data folder with your tasks and history. Delete it by hand when you no longer need it.',
    '  A folder that is the data folder or contains it is kept whole, with the installation record that',
    '  names it. Anything else you keep in the releases folder stays, and so does that folder.',
    'Refuses, changing nothing: while agents or an update are still running (stop them or wait); when the',
    '  auto-start registration cannot be removed (it prints what to do); when an installation record',
    '  exists that this version cannot read (use the alpacawork version that wrote it).',
    'Safe to run again: a run that stopped part-way removes what is left; with nothing installed it says so.',
    '--workspace is refused.',
    'Afterwards, remove the command itself: npm uninstall -g alpacawork',
  ])] });
