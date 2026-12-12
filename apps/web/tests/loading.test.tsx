import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Loadable } from "../src/components/ui/loadable";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

test("initial skeleton waits 150ms and gives way the moment the data arrives", async () => {
  vi.useFakeTimers();
  const pending = { data: undefined as string | undefined, isPending: true, isError: false,
    isFetching: true, error: null, refetch: vi.fn() };
  const view = (query: typeof pending) => <Loadable query={query} skeleton={<span>Loading rows</span>}
    empty={<span>Empty</span>}>{data => <span>{data}</span>}</Loadable>;
  const mounted = render(view(pending));
  await act(async () => vi.advanceTimersByTimeAsync(149));
  expect(screen.queryByText("Loading rows")).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText("Loading rows")).toBeTruthy();
  mounted.rerender(view({ ...pending, data: "Ready", isPending: false, isFetching: false }));
  expect(screen.getByText("Ready")).toBeTruthy();
  expect(screen.queryByText("Loading rows")).toBeNull();
  // Waiting again (another task's read) starts the 150ms afresh, not from the skeleton already shown.
  mounted.rerender(view(pending));
  expect(screen.queryByText("Loading rows")).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(150));
  expect(screen.getByText("Loading rows")).toBeTruthy();
});
