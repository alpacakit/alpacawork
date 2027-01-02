import type { HistoryEntry } from "@alpacawork/contract";
import { i18n, startI18n } from "@alpacawork/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { ApiError } from "../src/data/client";
import { createWorkspaceStore, WorkspaceContext } from "../src/data/workspace-store";
import { ChangeHistoryList } from "../src/features/change-history/ChangeHistoryList";
import type { useChangeHistoryList } from "../src/features/change-history/data";
import { ChangeTimes } from "../src/features/change-history/EntryFiles";
import { Makers } from "../src/features/change-history/LineRow";
import { viewerTarget } from "../src/domain/viewer-target";
import { kinds } from "../src/features/inbox/tab-kinds";
import {
  buildCodeDiff,
  changedWords,
  lineEffect,
  makerOf,
  historyEntryName,
  resolveDiffValue,
  restoreItemEffect,
  tasksUnnamed,
} from "../src/features/change-history/format";
import {
  chunkLines,
  foldsRuns,
  listedLines,
  groupEntriesByDay,
  changesTogether,
  historyLines,
  isDayBoundaryTruncated,
  isRestoreConflict,
  listedForTask,
  relatedTaskEntries,
} from "../src/features/change-history/grouping";
import {
  changeHistoryMoved,
  changeHistoryValues,
  historyScopeLabel,
  openedChangeAddress,
  readOpenedChange,
  dayFilterBounds,
  localDayKey,
  readChangeHistory,
} from "../src/features/change-history/place";
import { besideAddress, besideTab } from "../src/features/inbox/beside-tab";
import { screenData } from "./fixtures";

function makeEntry(overrides: Partial<HistoryEntry> & { seq: number; at: number }): HistoryEntry {
  return {
    target: { kind: "check", id: `K${overrides.seq}` },
    project: "P1",
    title: `Entry ${overrides.seq}`,
    action: "updated",
    actor: "user",
    task: null,
    taskTitle: null,
    madeBy: null, writers: [],
    minor: false,
    unread: null,
    check: null,
    workCopy: null, git: null,
    files: null, fileNames: [], changes: null, reason: null,
    ...overrides,
  };
}

afterEach(cleanup);

function renderList(entries: HistoryEntry[], { group, inTask, narrowed = false }: { group?: number; inTask?: string; narrowed?: boolean } = {}) {
  const listQuery = { entries, asked: { group, taskTree: inTask }, isPending: false, isError: false, hasNextPage: false, isFetchingNextPage: false } as unknown as ReturnType<typeof useChangeHistoryList>;
  const dayGroups = groupEntriesByDay(entries, entries[0]!.at, group !== undefined), fold = foldsRuns(narrowed, group);
  return render(<WorkspaceContext value={createWorkspaceStore(screenData())}><QueryClientProvider client={new QueryClient()}>
    <ChangeHistoryList read={{ listQuery, dayGroups, narrowed, fold, isFiltered: narrowed, lines: listedLines(dayGroups, fold) }}
      opened={undefined} onOpen={() => {}} empty={{ title: "" }} />
  </QueryClientProvider></WorkspaceContext>).container;
}

test("a group's list shows the user's own changes at once where it is narrowed, folded where it is not", async () => {
  startI18n(); await i18n.changeLanguage("en");
  const own = makeEntry({ seq: 1, at: new Date(2026, 6, 23, 12).getTime(), actor: "human", title: "Own change" });
  const fold = (narrowed: boolean) =>
    renderList([own], { group: 1, narrowed }).querySelector("[data-change-fold] [aria-expanded]")!.getAttribute("aria-expanded");
  expect(fold(true)).toBe("true");
  cleanup();
  expect(fold(false)).toBe("false");
});

test("a fold of changes reads as unread while one it hides is", async () => {
  startI18n(); await i18n.changeLanguage("en");
  const at = new Date(2026, 6, 23, 12).getTime(), own = { actor: "human", at } as const;
  const fold = (unread: number | null) => {
    const row = renderList([makeEntry({ seq: 1, ...own }), makeEntry({ seq: 2, ...own, unread })], { group: 1 }).querySelector<HTMLElement>("[data-change-fold] [aria-expanded]")!;
    const said = () => row.querySelector("[data-unread]") !== null;
    const before = said();
    act(() => row.click());
    const after = said();
    cleanup();
    return [before, after];
  };
  expect(fold(null)).toEqual([false, false]);
  expect(fold(2)).toEqual([true, false]);
});

test("a line says who or what did it, and leaves out the task or automation whose changes are listed", async () => {
  startI18n(); await i18n.changeLanguage("en");
  const at = new Date(2026, 6, 23, 12).getTime(), check = { kind: "check" as const, id: "K1" };
  const tidy = { actor: "run", task: "T1", taskTitle: "Tidy up" };
  const madeBy = { automationId: "A1", revision: 1, runNumber: 2, name: "Nightly review" };
  const said = (entries: HistoryEntry[], props?: Parameters<typeof renderList>[1]) => {
    const words = [...renderList(entries, props).querySelectorAll("[data-change-line]")]
      .map((row) => [...row.querySelectorAll("[data-change-effect], [data-change-from], [data-change-maker], [data-change-others]")].map((part) => part.textContent).join(" · "));
    cleanup();
    return words;
  };
  const byTask = makeEntry({ seq: 1, at, ...tidy }), byAutomation = makeEntry({ seq: 2, at, ...tidy, madeBy });
  expect(said([byTask, byAutomation, makeEntry({ seq: 3, at, actor: "human" }), makeEntry({ seq: 4, at, actor: null }), makeEntry({ seq: 5, at, actor: "system", reason: { source: "system", text: "builtin_update" } }), makeEntry({ seq: 6, at, actor: "deploy" })]))
    .toEqual(["Check updated · Updated by · T1Tidy up", "Check updated · Updated by · Nightly review", "Check updated · Updated by · you", "Check updated · Updated by · an unknown source", "Check updated · Reason · An app update changed the default", "Check updated · Reason · An app update changed the default"]);
  expect(said([byTask], { inTask: "T1" })).toEqual(["Check updated"]);
  expect(makerOf(byAutomation, { inAutomation: "A1" }), "beside the automation's own page, the task").toEqual({ by: "task", id: "T1", title: "Tidy up" });
  // Whoever is named did what the line says; the others are counted beside it, and an automation among them shows.
  const other = { actor: "run", task: "T2", taskTitle: "Sweep" }, sweep = { ...other, madeBy }, file = { kind: "file" as const, id: "/a/AGENTS.md" };
  const told = (made: Partial<HistoryEntry>[], props?: Parameters<typeof renderList>[1], when = at) =>
    said(made.map((entry, index) => makeEntry({ seq: 20 - index, at: when, target: check, ...entry })), { group: 1, ...props })[0];
  const added = { ...tidy, action: "created" as const }, writer = (made: object) => ({ task: null, taskTitle: null, actor: null, madeBy: null, ...made });
  expect(told([{ actor: "system" }, added])).toBe("Check created · Created by · T1Tidy up · +1 more");
  expect(told([sweep, added])).toBe("Check created · Created by · T1Tidy up · +1 more");
  expect(told([sweep, added], { inTask: "T1" }), "the count of the others follows a name").toBe("Check created · Created by · T1Tidy up · +1 more");
  expect(told([{ ...tidy, action: "removed" }, sweep])).toBe("Check removed · Removed by · T1Tidy up · +1 more");
  // Of several who changed it, the automation is the one named, whoever came after it.
  expect(told([{ actor: null }, tidy, sweep])).toBe("Check updated · Updated by · Nightly review · +2 more");
  // A file's one entry stands for all who changed it that day: the first of them added it, the last removed it.
  const both = { target: file, writers: [writer(tidy), writer(sweep)] };
  expect(told([{ ...both, ...sweep, action: "created" }])).toBe("File created · Created by · T1Tidy up · +1 more");
  expect(told([{ ...both, ...sweep, action: "removed" }])).toBe("File removed · Removed by · Nightly review · +1 more");
  expect(told([{ target: file, ...tidy, writers: [writer(sweep), writer(tidy)] }])).toBe("File updated · Updated by · Nightly review · +1 more");
  // Made moments ago, it is said as it will be from then on.
  expect(told([{ ...both, ...sweep, action: "removed" }], undefined, Date.now())).toBe("File removed · Removed by · Nightly review · +1 more");
  expect(told([{ target: { kind: "git", id: "/work/shop" }, title: "shop", action: "uncommitted", task: null, taskTitle: null }], undefined, Date.now())).toBe("Uncommitted changes · Changed by · you");
  // It is the user's own only where nobody else changed it.
  const human = { target: file, actor: "human", task: null, taskTitle: null };
  expect(told([{ ...human, writers: [writer({ actor: "human" })] }])).toBeUndefined();
  expect(told([{ ...human, writers: [writer(tidy), writer({ actor: "human" })] }])).toBe("File updated · Updated by · you · +1 more");
});

test("a line of an automation's own changes says what became what, and the versions only where no setting changed", () => {
  const t = i18n.getFixedT("en", "changes"), sides = (label: "name" | "limits" | "savedVersion" | "liveVersion", before: string | null, after: string | null) => ({ label, before, after });
  const said = (...times: NonNullable<HistoryEntry["changes"]>[]) =>
    changedWords(t, { entries: times.map((changes, i) => makeEntry({ seq: 9 - i, at: 9 - i, target: { kind: "automation", id: "A1" }, changes })) }, "en");
  expect(said([sides("name", "Old", "New")])).toBe("Name: Old → New");
  // A setting saved with a new version came with a change to the code, which is said beside it.
  expect(said([sides("name", "Old", "New"), sides("savedVersion", "1", "2")])).toBe("Name: Old → New, Code");
  expect(said([sides("name", "Old", "New"), sides("limits", null, "{}"), sides("savedVersion", "1", "2")])).toMatch(/^Name, .*, Code$/);
  expect(said([sides("name", "Old", "New"), sides("savedVersion", "2", "1")], [sides("savedVersion", "1", "2")]), "put back since").toBe("Name: Old → New");
  // Several times on one line, newest first, tell what they came to together.
  expect(said([sides("name", "Mid", "New")], [sides("name", "Old", "Mid")])).toBe("Name: Old → New");
  expect(said([sides("name", "Old", "New"), sides("limits", null, "{}")])).toMatch(/^Name, /);
  expect(said([sides("name", "Old", "N".repeat(41))])).toBe("Name");
  expect(said([sides("savedVersion", "1", "2")])).toMatch(/1.* → .*2/);
  expect(said([sides("liveVersion", null, "1")])).toBeNull();
  expect(said([])).toBeNull();
});

test("a task that made several lines in a row is named in full on the first alone", () => {
  startI18n();
  const at = new Date(2026, 6, 23, 12).getTime(), by = (seq: number, task: string, taskTitle: string) => makeEntry({ seq, at: at + seq, target: { kind: "check", id: `K${seq}` }, actor: "run", task, taskTitle });
  const rows = renderList([by(4, "T1", "Tidy up"), by(3, "T1", "Tidy up"), by(2, "T2", "Sweep"), by(1, "T1", "Tidy up")]);
  expect([...rows.querySelectorAll("[data-change-maker]")].map((maker) => maker.textContent)).toEqual(["T1Tidy up", "T1", "T2Sweep", "T1Tidy up"]);
});

test("model history labels never expose the serialized filter while entries load or after they arrive", () => {
  const place = { kind: "model-rule", target: JSON.stringify({ kind: "row", project: null, work: "W4" }) } as const;
  const t = i18n.getFixedT(null, "changes");
  expect(historyScopeLabel(place, t)).toBe(t("kind.model-rule"));
  expect(historyScopeLabel(place, t, "Review")).toBe("Review");
});

describe("change history URL place rules", () => {
  test("reads and round-trips valid change history parameters and drops invalid values", () => {
    const params = new URLSearchParams({
      face: "changes",
      chKind: "automation",
      chTarget: "A14",
      chQ: "schedule",
      chDay: "2026-12-18",
    });
    const place = readChangeHistory(params);
    expect(place).toEqual({
      kind: "automation",
      target: "A14",
      q: "schedule",
      day: "2026-12-18",
    });
    expect(changeHistoryValues(place)).toEqual([
      ["face", "changes"],
      ["chKind", "automation"],
      ["chTarget", "A14"],
      ["chQ", "schedule"],
      ["chDay", "2026-12-18"],
    ]);

    const invalid = readChangeHistory(
      new URLSearchParams({
        face: "changes",
        chKind: "unknown",
        chDay: "2026-02-31",
      }),
    );
    expect(invalid).toEqual({});
  });

  test("a change's own address keeps the change and the filters of its list, and is none without a change", () => {
    const read = (address: string) => readOpenedChange(new URLSearchParams(address.slice(address.indexOf("?"))));
    for (const place of [{ seq: 42, changes: {} }, { seq: 7, changes: { group: 1, q: "a b&c", day: "today" } }, { seq: 7, changes: { kind: "check", target: "K1" }, ofTask: true }] as const)
      expect(read(openedChangeAddress(place))).toEqual(place);
    expect(read(openedChangeAddress({ seq: 7, changes: { settings: "groups" } })), "the settings stay with the list").toEqual({ seq: 7, changes: {} });
    for (const address of ["change?chSeq=0", "change?chQ=a"]) expect(read(address)).toBeNull();
  });

  test("another item or the settings is a step the browser goes back over, narrowing the list is not", () => {
    expect(changeHistoryMoved(null, {})).toBe(true);
    expect(changeHistoryMoved({}, null)).toBe(true);
    expect(changeHistoryMoved({}, { q: "check", kind: "check", day: "today" })).toBe(false);
    expect(changeHistoryMoved({ day: "today" }, { day: "today", settings: "groups" })).toBe(true);
    expect(changeHistoryMoved({ settings: "groups" }, {})).toBe(false);
    // Narrowing to an item is a step.
    expect(changeHistoryMoved({}, { target: "K18" })).toBe(true);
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

  test("a group shows one line for each thing changed in a day, newest first, and the user's own apart", () => {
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
    expect(day!.lines.map((line) => line.entries.map(({ seq }) => seq))).toEqual([[5, 2], [4, 1], [3]]);
    expect(day!.ownLines.map((line) => line.entry.seq)).toEqual([6]);
  });

  test("puts a day's changes to one setting together, leaving out what came back", () => {
    const change = (label: "when" | "pass" | "text", before: string | null, after: string | null) => ({ label, before, after });
    expect(changesTogether([
      { changes: [change("when", "a", "b"), change("pass", "x", "y")] },
      { changes: [change("when", "b", "c"), change("text", null, "new")] },
      { changes: [change("pass", "y", "x")] },
    ]), "in their own order, whichever changed first").toEqual([change("text", null, "new"), change("when", "a", "c")]);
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
    const folded = chunkLines(historyLines(entries), true);
    expect(folded.map((chunk) => (chunk.kind === "line" ? chunk.line.entry.seq : `minor:${chunk.lines.length}`))).toEqual([
      5,
      "minor:2",
      2,
      "minor:1",
    ]);
    const unfolded = chunkLines(historyLines(entries), false);
    expect(unfolded).toHaveLength(5);
    expect(unfolded.every((chunk) => chunk.kind === "line")).toBe(true);
  });

  test("finds the other changes of a line's task", () => {
    const entries = [1, 2, 3, 4].map((seq) => makeEntry({ seq, at: seq, task: seq < 4 ? "T99" : null })).reverse();
    expect(relatedTaskEntries(entries, historyLines(entries)[1]!).map((item) => item.seq)).toEqual([2, 1]);
  });

  test("names Git work by its task, and by its reference where that task is the one listed", () => {
    const t = i18n.getFixedT("en", "changes"), work = makeEntry({ seq: 1, at: 1, target: { kind: "git", id: "https://github.com/example/app/pull/12" }, title: "PR #12", task: "T1", taskTitle: "Faster export" });
    const names = (task?: string) => historyLines(listedForTask([work], task)).map((line) => historyEntryName(line.entry, t, new Map()));
    expect([names(), names("T1"), names("T2")]).toEqual([["Faster export"], ["PR #12"], ["Faster export"]]);
  });

  test("takes a task's pull requests and commits as one line where its newest one stands", () => {
    const git = (seq: number, id: string, task: string | null) =>
      makeEntry({ seq, at: seq * 1000, target: { kind: "git", id }, task });
    const commit = "abc1234".padEnd(40, "0");
    const lines = historyLines([
      git(9, commit, "T1"),
      makeEntry({ seq: 8, at: 8000, task: "T1" }),
      git(7, "https://github.com/example/app/pull/12", "T1"),
      git(6, "def5678", "T2"),
      git(5, commit, "T1"),
      git(4, "0011223", null),
      git(3, "4455667", null),
      git(2, "https://github.com/example/app/pull/12", "T1"),
    ]);
    expect(lines.map((line) => line.entry.seq)).toEqual([7, 8, 6, 4, 3]);
    expect(lines[0]!.at).toBe(9000);
    expect(lines[0]!.refs.map((ref) => ref.target.id)).toEqual(["https://github.com/example/app/pull/12", commit]);
    expect([...lines[0]!.seqs].sort()).toEqual([2, 5, 7, 9]);
  });

  test("a reference leads to the deliverable any record of it that day came from", () => {
    const pull = (seq: number, deliverable: { id: string; version: number; part: string } | null) => makeEntry({ seq, at: seq * 1000, task: "T1",
      target: { kind: "git", id: "https://github.com/example/app/pull/12" }, git: { url: null, merged: false, titled: true, branch: null, deliverable } });
    const from = { id: "D1", version: 2, part: "pr" };
    expect(historyLines([pull(3, null), pull(2, from), pull(1, { ...from, version: 1 })])[0]!.refs.map(({ seq, git }) => [seq, git?.deliverable])).toEqual([[3, from]]);
  });

  test("detects restore conflicts from code or HTTP 409", () => {
    expect(isRestoreConflict(new ApiError("Changed", "conflict", "reread"))).toBe(true);
    expect(isRestoreConflict(new ApiError("HTTP 409", "http_error", "check", { status: 409 }))).toBe(true);
    expect(isRestoreConflict(new ApiError("Not found", "not_found", "fix"))).toBe(false);
    expect(isRestoreConflict(new Error("generic"))).toBe(false);
  });

  test("keeps revisions in the same linked tab and different deliverables in separate tabs", () => {
    const oldVersion = besideTab("deliverable:D12@3?part=patch");
    const newVersion = besideTab("deliverable:D12@4?part=summary");
    expect(oldVersion?.id).toBe(newVersion?.id);
    expect(oldVersion?.id).not.toBe(besideTab("deliverable:D13")?.id);
    expect(newVersion && besideAddress(newVersion)).toBe("deliverable:D12@4?part=summary");
  });
});

describe("change history formatting, Git labels, code diffs, and restore effects", () => {
  beforeAll(() => startI18n());

  test("a line says what kind of thing changed, how, and which one, without opening it", async () => {
    await i18n.loadLanguages("ja");
    const t = i18n.getFixedT("ja", "changes");
    const said = (...entries: Partial<HistoryEntry>[]) => {
      const line = historyLines(entries.map((entry, index) => makeEntry({ seq: 9 - index, at: 9 - index, target: { kind: "check", id: "K1" }, title: "文字が切れない", ...entry })), true)[0]!;
      const { did, tone } = lineEffect(t, line);
      return [historyEntryName(line.entry, t, new Map()), did, tone];
    };
    expect(said({ target: { kind: "skill", id: "/skills/a" }, title: "alpacawork", files: 3 })).toEqual(["alpacawork", "スキルの更新", "changed"]);
    expect(said({}, { action: "created" }), "new that day").toEqual(["文字が切れない", "チェックの作成", "added"]);
    expect(said({ target: { kind: "check", id: "/画面" }, title: "画面", action: "created" })).toEqual(["画面", "チェックのフォルダの作成", "added"]);
    expect(said({ action: "removed" }).slice(1)).toEqual(["チェックの削除", "removed"]);
    expect(said({ action: "restored", actor: "human" }, { actor: "human" })[1]).toBe("チェックの変更の取り消し");
    expect(said({ action: "restored", actor: "human" }, { actor: "run", task: "T5" })[1], "one undid what another changed").toBe("チェックの更新");
    expect(said({ target: { kind: "policy", id: "P1" }, title: "サンプル" })).toEqual(["サンプル", "方針の更新", "changed"]);
    const state = (...actions: HistoryEntry["action"][]) =>
      lineEffect(t, historyLines(actions.map((action, index) => makeEntry({ seq: 9 - index, at: 9 - index, target: { kind: "automation", id: "A1" }, action })), true)[0]!).state;
    expect([state("created"), state("updated"), state("updated", "created"), state("activated"), state("removed")]).toEqual(["新規", "変更", "新規", "有効化", "削除"]);
  });

  test("a line of Git work says what became of what its name stands for", async () => {
    await i18n.loadLanguages("ja");
    const t = i18n.getFixedT("ja", "changes");
    const pull = (number: number, action: HistoryEntry["action"]) => ({ target: { kind: "git" as const, id: `https://github.com/example/app/pull/${number}` }, title: `PR #${number}`, action });
    const commit = (id: string, action: HistoryEntry["action"] = "committed") => ({ target: { kind: "git" as const, id }, title: id, action, files: 2 });
    const said = (listedFor: string | undefined, ...entries: Partial<HistoryEntry>[]) => {
      const work = entries.map((entry, index) => makeEntry({ seq: 9 - index, at: 9 - index, task: "T1", taskTitle: "書き出し", ...entry }));
      const line = historyLines(listedForTask(work, listedFor))[0]!, { did, beside } = lineEffect(t, line);
      return [historyEntryName(line.entry, t, new Map()), did, beside];
    };
    expect(said(undefined, pull(12, "merged"), commit("abc1234"))).toEqual(["書き出し", "PR #12のマージ", "ほか コミット 1件"]);
    expect(said(undefined, pull(12, "merged"), pull(11, "merged"))[1]).toBe("PR 2件のマージ");
    expect(said(undefined, pull(12, "created"), pull(11, "merged")).slice(1), "each came to something else").toEqual(["PR #12の作成", "ほか PR #11"]);
    expect(said(undefined, commit("abc1234"), commit("def5678", "referenced"))[1]).toBe("コミット 2件の追加");
    expect(said(undefined, pull(12, "referenced"), pull(12, "created"))[1], "named again after it was made").toBe("PR #12の作成");
    expect(said("T1", pull(12, "created"), pull(11, "merged")), "named by one, it tells of that one").toEqual(["PR #12", "PRの作成", "ほか PR #11"]);
    expect(said("T1", commit("abc1234"))).toEqual(["コミット abc1234", "コミットの追加", "2ファイル"]);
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
      .toBe("1. codex · review · high · tier=a\nどれも使えないときは、止めて知らせる");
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

test("the times of a day's changes name each maker by its title, and none that the opened change names already", () => {
  const at = new Date(2026, 8, 10, 9).getTime(), minute = 60_000;
  const named = (entries: HistoryEntry[]) => {
    cleanup();
    return [...render(<ChangeTimes entries={entries} times={entries} />).container.querySelectorAll("li")].map((line) => line.textContent);
  };
  const task = (seq: number, id: string, title: string) => makeEntry({ seq, at: at + seq * minute, actor: "run", task: id, taskTitle: title });
  expect(named([task(1, "T4", "Sort results"), task(2, "T4", "Sort results"), task(3, "T5", "Shorten mail")]))
    .toEqual(["09:0109:02T4 Sort results", "09:03T5 Shorten mail"]);
  const alone = (seq: number) => makeEntry({ seq, at: at + seq * minute, actor: "system" });
  expect(named([alone(1)])).toEqual([]);
  expect(named([alone(1), alone(2)])).toEqual(["09:0109:02"]);
  // What alpacawork did by itself keeps the reason of each time, however many it did that day.
  const byApp = (seq: number, text: string) => makeEntry({ seq, at: at + seq * minute, actor: "system", reason: { source: "system", text } });
  expect(named([byApp(1, "builtin_install"), byApp(2, "builtin_language"), byApp(3, "builtin_language"), makeEntry({ seq: 4, at: at + 4 * minute, actor: "human" }), byApp(5, "builtin_update")]))
    .toEqual(["09:01ReasonIt comes with the app", "09:0209:03ReasonThe display language changed", "09:04you", "09:05ReasonAn app update changed the default"]);
});

test("a task has a line of its own only where no name on the change opens it", () => {
  const madeBy = { automationId: "A1", name: "Nightly check", runNumber: 1, revision: 1 };
  const byTask = makeEntry({ seq: 1, at: 1, actor: "run", task: "T4", taskTitle: "Sort results" });
  const byAutomation = makeEntry({ seq: 2, at: 2, actor: "run", task: "T6", taskTitle: "Review", madeBy });
  expect(tasksUnnamed([byTask])).toEqual([]);
  expect(tasksUnnamed([byTask, { ...byTask, writers: [byAutomation] }])).toEqual([{ id: "T6", title: "Review" }]);

  const links = (ui: ReactElement) => { cleanup(); return [...render(ui).container.querySelectorAll("[data-change-task-link]")].map((link) => link.textContent); };
  const told = (entry: HistoryEntry) => <Makers line={historyLines([entry])[0]!} linked listedFor={{}} />;
  expect(links(told(byTask))).toEqual(["T4 Sort results"]);
  expect(links(told(byAutomation)), "an automation's name does not lead to a task").toEqual([]);
});

test("a group's tab and a change read on their own are what their addresses say", () => {
  const reread = (view: string | null) => kinds["app-group"].fromView!("T1", "task", viewerTarget(view!), "desk") ?? kinds.change.fromView!("T1", "task", viewerTarget(view!), "desk");
  const change = { kind: "change", seq: 41, changes: { group: 2 }, ofTask: true } as const, inGroup = { kind: "app-group", group: 2 } as const;
  expect(reread(kinds.change.address("T1", change).view)).toEqual(change);
  expect(reread(kinds["app-group"].address("T1", inGroup).view)).toEqual(inGroup);
});
