import { platform, processGroupState, watchProcessGroup } from '@alpacawork/core';
import type { ProcessGroup } from '@alpacawork/core';
import { setTimeout as delay } from 'node:timers/promises';

/** One TERM→grace→KILL sequence, advanced by the caller's observations; each signal is due once. */
export class TerminationSequence {
  private termAt: number | null = null;
  private killed: number | null = null;
  constructor(private readonly graceMs: number) {}
  get killedAt(): number | null { return this.killed; }
  next(now: number): 'SIGTERM' | 'SIGKILL' | null {
    if (this.termAt === null) { this.termAt = now; return 'SIGTERM'; }
    if (this.killed !== null || now - this.termAt < this.graceMs) return null;
    this.killed = now; return 'SIGKILL';
  }
}

/** Group authority and post-KILL confirmation belong to the group caller, not to the signal sequence. */
async function terminateGroup(group: ProcessGroup, observe: () => ReturnType<typeof processGroupState>, graceMs = 10_000): Promise<boolean> {
  const initial = observe();
  if (initial !== 'owned') return initial === 'gone';
  const requested = platform.run.requestStop(group);
  if (requested === 'gone') return true;
  const wait = async (duration: number) => {
    const deadline = performance.now() + duration;
    let state = observe();
    while (state === 'owned' && performance.now() < deadline) {
      await delay(100);
      state = observe();
    }
    return state;
  };
  const beforeForce = requested === 'requested' ? await wait(graceMs) : observe();
  if (beforeForce !== 'owned') return beforeForce === 'gone';
  platform.run.forceStop(group);
  const afterForce = await wait(10_000);
  if (afterForce === 'owned') throw new Error(`Agent process group ${group.pid} remains after forced stop`);
  return afterForce === 'gone';
}

/** The manager owns its child handle and observes its group throughout shutdown. */
export async function terminateAgent(group: ProcessGroup): Promise<void> {
  await terminateGroup(group, () => platform.run.groupAlive(group) ? 'owned' : 'gone');
}

/** Recovery needs an incarnation witness; leader loss never authorizes a reused group. */
export function terminateRecordedGroup(identity: Parameters<typeof processGroupState>[0], graceMs?: number): Promise<boolean> {
  const observe = watchProcessGroup(identity);
  return terminateGroup({ ...identity, pid: identity.group }, () => {
    const state = observe();
    // POSIX may retain group IDs while an external reaper still holds zombies.
    return state !== 'gone' && !platform.run.groupProcesses({ ...identity, pid: identity.group }).length ? 'gone' : state;
  }, graceMs);
}
