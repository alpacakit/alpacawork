import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { ReportFeed } from "../src/features/reader/ReportFeed";
import { queryClient } from "../src/data/query-client";
import { indexKey, resources } from "../src/data/resources";
import { dto, historyFixture, indexOf, screenData, TestWorkspace, tree } from "./fixtures";

// A deferred render that never ends, as under a stream of live updates that each begin it again: a value deferred from
// an initial one stays at that initial one.
vi.mock("react", async (actual) => {
  const react = await actual<typeof import("react")>();
  return { ...react, useDeferredValue: <T,>(value: T, initial?: T) => (initial === undefined ? value : initial) };
});

beforeAll(() => startI18n());
afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); vi.restoreAllMocks(); });

test("an opened feed shows History within a second after its read even while its deferred render never ends", async () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events: [], nextBefore: null }], pageParams: [null] } as never);
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector('[data-report-feed] [data-skeleton="reports"]')).not.toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  // The drawn feed says whether History is still being read; the placeholder it stood in for is gone.
  expect(document.querySelector("[data-report-feed][data-history-exhausted]")).not.toBeNull();
  expect(document.querySelector('[data-skeleton="reports"]')).toBeNull();
});

test("a long single turn shows its newest records before drawing the rest", async () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  const events = historyFixture(Array.from({ length: 50 }, (_, index) => ({
    id: `L${index}`,
    kind: "comment",
    at: new Date(Date.UTC(2026, 8, 24, 10, 0, 50 - index)).toISOString(),
    title: `Record ${index}`,
    turn: { key: "long-turn", part: "notice" },
  })));
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events, nextBefore: null }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);

  const row = (id: string) => document.querySelector(`[data-report-key="log:T1:${id}"]`);
  // Advance in small increments so the first draw and the frame that yields to it stay separate.
  for (let elapsed = 0; !row("L0") && elapsed < 1000; elapsed += 5) {
    await act(() => vi.advanceTimersByTimeAsync(5));
  }
  expect(row("L0")).not.toBeNull();
  expect(row("L49")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(row("L49")).not.toBeNull();
});
