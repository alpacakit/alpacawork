/** The process that starts programs for another one: the agents' checks and the user's shell; see probe.ts. */
import { platform, type ProcessGroup } from '@alpacawork/core';
import { StringDecoder } from 'node:string_decoder';
import { externalGroupEntry } from '../app-paths.js';
import type { Probe } from './probe.js';

export type ProbeRequest = { argv: readonly string[]; cwd: string; env: Record<string, string>; input: string | null; limit: number; captureStderr: boolean };
export type TerminalPathRequest = { env: Record<string, string | undefined>; timeoutMs: number };
export type TerminalPath = { path: string } | { refused: string };
/** What this process is asked for, and what it answers. */
export type StarterWork = { probe: { request: ProbeRequest; answer: Probe }; terminalPath: { request: TerminalPathRequest; answer: TerminalPath } };
export type StarterRequest = { [Kind in keyof StarterWork]: { kind: Kind } & StarterWork[Kind]['request'] }[keyof StarterWork];
export type AskingMessage = { type: 'start'; id: number; request: StarterRequest } | { type: 'abort'; id: number };
/** `running` names what the asking process has to stop if this one is lost, or null when that has ended. */
export type StarterMessage = { type: 'running'; id: number; group: ProcessGroup | null }
  | { type: 'answer'; id: number; answer: StarterWork[keyof StarterWork]['answer'] };

function run({ argv, cwd, env, input, limit, captureStderr }: ProbeRequest, signal: AbortSignal, running: (group: ProcessGroup | null) => void): Promise<Probe> {
  return new Promise(resolve => {
    let launched: ReturnType<typeof platform.run.spawnGroup>;
    try {
      launched = platform.run.spawnGroup(argv[0]!, argv.slice(1), { cwd, env,
        stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] }, externalGroupEntry(import.meta.url));
    } catch {
      resolve({ status: null, stdout: '', failed: true });
      return;
    }
    const { child, group } = launched;
    running(group);
    let stdout = '', stderr = '', size = 0, failed = false;
    const decoder = new StringDecoder('utf8'), stderrDecoder = captureStderr ? new StringDecoder('utf8') : undefined;
    const stop = () => { if (group) platform.run.forceStop(group); };
    const abort = () => {
      failed = true;
      stop();
      // A process outside the group may still hold them open, and the end of the check waits for them.
      child.stdout!.destroy();
      child.stderr!.destroy();
    };
    signal.addEventListener('abort', abort, { once: true });
    for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (data: Buffer) => {
      size += data.length;
      if (size > limit) abort();
      else if (stream === child.stdout) stdout += decoder.write(data);
      else if (stderrDecoder) stderr += stderrDecoder.write(data);
    });
    if (input !== null) { child.stdin!.on('error', () => { failed = true; }); child.stdin!.end(input); }
    child.once('error', () => { failed = true; });
    child.once('close', (status, exitSignal) => {
      signal.removeEventListener('abort', abort);
      stop();
      resolve({ status, stdout: stdout + decoder.end(), ...(stderrDecoder && { stderr: stderr + stderrDecoder.end() }), failed: failed || exitSignal !== null });
    });
  });
}

/** It ends the shell in time by itself. What the user's startup files left running outlives the shell, so it is no longer named then. */
const terminalPath = ({ env, timeoutMs }: TerminalPathRequest, running: (group: ProcessGroup | null) => void): Promise<TerminalPath> =>
  platform.commands.terminalPath(env, timeoutMs, pid => running(pid === null ? null : { pid, started: platform.run.started(pid) })).then(path => ({ path }), (error: Error) => ({ refused: error.message }));

const send = (message: StarterMessage) => { if (process.connected) process.send!(message, undefined, undefined, () => {}); };
const asked = new Map<number, { controller: AbortController; group: ProcessGroup | null }>();
process.on('message', async (message: AskingMessage) => {
  if (message.type === 'abort') { asked.get(message.id)?.controller.abort(); return; }
  const { id, request } = message, question = { controller: new AbortController(), group: null as ProcessGroup | null };
  asked.set(id, question);
  const running = (group: ProcessGroup | null) => {
    if (asked.get(id) !== question) return;
    question.group = group;
    send({ type: 'running', id, group });
  };
  const answer = request.kind === 'terminalPath' ? await terminalPath(request, running) : await run(request, question.controller.signal, running);
  asked.delete(id);
  send({ type: 'answer', id, answer });
});
// The process that asked has ended: so do the programs started for it.
process.on('disconnect', () => {
  for (const { group } of asked.values()) if (group) platform.run.forceStop(group);
  process.exit();
});
