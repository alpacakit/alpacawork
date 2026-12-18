import { notificationResumeTime, personalSettings, type SettingValues } from '@alpacawork/contract';
import type { PresenceReport } from '@alpacawork/contract/inputs';

export type PresenceStatus = { state: 'present' | 'away' | 'muted'; until: string | null };
type LatestTouch = { screen: string; touchedAt: number; hiddenAt: number | null };
const MINUTE = 60_000;
const LEAVE_GRACE = 30_000;
const MAX_IDLE = Math.max(...personalSettings.flatMap(setting => setting.key === 'push.awayAfter' && setting.kind === 'select'
  ? setting.options.map(option => Number(option.value)) : [])) * MINUTE;

const awayMs = (settings: SettingValues) => Number(settings['push.awayAfter']) * MINUTE;
const presentUntil = (touch: Pick<LatestTouch, 'touchedAt' | 'hiddenAt'>, settings: SettingValues) =>
  Math.min(touch.touchedAt + awayMs(settings), touch.hiddenAt === null ? Infinity : touch.hiddenAt + LEAVE_GRACE);

/** Notification presence also honors the person's mute and manual away. */
export function presenceStatus(latest: LatestTouch | null, settings: SettingValues, elapsed: number, now: number): PresenceStatus {
  const until = notificationResumeTime(now, settings);
  if (until !== null) return { state: 'muted', until: new Date(until).toISOString() };
  const present = latest !== null && elapsed < presentUntil(latest, settings);
  return { state: present ? 'present' : 'away', until: null };
}

/** Latest touch and per-page report watermarks are ephemeral; a restart begins away. */
export class Presence {
  private latest: LatestTouch | null = null;
  private readonly screens = new Map<string, { seq: number; touchSeq: number; touchedAt: number; hiddenAt: number | null }>();
  private readonly startedAt: number;
  private oldestTouch = -Infinity;
  private manualAwayUntil = -Infinity;
  constructor(private readonly elapsed = () => performance.now(), private readonly onActivity = () => {}) { this.startedAt = elapsed(); }
  report(report: PresenceReport): void {
    const previous = this.screens.get(report.screen);
    if (previous && report.seq <= previous.seq) return;
    const elapsed = this.elapsed();
    const newTouch = report.touchedAgo !== null && (!previous || report.touchSeq > previous.touchSeq);
    // Arrival cannot renew a repeated touch, nor move a page's later touch behind its earlier one.
    const touchedAt = newTouch && report.touchedAgo !== null
      ? Math.max(elapsed - report.touchedAgo, previous?.touchedAt ?? -Infinity) : previous?.touchedAt ?? null;
    if (touchedAt === null || touchedAt < this.oldestTouch) return;
    const hiddenAt = report.hiddenAgo === null ? null
      : !newTouch && previous?.hiddenAt != null ? previous.hiddenAt : elapsed - report.hiddenAgo;
    this.screens.set(report.screen, { seq: report.seq, touchSeq: Math.max(report.touchSeq, previous?.touchSeq ?? 0), touchedAt, hiddenAt });
    if (newTouch) this.onActivity();
    if (touchedAt < this.manualAwayUntil) return;
    const latest = this.latest;
    if (latest && (touchedAt < latest.touchedAt ||
      (touchedAt === latest.touchedAt && report.screen < latest.screen))) return;
    this.latest = { screen: report.screen, touchedAt, hiddenAt };
    // Keep the cutoff after manual away too: forgotten reports must stay too old to restore presence.
    this.oldestTouch = Math.max(this.oldestTouch, touchedAt - MAX_IDLE);
    for (const [screen, state] of this.screens) if (state.touchedAt < this.oldestTouch) this.screens.delete(screen);
  }
  updateAwayIn(settings: SettingValues | null): number {
    if (!settings) return Infinity;
    let until = this.screens.size ? -Infinity : this.startedAt + awayMs(settings);
    for (const screen of this.screens.values()) until = Math.max(until, presentUntil(screen, settings));
    return Math.max(0, until - this.elapsed());
  }
  isAwayForUpdate(settings: SettingValues | null): boolean {
    return this.updateAwayIn(settings) === 0;
  }
  away(): void {
    this.latest = null;
    this.manualAwayUntil = this.elapsed() + MINUTE;
  }
  status(settings: SettingValues, now = Date.now()): PresenceStatus {
    return presenceStatus(this.latest, settings, this.elapsed(), now);
  }
}
