/** One short-lived agent process for a model-free check: its own process group, bounded output, stopped by the caller's signal. */
import { spawn, type ChildProcess } from 'node:child_process';
import { platform } from '@alpacawork/core';
import { join } from 'node:path';
import type { BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';
import { agentEnvironment } from '../runs/env.js';
import { appRoot, backendEntry } from '../app-paths.js';
import type { ProbeAnswer, ProbeMessage } from './probe-process.js';

export type InspectionEnvironment = { cwd: string; env: Readonly<Record<string, string | undefined>>; bridge?: readonly string[] };
export type Probe = { status: number | null; stdout: string; stderr?: string; failed: boolean };

/** The bundled bridge (`alpacawork-agent <id>`), or the agent's own executable. */
export function probeArgv(id: BuiltinAdapterId, command: string | null, environment: InspectionEnvironment): string[] {
  return command === null ? [...(environment.bridge ?? [process.execPath, join(appRoot(import.meta.url), 'apps/agent-cli/dist/cli.js')]), id] : [command];
}

/**
 * Starting a program stops the whole calling process for as long as the system takes to copy its memory map: about 50 ms
 * at 1.6 GB, for each of the ten programs of one check. The programs are therefore started by a process of their own,
 * which stays small. It is kept for the next check and ends with the process that asked.
 */
let starter: { child: ChildProcess; waiting: Map<number, (probe: Probe) => void> } | undefined;
let lastId = 0;
const unanswered = (): Probe => ({ status: null, stdout: '', failed: true });

function startStarter(): NonNullable<typeof starter> {
  const child = spawn(process.execPath, [backendEntry('agents/probe-process')], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
  const started = { child, waiting: new Map<number, (probe: Probe) => void>() };
  // What it was asked fails, and the next check starts another.
  const lost = () => {
    if (starter === started) starter = undefined;
    for (const answer of started.waiting.values()) answer(unanswered());
  };
  child.on('error', lost).on('disconnect', lost);
  child.on('message', ({ id, probe }: ProbeAnswer) => started.waiting.get(id)?.(probe));
  child.unref();
  return started;
}

export function probe(argv: readonly string[], environment: InspectionEnvironment, names: readonly string[], signal: AbortSignal,
  { input = null, limit = 64 * 1024, captureStderr = false }: { input?: string | null; limit?: number; captureStderr?: boolean } = {}): Promise<Probe> {
  if (signal.aborted) return Promise.resolve(unanswered());
  return new Promise(resolve => {
    const { child, waiting } = starter ??= startStarter();
    const id = ++lastId;
    const send = (message: ProbeMessage) => { if (child.connected) child.send(message, () => {}); };
    const abort = () => send({ type: 'abort', id });
    waiting.set(id, probe => {
      signal.removeEventListener('abort', abort);
      waiting.delete(id);
      // Only a check in progress keeps the asking process running.
      if (waiting.size === 0) child.channel?.unref();
      resolve(probe);
    });
    child.channel?.ref();
    signal.addEventListener('abort', abort, { once: true });
    send({ type: 'start', id, request: { argv, cwd: environment.cwd, input, limit, captureStderr,
      env: agentEnvironment(environment.env, platform.commands.path(environment.env), undefined, names) } });
  });
}
