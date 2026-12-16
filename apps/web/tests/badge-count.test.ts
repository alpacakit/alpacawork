import { describe, expect, it } from "vitest";
import { formatBadgeCount } from "@/features/inbox/badge-count";

describe("formatBadgeCount", () => {
  it("hides zero and non-positive values, keeps 1..99 exact, and caps above 99 at 99+", () => {
    expect(formatBadgeCount(0)).toBeNull();
    expect(formatBadgeCount(-3)).toBeNull();
    expect(formatBadgeCount(Number.NaN)).toBeNull();
    expect(formatBadgeCount(1)).toBe("1");
    expect(formatBadgeCount(19)).toBe("19");
    expect(formatBadgeCount(99)).toBe("99");
    expect(formatBadgeCount(100)).toBe("99+");
    expect(formatBadgeCount(128)).toBe("99+");
  });
});
