import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ScopedSettingsResult } from "@alpacawork/contract";
import { useConnection } from "../src/data/connection";
import { queryClient } from "../src/data/query-client";
import { useSaveScopedSettings, useSaveWorkspaceSettings, useScopedSettings } from "../src/data/scoped-settings";
import { screenData, TestWorkspace } from "./fixtures";
import { scopedAnswer } from "./scoped-fixture";

const LIMIT = "limits.run_minutes";
beforeEach(() => { queryClient.clear(); useConnection.setState({ state: "live", offline: false }); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test.each([
  ["the scope itself", null, { global: 2 }, 2],
  ["the scope above it", "P100", { P100: 1, global: 1 }, 1],
] as const)("a save answered late does not cover what was read after a newer change of %s", async (_name, project, revisions, revision) => {
  let current: ScopedSettingsResult = scopedAnswer(project), answerSave!: (response: Response) => void;
  vi.spyOn(globalThis, "fetch").mockImplementation((url) => String(url).includes("scoped-settings/set")
    ? new Promise((resolve) => { answerSave = resolve; }) : Promise.resolve(Response.json(current)));
  let data = screenData();
  const wrapper = ({ children }: { children: ReactNode }) => <TestWorkspace data={data}>{children}</TestWorkspace>;
  const { result, rerender } = renderHook(() => ({ read: useScopedSettings(project), save: useSaveScopedSettings() }), { wrapper });
  await waitFor(() => expect(result.current.read.data?.revision).toBe(0));

  const saving = result.current.save({ project, expectedRevision: 0, values: { [LIMIT]: 33 } }, crypto.randomUUID());
  await waitFor(() => expect(answerSave).toBeTypeOf("function"));
  current = scopedAnswer(project, { [LIMIT]: 34 }, revision);
  data = { ...data, info: { ...data.info, scopedSettingsRevisions: revisions } };
  rerender();
  await waitFor(() => expect(result.current.read.data?.settings[LIMIT]?.effective).toBe(34));
  await act(async () => { answerSave(Response.json(scopedAnswer(project, { [LIMIT]: 33 }, 1))); await saving; });
  // The cache tells its readers in a later task.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(result.current.read.data?.settings[LIMIT]?.effective).toBe(34);
});

test.each([["the same value", LIMIT, 0], ["another value", "limits.automatic_per_placement", 1]] as const)(
  "a workspace change waits for the connection being opened; %s changed elsewhere meanwhile decides whether it is sent", async (_name, moved, sends) => {
  let current = scopedAnswer(null);
  const sent: unknown[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
    if (!String(url).includes("scoped-settings/set")) return Promise.resolve(Response.json(current));
    const body = JSON.parse(String(init?.body)); sent.push(body);
    return Promise.resolve(Response.json(scopedAnswer(null, body.values, 2)));
  });
  let data = screenData();
  const wrapper = ({ children }: { children: ReactNode }) => <TestWorkspace data={data}>{children}</TestWorkspace>;
  const { result, rerender } = renderHook(() => { const read = useScopedSettings(null); return { read, save: useSaveWorkspaceSettings(read.data) }; }, { wrapper });
  await waitFor(() => expect(result.current.read.data?.revision).toBe(0));

  act(() => useConnection.setState({ state: "connecting" }));
  act(() => result.current.save.mutate({ values: { [LIMIT]: 33 } }));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect([result.current.save.isPending, sent]).toEqual([true, []]);
  current = scopedAnswer(null, { [moved]: 34 }, 1);
  data = { ...data, info: { ...data.info, scopedSettingsRevisions: { global: 1 } } };
  rerender();
  act(() => useConnection.setState({ state: "live" }));
  await waitFor(() => expect(result.current.save.isPending).toBe(false));
  expect(sent).toEqual(sends ? [{ expectedRevision: 1, values: { [LIMIT]: 33 } }] : []);
  expect(result.current.save.isError).toBe(!sends);
});
