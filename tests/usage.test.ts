import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countedRunTokens, liveWorkTimeMs, runningSinceOf, runUsage, sumRunUsage, sumUsage, type ControlRunDTO, type RunRecord } from '@alpacawork/contract';

const iso = (minute: number) => new Date(Date.UTC(2026, 9, 5, 12, minute)).toISOString();
const run = (id: string, changes: Partial<ControlRunDTO> = {}): ControlRunDTO => ({
  id, taskId: 'T1', placementId: 'P1', agent: 'codex', launchValues: {}, modelId: null, effort: null,
  requestId: `request-${id}`, caller: null, cwd: '/synthetic',
  resumes: null, continues: false, session: null, state: 'succeeded', reason: null, into: null, takesInput: false,
  activity: null, processStarted: true, createdAt: iso(0), startedAt: iso(1), endedAt: iso(3), usage: null, ...changes,
});

test('Run usage excludes unstarted reservations and adds live elapsed time', () => {
  const known = run('R5', { usage: { run: { input: 10, cacheRead: 3, cacheWrite: 2, output: 5 }, includesEarlier: true } });
  const live = run('R6', { state: 'running', startedAt: iso(2), endedAt: null });
  const reserved = run('R7', { processStarted: false });
  assert.deepEqual(sumUsage([known, live, reserved], Date.parse(iso(5))), {
    runs: 2, runMs: 5 * 60_000, tokens: { input: 10, cacheRead: 3, cacheWrite: 2, output: 5 }, tokensUnknown: 0,
  });
  assert.equal(sumRunUsage([runUsage(live)], Date.parse(iso(5))).live, 1);
  assert.equal(sumUsage([{ ...live, state: 'succeeded', endedAt: iso(5) }], Date.parse(iso(5))).tokensUnknown, 1);
});

test('recorded zero tokens are distinguishable from an unavailable Run count', () => {
  const ended = {
    state: 'succeeded', pids: { manager: null, agent: 100 }, started_at: iso(1), ended_at: iso(3),
    usage: { run: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, includesEarlier: false, conversation: null },
  } satisfies Pick<RunRecord, 'state' | 'pids' | 'started_at' | 'ended_at' | 'usage'>;

  assert.equal(countedRunTokens(ended), 0);
  assert.equal(countedRunTokens({ ...ended, usage: null }), null);
});

test('runningSinceOf and liveWorkTimeMs collect ascending live starts and clamp future clocks', () => {
  const ended = run('R1', { startedAt: iso(1), endedAt: iso(3) });
  const late = run('R2', { state: 'running', startedAt: iso(6), endedAt: null });
  const early = run('R3', { state: 'running', startedAt: iso(4), endedAt: null });
  const review = run('R4', { state: 'needs_review', startedAt: iso(2), endedAt: null });
  const starts = runningSinceOf([ended, late, early, review].map(runUsage));
  assert.deepEqual(starts, [Date.parse(iso(4)), Date.parse(iso(6))]);
  assert.equal(liveWorkTimeMs(2 * 60_000, [], Date.parse(iso(10))), 2 * 60_000);
  assert.equal(liveWorkTimeMs(2 * 60_000, starts, Date.parse(iso(5))), 3 * 60_000);
  assert.equal(liveWorkTimeMs(2 * 60_000, starts, Date.parse(iso(8))), 8 * 60_000);
});
