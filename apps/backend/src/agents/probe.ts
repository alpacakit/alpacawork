/**
 * Programs started for a question, by a process kept for that: an agent's model-free check (its own process group,
 * bounded output, stopped by the caller's signal), and the user's shell, asked for the PATH of a terminal opened now.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { platform, type ProcessGroup } from '@alpacawork/core';
import { join } from 'node:path';
import type { AdapterDescription, BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';
import { agentEnvironment } from '../runs/env.js';
import { appRoot, backendEntry } from '../app-paths.js';
import type { AskingMessage, StarterMessage, StarterRequest, StarterWork } from './probe-process.js';

export type InspectionEnvironment = { cwd: string; env: Readonly<Record<string, string | undefined>>; bridge?: readonly string[] };
export type Probe = { status: number | null; stdout: string; stderr?: string; failed: boolean };

/** What an agent's own sign-in check (`auth.args`, read with stderr) says. */
export function signInStatus({ signedOut }: NonNullable<AdapterDescription['auth']>, { status, stdout, stderr = '', failed }: Probe): 'ready' | 'signed_out' | 'unknown' {
  if (failed) return 'unknown';
  if (typeof signedOut === 'number' ? status === signedOut : `${stdout}\n${stderr}`.includes(signedOut)) return 'signed_out';
  return status === 0 ? 'ready' : 'unknown';
}

/** The bundled bridge (`alpacawork-agent <id>`), or the agent's own executable. */
export function probeArgv(id: BuiltinAdapterId, command: string | null, environment: InspectionEnvironment): string[] {
  return command === null ? [...(environment.bridge ?? [process.execPath, join(appRoot(import.meta.url), 'apps/agent-cli/dist/cli.js')]), id] : [command];
}

/** A starter that has not answered this long after being told to stop is taken for stuck. */
const STOP_GRACE_MS = 1000;
type Waiting = { group: ProcessGroup | null; answer: (answer: StarterWork[keyof StarterWork]['answer'] | undefined) => void };
/**
 * Starting a program stops the whole calling process for as long as the system takes to copy its memory map: about 50 ms
 * at 1.6 GB, for each of the ten programs of one check and for the shell. The programs are therefore started by a process of their own,
 * which stays small. It is kept for the next check and ends with the process that asked. Its own process group keeps a
 * terminal's Ctrl-C from ending it before the process that asked has decided to end.
 */
let starter: { child: ChildProcess; waiting: Map<number, Waiting> } | undefined;
let lastId = 0;

function startStarter(): NonNullable<typeof starter> {
  const child = spawn(process.execPath, [backendEntry('agents/probe-process')],
    { detached: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
  const started = { child, waiting: new Map<number, Waiting>() };
  // Nobody else is left to stop what it had started. What was asked fails, and the next question starts another.
  const lost = () => {
    if (starter === started) starter = undefined;
    for (const { group, answer } of started.waiting.values()) {
      if (group) platform.run.forceStop(group);
      answer(undefined);
    }
  };
  child.on('error', lost).on('disconnect', lost);
  child.on('message', (message: StarterMessage) => {
    const waiting = started.waiting.get(message.id);
    if (!waiting) return;
    if (message.type === 'started') waiting.group = message.group;
    else waiting.answer(message.answer);
  });
  child.unref();
  return started;
}

/** Its answer, or none when it could not be started, was lost, or was still silent after `signal` told it to stop. */
function ask<Kind extends keyof StarterWork>(kind: Kind, request: StarterWork[Kind]['request'], signal: AbortSignal): Promise<StarterWork[Kind]['answer'] | undefined> {
  try { starter ??= startStarter(); }
  catch { return Promise.resolve(undefined); }
  const { child, waiting } = starter;
  return new Promise(resolve => {
    const id = ++lastId;
    const send = (message: AskingMessage) => { if (child.connected) child.send(message, () => {}); };
    let stuck: NodeJS.Timeout | undefined;
    const abort = () => {
      send({ type: 'abort', id });
      stuck = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
    };
    waiting.set(id, { group: null, answer: answer => {
      signal.removeEventListener('abort', abort);
      clearTimeout(stuck);
      waiting.delete(id);
      // Only a question in progress keeps the asking process running.
      if (waiting.size === 0) child.channel?.unref();
      resolve(answer as StarterWork[Kind]['answer'] | undefined);
    } });
    child.channel?.ref();
    signal.addEventListener('abort', abort, { once: true });
    send({ type: 'start', id, request: { kind, ...request } as StarterRequest });
  });
}

export async function probe(argv: readonly string[], environment: InspectionEnvironment, names: readonly string[], signal: AbortSignal,
  { input = null, limit = 64 * 1024, captureStderr = false }: { input?: string | null; limit?: number; captureStderr?: boolean } = {}): Promise<Probe> {
  const unanswered: Probe = { status: null, stdout: '', failed: true };
  if (signal.aborted) return unanswered;
  const env = agentEnvironment(environment.env, platform.commands.path(environment.env), undefined, names);
  return await ask('probe', { argv, cwd: environment.cwd, input, limit, captureStderr, env }, signal) ?? unanswered;
}

/** The PATH a terminal opened now would have (platform.commands.terminalPath, which ends the shell after `timeoutMs`). */
export async function terminalPath(env: Readonly<Record<string, string | undefined>>, timeoutMs: number): Promise<string> {
  const answer = await ask('terminalPath', { env, timeoutMs }, AbortSignal.timeout(timeoutMs));
  if (!answer) throw new Error('The process that asks the shell ended without its PATH');
  if ('refused' in answer) throw new Error(answer.refused);
  return answer.path;
}
