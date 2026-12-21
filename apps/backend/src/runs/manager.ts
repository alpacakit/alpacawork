/** Observes one invocation. No control DB, settings, credential key, scheduler or reply routing is reachable here. */
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { digestBytes, groupIdentity, platform, processIdentity, publishImmutable } from '@alpacawork/core';
import { RUN_FILES } from '@alpacawork/contract/run';
import { COORDINATOR_RUN_TOKEN_ENV } from '@alpacawork/contract/agent-environment';
import type { LaunchSnapshot, RunCommand, RunEvent } from '@alpacawork/contract/run-protocol';
import { AgentCommandUnavailable, launchAgent, runScope } from './launch-agent.js';
import { EventJournal, executionFolder, identityOf, readLaunch, readCommands, names, resumePermission } from './execution-files.js';
import { runtimeAdapter, unavailableRuntimeMessage } from '../agents/registry.js';
import { OutputActivityReader } from './activity.js';
import { recordReportedContext } from '../agents/context-reported.js';
import { appendReceipt, endOutcome, publishCompletion, readEnd, runExpired, type EndObservation, type Outcome } from './result-observation.js';
import { CommandWatch } from './command-watch.js';
import { observeConditions, recordConditions } from './conditions.js';
import { terminateAgent } from './termination.js';
import { POLL_INTERVAL_MS } from '../poll-interval.js';
import { inputAwaitsReceipt, localStopSchema, PROTOCOL_LIMITS } from '@alpacawork/contract/run-protocol';
import { releaseForEntry } from '@alpacawork/core';
import { fileURLToPath } from 'node:url';
import { readImmutable, strictJson } from '@alpacawork/core';

function localStop(root: string, launch: LaunchSnapshot): string | null {
  const folder = join(root, '.alpacawork', 'local-stops');
  for (const name of names(folder)) {
    const stop = localStopSchema.parse(strictJson(readImmutable(folder, name, PROTOCOL_LIMITS.command)));
    if (stop.workspaceId !== launch.workspaceId) throw new Error('Local stop workspace mismatch');
    if (stop.targetRunId === launch.runId || launch.ancestors.includes(stop.targetRunId)) return stop.operationId;
  }
  return null;
}
export async function manageRun(root: string, id: string, attempt: string, stop?: AbortSignal): Promise<void> {
  await observeRun(root, id, attempt, stop);
}
async function observeRun(root: string, id: string, attempt: string, externalStop?: AbortSignal): Promise<void> {
  await platform.run.receiveManagerLock();
  const snapshot = readLaunch(root, id, attempt), identity = identityOf(snapshot);
  // Only a screen coordinator has no Task or automation credential in its execution snapshot.
  const coordinator = snapshot.credential === null;
  const adapter = runtimeAdapter(snapshot.invocation.launch.adapter);
  const adapterInvocation = { mode: snapshot.invocation.mode, session: snapshot.invocation.session?.id ?? null,
    compaction: snapshot.compaction?.id ?? null };
  const folder = join(root, '.alpacawork', 'runs', id), spool = executionFolder(root, id, attempt);
  const journal = new EventJournal(spool, identity);
  const own = processIdentity(process.pid);
  publishImmutable(spool, 'claim.json', JSON.stringify({ ...identity, nonce: randomUUID(), pid: process.pid,
    started: own.started, bootId: own.bootId }));
  journal.append('claimed', { managerPid: process.pid, managerStarted: own.started, bootId: own.bootId });
  let cause: 'stopped' | 'timeout' | null = null;
  const observedInputs = new Map<string, 'attempted' | 'taken' | 'not_sent' | 'uncertain'>();
  const notSent = (inputId: string) => {
    observedInputs.set(inputId, 'not_sent');
    journal.append('input_not_sent', { inputId, evidence: 'write_not_called', receipt: null });
  };
  const processed = new Set<number>(), cancelled = new Set<string>();
  let nextCommand = 1;
  const observeStop = (commands: RunCommand[]) => {
    const stop = commands.find(c => c.type === 'stop'), local = localStop(root, snapshot);
    if (cause === null && (stop || local || externalStop?.aborted)) {
      cause = 'stopped'; journal.append('stop_observed', { reason: cause, commandId: stop?.commandId ?? local });
    }
    for (const command of commands) if (command.type === 'cancel-input' && command.inputId) cancelled.add(command.inputId);
  };
  // The existing journal's acknowledgment carries the server's decision after its control transaction commits.
  // A missing reply cannot authorize an effect, even if the server may already have committed the permission.
  const waitUntil = async <T>(read: () => T | null, ended: () => boolean = () => false): Promise<T | null> => {
    const until = performance.now() + 30_000;
    while (performance.now() < until && !ended()) {
      const scan = readCommands(spool, identity);
      observeStop(scan.commands);
      if (cause || cancelled.has(snapshot.initialInputId)) return null;
      if (scan.faults.length) throw new AggregateError(scan.faults, 'Invalid commands while waiting for resume permission');
      const value = read();
      if (value !== null) return value;
      await delay(POLL_INTERVAL_MS);
    }
    return null;
  };
  const permit = async (payload: Extract<RunEvent, { type: 'resume_permission' }>['payload'], ended?: () => boolean) => {
    const event = journal.append('resume_permission', payload);
    return await waitUntil(() => resumePermission(spool, event, payload.stage), ended) === true;
  };
  // A failed spawn leaves the request unsent. Only a candidate-specific failure can move it to another AI.
  const completeUnlaunched = (outcome: Outcome, message?: string, availability?: EndObservation['availability']) =>
    publishCompletion(journal, { outcome,
      ...(availability && { availability, handoffSafe: true }),
      finalResult: message === undefined ? { state: 'missing', text: null } : { state: 'present', text: message },
      session: snapshot.invocation.session?.id ?? null, measuredUsage: null, exit: null, compaction: null });
  const first = readCommands(spool, identity); observeStop(first.commands);
  if (cause) {
    notSent(snapshot.initialInputId);
    completeUnlaunched({ state: 'cancelled', reason: 'stopped' });
    return;
  }
  if (first.faults.length) throw new AggregateError(first.faults, 'Invalid commands before spawn');
  if (!adapter) {
    notSent(snapshot.initialInputId);
    completeUnlaunched({ state: 'failed', reason: 'launch' }, unavailableRuntimeMessage(snapshot.invocation.launch.adapter));
    return;
  }
  try { if (snapshot.release !== releaseForEntry(fileURLToPath(import.meta.url))) throw new Error('Manager code image differs from its launch'); }
  catch (error) { console.error('Run release selection failed', error); notSent(snapshot.initialInputId);
    completeUnlaunched({ state: 'failed', reason: 'launch' }); return; }
  try { lstatSync(join(folder, RUN_FILES.resultTemp)); throw new Error('Unreconciled temporary result requires review'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (snapshot.resumeIdentity && (!adapter.readyToResume || !await permit({ stage: 'spawn' }))) {
    notSent(snapshot.initialInputId);
    completeUnlaunched(cause ? { state: 'cancelled', reason: 'stopped' } : { state: 'failed', reason: 'launch' });
    return;
  }
  journal.append('spawn_intent', { initialInputId: snapshot.initialInputId });
  const attemptInput = (inputId: string, instructionRunId: string, text: string) => {
    if (observedInputs.has(inputId)) throw new Error('Input attempted twice');
    journal.append('input_attempt', { inputId, instructionRunId, contentDigest: digestBytes(text) });
    observedInputs.set(inputId, 'attempted');
  };
  const startedAt = new Date().toISOString();
  let launched: Awaited<ReturnType<typeof launchAgent<string>>>;
  const resumeSession = snapshot.resumeIdentity?.session;
  let probe = '';
  // What a Task's Run runs under, seen just before its agent starts (a coordinator's turns are the conversation's).
  if (!coordinator) recordConditions(folder, () => observeConditions({ adapter: snapshot.invocation.launch.adapter,
    cwd: snapshot.cwd, version: snapshot.version, release: snapshot.release }));
  try {
    const identityEnv: Record<string, string> = {};
    if (snapshot.credential === null) {
      const token = process.env[COORDINATOR_RUN_TOKEN_ENV];
      if (!token) throw new Error('Missing screen coordinator credential');
      identityEnv[COORDINATOR_RUN_TOKEN_ENV] = token;
    } else {
      identityEnv.ALPACAWORK_RUN = id;
      identityEnv.ALPACAWORK_RUN_TOKEN = snapshot.credential;
    }
    launched = await launchAgent<string>({ invocation: snapshot.invocation, folder, root, cwd: snapshot.cwd,
      ...(resumeSession && adapter.resumeProbe && { checkArgv: (argv: readonly string[]) => {
        const input = adapter.resumeProbe!(argv, resumeSession, attempt);
        if (input === null) throw new Error('Agent arguments do not establish an exact conversation');
        probe = input;
      } }),
      release: snapshot.release, autoCompaction: snapshot.autoCompaction, instructions: snapshot.instructions,
      env: { ...identityEnv, ...(snapshot.server ? { ALPACAWORK_SERVER: snapshot.server } : {}) } });
  } catch (error) {
    console.error('Invocation launch failed', error);
    notSent(snapshot.initialInputId);
    completeUnlaunched({ state: 'failed', reason: 'launch' }, undefined,
      error instanceof AgentCommandUnavailable ? { cause: 'agent_unavailable' } : undefined);
    return;
  }
  const { child, channel, exited, spawnedAt } = launched;
  let termination: Promise<void> | undefined;
  let channelClosed = false, groupSettled = false, unitSettled = false, failed = false;
  const launch = snapshot.invocation.launch;
  const activity = new OutputActivityReader(adapter, undefined,
    update => { try { recordReportedContext(root, launch.adapter, launch.values.model ?? null, update); }
      catch (error) { console.error('Reported context could not be kept', error); } },
    (fill, observedAt) => journal.append('compacted', { ...fill, observedAt }), snapshot.cwd);
  const finishActivity = (state: 'done' | 'failed') => {
    try { activity.finish(folder, state); } catch (error) { console.error('Activity finish failed', error); }
  };
  const closeChannel = () => { if (!channelClosed) { channel.close(); channelClosed = true; } };
  const transfer = (open: typeof channel, inputId: string, instructionRunId: string, text: string,
    compaction: typeof snapshot.compaction = null, resumeIdentity?: LaunchSnapshot['resumeIdentity']) => {
    attemptInput(inputId, instructionRunId, text);
    if (!open.write(instructionRunId, text, inputId, compaction, resumeIdentity)) notSent(inputId);
  };
  const { group } = launched;
  try {
    journal.append('started', groupIdentity({ ...group, scope: platform.run.scope(group.pid) }, own.bootId));
    let resumeAllowed = true;
    if (snapshot.resumeIdentity) {
      let agentEnded = false;
      void exited.then(() => { agentEnded = true; });
      const gone = () => agentEnded || !channel.open;
      if (probe) child.stdin?.write(probe);
      const observed = await waitUntil(() => adapter.readyToResume!(folder, snapshot.resumeIdentity!.session, attempt), gone);
      resumeAllowed = !!observed && await permit({ stage: 'input', identity: observed }, gone);
      if (!resumeAllowed) {
        notSent(snapshot.initialInputId);
        closeChannel();
        cause ??= 'stopped';
      }
    }
    // The compaction the launch carries goes with the initial input, the only one no turn can be running before.
    if (resumeAllowed)
      transfer(channel, snapshot.initialInputId, id, snapshot.prompt, snapshot.compaction ?? null, snapshot.resumeIdentity);
    let session = snapshot.invocation.session?.id ?? null, finished = false;
    const takeReceipts = () => {
      for (const receipt of channel.poll(folder, session).receipts) {
        const prior = observedInputs.get(receipt.id);
        if (prior === 'taken' || prior === receipt.outcome) continue;
        if (!prior) throw new Error(`Unattempted receipt: ${receipt.id}`);
        if (prior === 'not_sent' && receipt.outcome === 'taken') throw new Error('Contradictory receipt');
        observedInputs.set(receipt.id, receipt.outcome);
        appendReceipt(journal, receipt);
      }
    };
    // A launch recorded before command limits has none to watch, as when it was recorded.
    const commands = coordinator && platform.run.supportsCommandTimeout && snapshot.commandSeconds != null ? new CommandWatch(child.pid!, snapshot.commandSeconds, runScope(root, id, own.scope), journal) : null;
    const tick = () => {
      const scan = readCommands(spool, identity);
      // Stop and cancellation bypass normal sequence and provider receipt waits.
      observeStop(scan.commands);
      if (cause === null && runExpired(snapshot.runMinutes, performance.now() - spawnedAt)) {
        cause = 'timeout'; journal.append('stop_observed', { reason: cause, commandId: null });
      }
      if (cause && !termination) {
        journal.append('termination_started', { pid: child.pid! });
        termination = terminateAgent(group);
        // Attach immediately; await below retains and propagates failure.
        void termination.catch(() => undefined);
      }
      if (!cause && !finished) commands?.tick();
      if (scan.faults.length && !cause) throw new AggregateError(scan.faults, 'Invalid execution command');
      if (session === null) {
        session = adapter.earlySession(adapterInvocation, folder);
        if (session) journal.append('session', { id: session });
      }
      takeReceipts();
      try { activity.poll(folder); } catch (error) { console.error('Activity projection failed', error); }
      for (const command of scan.commands) {
        if (processed.has(command.seq)) continue;
        if (command.seq !== nextCommand) { if (cause) continue; throw new Error(`Command sequence gap at ${nextCommand}`); }
        if (command.type === 'input') {
          // Only the head input is delivered until its processing receipt settles.
          if ([...observedInputs.values()].some(inputAwaitsReceipt)) break;
          if (cancelled.has(command.inputId!) || cause || !channel.open || finished) notSent(command.inputId!);
          else transfer(channel, command.inputId!, command.instructionRunId!, command.text!);
        }
        processed.add(command.seq); nextCommand++;
      }
    };
    let rejectPoll!: (error: unknown) => void;
    const pollFailed = new Promise<never>((_, reject) => { rejectPoll = reject; });
    const timer = setInterval(() => { try { tick(); } catch (error) { rejectPoll(error); } }, POLL_INTERVAL_MS);
    let exit: Awaited<typeof exited>;
    try { tick(); exit = await Promise.race([exited, pollFailed]); }
    finally { clearInterval(timer); }
    finished = true;
    tick(); closeChannel(); takeReceipts();
    if (termination) await termination;
    // A process can leave children behind on natural exit; completion requires the entire group to end.
    const groupLeft = platform.run.groupAlive(group);
    if (groupLeft) {
      journal.append('termination_started', { pid: child.pid! }); await terminateAgent(group);
    }
    groupSettled = true;
    // Nothing this Run started outlives it when the host isolates the Run in a scope or Job.
    const scopeCleanup = await platform.run.cleanupManagerScope(); unitSettled = true;
    journal.append('exited', exit);
    for (const [inputId, state] of observedInputs) if (state === 'attempted') {
      journal.append('input_uncertain', { inputId, receipt: { evidence: 'process_ended_without_receipt' } });
      observedInputs.set(inputId, 'uncertain');
    }
    const output = adapter.read({ ...adapterInvocation, argv: launched.argv }, folder, exit,
      coordinator ? undefined : { cwd: snapshot.cwd, startedAt });
    const processCleanup = scopeCleanup === 'contained' ? 'contained' : groupLeft ? 'uncontained_residual' : 'uncontained';
    const end = readEnd({ outcome: endOutcome(cause, output.outcome), observed: output, exit, measured: true,
      interrupted: !!termination || !!commands?.interrupted, processCleanup, residualProcesses: groupLeft });
    finishActivity(end.outcome.state === 'succeeded' ? 'done' : 'failed');
    publishCompletion(journal, end);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    // The launched child belongs to this scope even when an observation or
    // journal write fails. Preserve that failure and leave completion to serve.
    const cleanupErrors: unknown[] = [];
    try { closeChannel(); } catch (error) { cleanupErrors.push(error); }
    if (!groupSettled) try {
      if (termination) await termination;
      else await terminateAgent(group);
    } catch (error) { cleanupErrors.push(error); }
    if (!unitSettled) try { await platform.run.cleanupManagerScope(); }
    catch (error) { cleanupErrors.push(error); }
    if (failed) finishActivity('failed');
    if (cleanupErrors.length) {
      if (failed) console.error('Run manager cleanup failed', new AggregateError(cleanupErrors));
      else throw new AggregateError(cleanupErrors, 'Run manager cleanup failed');
    }
  }
}
