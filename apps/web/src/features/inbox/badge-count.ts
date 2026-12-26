export const BADGE_COUNT_MAX = 99;

/** A count in a small room: exact up to 99, "99+" above. */
export const capCount = (count: number) => count > BADGE_COUNT_MAX ? `${BADGE_COUNT_MAX}+` : String(count);

/** Formats a header badge count: hidden at 0 (or below), capped like every small count. */
export function formatBadgeCount(count: number): string | null {
  return Number.isFinite(count) && count >= 1 ? capCount(Math.floor(count)) : null;
}
