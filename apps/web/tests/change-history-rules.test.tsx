import type { HistoryEntry } from "@alpacawork/contract";
import { i18n, startI18n } from "@alpacawork/i18n";
import { beforeAll, describe, expect, test } from "vitest";
import { ApiError } from "../src/data/client";
import {
  buildCodeDiff,
  groupLineNote,
  resolveDiffValue,
  restoreItemEffect,
} from "../src/features/change-history/format";
import {
  chunkTodayLines,
  groupEntriesByDay,
  changesTogether,
  holdOpenLine,
  historyLines,
  isDayBoundaryTruncated,
  isRestoreConflict,
  paginateDayLines,
  relatedTaskEntries,
  type ChangeHistoryDayGroup,
} from "../src/features/change-history/grouping";
import { isUnseen } from "../src/features/change-history/group-news";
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
    taskTitle: null,
    minor: false,
    workCopy: null,
    files: null, fileNames: [], reason: null,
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

  test("a group shows one line for each thing changed in a day, what is changing first and the user's own apart", () => {
    const now = new Date(2026, 11, 19, 12, 0, 0).getTime(), minute = 60_000;
    const skill = { kind: "skill" as const, id: "/skills/a" }, git = (id: string) => ({ kind: "git" as const, id });
    const entries = [
      makeEntry({ seq: 6, at: now - minute, target: { kind: "policy", id: "P1" }, actor: "coordinator" }),
      makeEntry({ seq: 5, at: now - 2 * minute, target: { kind: "check", id: "K1" }, actor: "run", task: "T1" }),
      makeEntry({ seq: 4, at: now - 3 * minute, target: git("worktree:/copy//repo/tests"), action: "uncommitted", actor: "run", task: "T2", workCopy: "/copy", files: 1, fileNames: [] }),
      makeEntry({ seq: 3, at: now - 20 * minute, target: skill, actor: null, files: 1, fileNames: [] }),
      makeEntry({ seq: 2, at: now - 30 * minute, target: { kind: "check", id: "K1" }, actor: "run", task: "T1" }),
      makeEntry({ seq: 1, at: now - 40 * minute, target: git("a".repeat(40)), action: "committed", actor: "run", task: "T2", files: 2, fileNames: [] }),
    ];
    const [day] = groupEntriesByDay(entries, now, true);
    expect(day!.lines.map((line) => line.entries.map(({ seq }) => seq))).toEqual([[4, 1], [5, 2], [3]]);
    expect(day!.ownLines.map((line) => line.entry.seq)).toEqual([6]);
    expect(day!.lines.map((line) => isUnseen(line, now - 25 * minute, now))).toEqual([false, true, true]);
  });

  test("the open line keeps its place when it is the one that changes", () => {
    const at = new Date(2026, 11, 19, 12, 0, 0).getTime(), later = at + 60 * 60_000;
    const row = (seq: number, time: number, id: string) => makeEntry({ seq, at: time, target: { kind: "skill", id }, files: 1 });
    const ids = (days: ChangeHistoryDayGroup[]) => days[0]!.lines.map((line) => line.entry.target.id);
    const before = groupEntriesByDay([row(3, at, "/c"), row(2, at - 1000, "/b"), row(1, at - 2000, "/a")], later, true);
    const after = groupEntriesByDay([row(1, later, "/a"), row(4, later - 1000, "/d"), row(3, at, "/c"), row(2, at - 1000, "/b")], later, true);
    expect(ids(after)).toEqual(["/a", "/d", "/c", "/b"]);
    expect(ids(holdOpenLine(before, after, 1))).toEqual(["/d", "/c", "/b", "/a"]);
    expect(ids(holdOpenLine(before, after, 2)), "a line that stands lower already").toEqual(["/a", "/d", "/c", "/b"]);
  });

  test("puts a day's changes to one setting together, leaving out what came back", () => {
    const change = (label: "when" | "pass" | "text", before: string | null, after: string | null) => ({ label, before, after });
    expect(changesTogether([
      { changes: [change("when", "a", "b"), change("pass", "x", "y")] },
      { changes: [change("when", "b", "c"), change("text", null, "new")] },
      { changes: [change("pass", "y", "x")] },
    ])).toEqual([change("when", "a", "c"), change("text", null, "new")]);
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
    const folded = chunkTodayLines(historyLines(entries), true);
    expect(folded.map((chunk) => (chunk.kind === "line" ? chunk.line.entry.seq : `minor:${chunk.lines.length}`))).toEqual([
      5,
      "minor:2",
      2,
      "minor:1",
    ]);
    const unfolded = chunkTodayLines(historyLines(entries), false);
    expect(unfolded).toHaveLength(5);
    expect(unfolded.every((chunk) => chunk.kind === "line")).toBe(true);
  });

  test("paginates past days in 20-item slices and finds related task entries", () => {
    const base = new Date(2026, 11, 18, 10, 0, 0).getTime();
    const entries = Array.from({ length: 42 }, (_, index) =>
      makeEntry({ seq: 42 - index, at: base - index * 60_000, task: index < 3 ? "T99" : null }),
    );
    const first = paginateDayLines(historyLines(entries), 0);
    expect(first.items).toHaveLength(20);
    expect(first.hasNewer).toBe(false);
    expect(first.hasOlder).toBe(true);
    expect(first.totalPages).toBe(3);

    const last = paginateDayLines(historyLines(entries), 99);
    expect(last.page).toBe(2);
    expect(last.items).toHaveLength(2);
    expect(last.hasNewer).toBe(true);
    expect(last.hasOlder).toBe(false);

    expect(relatedTaskEntries(entries, first.items[0]!).map((item) => item.seq)).toEqual([41, 40]);
  });

  test("takes a task's pull requests and commits as one line where its newest one stands", () => {
    const git = (seq: number, id: string, task: string | null) =>
      makeEntry({ seq, at: seq * 1000, target: { kind: "git", id }, task });
    const lines = historyLines([
      git(9, "abc1234", "T1"),
      makeEntry({ seq: 8, at: 8000, task: "T1" }),
      git(7, "https://github.com/example/app/pull/12", "T1"),
      git(6, "def5678", "T2"),
      git(5, "abc1234".padEnd(40, "0"), "T1"),
      git(4, "0011223", null),
      git(3, "4455667", null),
      git(2, "https://github.com/example/app/pull/12", "T1"),
    ]);
    expect(lines.map((line) => line.entry.seq)).toEqual([7, 8, 6, 4, 3]);
    expect(lines[0]!.at).toBe(9000);
    expect(lines[0]!.refs.map((ref) => ref.target.id)).toEqual(["https://github.com/example/app/pull/12", "abc1234"]);
    expect([...lines[0]!.seqs].sort()).toEqual([2, 5, 7, 9]);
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

  test("a line names files of everything it stands for, and counts the rest only where none can repeat", () => {
    const t = i18n.getFixedT("en", "changes");
    const commit = (seq: number, files: number, ...fileNames: string[]) =>
      makeEntry({ seq, at: seq, target: { kind: "git", id: String(seq).repeat(40) }, action: "committed", task: "T1", files, fileNames });
    const note = (...entries: HistoryEntry[]) => groupLineNote(t, historyLines(entries, true)[0]!);
    expect(note(commit(1, 5, "a", "b", "c"))).toBe("a · b · c · 2 more files");
    expect(note(commit(2, 1, "z"), commit(1, 5, "a", "b", "c"))).toBe("z · a · b · and more");
    expect(note(commit(2, 1, "a"), commit(1, 2, "a", "b"))).toBe("a · b");
  });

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
        entry: makeEntry({ seq: 2, at: 2, target: { kind: "policy", id: "P1" } }),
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
