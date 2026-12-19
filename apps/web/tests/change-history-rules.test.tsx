import type { HistoryEntry } from "@alpacawork/contract";
import { describe, expect, test } from "vitest";
import { ApiError } from "../src/data/client";
import {
  chunkTodayEntries,
  groupEntriesByDay,
  isDayBoundaryTruncated,
  isRestoreConflict,
  paginateDayEntries,
  relatedTaskEntries,
} from "../src/features/change-history/grouping";
import {
  changeHistoryMoved,
  changeHistorySurfaces,
  changeHistoryValues,
  dayFilterBounds,
  localDayKey,
  readChangeHistory,
} from "../src/features/change-history/place";
import { detailTabFromView, useChangeHistoryTabs } from "../src/features/change-history/tabs";

function makeEntry(overrides: Partial<HistoryEntry> & { seq: number; at: number }): HistoryEntry {
  return {
    target: { kind: "check", id: `K${overrides.seq}` },
    project: "P1",
    title: `Entry ${overrides.seq}`,
    action: "updated",
    actor: "user",
    task: null,
    minor: false,
    ...overrides,
  };
}

describe("change history URL place rules", () => {
  test("reads and round-trips valid change history parameters and drops invalid values", () => {
    const params = new URLSearchParams({
      face: "changes",
      chKind: "automation",
      chTarget: "A14",
      chQ: "schedule",
      chDay: "2026-12-18",
      chSeq: "42",
      chView: "deliverable:D71@2?part=diff",
    });
    const place = readChangeHistory(params);
    expect(place).toEqual({
      kind: "automation",
      target: "A14",
      q: "schedule",
      day: "2026-12-18",
      seq: 42,
      view: "deliverable:D71@2?part=diff",
    });
    expect(changeHistoryValues(place)).toEqual([
      ["face", "changes"],
      ["chKind", "automation"],
      ["chTarget", "A14"],
      ["chQ", "schedule"],
      ["chDay", "2026-12-18"],
      ["chSeq", "42"],
      ["chView", "deliverable:D71@2?part=diff"],
    ]);
    expect(changeHistorySurfaces(place)).toEqual(["changes-view:deliverable:D71@2?part=diff"]);

    const invalid = readChangeHistory(
      new URLSearchParams({
        face: "changes",
        chKind: "unknown",
        chDay: "2026-02-31",
        chSeq: "0",
        chView: "T1/file.md",
      }),
    );
    expect(invalid).toEqual({});
    expect(changeHistorySurfaces(invalid)).toEqual([]);
  });

  test("distinguishes history steps from in-place filter and row expansion edits", () => {
    expect(changeHistoryMoved(null, {})).toBe(true);
    expect(changeHistoryMoved({}, null)).toBe(true);
    // Filter edits and row expansion replace current history entry.
    expect(changeHistoryMoved({}, { q: "check", kind: "check", day: "today", seq: 10 })).toBe(false);
    // Narrowing to an item or switching detail tabs is a step.
    expect(changeHistoryMoved({}, { target: "K18" })).toBe(true);
    expect(
      changeHistoryMoved(
        { view: "check-catalog:P1/K18" },
        { view: "automation:A14" },
      ),
    ).toBe(true);
    // Closing a detail tab is handled by closeSurface, not a new forward step.
    expect(changeHistoryMoved({ view: "check-catalog:P1/K18" }, {})).toBe(false);
  });

  test("computes half-open local day bounds for presets and calendar dates", () => {
    const now = new Date(2026, 11, 19, 15, 30, 0).getTime();
    const today = dayFilterBounds("today", now);
    expect(today.from).toBe(new Date(2026, 11, 19, 0, 0, 0).getTime());
    expect(today.to).toBe(new Date(2026, 11, 20, 0, 0, 0).getTime());

    const yesterday = dayFilterBounds("yesterday", now);
    expect(yesterday.from).toBe(new Date(2026, 11, 18, 0, 0, 0).getTime());
    expect(yesterday.to).toBe(today.from);

    const exact = dayFilterBounds("2026-12-10", now);
    expect(exact.from).toBe(new Date(2026, 11, 10, 0, 0, 0).getTime());
    expect(exact.to).toBe(new Date(2026, 11, 11, 0, 0, 0).getTime());
  });
});

describe("change history grouping, folding, and pagination", () => {
  test("groups entries by local calendar day and flags trailing server page boundary", () => {
    const now = new Date(2026, 11, 19, 14, 0, 0).getTime();
    const entries = [
      makeEntry({ seq: 3, at: new Date(2026, 11, 19, 13, 0, 0).getTime() }),
      makeEntry({ seq: 2, at: new Date(2026, 11, 18, 18, 0, 0).getTime() }),
      makeEntry({ seq: 1, at: new Date(2026, 11, 18, 9, 0, 0).getTime() }),
    ];
    const groups = groupEntriesByDay(entries, now);
    expect(groups.map((g) => ({ dayKey: g.dayKey, isToday: g.isToday, count: g.entries.length }))).toEqual([
      { dayKey: localDayKey(now), isToday: true, count: 1 },
      { dayKey: "2026-12-18", isToday: false, count: 2 },
    ]);
    expect(isDayBoundaryTruncated(groups, localDayKey(now), true)).toBe(false);
    expect(isDayBoundaryTruncated(groups, "2026-12-18", true)).toBe(true);
    expect(isDayBoundaryTruncated(groups, "2026-12-18", false)).toBe(false);
  });

  test("folds consecutive minor entries only when foldMinor is enabled", () => {
    const base = new Date(2026, 11, 19, 12, 0, 0).getTime();
    const entries = [
      makeEntry({ seq: 5, at: base, minor: false }),
      makeEntry({ seq: 4, at: base - 1000, minor: true }),
      makeEntry({ seq: 3, at: base - 2000, minor: true }),
      makeEntry({ seq: 2, at: base - 3000, minor: false }),
      makeEntry({ seq: 1, at: base - 4000, minor: true }),
    ];
    const folded = chunkTodayEntries(entries, true);
    expect(folded.map((chunk) => (chunk.kind === "entry" ? chunk.entry.seq : `minor:${chunk.entries.length}`))).toEqual([
      5,
      "minor:2",
      2,
      "minor:1",
    ]);
    const unfolded = chunkTodayEntries(entries, false);
    expect(unfolded).toHaveLength(5);
    expect(unfolded.every((chunk) => chunk.kind === "entry")).toBe(true);
  });

  test("paginates past days in 6-item slices and finds related task entries", () => {
    const base = new Date(2026, 11, 18, 10, 0, 0).getTime();
    const entries = Array.from({ length: 14 }, (_, index) =>
      makeEntry({ seq: 14 - index, at: base - index * 60_000, task: index < 3 ? "T99" : null }),
    );
    const first = paginateDayEntries(entries, 0);
    expect(first.items).toHaveLength(6);
    expect(first.hasNewer).toBe(false);
    expect(first.hasOlder).toBe(true);
    expect(first.totalPages).toBe(3);

    const last = paginateDayEntries(entries, 99);
    expect(last.page).toBe(2);
    expect(last.items).toHaveLength(2);
    expect(last.hasNewer).toBe(true);
    expect(last.hasOlder).toBe(false);

    expect(relatedTaskEntries(entries, entries[0]!).map((item) => item.seq)).toEqual([13, 12]);
  });

  test("detects restore conflicts from code or HTTP 409", () => {
    expect(isRestoreConflict(new ApiError("Changed", "conflict", "reread"))).toBe(true);
    expect(isRestoreConflict(new ApiError("HTTP 409", "http_error", "check", { status: 409 }))).toBe(true);
    expect(isRestoreConflict(new ApiError("Not found", "not_found", "fix"))).toBe(false);
    expect(isRestoreConflict(new Error("generic"))).toBe(false);
  });

  test("derives and manages open detail tabs", () => {
    useChangeHistoryTabs.getState().reset();
    expect(detailTabFromView("check-catalog:P1/K18")).toMatchObject({
      kind: "check-catalog",
      project: "P1",
      viewOptions: { check: "K18" },
    });
    expect(detailTabFromView("deliverable:D12@3?part=patch")).toMatchObject({
      kind: "deliverable",
      deliverableId: "D12",
      viewOptions: { version: 3, part: "patch" },
    });
    expect(detailTabFromView("automation:A7")).toMatchObject({
      kind: "automation",
      automationId: "A7",
    });

    useChangeHistoryTabs.getState().ensureTab("check-catalog:P1/K18", "K18");
    useChangeHistoryTabs.getState().ensureTab("automation:A7", "Nightly");
    expect(useChangeHistoryTabs.getState().tabs).toHaveLength(2);
    const closed = useChangeHistoryTabs.getState().closeTab("check-catalog:P1/K18");
    expect(closed.nextView).toBe("automation:A7");
    expect(useChangeHistoryTabs.getState().tabs.map((tab) => tab.view)).toEqual(["automation:A7"]);
  });
});
