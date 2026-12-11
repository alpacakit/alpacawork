import { platform, processGroupState, watchProcessGroup } from '@alpacawork/core';
import type { ProcessGroup } from '@alpacawork/core';
import { setTimeout as delay } from 'node:timers/promises';

/** One TERM→grace→KILL sequence, advanced by the caller's observations; each signal is due once. */
export class TerminationSequence {
  private termAt: number | null = null;
  private killed: number | null = null;
  constructor(private readonly graceMs: number) {}
  get killedAt(): number | null { return this.killed; }
  forced(now: number): void { this.killed = now; }
  next(now: number): 'SIGTERM' | 'SIGKILL' | null {
    if (this.termAt === null) { this.termAt = now; return 'SIGTERM'; }
    if (this.killed !== null || now - this.termAt < this.graceMs) return null;
    this.killed = now; return 'SIGKILL';
  }
}

/** Group authority and post-KILL confirmation belong to the group caller, not to the signal sequence. */
async function terminateGroup(group: ProcessGroup, observe: () => ReturnType<typeof processGroupState>, graceMs = 10_000): Promise<boolean> {
  const sequence = new TerminationSequence(graceMs);
  for (;;) {
    const state = observe();
    if (state === 'gone') return true;
    if (state === 'unknown') return false;
    const now = performance.now(), signal = sequence.next(now);
    if (signal === 'SIGTERM' && !platform.run.requestStop(group)) {
      const current = observe();
      if (current !== 'owned') return current === 'gone';
      platform.run.forceStop(group);
      sequence.forced(now);
    }
    if (signal === 'SIGKILL') platform.run.forceStop(group);
    if (sequence.killedAt !== null && now - sequence.killedAt >= 10_000)
      throw new Error(`Agent process group ${group.pid} remains after SIGKILL`);
    await delay(100);
  }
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
    return state !== 'gone' && !platform.run.groupMembers(identity.group).length ? 'gone' : state;
  }, graceMs);
}
