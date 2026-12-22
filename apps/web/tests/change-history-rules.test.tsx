import type { HistoryEntry, HistoryValue } from "@alpacawork/contract";
import { i18n, startI18n } from "@alpacawork/i18n";
import { beforeAll, describe, expect, test } from "vitest";
import { ApiError } from "../src/data/client";
import {
  buildCodeDiff,
  displayGitRef,
  formatVersionNumber,
  modelRuleTargetLabel,
  resolveDiffValue,
  restoreItemEffect,
} from "../src/features/change-history/format";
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
import { historyLinkFromView, historyLinkView } from "../src/features/change-history/tabs";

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

  test("keeps revisions in the same linked tab and different deliverables in separate tabs", () => {
    const oldVersion = historyLinkFromView("deliverable:D12@3?part=patch");
    const newVersion = historyLinkFromView("deliverable:D12@4?part=summary");
    expect(oldVersion?.id).toBe(newVersion?.id);
    expect(oldVersion?.id).not.toBe(historyLinkFromView("deliverable:D13")?.id);
    expect(newVersion && historyLinkView(newVersion)).toBe("deliverable:D12@4?part=summary");
  });
});

describe("change history formatting, Git labels, code diffs, and restore effects", () => {
  beforeAll(() => startI18n());

  test("shows the model changes in settings terms and retains the configured order", async () => {
    await i18n.loadLanguages("ja");
    const t = i18n.getFixedT("ja", "changes");
    const row = JSON.stringify({ name: "公開前レビュー", parent: null, description: "公開前の確認", deleted: false });
    expect(resolveDiffValue({ label: "modelRow", before: null, after: row }, "after", t, "ja"))
      .toBe("公開前レビュー\n公開前の確認");

    // Model and effort read as values, unset settings are left out, any other setting keeps its name.
    const order = JSON.stringify({ prefix: [{ agent: "codex", values: { model: "review", effort: "high", fast: null, tier: "a" } }, "stop"] });
    expect(resolveDiffValue({ label: "modelOrder", before: null, after: order }, "after", t, "ja"))
      .toBe("1. codex · review · high · tier=a\nほかの AI は使わない");
  });

  test("formats version numbers, Git refs, and Git tab titles", () => {
    const t = i18n.getFixedT("en", "changes");
    expect(formatVersionNumber("2", t)).toBe("Version 2");
    expect(resolveDiffValue({ label: "savedVersion", before: "2", after: "1" }, "before", t, "en")).toBe("Version 2");
    expect(resolveDiffValue({ label: "liveVersion", before: "1", after: null }, "before", t, "en")).toBe("Version 1");
    const projectNames = new Map([["P1", "Project Alpha"]]);
    // With a work row the recorded title is shown as it is, never the row's internal ID.
    expect(modelRuleTargetLabel(t, { kind: "order", project: "P1", coordinator: false, work: "W3", target: null }, projectNames, "Review"))
      .toBe("Project Alpha › Review");
    expect(modelRuleTargetLabel(t, { kind: "row", project: null, work: "W3" }, projectNames, "Review")).toBe("Global › Review");
    expect(modelRuleTargetLabel(t, {
      kind: "order", project: null, coordinator: false, work: "W3",
      target: { kind: "folder", folder: "screens/phone" },
    }, projectNames, "Review · screens/phone")).toBe("Global › Review · screens/phone");
    expect(modelRuleTargetLabel(t, {
      kind: "order", project: null, coordinator: false, work: null,
      target: { kind: "folder", folder: "screens/phone" },
    }, projectNames, "Default · screens/phone")).toBe("Global › Default › Category · screens/phone");

    expect(
      displayGitRef(
        { target: { kind: "git", id: "PR#315" } },
        { type: "pr", ref: "https://github.com/example/demo/pull/315", url: "https://github.com/example/demo/pull/315" },
      ),
    ).toBeNull();
    expect(
      displayGitRef(
        { target: { kind: "git", id: "PR#315" } },
        { type: "pr", ref: "PR #315", url: "https://github.com/example/demo/pull/315" },
      ),
    ).toBeNull();
    expect(
      displayGitRef(
        { target: { kind: "git", id: "1234567" } },
        { type: "commit", ref: "abcdef1234567890", url: null },
      ),
    ).toBe("abcdef1");


  });

  test("words the settings an automation's code declares as the Automations screen does, one per line", () => {
    const t = i18n.getFixedT("en", "changes");
    const word = (label: HistoryValue["label"], value: unknown) =>
      resolveDiffValue({ label, before: null, after: JSON.stringify(value) }, "after", t, "en");
    expect(word("trigger", {
      when: { event: "task.message", where: { by: "human", type: "answer", contains: "ship it" }, textKey: "trigger.message", filter: null },
      timezone: "UTC",
    })).toBe("When answer arrives from You or Coordinator\nContaining “ship it”");
    expect(word("trigger", { when: { event: "signal", where: null, textKey: "trigger.signal", filter: null }, timezone: "UTC" }))
      .toBe("When triggered externally");
    expect(word("limits", {
      perDay: 2, aiCallsPerDay: 5, tasksPerRun: 0, timeoutMinutes: 90, waitForPrevious: true, cooldownMinutes: 15,
      until: "2026-12-31", timezone: "Asia/Tokyo",
    })).toBe([
      "Runs: Up to 2 a day", "AI calls: Up to 5 a day", "Task creation: None (0)", "Time limit per run: 1 h 30 min",
      "Previous task: Wait until it finishes", "Minimum interval: 15 minutes apart", "Active until: Until 2026-12-31",
      "Time zone: Asia/Tokyo",
    ].join("\n"));
    expect(word("ai", [{ agent: "claude", model: "haiku", effort: "low" }, { agent: "codex", model: "review", effort: null }]))
      .toBe("claude · haiku · low\ncodex · review");
  });

  test("builds multi-file unified patches while preserving newlines and classifies restore effects", () => {
    // A comment that reads like a file name stays a line of its file.
    const files = (hour: number) => JSON.stringify([
      { path: "main.ts", source: `// notes.ts\nconst hour = ${hour};\nexport const ok = true;\n` },
      { path: "helper.ts", source: "export const x = 1;" },
    ]);
    const diff = buildCodeDiff(files(10), files(9));
    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(1);
    expect(diff.patch).toContain("diff --git a/main.ts b/main.ts");
    expect(diff.patch).toContain("-const hour = 10;");
    expect(diff.patch).toContain("+const hour = 9;");
    expect(diff.patch).toContain(" // notes.ts");
    expect(diff.patch).not.toContain("b/notes.ts");
    expect(diff.patch).not.toContain("helper.ts");

    expect(
      restoreItemEffect({
        entry: makeEntry({ seq: 1, at: 1, target: { kind: "check", id: "K1" } }),
        changes: [{ label: "text", before: "Check A", after: null }],
      }),
    ).toBe("remove");
    expect(
      restoreItemEffect({
        entry: makeEntry({ seq: 2, at: 2, target: { kind: "project-policy", id: "P1" } }),
        changes: [{ label: "policy", before: "Rule", after: null }],
      }),
    ).toBe("clear-policy");
    expect(
      restoreItemEffect({
        entry: makeEntry({ seq: 3, at: 3, target: { kind: "automation", id: "A1" } }),
        changes: [{ label: "name", before: null, after: "Nightly" }],
      }),
    ).toBe("recreate");
    expect(
      restoreItemEffect({
        entry: makeEntry({ seq: 4, at: 4, target: { kind: "check", id: "K1" } }),
        changes: [{ label: "pass", before: "New", after: "Old" }],
      }),
    ).toBe("update");
  });
});
