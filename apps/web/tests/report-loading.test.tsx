import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { historyCursor, projectionVersionSchema } from "@alpacawork/contract";
import { AnnotatedImage } from "../src/features/reader/AnnotatedMedia";
import { useDeliverableReviews, useTaskDeliverables } from "../src/features/reader/deliverable-data";
import { DeliverableFrame } from "../src/features/reader/DeliverableFrame";
import { DeliverableStage } from "../src/features/reader/DeliverableStage";
import { VersionJournal } from "../src/features/reader/VersionJournal";
import { Reader } from "../src/features/reader/Reader";
import { ReportFeed } from "../src/features/reader/ReportFeed";
import { usePhoneReaderInline } from "../src/features/inbox/PhoneDetails";
import { queryClient } from "../src/data/query-client";
import { applyReadEvidence, assessRead, indexKey, receiveFullIndex, recoverReads, resources } from "../src/data/resources";
import { refuseRead, recordReadProof, getReadProof } from "../src/data/read-model";
import { NARROW_QUERY, useViewStore } from "../src/state/view-store";
import { viewerTarget } from "../src/domain/viewer-target";
import { READING_SHOWN_AFTER_MS } from "../src/features/chrome/ProgressLine";
import { dto, historyFixture, indexOf, screenData, TestWorkspace, tree, viewsOf } from "./fixtures";

beforeAll(() => startI18n());
afterEach(() => { cleanup(); queryClient.clear(); useViewStore.setState(useViewStore.getInitialState()); vi.restoreAllMocks(); });

function prepare() {
  queryClient.clear();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  const index = indexOf(value);
  queryClient.setQueryData(indexKey, index);
  queryClient.removeQueries({ queryKey: resources.history(index.root, "T1").queryKey, exact: true });
  return { value, data: { ...data, seed: () => {} }, index };
}
function transport() {
  const calls: { url: string; answer: (value: unknown, status?: number) => void }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(url => new Promise<Response>(resolve => {
    calls.push({ url: String(url), answer: (value, status = 200) => resolve(new Response(JSON.stringify(value), { status })) });
  }));
  return calls;
}
/** The server's History of T1: one report already readable. */
const known = historyFixture([{ id: "known", kind: "report", title: "Already readable", summary: "Retained body" }]);
const page = { generation: "a", sourcePv: 0, events: known, hasOlder: false, live: null, oldestKey: historyCursor(known[0]!) };

test("the real Reader starts history while view is outstanding, reuses it and reopens without GET", async () => {
  const { value, data, index } = prepare();
  queryClient.removeQueries({ queryKey: resources.taskView(index.root, "T1").queryKey, exact: true });
  const calls = transport();
  act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
  render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  // Neither answer has arrived: a serial Reader would have made only the view call here.
  await waitFor(() => expect(calls.filter(c => /task\/(view|history)\?/.test(c.url))).toHaveLength(2));
  await act(async () => calls.find(c => c.url.includes("task/history?"))!.answer(page));
  await act(async () => calls.find(c => c.url.includes("task/view?"))!.answer(viewsOf(value)[0]));
  await waitFor(() => expect(document.querySelector('[data-report-key="log:T1:known"]')).not.toBeNull());
  expect(calls).toHaveLength(2);
  act(() => useViewStore.getState().closeReader());
  act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
  await waitFor(() => expect(document.querySelector('[data-report-key="log:T1:known"]')).not.toBeNull());
  expect(calls).toHaveLength(2);
});

test("the Reader keeps one placeholder until the checklist needed by History settles", async () => {
  const { data } = prepare();
  const calls = transport();
  act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
  const { container } = render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  const placeholders = () => container.querySelectorAll('[data-reading-column] [data-skeleton="reports"]');
  await waitFor(() => expect(placeholders()).toHaveLength(1));
  const placeholder = placeholders()[0];
  expect(calls.some(({ url }) => url.includes("task/checklist?"))).toBe(false);
  await act(async () => calls.find(({ url }) => url.includes("task/history?"))!.answer({ ...page, checklist: "1:" }));
  await waitFor(() => expect(calls.filter(({ url }) => url.includes("task/checklist?"))).toHaveLength(1));
  expect([...placeholders()]).toEqual([placeholder]);
  expect(container.querySelector("[data-report-feed]")).toBeNull();

  await act(async () => calls.find(({ url }) => url.includes("task/checklist?"))!.answer({
    summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, groups: [], senders: {},
  }));
  await waitFor(() => expect(container.querySelector('[data-report-key="log:T1:known"]')).not.toBeNull());
  expect(placeholders()).toHaveLength(0);
  expect(calls.filter(({ url }) => url.includes("task/checklist?"))).toHaveLength(1);
});

test("a failed checklist leaves History readable and is read again when the Reader is reopened", async () => {
  const { data } = prepare();
  const calls = transport();
  const checks = () => calls.filter(({ url }) => url.includes("task/checklist?"));
  const open = () => act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
  open();
  const view = render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  await waitFor(() => expect(calls.some(({ url }) => url.includes("task/history?"))).toBe(true));
  await act(async () => calls.find(({ url }) => url.includes("task/history?"))!.answer({ ...page, checklist: "1:" }));
  await waitFor(() => expect(checks()).toHaveLength(1));
  await act(async () => checks()[0]!.answer({ error: { code: "unavailable", message: "Read unavailable", retry: "later" } }, 503));
  await view.findByText("Already readable");
  expect(checks()).toHaveLength(1);

  act(() => useViewStore.getState().closeReader());
  open();
  await waitFor(() => expect(checks()).toHaveLength(2));
  expect(view.queryByText("Already readable")).toBeNull();
  await act(async () => checks()[1]!.answer({ summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, groups: [], senders: {} }));
  await view.findByText("Already readable");
  expect(checks()).toHaveLength(2);
});

test("a failed checklist can be retried from History without hiding its reports", async () => {
  const { data } = prepare();
  const calls = transport();
  const checks = () => calls.filter(({ url }) => url.includes("task/checklist?"));
  act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
  const view = render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  await waitFor(() => expect(calls.some(({ url }) => url.includes("task/history?"))).toBe(true));
  await act(async () => calls.find(({ url }) => url.includes("task/history?"))!.answer({ ...page, checklist: "1:" }));
  await waitFor(() => expect(checks()).toHaveLength(1));
  await act(async () => checks()[0]!.answer({ error: { code: "unavailable", message: "Read unavailable", retry: "later" } }, 503));
  const report = await view.findByText("Already readable");
  const failure = await view.findByText("Could not load the checklist");
  const retry = within(failure.closest('[role="alert"]') as HTMLElement).getByRole("button", { name: "Retry" });
  fireEvent.click(retry);
  await waitFor(() => expect(checks()).toHaveLength(2));
  expect(view.getByText("Already readable")).toBe(report);
  expect(view.getByRole("button", { name: "Retry" }).getAttribute("aria-disabled")).toBe("true");

  await act(async () => checks()[1]!.answer({ summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, groups: [], senders: {} }));
  await waitFor(() => expect(view.queryByText("Could not load the checklist")).toBeNull());
  expect(view.getByText("Already readable")).toBe(report);
  expect(checks()).toHaveLength(2);
});

test("returning to a report reuses the pinned deliverable already read", async () => {
  const calls = transport();
  const frame = <DeliverableFrame deliverable="D1" version={2} size="inline" />;
  const view = render(<TestWorkspace>{frame}</TestWorkspace>);
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]!.answer({
    latest: 3, deliverable: { id: "D1", name: "Visitor guide", note: "", task_id: "T1" },
    version: { turn: null, number: 2, based_on: 1, change: "Updated entrance", source: "person", created_at: "2026-10-10T12:00:00Z" },
    parts: [], preceding: 1, following: 3, verdicts: [], addresses: [], run: null,
  }));
  await view.findByText("Visitor guide");
  view.rerender(<TestWorkspace>{null}</TestWorkspace>);
  view.rerender(<TestWorkspace>{frame}</TestWorkspace>);
  await view.findByText("Updated entrance");
  expect(calls).toHaveLength(1);
});

test("reopening the latest deliverable shows an update received while its tab was closed", async () => {
  const { data, index } = prepare();
  const calls = transport();
  const frame = <DeliverableFrame deliverable="D1" size="inline" />;
  const body = (name: string, number: number) => ({
    latest: number, deliverable: { id: "D1", name, note: "", task_id: "T1" },
    version: { turn: null, number, based_on: null, change: "", source: "person", created_at: "2026-10-10T12:00:00Z" },
    parts: [], preceding: null, following: null, verdicts: [], addresses: [], run: null,
  });
  const view = render(<TestWorkspace data={data}>{frame}</TestWorkspace>);
  const reads = () => calls.filter(({ url }) => url.includes("deliverable/get?"));
  await waitFor(() => expect(reads()).toHaveLength(1));
  await act(async () => reads()[0]!.answer(body("Visitor guide", 1)));
  await view.findByText("Visitor guide");
  view.rerender(<TestWorkspace data={data}>{null}</TestWorkspace>);
  view.rerender(<TestWorkspace data={data}>{frame}</TestWorkspace>);
  await view.findByText("Visitor guide");
  expect(reads()).toHaveLength(1);
  view.rerender(<TestWorkspace data={data}>{null}</TestWorkspace>);
  act(() => applyReadEvidence(queryClient, {
    ...index, rev: index.rev + 1, requiredPv: { ...index.requiredPv, view: { ...index.requiredPv.view, T1: projectionVersionSchema.parse(1) } },
  }));
  view.rerender(<TestWorkspace data={data}>{frame}</TestWorkspace>);
  await waitFor(() => expect(reads()).toHaveLength(2));
  await act(async () => reads()[1]!.answer(body("Updated visitor guide", 2)));
  await view.findByText("Updated visitor guide");
});

test("an update during the first read cannot leave a stale deliverable in a reopened tab", async () => {
  const { data, index } = prepare();
  const calls = transport();
  const frame = <DeliverableFrame deliverable="D1" size="inline" />;
  const at = "2026-10-10T12:00:00Z";
  const body = (name: string, number: number) => ({
    latest: number, deliverable: { id: "D1", name, note: "", task_id: "T1" },
    version: { turn: null, number, based_on: null, change: "", source: "person", created_at: at },
    parts: [], preceding: null, following: null, verdicts: [], addresses: [], run: null,
  });
  const view = render(<TestWorkspace data={data}>{frame}</TestWorkspace>);
  await waitFor(() => expect(calls).toHaveLength(1));
  const updated = {
    ...index, rev: index.rev + 1, requiredPv: { ...index.requiredPv, view: { ...index.requiredPv.view, T1: projectionVersionSchema.parse(1) } },
  };
  act(() => applyReadEvidence(queryClient, updated));
  await act(async () => calls[0]!.answer(body("Previous visitor guide", 1)));
  await view.findByText("Previous visitor guide");
  view.rerender(<TestWorkspace data={data}>{null}</TestWorkspace>);
  view.rerender(<TestWorkspace data={data}>{frame}</TestWorkspace>);
  await waitFor(() => expect(calls).toHaveLength(2));
  act(() => receiveFullIndex(queryClient, updated));
  await act(async () => calls[1]!.answer(body("Updated visitor guide", 2)));
  await view.findByText("Updated visitor guide");
  view.rerender(<TestWorkspace data={data}>{null}</TestWorkspace>);
  view.rerender(<TestWorkspace data={data}>{frame}</TestWorkspace>);
  await view.findByText("Updated visitor guide");
  expect(calls).toHaveLength(2);
});

test("repeated task updates allow a deliverable to display and catch up with one read for each burst", async () => {
  const { data, index } = prepare();
  const calls = transport();
  const publish = (pv: number) => applyReadEvidence(queryClient, {
    ...index, rev: index.rev + pv, requiredPv: { ...index.requiredPv, view: { ...index.requiredPv.view, T1: projectionVersionSchema.parse(pv) } },
  });
  const body = (name: string, number: number) => ({
    latest: number, deliverable: { id: "D1", name, note: "", task_id: "T1" },
    version: { turn: null, number, based_on: null, change: "", source: "person", created_at: "2026-10-10T12:00:00Z" },
    parts: [], preceding: null, following: null, verdicts: [], addresses: [], run: null,
  });
  const frame = <DeliverableFrame deliverable="D1" size="inline" />;
  const view = render(<TestWorkspace data={data}>{frame}</TestWorkspace>);
  await waitFor(() => expect(calls).toHaveLength(1));
  act(() => { for (let pv = 1; pv <= 4; pv++) publish(pv); });
  await act(async () => calls[0]!.answer(body("Visitor guide", 1)));
  await view.findByText("Visitor guide");

  await waitFor(() => expect(calls).toHaveLength(2));
  act(() => { for (let pv = 5; pv <= 8; pv++) publish(pv); });
  expect(calls).toHaveLength(2);
  await act(async () => calls[1]!.answer(body("Visitor guide", 1)));
  expect(view.getByText("Visitor guide")).toBeTruthy();
  await waitFor(() => expect(calls).toHaveLength(3));
  await act(async () => calls[2]!.answer(body("Updated visitor guide", 2)));
  await view.findByText("Updated visitor guide");
  view.rerender(<TestWorkspace data={data}>{null}</TestWorkspace>);
  view.rerender(<TestWorkspace data={data}>{frame}</TestWorkspace>);
  await view.findByText("Updated visitor guide");
  expect(calls).toHaveLength(3);
});

test("loading earlier deliverable versions keeps the latest update in both history filters", async () => {
  const { data, index } = prepare();
  const calls = transport();
  const view = render(<TestWorkspace data={data}>{null}</TestWorkspace>);
  for (const [i, filter] of (["all", "verdict"] as const).entries()) {
    const versions = (latest: number) =>
      Array.from({ length: latest }, (_, offset) => latest - offset).filter(version => filter === "all" || version !== 2);
    const read = async (before: number | null, latest: number) => {
      await waitFor(() => expect(calls, `Pending history read for ${filter}, before ${before}`).toHaveLength(1));
      const call = calls.shift()!;
      const params = new URL(call.url, location.origin).searchParams;
      expect(params.get("before")).toBe(before === null ? null : String(before));
      expect(params.get("only")).toBe(filter === "verdict" ? "verdict" : null);
      await act(async () => call.answer(versions(before === null ? latest : before - 1).slice(0, 200).map(number => ({
        number, created_at: "2026-10-10T12:00:00Z", thumbnail: null, source: "person",
        run_id: null, change: null, turn: null, verdict_counts: { ok: 1, ng: 0 },
      }))));
    };
    const latest = 201 + i;
    view.rerender(<TestWorkspace data={data}><VersionJournal
      id="D1" task="T1" selected={201} filter={filter} onFilterChange={() => {}} onSelect={() => {}}
    /></TestWorkspace>);
    await read(null, latest);
    const older = await view.findByRole("button", { name: "Show earlier versions" });
    const updated = {
      ...index, rev: index.rev + i + 1, requiredPv: { ...index.requiredPv, view: { ...index.requiredPv.view, T1: projectionVersionSchema.parse(i + 1) } },
    };
    act(() => {
      if (filter === "all") applyReadEvidence(queryClient, updated);
      else receiveFullIndex(queryClient, updated);
      fireEvent.click(older);
      if (filter === "verdict") void recoverReads(queryClient);
    });
    await read(latest - 199, latest);
    await waitFor(() => expect(view.container.querySelector('[data-version-row="1"]')).not.toBeNull());
    await read(null, latest + 1);
    await read(latest - 198, latest + 1);
    await waitFor(() => expect(Array.from(view.container.querySelectorAll("[data-version-row]"),
      row => Number(row.getAttribute("data-version-row")))).toEqual(versions(latest + 1)));
  }
});

test("the first deliverable list and review reads reflect a newer full index received while loading", async () => {
  const { data, index } = prepare();
  const calls = transport();
  function ReviewPanel() {
    const list = useTaskDeliverables("T1");
    const { review } = useDeliverableReviews("D1", 1, { task: "T1" });
    return <><p>{list.data?.[0]?.name}</p><p>{review.ngVerdicts[0]?.text}</p></>;
  }
  const at = "2026-10-10T12:00:00Z";
  const row = { id: "D1", name: "Updated list entry", note: "", updated_at: at, latest: 1, change: null,
    thumbnail: null, for_item: null, dropped_at: null, drop_reason: null, labels: [], parts: [] };
  const verdict = { seq: 2, kind: "ng", at, run_id: null, note: null, version: 1, preview: null,
    evidence: [], addressedBy: [], final: true, inEffect: true };
  const listCalls = () => calls.filter(({ url }) => url.includes("task=T1"));
  const reviewCalls = () => calls.filter(({ url }) => url.includes("checks=true"));
  const view = render(<TestWorkspace data={data}><ReviewPanel /></TestWorkspace>);
  await waitFor(() => expect(calls).toHaveLength(2));
  act(() => receiveFullIndex(queryClient, {
    ...index, rev: index.rev + 1, requiredPv: { ...index.requiredPv, view: { ...index.requiredPv.view, T1: projectionVersionSchema.parse(1) } },
  }));
  await act(async () => {
    listCalls()[0]!.answer([]);
    reviewCalls()[0]!.answer({ id: "D1", items: [] });
  });
  await waitFor(() => expect(calls).toHaveLength(4));
  await act(async () => {
    listCalls()[1]!.answer([row]);
    reviewCalls()[1]!.answer({ id: "D1", items: [{ task: "T1", item: "C1", text: "Updated review", verdicts: [verdict] }] });
  });
  await view.findByText("Updated list entry");
  await view.findByText("Updated review");
  view.rerender(<TestWorkspace data={data}>{null}</TestWorkspace>);
  view.rerender(<TestWorkspace data={data}><ReviewPanel /></TestWorkspace>);
  await view.findByText("Updated review");
  expect(calls).toHaveLength(4);
});

test("an embed keeps the writer's caption and opens the part it shows through the tab action", async () => {
  const calls = transport();
  const view = render(<TestWorkspace><DeliverableFrame deliverable="D1" version={2} part="phone" caption="Phone layout" size="inline" /></TestWorkspace>);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(view.getByText("Phone layout")).toBeTruthy();
  const part = (label: string) => ({ label, role: "whole", kind: "url", path: null, ref: `https://example.org/${label}` });
  await act(async () => calls[0]!.answer({
    latest: 2, deliverable: { id: "D1", name: "Visitor guide", note: "", task_id: "T1" },
    version: { turn: null, number: 2, based_on: 1, change: "Updated entrance", source: "person", created_at: "2026-10-10T12:00:00Z" },
    parts: [part("desktop"), part("phone")], preceding: 1, following: null, verdicts: [], addresses: [], run: null,
  }));
  await view.findByRole("button", { name: /open in (a )?tab.*Visitor guide/i });
  // The caption tells this frame from the others of the same deliverable; the version's note, the same in each, is left out.
  expect(view.getByText("Phone layout")).toBeTruthy();
  expect(view.queryByText("Updated entrance")).toBeNull();
  expect(view.queryByText("Visitor guide")).toBeNull();
  expect(view.queryByRole("button", { name: /version history/i })).toBeNull();
  fireEvent.click(document.querySelector("[data-frame-open]")!);
  expect(viewerTarget(useViewStore.getState().view!)).toEqual({ kind: "deliverable", id: "D1", version: 2, part: "phone" });
});

test("a pinned version refreshes its work summary until the producing Run ends", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const calls = transport();
    const run = { id: "R1", agent: "claude", modelId: "claude-sonnet-extended-context-preview", effort: "medium",
      startedAt: "2026-10-10T12:00:00Z", endedAt: null, tokens: null, conversation: { startedNew: true, compactions: 0 } };
    const data = {
      latest: 1, deliverable: { id: "D1", name: "Visitor guide", note: "", task_id: "T1" },
      version: { turn: null, number: 1, based_on: null, change: null, source: "run", created_at: "2026-10-10T12:00:00Z" },
      parts: [], preceding: null, following: null, verdicts: [], addresses: [], run,
    };
    const reads = () => calls.filter(call => call.url.includes("deliverable/get?id=D1&version=1"));
    const view = render(
      <TestWorkspace><DeliverableStage target={{ kind: "deliverable", id: "D1", version: 1 }} /></TestWorkspace>,
    );
    await waitFor(() => expect(reads()).toHaveLength(1));
    await act(async () => reads()[0]!.answer(data));
    fireEvent.click(await view.findByRole("button", { name: /creation info/i }));
    const info = view.container.querySelector("[data-production-meta]")!;
    expect(info.querySelector("[data-agent-effort]")?.textContent).toBe("(medium)");
    expect(info.textContent).toContain("Handed over to a new conversation");
    expect(info.textContent).toContain("Working");

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    await waitFor(() => expect(reads()).toHaveLength(2));
    await act(async () => reads()[1]!.answer({ ...data, run: { ...run, endedAt: "2026-10-10T12:05:00Z", tokens: 360_000 } }));
    await waitFor(() => expect(info.textContent).toContain("360k"));
    expect(info.textContent).not.toContain("Working");
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(reads()).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

test("a picture that cannot be read says which one and asks for it again", () => {
  const view = render(<AnnotatedImage src="/pictures/phone.png" alt="Phone layout" />);
  fireEvent.error(view.container.querySelector("img")!);
  expect(view.container.querySelector("img")).toBeNull();
  expect(view.getByText(/Phone layout/)).toBeTruthy();
  fireEvent.click(view.getByRole("button"));
  expect(view.container.querySelector("img")?.getAttribute("src")).toBe("/pictures/phone.png");
});

test("comparing a quoted document opens the phone sheet and shows deleted and added lines inline", async () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY }));
  const calls = transport();
  const part = { label: "guide", role: "whole", kind: "file", path: "guide.md", ref: null };
  useViewStore.getState().openTask("T1", { reader: true, whole: false });
  const view = render(<TestWorkspace><DeliverableFrame deliverable="D1" version={2} size="inline" /></TestWorkspace>);
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]!.answer({
    latest: 2, deliverable: { id: "D1", name: "Visitor guide", note: "", task_id: "T1" },
    version: { turn: null, number: 2, based_on: 1, change: null, source: "person", created_at: "2026-10-10T12:00:00Z" },
    parts: [part], preceding: 1, following: null, verdicts: [], addresses: [], run: null,
  }));
  await waitFor(() => expect(document.querySelector('[data-deliverable-modes] [data-seg="compare"]')).not.toBeNull());
  const compare = document.querySelector('[data-deliverable-modes] [data-seg="compare"]') as HTMLButtonElement;
  expect(compare.getAttribute("aria-current")).toBeNull();
  expect(useViewStore.getState().reader.whole).toBe(false);
  fireEvent.click(compare);
  expect(useViewStore.getState().reader.whole).toBe(true);
  const comparison = () => calls.find(c => c.url.includes("from="));
  await waitFor(() => expect(comparison()).toBeDefined());
  const diff = "--- before\n+++ after\n@@ -1 +1 @@\n-North entrance\n+West entrance\n";
  await act(async () => comparison()!.answer({
    id: "D1", from: 1, to: 2, summary: { changed: 1, added: 0, removed: 0, unchanged: 0 },
    parts: [{ label: part.label, status: "changed", from: part, to: part, diff }],
  }));
  await view.findByText("North");
  expect(view.getByText("West")).toBeTruthy();
  expect(view.getByText(/entrance/)).toBeTruthy();
});

test.each(["whole", "change"])("a quoted %s pair overrides the base and closes to the cited version and its findings", async role => {
  const calls = transport();
  const view = render(<TestWorkspace><DeliverableFrame deliverable="D1" version={4} against={2} size="inline" /></TestWorkspace>);
  const at = "2026-10-10T12:00:00Z";
  const link = (n: number) => ({ label: "guide", role, kind: "url", path: null, ref: `https://example.org/${n}` });
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]!.answer({
    latest: 5, deliverable: { id: "D1", name: "Visitor guide", note: "", task_id: "T1" },
    version: { turn: null, number: 4, based_on: 3, change: null, source: "person", created_at: at },
    parts: [link(4)], preceding: 3, following: 5,
    verdicts: [{ seq: 2, kind: "ng", role: "subject", final: true, inEffect: false }], addresses: [], run: null,
  }));
  const request = (key: string) => calls.find(c => new URL(c.url, "https://example.org").searchParams.has(key));
  await waitFor(() => expect(request("from") && request("checks")).toBeDefined());
  const params = new URL(request("from")!.url, "https://example.org").searchParams;
  expect([params.get("from"), params.get("to")]).toEqual(["2", "4"]);
  await act(async () => {
    request("from")!.answer({
      id: "D1", from: 2, to: 4, summary: { changed: 1, added: 0, removed: 0, unchanged: 0 },
      parts: [{ label: "guide", status: "changed", from: link(2), to: link(4), diff: null }],
    });
    request("checks")!.answer({
      id: "D1", items: [{
        task: "T1", item: "C1", text: "Map", verdicts: [2, 3, 4].map(version => ({
          kind: "ng", seq: version, version, note: `Missing gate ${version}`, at,
          preview: null, run_id: null, evidence: [], addressedBy: [],
          final: true, inEffect: version === 4,
        })),
      }],
    });
  });
  await view.findByText("Missing gate 2");
  expect(view.queryByText("Missing gate 3")).toBeNull();
  expect(view.getAllByRole("link").map(a => a.getAttribute("href"))).toEqual([link(2).ref, link(4).ref]);
  fireEvent.click(document.querySelector(`[data-deliverable-modes] [data-seg="${role}"]`)!);
  expect(view.queryByText("Missing gate 2")).toBeNull();
  expect(view.getByText("Missing gate 4")).toBeTruthy();
  expect(view.getByRole("link").getAttribute("href")).toEqual(link(4).ref);
});

test("an embed that cannot be read says so under its caption", async () => {
  const calls = transport();
  const view = render(<TestWorkspace><DeliverableFrame deliverable="D1" version={2} caption="Phone layout" size="inline" /></TestWorkspace>);
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]!.answer({ error: { code: "internal", message: "boom", retry: "later" } }, 500));
  await view.findByText("Could not load the deliverable");
  expect(view.getByText("Phone layout")).toBeTruthy();
  expect(view.getByRole("button")).toBeTruthy();
});

test("a comparison that cannot be read keeps the cited version in view", async () => {
  const calls = transport();
  const view = render(<TestWorkspace><DeliverableFrame deliverable="D1" version={4} against={2} size="inline" /></TestWorkspace>);
  const link = (n: number) => ({ label: "guide", role: "whole", kind: "url", path: null, ref: `https://example.org/${n}` });
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]!.answer({
    latest: 4, deliverable: { id: "D1", name: "Visitor guide", note: "", task_id: "T1" },
    version: { turn: null, number: 4, based_on: 3, change: null, source: "person", created_at: "2026-10-10T12:00:00Z" },
    parts: [link(4)], preceding: 3, following: null, verdicts: [], addresses: [], run: null,
  }));
  const request = (key: string) => calls.find(c => new URL(c.url, "https://example.org").searchParams.has(key));
  await waitFor(() => expect(request("from") && request("checks")).toBeDefined());
  await act(async () => {
    request("from")!.answer({ error: { code: "internal", message: "boom", retry: "later" } }, 500);
    request("checks")!.answer({ id: "D1", items: [] });
  });
  await view.findByText("Could not load the comparison with version 2");
  expect(view.getByRole("link").getAttribute("href")).toEqual(link(4).ref);
});

test("an embedded deliverable with change parts opens on change mode and carries the chosen mode when opened in a tab", async () => {
  const calls = transport();
  const whole = { label: "desktop", role: "whole" as const, kind: "file" as const, path: "desktop.png", ref: null };
  const change = {
    label: "header",
    role: "change" as const,
    kind: "file" as const,
    path: "header.png",
    ref: null,
    source_label: "desktop",
    area_x: 10,
    area_y: 20,
    area_w: 120,
    area_h: 60,
  };
  const view = render(<TestWorkspace><DeliverableFrame deliverable="D1" version={2} size="inline" /></TestWorkspace>);
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]!.answer({
    latest: 2, deliverable: { id: "D1", name: "Settings", note: "", task_id: "T1" },
    version: { turn: null, number: 2, based_on: 1, change: "Tightened spacing", source: "person", created_at: "2026-10-10T12:00:00Z" },
    parts: [whole, change], preceding: 1, following: null, verdicts: [], addresses: [], run: null,
  }));
  await waitFor(() => expect(document.querySelector('[data-deliverable-modes] [data-seg="change"]')?.getAttribute("aria-current")).toBe("true"));
  fireEvent.click(document.querySelector('[data-deliverable-modes] [data-seg="whole"]')!);
  expect(document.querySelector('[data-deliverable-modes] [data-seg="whole"]')?.getAttribute("aria-current")).toBe("true");
  fireEvent.click(document.querySelector("[data-frame-open]")!);
  expect(viewerTarget(useViewStore.getState().view!)).toEqual({ kind: "deliverable", id: "D1", version: 2, mode: "whole" });
});

test("a History still on its way shows only its placeholder, however long the view's read again takes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    const { value, data, index } = prepare();
    queryClient.removeQueries({ queryKey: resources.taskView(index.root, "T1").queryKey, exact: true });
    const calls = transport();
    const flush = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
    render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
    act(() => { vi.advanceTimersToNextFrame(); });
    await flush(0);
    await act(async () => calls.find(c => c.url.includes("task/view?"))!.answer(viewsOf(value)[0]));
    // The view is read again while History has not come: the placeholder says the wait, not the line over it.
    act(() => { void queryClient.invalidateQueries({ queryKey: resources.taskView(index.root, "T1").queryKey, exact: true }); });
    await flush(READING_SHOWN_AFTER_MS * 2);
    expect([...document.querySelectorAll("[data-reading-column] [data-skeleton]")].map(each => each.getAttribute("data-skeleton"))).toEqual(["reports"]);
    expect(document.querySelector("[data-reading-line]")).toBeNull();
  } finally { vi.useRealTimers(); }
});

function PhoneSheet() {
  return <Reader mode="sheet" inline={usePhoneReaderInline()} />;
}

test("on a phone, the line of a Task read again runs under its tab row while the details replace History", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    const { value, data, index } = prepare();
    queryClient.removeQueries({ queryKey: resources.taskView(index.root, "T1").queryKey, exact: true });
    const calls = transport();
    const flush = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
    act(() => useViewStore.getState().setReaderSummary(true));
    render(<TestWorkspace data={data}><PhoneSheet /></TestWorkspace>);
    act(() => { vi.advanceTimersToNextFrame(); });
    await flush(0);
    await act(async () => calls.find(c => c.url.includes("task/history?"))!.answer(page));
    await act(async () => calls.find(c => c.url.includes("task/view?"))!.answer(viewsOf(value)[0]));
    await flush(0);
    act(() => { void queryClient.invalidateQueries({ queryKey: resources.taskView(index.root, "T1").queryKey, exact: true }); });
    await flush(READING_SHOWN_AFTER_MS * 2);
    // Under the details it would cut across what they show; the tab row ends the head, as over History.
    expect(document.querySelector("[data-phone-reading] [data-phone-nav] > [data-reading-line]")).not.toBeNull();
    expect(document.querySelectorAll("[data-reading-line]")).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

test("a Task opened with nothing held is drawn once, when its view and its History are both here", async () => {
  const { value, data, index } = prepare();
  queryClient.removeQueries({ queryKey: resources.taskView(index.root, "T1").queryKey, exact: true });
  const calls = transport();
  act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
  render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  await waitFor(() => expect(calls.filter(c => /task\/(view|history)\?/.test(c.url))).toHaveLength(2));
  await act(async () => calls.find(c => c.url.includes("task/history?"))!.answer(page));
  // History came first: drawn now, what the view adds would move it.
  await waitFor(() => expect(document.querySelectorAll("[data-reading-column] [data-skeleton]")).toHaveLength(1));
  expect(document.querySelector("[data-report-key]")).toBeNull();
  await act(async () => calls.find(c => c.url.includes("task/view?"))!.answer(viewsOf(value)[0]));
  await waitFor(() => expect(document.querySelector('[data-report-key="log:T1:known"]')).not.toBeNull());
});

test("a Task whose view cannot be read still shows its History", async () => {
  const { data, index } = prepare();
  queryClient.removeQueries({ queryKey: resources.taskView(index.root, "T1").queryKey, exact: true });
  const calls = transport();
  act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
  render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  await waitFor(() => expect(calls.filter(c => /task\/(view|history)\?/.test(c.url))).toHaveLength(2));
  await act(async () => calls.find(c => c.url.includes("task/history?"))!.answer(page));
  await act(async () => calls.find(c => c.url.includes("task/view?"))!.answer({ error: { code: "operation_failed", message: "Read failed" } }, 400));
  await waitFor(() => expect(document.querySelector('[data-report-key="log:T1:known"]')).not.toBeNull());
});

test("Retry stays busy until the first Context read finishes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const { value, data, index } = prepare();
    queryClient.removeQueries({ queryKey: resources.taskView(index.root, "T1").queryKey, exact: true });
    const calls = transport();
    const viewCalls = () => calls.filter(call => call.url.includes("task/view?"));
    const flush = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "about" }));
    const { getByRole, queryByRole } = within(render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>).container);
    await flush(25);
    expect(viewCalls()).toHaveLength(1);
    await act(async () => viewCalls()[0]!.answer({ error: { code: "operation_failed", message: "Read failed" } }, 400));
    await flush(25);
    const retry = getByRole("button", { name: "Retry" });
    fireEvent.click(retry);
    await flush(1_200);
    expect(viewCalls()).toHaveLength(2);
    expect(getByRole("button", { name: "Retry" }).getAttribute("aria-disabled")).toBe("true");
    expect(document.querySelector("[data-task-about]")).toBeNull();

    await act(async () => viewCalls()[1]!.answer(viewsOf(value)[0]));
    await flush(25);
    expect(queryByRole("button", { name: "Retry" })).toBeNull();
    expect(document.querySelector("[data-task-about]")).not.toBeNull();
  } finally { vi.useRealTimers(); }
});

test("Context does not load History or its checklist", async () => {
  const { data } = prepare(), calls = transport();
  act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "about" }));
  render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(calls.filter(c => /task\/(history|checklist)\?/.test(c.url))).toHaveLength(0);
});

test("only the missing history range waits, and a failed revalidation preserves the known report DOM", async () => {
  const { data, index } = prepare(), calls = transport();
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  // Nothing of History is held yet: one placeholder stands for all of it.
  await waitFor(() => expect(document.querySelector('[data-skeleton="reports"]')).not.toBeNull());
  await act(async () => calls[0]!.answer(page));
  await waitFor(() => expect(document.querySelector('[data-skeleton="reports"]')).toBeNull());
  const row = document.querySelector('[data-report-key="log:T1:known"]');
  expect(row).not.toBeNull();
  act(() => { void queryClient.invalidateQueries({ queryKey: resources.history(index.root, "T1").queryKey, exact: true }); });
  await waitFor(() => expect(calls).toHaveLength(2));
  await act(async () => calls[1]!.answer({ error: { code: "not_found", message: "Read failed" } }, 404));
  await waitFor(() => expect(queryClient.getQueryState(resources.history(index.root, "T1").queryKey)?.status).toBe("error"));
  expect(row!.isConnected).toBe(true);
  const history = queryClient.getQueryCache().find({ queryKey: resources.history(index.root, 'T1').queryKey, exact: true })!;
  expect(assessRead(queryClient, history)).toMatchObject({ state: 'unverified', display: true, project: false });
  expect(document.querySelector('[data-report-key="log:T1:known"]')).toBe(row);
  expect(document.querySelector('[data-skeleton="reportLines"]')).toBeNull();
  expect(document.querySelector('[data-skeleton="reports"]')).toBeNull();
});

for (const gate of ['refused', 'foreign-generation'] as const) test(`retained obsolete reader does not expose ${gate} History through ReportFeed`, async () => {
  const { data, index } = prepare(), calls = transport();
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]!.answer(page));
  await waitFor(() => expect(document.querySelector('[data-report-key="log:T1:known"]')).not.toBeNull());
  const history = queryClient.getQueryCache().find({ queryKey: resources.history(index.root, 'T1').queryKey, exact: true })!;
  act(() => {
    if (gate === 'refused') refuseRead(history, queryClient.getQueryData(indexKey));
    else recordReadProof(history, { ...getReadProof(history)!, generation: 'other-generation' });
    history.setState({ isInvalidated: true });
  });
  await waitFor(() => expect(document.querySelector('[data-report-key="log:T1:known"]')).toBeNull());
  expect(history.state.data).toBeDefined(); // It was denied by the Owner, not made absent to make the check pass.
  expect(assessRead(queryClient, history)).toMatchObject({ display: false, project: false, persist: false });
});
