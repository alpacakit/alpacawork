/** One agent process launch for a Run, inside its manager's unit. Run ownership stays with the caller. */
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, mkdirSync, writeFileSync } from 'node:fs';
import { externalGroupEntry } from '../app-paths.js';
import type { ProcessGroup } from '@alpacawork/core';
import type { ChildProcess } from 'node:child_process';
import { ExecutableUnavailable, hasCode, platform, releaseForEntry, resolveExecutable, workingDirectoryIssue } from '@alpacawork/core';
import { dirname, join } from 'node:path';
import type { LaunchSnapshot } from '@alpacawork/contract/run-protocol';
import { RUN_FILES, type RunRecord } from '@alpacawork/contract/run';
import { agentLaunchSchema, externalBridgeCommand, resolveAgentLaunchArgv, type AgentLaunch } from '@alpacawork/contract/agent-launch';
import { requireRuntimeAdapter } from '../agents/registry.js';
import { agentEnvironment } from './env.js';
import { openRunFile } from './files.js';
import { fileURLToPath } from 'node:url';
import { AgentInputChannel } from './input.js';
import type { AgentExit } from './readers/result.js';

/**
 * The unit name a Run's manager gets apart from serve (platform manager launch). A Run's own agent, a coordinator
 * turn's included, is launched without one and stays in its manager's unit.
 */
const unitPrefix = (root: string, id: string) => `alpacawork-run-${createHash('sha256').update(root).digest('hex').slice(0, 8)}-${id}-`;
export const processUnit = (root: string, id: string) => `${unitPrefix(root, id)}${randomBytes(3).toString('hex')}`;
/** Whether `unit` is a name `processUnit` gives Run `id`'s manager, so recovery stops that unit and no other. */
export const isProcessUnit = (root: string, id: string, unit: string) =>
  unit.startsWith(unitPrefix(root, id)) && /^[0-9a-f]{6}$/.test(unit.slice(unitPrefix(root, id).length));

/** Only this Run's dedicated scope can be inspected; inherited terminal scopes contain unrelated work. */
export function runScope(root: string, id: string, scope: string | null): string | null {
  const unit = scope && /^0::.*\/([^/]+)\.scope$/m.exec(scope)?.[1];
  return unit && isProcessUnit(root, id, unit) ? scope : null;
}

export type AgentInvocation = Pick<RunRecord, 'session'> & { launch: AgentLaunch; mode: 'start' | 'resume' };
export const invocationForRun = (run: Pick<RunRecord, 'launch' | 'session' | 'resumes'>): AgentInvocation =>
  ({ launch: agentLaunchSchema.parse(run.launch), session: run.session, mode: run.resumes === null ? 'start' : 'resume' });

/**
 * The argv of one launch. With `instructions` (the file `writeInstructions` wrote), Claude appends the file to its
 * system prompt and a bridge passes it on as its agent takes system instructions (alpacawork-agent `--instructions`).
 */
export function launchArgv(invocation: Pick<AgentInvocation, 'launch' | 'session'>, folder: string,
  autoCompaction?: LaunchSnapshot['autoCompaction'], instructions?: string): string[] {
  const argv = resolveAgentLaunchArgv(invocation.launch, {
    session: invocation.session?.id, result: join(folder, RUN_FILES.resultTemp),
  });
  const { adapter } = invocation.launch;
  // A resume may end with `-- SESSION`. Put added options after configured options and before positional arguments.
  const option = (...words: string[]) => {
    const end = argv.indexOf('--');
    argv.splice(end === -1 ? argv.length : end, 0, ...words);
  };
  if (instructions !== undefined) option(adapter === 'claude' ? '--append-system-prompt-file' : '--instructions', instructions);
  if (!autoCompaction) return argv;
  const { tokens, windowTokens } = autoCompaction;
  if (adapter === 'codex') option('-c', `model_auto_compact_token_limit=${tokens}`);
  else if (adapter === 'copilot' && windowTokens !== null) option('--auto-compact-ratio', String(Math.min(1, tokens / windowTokens)));
  return argv;
}

/** An agent this process started: its child, its exit, and its stdin when the agent takes input. */
type LaunchedAgent<Id extends string = string> =
  { child: ChildProcess; group: ProcessGroup; exited: Promise<AgentExit>; channel: AgentInputChannel<Id>; spawnedAt: number; argv: readonly string[] };

export class AgentCommandUnavailable extends Error {}

/** Spawn also reports these errors for an unusable working directory, which every candidate shares. */
function agentCommandUnavailable(error: unknown, cwd: string): boolean {
  if (!['ENOENT', 'EACCES', 'ENOTDIR', 'ENOEXEC'].some(code => hasCode(error, code))) return false;
  return workingDirectoryIssue(cwd) === null;
}

function openCodeCompactionConfig(buffer: number, inline: string | undefined): Record<string, string> {
  try {
    const config = inline ? JSON.parse(inline) : {};
    // Leave invalid inline configuration for OpenCode to diagnose.
    if (!config || typeof config !== 'object' || Array.isArray(config) ||
        config.compaction !== undefined && (!config.compaction || typeof config.compaction !== 'object' || Array.isArray(config.compaction))) return {};
    return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, compaction: { ...config.compaction, buffer } }) };
  } catch { return {}; }
}

function autoCompactionEnvironment(adapter: string, boundary: LaunchSnapshot['autoCompaction'], env: Readonly<Record<string, string>>): Record<string, string> {
  if (!boundary) return {};
  const { tokens, windowTokens } = boundary;
  switch (adapter) {
    // Claude applies its own minimum window and response headroom to this per-process override.
    case 'claude': return { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(tokens) };
    case 'agy': return { AGY_CLI_AUTO_COMPACT_OVERRIDE: String(tokens) };
    case 'grok': return windowTokens === null ? {} : {
      GROK_AUTO_COMPACT_THRESHOLD_PERCENT: String(Math.min(100, Math.max(1, Math.floor(100 * tokens / windowTokens)))),
    };
    case 'opencode': return windowTokens !== null && windowTokens > tokens
      ? openCodeCompactionConfig(windowTokens - tokens, env.OPENCODE_CONFIG_CONTENT) : {};
    default: return {};
  }
}

/** Writes an attempt's system instructions into its Run folder and returns the file. */
function writeInstructions(folder: string, text: string): string {
  const file = join(folder, RUN_FILES.instructions);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, text, { mode: 0o600 });
  return file;
}

export async function launchAgent<Id extends string>(input: {
  invocation: AgentInvocation; folder: string; root: string; cwd: string;
  env?: Record<string, string>; release?: string | null; autoCompaction?: LaunchSnapshot['autoCompaction'];
  instructions?: string;
  checkArgv?: (argv: readonly string[]) => void;
}): Promise<LaunchedAgent<Id>> {
  const { invocation, folder, root, cwd, autoCompaction } = input;
  const argv = launchArgv(invocation, folder, autoCompaction,
    input.instructions === undefined ? undefined : writeInstructions(folder, input.instructions));
  input.checkArgv?.(argv);
  const adapter = requireRuntimeAdapter(invocation.launch.adapter);
  const entry = fileURLToPath(import.meta.url);
  const release = input.release === undefined ? releaseForEntry(entry) : input.release;
  const entries: Record<string, string> = release ? {
    alpacawork: join(release, 'apps/cli/dist/cli.js'), 'alpacawork-agent': join(release, 'bin/agent.mjs'),
  } : {};
  const command = entries[argv[0]!] ?? argv[0]!;
  const ownEntry = argv[0] === 'alpacawork-agent' || argv[0] === 'alpacawork';
  const nodeEntry = ownEntry && release ? argv[0] === 'alpacawork-agent'
    ? join(release, 'apps/agent-cli/dist/cli.js') : entries.alpacawork : undefined;
  const effectivePath = platform.commands.runPath(invocation.launch.path, process.execPath,
    release ? join(release, 'bin') : undefined);
  // Check a bridge's provider command before sending anything to the bridge itself.
  const external = externalBridgeCommand(invocation.launch);
  const unavailable = invocation.launch.unavailableCommand;
  try {
    if (unavailable) throw new ExecutableUnavailable(unavailable.path, unavailable.detail);
    if (external) resolveExecutable(external.command, external.explicit, effectivePath, cwd);
  } catch (error) {
    if (error instanceof ExecutableUnavailable && workingDirectoryIssue(cwd) === null)
      throw new AgentCommandUnavailable(error.message, { cause: error });
    throw error;
  }
  const env = { ...agentEnvironment(process.env, effectivePath, process.env.ALPACAWORK_SERVER, invocation.launch.env),
    ALPACAWORK_WORKSPACE: root, ...input.env,
    ...(release ? { ALPACAWORK_RUN_CLI: entries.alpacawork! } : {}) };
  const stdout = openRunFile(folder, RUN_FILES.stdout, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC);
  let stderr = -1;
  try {
    stderr = openRunFile(folder, RUN_FILES.stderr, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC);
    const launched = () => platform.run.spawnGroup(command, argv.slice(1), {
      stdio: ['pipe', stdout, stderr], cwd,
      env: { ...env, ...autoCompactionEnvironment(invocation.launch.adapter, autoCompaction, env) },
    }, nodeEntry ? { kind: 'owned', nodeEntry } : externalGroupEntry(import.meta.url));
    let result: Awaited<ReturnType<typeof launched>>;
    let exited: Promise<AgentExit>;
    try {
      result = launched();
      const { child } = result;
      exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
      await new Promise<void>((resolve, reject) => { child.once('error', reject); child.once('spawn', resolve); });
    } catch (error) {
      if (agentCommandUnavailable(error, cwd)) throw new AgentCommandUnavailable(`Could not start ${command}`, { cause: error });
      throw error;
    }
    const { child, group } = result;
    if (!group) throw new Error('Agent did not receive a process group');
    const channel = new AgentInputChannel<Id>(child.stdin!, adapter.input, adapter.skipOutputLine);

    return { child, group, exited, channel, spawnedAt: performance.now(), argv };
  } finally { closeSync(stdout); if (stderr >= 0) closeSync(stderr); }
}
