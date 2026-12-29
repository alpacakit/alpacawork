/** Evidence for recovery is bound to this boot and this incarnation of a PID. */
import { platform } from './index.js';
import type { ProcessGroup } from './types.js';
let boot: string | undefined;
export function bootIdentity(): string {
  return boot ??= platform.run.bootId();
}
export function processIdentity(pid: number) {
  return groupIdentity({ pid, started: platform.run.started(pid), scope: platform.run.scope(pid) });
}
export function groupIdentity(group: ProcessGroup, bootId = bootIdentity()) {
  return { pid: group.pid, started: group.started, bootId, group: group.pid,
    scope: group.scope ?? null };
}
export function sameProcess(identity: { pid: number; started: string | null; bootId: string }): boolean {
  return identity.bootId === bootIdentity() && identity.started !== null && platform.run.started(identity.pid) === identity.started;
}

/** Leader identity authorizes signalling; only group absence proves the invocation stopped.
 * A surviving group after leader loss may be a reused numeric ID: leave it unconfirmed.
 * On another boot the recorded incarnation is gone, without signalling any current PID.
 */
export function processGroupState(identity: { pid: number; started: string | null; bootId: string; group: number }): 'gone' | 'owned' | 'unknown' {
  if (identity.bootId !== bootIdentity()) return 'gone';
  if (!platform.run.groupAlive({ ...identity, pid: identity.group })) return 'gone';
  return identity.group === identity.pid && sameProcess(identity) ? 'owned' : 'unknown';
}

/** A witness lasts only for this supervision operation. The first look captures members while the recorded
 * leader still anchors the group. A surviving captured incarnation anchors that same group
 * after TERM killed the leader; an unobserved/reused group never gains this authority.
 * A group left with no live process is gone: POSIX may retain its ID while an external reaper still holds zombies.
 */
export function watchProcessGroup(identity: Parameters<typeof processGroupState>[0]): () => Promise<ReturnType<typeof processGroupState>> {
  let witnesses: Array<{ pid: number; started: string | null; bootId: string }> | undefined;
  return async () => {
    if (processGroupState(identity) === 'gone') return 'gone';
    const members = await platform.run.groupProcesses({ ...identity, pid: identity.group });
    if (!members.length) return 'gone';
    // Read after the snapshot: a signal follows this answer at once, and the leader may have ended meanwhile.
    const state = processGroupState(identity);
    witnesses ??= state === 'owned' ? members.map(pid => ({ pid, started: platform.run.started(pid), bootId: identity.bootId })) : [];
    if (state !== 'unknown') return state;
    return witnesses.some(w => members.includes(w.pid) && sameProcess(w)) ? 'owned' : 'unknown';
  };
}
