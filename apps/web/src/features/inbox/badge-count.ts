export const BADGE_COUNT_MAX = 99;

/** Formats a header badge count: hidden at 0 (or below), exact up to 99, capped at "99+" above. */
export function formatBadgeCount(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  const whole = Math.floor(count);
  return whole > BADGE_COUNT_MAX ? `${BADGE_COUNT_MAX}+` : String(whole);
}
