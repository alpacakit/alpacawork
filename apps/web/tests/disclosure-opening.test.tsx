import type { AutomationPassMark } from "@alpacawork/contract/automation";
import type { ChangeResult } from "@alpacawork/contract/change-results";
import type { HistoryEntry } from "@alpacawork/contract";
import { i18n, startI18n } from "@alpacawork/i18n";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { Disclosure } from "../src/components/ui/disclosure";
import { PendingRegion } from "../src/components/ui/loadable";
import { ApiError } from "../src/data/client";
import { queryClient } from "../src/data/query-client";
import { api } from "../src/data/resources";
import { ChangeLines as AnalysisChangeLines } from "../src/features/analysis/ChangeParts";
import { AnalysisLiveProvider } from "../src/features/analysis/data";
import { ChangeLines } from "../src/features/automations/ChangeLines";
import { PassMarks } from "../src/features/automations/PassMarks";
import { HandedInput } from "../src/features/automations/RunInput";
import { GitRef } from "../src/features/change-history/GitRefs";
import { linesAcrossDays } from "../src/features/change-history/grouping";
import { screenData, TestWorkspace } from "./fixtures";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); queryClient.clear(); });

const at = "2026-11-24T00:00:00.000Z";
const setting: ChangeResult = {
  id: "c1", kind: "skill", target: { id: "one", title: "One", project: null }, firstAt: at, lastAt: at, accuracy: "exact", casesDuring: 0,
  edits: [{ id: "e1", at, atBasis: "recorded", previousSeenAt: null, action: "updated", changedVersion: true, actor: null, task: null, historySeq: null, reason: { status: "not-recorded" } as never }],
  measures: [{ id: "passed", comparison: { state: "not-comparable", cause: "unsupported" } }], otherChangeCounts: { total: 0, byKind: {} },
};
const entry = (seq: number, kind: string, id: string, more: object = {}) => ({ seq, at: Date.parse(at), target: { kind, id }, project: "P1", title: id, action: "updated", actor: "user",
  task: null, taskTitle: null, madeBy: null, writers: [], minor: false, workCopy: null, git: null, files: null, fileNames: [], changes: null, unread: null, check: null, reason: null, ...more }) as unknown as HistoryEntry;

/** Reads that end only when the test says so. */
function heldReads() {
  let held: { answer: (value: unknown) => void; fail: (error: Error) => void }[] = [];
  vi.spyOn(api, "request").mockImplementation(() => new Promise((answer, fail) => { held.push({ answer: answer as never, fail }); }));
  return async (how: (read: typeof held[number]) => void) => {
    await waitFor(() => expect(held).not.toHaveLength(0));
    const reads = held;
    held = [];
    await act(async () => { reads.forEach(how); await new Promise(done => setTimeout(done)); });
  };
}

test.each<[string, ReactElement, unknown]>([
  ["a change in the analysis", <AnalysisLiveProvider><AnalysisChangeLines changes={[setting]} zone="UTC" /></AnalysisLiveProvider>, { editChanges: [], otherChanges: [], cursor: null }],
  ["what a signal handed over", <HandedInput task="T1" />, { data: { said: "hello" } }],
  ["what an automation changed in words", <PassMarks passes={[{ id: "00000000-0000-4000-8000-000000000001", kind: "request", record: null, title: null, passing: false, changed: true, at,
    steps: [{ automation: { id: "A1", name: "One" }, run: null, outcome: "changed", reasonKind: null }] }] as unknown as AutomationPassMark[]} />, { written: "log in", arrived: "sign in" }],
  ["a commit whose files are kept", <GitRef entry={entry(3, "git", "commit:abc", { git: { url: null, merged: false, titled: true, deliverable: null }, files: 1 })} asLine group={undefined} onOpenView={() => {}} />,
    { files: [], more: 0, excluded: 0, times: [], unread: null }],
])("%s unfolds once, when it is read or could not be, and stays open while it is asked again", async (_, line, value) => {
  const settle = heldReads();
  render(<TestWorkspace data={screenData()}>{line}</TestWorkspace>);
  const row = document.querySelector<HTMLElement>("button[aria-expanded]")!;
  const unfolded = () => document.querySelector("[data-disclosure-body]")!.getAttribute("data-open") === "true";
  fireEvent.click(row);
  expect(row.getAttribute("aria-expanded")).toBe("true");
  expect(row.getAttribute("aria-busy")).toBe("true");
  expect(unfolded()).toBe(false);
  await settle(({ fail }) => fail(new ApiError("Synthetic")));
  await waitFor(() => expect(unfolded()).toBe(true));
  fireEvent.click(document.querySelector<HTMLElement>("[data-message-actions] button")!);
  expect(unfolded()).toBe(true);
  await settle(({ answer }) => answer(value));
  await waitFor(() => expect(document.querySelector("[data-message-actions]")).toBeNull());
  expect(unfolded()).toBe(true);
  fireEvent.click(row);
  expect(unfolded()).toBe(false);
});

test("a disclosure unfolds once nothing in it is waited for, one read after another, and is drawn as it comes where it is open from the start", async () => {
  const settle = heldReads();
  const Read = ({ then }: { then?: ReactNode }) => {
    const read = useQuery({ queryKey: ["held", !!then], queryFn: () => api.request("held", {} as never) as Promise<unknown> });
    return read.isPending ? <PendingRegion pending shape="rows" /> : <><p>read</p>{then}</>;
  };
  const lines = (open?: boolean) => <TestWorkspace data={screenData()}><Disclosure open={open} summary="More"><Read then={<Read />} /></Disclosure></TestWorkspace>;
  const { unmount } = render(lines());
  const row = document.querySelector<HTMLElement>("button[aria-expanded]")!, body = () => document.querySelector("[data-disclosure-body]")!;
  const unfolded = () => body().getAttribute("data-open") === "true";
  fireEvent.click(row);
  await settle(({ answer }) => answer(1));
  // The first is read, and what it leads to is asked for: still one wait.
  expect(document.querySelectorAll("p")).toHaveLength(1);
  expect(unfolded()).toBe(false);
  expect(body().hasAttribute("inert")).toBe(true);
  // Closed before it unfolded, it holds nothing more; pressed again, it waits for what is left.
  fireEvent.click(row);
  expect(document.querySelector("p")).toBeNull();
  fireEvent.click(row);
  expect(unfolded()).toBe(false);
  await settle(({ answer }) => answer(1));
  await waitFor(() => expect(unfolded()).toBe(true));
  expect(row.getAttribute("aria-busy")).toBeNull();
  unmount();
  queryClient.clear();
  render(lines(true));
  expect(unfolded()).toBe(true);
});

test("a change comes into view for the press that opened it, not for its line drawn again", async () => {
  const entries = Array.from({ length: 8 }, (_, index) => entry(8 - index, "automation", `A${index + 10}`));
  const settle = heldReads(), scrolls = vi.spyOn(HTMLElement.prototype, "scrollBy").mockImplementation(() => {});
  // The lines stand at the foot of the column, and what they open reaches past it.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [top, bottom] = this.hasAttribute("data-reader-content") ? [0, 100] : this.hasAttribute("data-change-line") ? [80, 90] : [90, 500];
    return { top, bottom, left: 0, right: 100, width: 100, height: bottom! - top!, x: 0, y: top } as DOMRect;
  });
  render(<TestWorkspace data={screenData()}><div data-reader-content><ChangeLines lines={linesAcrossDays(entries)} automation="A2" /></div></TestWorkspace>);
  const more = () => document.querySelector<HTMLElement>("[data-change-lines-rest]")!, last = () => document.querySelector<HTMLElement>('[data-change-line="1"]');
  const detail = { entry: entries[7], changes: [], exists: true, relatedEntries: [] };
  fireEvent.click(more());
  fireEvent.click(last()!);
  expect(scrolls).not.toHaveBeenCalled();
  await settle(({ answer }) => answer(detail));
  await waitFor(() => expect(scrolls).toHaveBeenCalledTimes(1));
  fireEvent.click(more());
  await waitFor(() => expect(last()).toBeNull());
  // Shown again, it stands on what it read.
  fireEvent.click(more());
  await waitFor(() => expect(last()!.nextElementSibling!.getAttribute("data-open")).toBe("true"));
  expect(scrolls).toHaveBeenCalledTimes(1);
});
