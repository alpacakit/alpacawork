import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { i18n, startI18n } from "@alpacawork/i18n";
import { Checks, useCheckMarks } from "../src/features/analysis/Checks";
import { WorkSplit } from "../src/features/analysis/WorkSplit";
import { ScopeFindings } from "../src/features/analysis/ScopeFindings";
import { useChoices } from "../src/features/analysis/parts";
import { queryClient } from "../src/data/query-client";
import type { ChecksView, ScopeFindingsView, TraceView } from "../src/features/analysis/contract";
import { screenData, TestWorkspace } from "./fixtures";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("ja"); });
afterEach(() => { vi.unstubAllGlobals(); queryClient.clear(); useChoices.setState({ markedChecks: [] }); });

const MIN = 60_000;
const counters = (input: number) => ({ input, cacheRead: 0, cacheWrite: 0, output: 0 });
const allocation = (fields: Partial<TraceView["work"]["tokens"]["input"]> = {}) =>
  ({ total: 0, placed: 0, unallocated: 0, observedExcess: 0, unknownPlaced: 0, unknownUnallocated: 0, ...fields });
const work = (fields: Partial<TraceView["work"]> = {}): TraceView["work"] => ({
  runs: { counted: 2, withSteps: 1, observed: 1, unknownTotal: 0, exceeded: 1 }, checklist: true,
  cells: [
    { part: "work", content: "read", ms: 30 * MIN, tokens: counters(600) }, { part: "check", content: "test", ms: 10 * MIN, tokens: counters(0) },
    { part: "fix", content: "write", ms: 20 * MIN, tokens: counters(200) }, { part: "work", content: null, ms: 40 * MIN, tokens: counters(0) },
  ],
  // The tokens no call carried stand apart; what the calls observed above a Run's total is named, not drawn.
  ms: 100 * MIN, tokens: { input: allocation({ total: 1000, placed: 800, unallocated: 200, observedExcess: 30 }), cacheRead: allocation(),
    cacheWrite: allocation(), output: allocation() }, ...fields,
});

test("the work split writes each part and content with its share, and what the records cannot split as its own", () => {
  const view = render(<WorkSplit work={work()} />);
  const text = view.container.textContent!;
  expect(text).toContain("作業・確認・直し");
  expect(text).toMatch(/確認10分10%/);
  expect(text).toMatch(/直し20分20%/);
  // The tokens no call carried, and the time of a Run without steps, stand apart as unsplit.
  expect(text).toMatch(/分けられない分20020%/);
  expect(text).toMatch(/分けられない分40分40%/);
  expect(text).toContain("呼び出しごとのトークンが無い実行が 1件");
  expect(text).toContain("呼び出しの合計が実行の合計を 30 超えています");
});

test("a task without a checklist, steps or per-call usage says there is no record instead of one part", () => {
  const view = render(<WorkSplit work={work({ checklist: false, runs: { counted: 1, withSteps: 0, observed: 0, unknownTotal: 0, exceeded: 0 } })} />);
  const text = view.container.textContent!;
  expect(text).toContain("記録なし（チェックリストの無いタスク）");
  expect(text).toContain("記録なし（ステップの時刻が残っていません）");
  expect(text).toContain("記録なし（呼び出しごとのトークンが残っていません）");
  expect(render(<WorkSplit work={work({ runs: { counted: 0, withSteps: 0, observed: 0, unknownTotal: 0, exceeded: 0 } })} />).container.textContent).toBe("");
  // With a checklist but no per-call tokens, the Run's tokens still stand, all unsplit, beside why.
  const unobserved = render(<WorkSplit work={work({ runs: { counted: 1, withSteps: 1, observed: 0, unknownTotal: 0, exceeded: 0 }, cells: [
    { part: "work", content: "read", ms: 10 * MIN, tokens: counters(0) }], ms: 10 * MIN,
    tokens: { input: allocation({ total: 100, unallocated: 100 }), cacheRead: allocation(), cacheWrite: allocation(), output: allocation() } })} />);
  expect(unobserved.container.textContent).toMatch(/分けられない分100100%/);
  expect(unobserved.container.textContent).toContain("記録なし（呼び出しごとのトークンが残っていません）");
});

const amount = (ms: number, tokens = 0) => ({ ms, tokens });
const row = (fields: Partial<ChecksView["rows"][number]>): ChecksView["rows"][number] => ({
  check: "K1", project: "P1", path: "screen", text: "Renders once", deleted: false, uses: 4, tasks: 3, excluded: 0, late: 0, missing: 0, more: 0,
  caught: 2, passed: 1, results: 4, firstNg: 1, canFail: 4, lastAt: "2026-11-20T00:00:00.000Z",
  cost: { check: amount(10 * MIN, 1000), fix: amount(5 * MIN, 500), outputChars: 0, shared: true }, diagnoses: ["passed-through"],
  laterRounds: amount(0), comparison: null, global: null, ...fields,
});
const checks: ChecksView = {
  head: { timeZone: "UTC", today: "2026-11-24", firstDay: "2026-11-01", project: null, period: { from: "2026-11-01", to: "2026-11-24" }, previous: null },
  minUses: 3,
  rows: [row({ check: "G1", project: null, text: "Works on a phone", diagnoses: ["passed-after-global", "passed-through"],
    global: { projects: [
      { project: "P1", passedAfterGlobal: true, before: { uses: 3, firstNg: 1, results: 3, passed: 0, cost: amount(6 * MIN, 900) },
        after: { uses: 3, firstNg: 0, results: 3, passed: 2, cost: amount(0) } },
      { project: "P2", passedAfterGlobal: false, before: { uses: 1, firstNg: 0, results: 0, passed: 0, cost: amount(0) },
        after: { uses: 4, firstNg: 1, results: 4, passed: 0, cost: amount(3 * MIN, 300) } }] } }),
    row({ missing: 1, more: 2, laterRounds: amount(90 * MIN, 4000),
    comparison: { at: "2026-11-10T12:00:00.000Z", before: { scope: "project", tasks: 5, reworked: 2 }, after: { scope: "folder", tasks: 4, reworked: 1 } }, cost: { check: amount(10 * MIN, 1000), fix: amount(5 * MIN, 500), outputChars: 1200, shared: true },
    diagnoses: ["passed-through", "fails-first"] }), row({ check: null, path: null, text: null, project: null, diagnoses: [], passed: 0, cost: { check: amount(0), fix: amount(0), outputChars: 0, shared: false } })],
  tasks: { checked: 3, unlinked: 2, unrelated: 1 },
  changes: [{ check: "K1", project: "P1", at: "2026-11-10T12:00:00.000Z", kind: "changed" }],
};

function Marks() {
  const marks = useCheckMarks({ period: "month" } as never, true, "UTC");
  return <output>{marks.map(mark => `${mark.day} ${mark.words.join()}`).join("|")}</output>;
}

test("each check reads as its words, what to fix in one line, and its counts; marking it puts its changes on the charts", async () => {
  // Where nothing can tell whether the table is near the screen, it is read at once.
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
    new Response(JSON.stringify(String(input).includes("analysis/checks") ? checks : {}), { status: 200 }));
  const view = render(<TestWorkspace data={screenData()}><Checks span={{ period: "month" } as never} root={null} live /><Marks /></TestWorkspace>);
  await vi.waitFor(() => expect(view.container.querySelector("[data-check-row='K1']"), view.container.innerHTML.slice(0, 600)).not.toBeNull());
  const first = view.container.querySelector("[data-check-row='K1']")!.textContent!;
  expect(first).toContain("Renders once");
  expect(first).toContain("OK なのに差し戻された → 合格の条件を強めるか、試験か別の AI で確かめる。");
  expect(first).toContain("4回使用（3件のタスク）");
  expect(first).toContain("提出前の NG 2");
  expect(first).toContain("素通り 1");
  expect(first).toContain("（等分を含む）");
  // Only the most pressing diagnosis is said; the counts carry what was added after a send-back or as the request grew.
  expect(first).not.toContain("最初の結果が NG になりやすい");
  expect(first).toContain("試験の出力 1,200字");
  expect(first).toContain("差し戻し後に足した（確認が無かった）1");
  expect(first).toContain("依頼が増えて足した 2");
  // Its cost is set against the rounds after the first review, and the rework before and after the day it was added.
  expect(first).toContain("最初の確認の後の回 1.5時間");
  expect(first).toMatch(/に足された前後でやり直しのあったタスク: 前 2\/5件（プロジェクト全体） → 後 1\/4件（同じフォルダ）/);
  // A global check is set out per project, before and after going global, with the project where it got worse marked.
  const global = view.container.querySelector("[data-check-row='G1']")!;
  expect(global.textContent).toContain("グローバル");
  expect(global.textContent).toContain("グローバルへ上げた後に素通りが増えた");
  const [p1, p2] = [...global.querySelectorAll("[data-check-global] li")];
  expect(p1!.textContent).toBe("P1: 上げる前 3回・初回 NG 1/3・素通り 0/3・確認 6分・900 → グローバル 3回・初回 NG 0/3・素通り 2/3・確認 記録なし");
  expect(p1!.className).toContain("text-error");
  expect(p2!.textContent).toContain("上げる前 1回・初回 NG —・素通り 0/1");
  expect(p2!.className).not.toContain("text-error");
  expect(view.container.querySelector("[data-check-row='']")!.textContent).toContain("タスクが自分で足した項目");
  expect(view.container.querySelector("[data-check-row='']")!.textContent).toContain("費用の記録なし");
  expect(view.container.textContent).toContain("どの項目にも結ばれていないやり直し 2");
  expect(view.container.querySelector("output")!.textContent).toBe("");
  fireEvent.click(view.container.querySelector("[data-check-row='K1'] input")!);
  await vi.waitFor(() => expect(view.container.querySelector("output")!.textContent).toBe("2026-11-10 チェックを変更: Renders once"));
});

test("the places worth a look over the span name their rule, task and size, and open the task's timeline there", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const finding = (fields: Partial<ScopeFindingsView["findings"][number]>): ScopeFindingsView["findings"][number] => ({
    id: "context-heavy:R1", rule: "context-heavy", at: "2026-11-20T00:00:00.000Z", durationMs: 30 * MIN, lane: null, count: 43,
    threshold: { value: 20_000_000, unit: "tokens" }, source: "recorded", evidence: [{ run: "R1" } as never], line: null,
    url: "/?task=T5&tab=analysis", task: "T5", ...fields });
  const view: ScopeFindingsView = {
    head: checks.head, total: 3, rules: { set: "experimental", used: [], skipped: [] },
    findings: [finding({}), finding({ id: "read-heavy:R2", rule: "read-heavy", count: null, durationMs: 13 * MIN, task: "T6", line: "cat docs/reference.md" })],
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
    new Response(JSON.stringify(String(input).includes("analysis/findings") ? view : {}), { status: 200 }));
  const shown = render(<TestWorkspace data={screenData()}><ScopeFindings span={{ period: "month" } as never} root={null} /></TestWorkspace>);
  await vi.waitFor(() => expect(shown.container.querySelector("[data-scope-finding='read-heavy:R2']")).not.toBeNull());
  const text = shown.container.textContent!;
  expect(text).toContain("文脈の重い実行T5");
  expect(text).toContain("43回の呼び出し");
  expect(text).toContain("「cat docs/reference.md」");
  expect(text).toContain("ほかに 1件");
});
