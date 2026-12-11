import { isLiveProcess, platform, processGroupState, processRows, watchProcessGroup, type ProcessGroupHandle } from '@alpacawork/core';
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
async function terminateGroup(group: ProcessGroupHandle, observe: () => ReturnType<typeof processGroupState>, graceMs = 10_000): Promise<boolean> {
  const sequence = new TerminationSequence(graceMs);
  for (;;) {
    const state = observe();
    if (state === 'gone') return true;
    if (state === 'unknown') return false;
    const now = performance.now(), signal = sequence.next(now);
    if (signal === 'SIGTERM') {
      if (!platform.run.requestGroupStop(group)) {
        // Target cannot accept a graceful stop (or already ended): proceed straight to force stop when still live.
        if (observe() === 'owned') {
          sequence.next(now + graceMs);
          platform.run.forceStopGroup(group);
        }
      }
    } else if (signal === 'SIGKILL') {
      platform.run.forceStopGroup(group);
    }
    if (sequence.killedAt !== null && now - sequence.killedAt >= 10_000)
      throw new Error(`Agent process group ${group.id} remains after SIGKILL`);
    await delay(100);
  }
}

/** The manager owns its child handle and observes its group throughout shutdown. */
export async function terminateAgent(pid: number): Promise<void> {
  const group = platform.run.groupHandle(pid);
  await terminateGroup(group, () => platform.run.isGroupAlive(group) ? 'owned' : 'gone');
}

/** Recovery needs an incarnation witness; leader loss never authorizes a reused group. */
export function terminateRecordedGroup(identity: Parameters<typeof processGroupState>[0], graceMs?: number): Promise<boolean> {
  const group = platform.run.groupHandle(identity.group, identity.group === identity.pid ? identity.started : null);
  const observe = watchProcessGroup(identity);
  return terminateGroup(group, () => {
    const state = observe();
    // POSIX may retain group IDs while an external reaper still holds zombies.
    return state !== 'gone' && !processRows().some(row => row.pgid === identity.group && isLiveProcess(row)) ? 'gone' : state;
  }, graceMs);
}
