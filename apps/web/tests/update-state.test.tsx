// What the update's presses send to the release Owner (its one-confirmation update API). A new update is
// confirmed once with its review's three values; an operation already started is resumed with the same three values;
// one that needs attention goes on only as the review resumes it; nothing is sent from a review that is not ready.
import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { startI18n } from "@alpacawork/i18n";

const calls = vi.hoisted(() => ({ requests: [] as { path: string; data?: unknown; opId?: string; basis?: unknown }[],
  confirmFail: null as unknown, reviews: {} as Record<string, unknown>, reviewFail: null as unknown, status: { kind: "unmanaged" } as unknown }));
vi.mock("../src/data/client", async (original) => {
  const real = await original<typeof import("../src/data/client")>();
  return { ...real, createApi: () => ({ request: async (path: string, _schema: unknown, _signal?: unknown, data?: unknown, opId?: string, basis?: unknown) => {
    calls.requests.push({ path, data, opId, basis });
    if (["update/status", "update/automatic", "update/check"].includes(path)) return calls.status;
    if (path.startsWith("update/review")) { if (calls.reviewFail) throw calls.reviewFail; return calls.reviews[path]; }
    if (path === "update/confirm" && calls.confirmFail) throw calls.confirmFail;
    return { opId: (data as { opId: string }).opId, terminal: null };
  } }) };
});
vi.mock("../src/data/connection", async (original) => ({ ...await original<typeof import("../src/data/connection")>(), workspaceWriteBasis: () => ({ kind: "workspace" }) }));
const failures = vi.hoisted(() => [] as unknown[]);
vi.mock("../src/lib/notify", async (original) => {
  const real = await original<typeof import("../src/lib/notify")>();
  return { ...real, notify: { ...real.notify, failure: (error: unknown) => { failures.push(error); } } };
});
import { approveStart, continueUpdate, checkForUpdate, pressUpdate, retryUpdate, setAutomaticUpdate, updateStatusQuery, useUpdateLocal, useWaitingForUpdate } from "../src/features/update/update-state";
import { renderHook } from "@testing-library/react";
import { ApiError } from "../src/data/client";
import { useConnection } from "../src/data/connection";
import { queryClient } from "../src/data/query-client";
import { receiveFullIndex } from "../src/data/resources";
import { indexOf, tree } from "./fixtures";

beforeAll(() => startI18n());
const d = (c: string) => c.repeat(64);
const OP = "4f9c2c1e-8a8b-4a43-9a4d-6f1d2f0b9c11", OTHER = "7d0c5f1e-0a8b-4a43-9a4d-6f1d2f0b9c22";
const ready = (extra: object = {}) => ({ kind: "ready", candidateId: "c1", version: "0.10.0", reviewDigest: d("a"), skills: ["alpacawork"], automatic: false, confirmationRequired: true, resume: null, ...extra });
const resume = { opId: OP, candidateId: "c1", reviewDigest: d("a") };
const available = { kind: "available", candidateId: "c1", version: "0.10.0", runs: 2, requiresNoRuns: false } as const;
const failed = { kind: "failed", candidateId: "c1", version: "0.10.0", category: "other" } as const;
const attention = { kind: "attention", opId: OP, version: "0.10.0" } as const;
const confirmed = () => calls.requests.filter((each) => each.path === "update/confirm").map((each) => each.data);
beforeEach(() => {
  calls.requests = []; calls.reviewFail = null; calls.confirmFail = null; calls.status = { kind: "unmanaged" }; failures.length = 0;
  calls.reviews = { "update/review?candidateId=c1": ready(), "update/review": { kind: "unavailable" } };
  queryClient.clear(); receiveFullIndex(queryClient, indexOf(tree()));
  useUpdateLocal.setState({ confirm: null, sending: false, automatic: null });
});

test("the button reads the review first and opens the one confirmation; nothing is confirmed before the person says so", async () => {
  await pressUpdate(available);
  expect(confirmed()).toEqual([]);
  expect(useUpdateLocal.getState().confirm).toMatchObject({ version: "0.10.0", runs: 2, request: { candidateId: "c1", reviewDigest: d("a") } });
});

test("Update confirms that review's three values as a new operation with the write basis", async () => {
  await pressUpdate(available);
  await approveStart(useUpdateLocal.getState().confirm!);
  const [sent] = calls.requests.filter((each) => each.path === "update/confirm");
  expect(sent!.data).toEqual({ opId: expect.any(String), candidateId: "c1", reviewDigest: d("a") });
  expect((sent!.data as { opId: string }).opId).not.toBe(OP);
  expect(sent!.basis).toEqual({ kind: "workspace" });
});

test("automatic updates on: a new update starts immediately", async () => {
  calls.reviews["update/review?candidateId=c1"] = ready({ automatic: true, confirmationRequired: false });
  await pressUpdate(available);
  expect(useUpdateLocal.getState().confirm).toBeNull();
  expect(confirmed()).toEqual([{ opId: expect.any(String), candidateId: "c1", reviewDigest: d("a") }]);
});

test("a retry resends the operation the release still holds with its same three values; no confirmation asked", async () => {
  calls.reviews["update/review?candidateId=c1"] = ready({ resume, confirmationRequired: false });
  await retryUpdate(failed);
  expect(useUpdateLocal.getState().confirm).toBeNull();
  expect(confirmed()).toEqual([resume]);
});

test("a retry with no operation held asks again, like a new update", async () => {
  await retryUpdate(failed);
  expect(confirmed()).toEqual([]);
  expect(useUpdateLocal.getState().confirm).toMatchObject({ runs: 0, request: { candidateId: "c1" } });
});

test("a review that is not ready confirms nothing and says it cannot start now", async () => {
  calls.reviews["update/review?candidateId=c1"] = { kind: "unavailable" };
  await pressUpdate(available);
  expect(confirmed()).toEqual([]);
  expect(useUpdateLocal.getState().confirm).toBeNull();
  expect((failures[0] as ApiError).retry).toBe("later");
});

test("needing attention: Continue resumes the operation the review names, with its same three values", async () => {
  calls.reviews["update/review"] = ready({ resume, confirmationRequired: false });
  await continueUpdate(attention);
  expect(confirmed()).toEqual([resume]);
});

test("needing attention, the review resumes nothing or another operation: nothing is sent, it says it cannot go on now", async () => {
  await continueUpdate(attention);
  calls.reviews["update/review"] = ready({ resume: { ...resume, opId: OTHER } });
  await continueUpdate(attention);
  expect(confirmed()).toEqual([]);
  expect(failures.map((each) => (each as ApiError).retry)).toEqual(["later", "later"]);
});

test("a confirmation read in another workspace is closed unsent", async () => {
  await pressUpdate(available);
  const shown = useUpdateLocal.getState().confirm!;
  receiveFullIndex(queryClient, { ...indexOf(tree()), root: "/other-workspace", generation: "other-generation" });
  await approveStart(shown);
  expect(confirmed()).toEqual([]);
  expect((failures[0] as ApiError).retry).toBe("reread");
});

test("reads cleared and rebuilt at the same workspace: an older confirmation is closed unsent", async () => {
  await pressUpdate(available);
  const shown = useUpdateLocal.getState().confirm!;
  queryClient.clear(); receiveFullIndex(queryClient, indexOf(tree()));
  await approveStart(shown);
  expect(confirmed()).toEqual([]);
});

test("the workspace changing while the review is read: no confirmation opens, nothing is sent", async () => {
  let resolve!: (value: unknown) => void;
  calls.reviews["update/review?candidateId=c1"] = new Promise((r) => { resolve = r; });
  const reading = pressUpdate(available);
  receiveFullIndex(queryClient, { ...indexOf(tree()), root: "/other-workspace", generation: "new-generation" });
  resolve(ready());
  await reading;
  expect(useUpdateLocal.getState().confirm).toBeNull();
  expect(confirmed()).toEqual([]);
});

test("a second press while the first is answered sends nothing more", async () => {
  calls.reviews["update/review?candidateId=c1"] = ready({ automatic: true, confirmationRequired: false });
  await Promise.all([pressUpdate(available), pressUpdate(available)]);
  expect(confirmed()).toHaveLength(1);
});

test("after a press the status is followed closely for a while, even while it still reads as before", async () => {
  const interval = () => (updateStatusQuery.refetchInterval as (query: unknown) => number)({ state: { data: { kind: "managed", phase: failed } } });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.now() + 600_000); // past any press of an earlier test
    const before = interval();
    calls.reviews["update/review?candidateId=c1"] = ready({ resume, confirmationRequired: false });
    await retryUpdate(failed);
    expect([before, interval()]).toEqual([10 * 60_000, 3_000]);
    vi.setSystemTime(Date.now() + 61_000);
    expect(interval()).toBe(10 * 60_000);
  } finally { vi.useRealTimers(); }
});

test("while a page that only waits for the update is shown, a stopped update is read every 3 s; 30 s otherwise", async () => {
  const interval = () => (updateStatusQuery.refetchInterval as (query: unknown) => number)({ state: { data: { kind: "managed", phase: attention } } });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.now() + 1_200_000);
    const before = interval();
    const page = renderHook(() => useWaitingForUpdate());
    const during = interval();
    page.unmount();
    expect([before, during, interval()]).toEqual([30_000, 3_000, 30_000]);
  } finally { vi.useRealTimers(); }
});

test("staged updates without run constraints use the regular interval and do not poll in background", () => {
  const interval = (data: object) => (updateStatusQuery.refetchInterval as (query: unknown) => number)({ state: { data: { kind: "managed", phase: data } } });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.now() + 1_800_000);
    const staged = { ...available, kind: "ready", requiresNoRuns: true, overdue: false };
    expect(interval({ ...available, runs: 0, requiresNoRuns: true })).toBe(30_000);
    expect(interval({ ...staged, runs: 2 })).toBe(30_000);
    expect(interval({ ...staged, runs: 0 })).toBe(30_000);
    expect(interval({ ...staged, requiresNoRuns: false })).toBe(600_000);
    expect(updateStatusQuery.refetchIntervalInBackground).toBe(false);
  } finally { vi.useRealTimers(); }
});

test("a staged automatic operation still asks for confirmation after automatic updates are turned off", async () => {
  calls.reviews["update/review?candidateId=c1"] = ready({ resume });
  await pressUpdate({ ...available, kind: "ready", overdue: false });
  expect(confirmed()).toEqual([]);
  await approveStart(useUpdateLocal.getState().confirm!);
  expect(confirmed()).toEqual([resume]);
});

test("the automatic toggle and check publish their status with a workspace write basis", async () => {
  useConnection.setState({ state: "live" });
  calls.status = { kind: "managed", automatic: true, phase: { kind: "preparing", version: "0.10.0" }, checkOverdue: true, checkedAt: null, completion: null };
  await setAutomaticUpdate(true);
  expect(queryClient.getQueryData(updateStatusQuery.queryKey)).toEqual(calls.status);
  calls.status = { kind: "managed", automatic: true, phase: { kind: "current" }, checkOverdue: false, checkedAt: null, completion: null };
  await Promise.all([checkForUpdate(), checkForUpdate()]);
  expect(queryClient.getQueryData(updateStatusQuery.queryKey)).toEqual(calls.status);
  expect(calls.requests).toEqual([
    { path: "update/automatic", data: { enabled: true }, opId: expect.any(String), basis: { kind: "workspace" } },
    { path: "update/check", data: {}, opId: expect.any(String), basis: { kind: "workspace" } },
  ]);
});

test("automatic updates switched while another press is answered, or over a choice not saved yet, save the last choice", async () => {
  useConnection.setState({ state: "live" });
  const sent = () => calls.requests.filter(({ path }) => path === "update/automatic").map(({ data }) => data);
  useUpdateLocal.setState({ sending: true });
  const saving = setAutomaticUpdate(true);
  void setAutomaticUpdate(false);
  void setAutomaticUpdate(true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect([useUpdateLocal.getState().automatic, sent()]).toEqual([true, []]);
  useUpdateLocal.setState({ sending: false });
  // Changed again once that one is on its way: it follows.
  await vi.waitFor(() => expect(sent()).toEqual([{ enabled: true }]));
  void setAutomaticUpdate(false);
  await saving;
  await vi.waitFor(() => expect([useUpdateLocal.getState().automatic, sent()]).toEqual([null, [{ enabled: true }, { enabled: false }]]));
});
