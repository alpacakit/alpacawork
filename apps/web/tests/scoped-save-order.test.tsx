import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ScopedSettingChanges, ScopedSettingsResult } from "@alpacawork/contract";
import { useConnection } from "../src/data/connection";
import { queryClient } from "../src/data/query-client";
import { useSaveScopedSettings, useSaveWorkspaceSettings, useScopedSettings, useWorkspaceValue } from "../src/data/scoped-settings";
import { screenData, TestWorkspace } from "./fixtures";
import { scopedAnswer, scopedServer } from "./scoped-fixture";
import { useReloadHolds } from "../src/features/update/reload-holds";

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

test("changes asked for while the connection is being opened are shown as made after their page is left, and sent in order", async () => {
  const server = scopedServer();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => server.reply(url, init)!);
  const wrapper = ({ children }: { children: ReactNode }) => <TestWorkspace>{children}</TestWorkspace>;
  const page = () => renderHook(() => { const { data } = useScopedSettings(null); return { data, value: useWorkspaceValue(data), save: useSaveWorkspaceSettings(data) }; }, { wrapper });
  const first = page();
  await waitFor(() => expect(first.result.current.data?.revision).toBe(0));
  act(() => useConnection.setState({ state: "connecting" }));
  const ask = (at: typeof first, values: ScopedSettingChanges) => act(() => at.result.current.save.mutate({ values }));
  ask(first, { [LIMIT]: 33 });
  ask(first, { "push.done": false });
  first.unmount();
  const again = page();
  // Made over the one still waiting, it replaces what that one saves.
  ask(again, { [LIMIT]: 44 });
  await waitFor(() => expect([again.result.current.value(LIMIT), again.result.current.value("push.done")]).toEqual([44, false]));
  expect([server.sets, [...useReloadHolds.getState().holds]]).toEqual([[], ["workspace-settings"]]);
  act(() => useConnection.setState({ state: "live" }));
  await waitFor(() => expect(server.sets.map(({ values }) => values)).toEqual([{ [LIMIT]: 33 }, { "push.done": false }, { [LIMIT]: 44 }]));
  await waitFor(() => expect(useReloadHolds.getState().holds.size).toBe(0));
  expect(again.result.current.value(LIMIT)).toBe(44);
});

/** A page of the workspace's settings, and `elsewhere`: a save made by another screen. */
async function workspacePage() {
  const server = scopedServer();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => server.reply(url, init)!);
  let data = screenData();
  const wrapper = ({ children }: { children: ReactNode }) => <TestWorkspace data={data}>{children}</TestWorkspace>;
  const { result, rerender } = renderHook(() => { const { data } = useScopedSettings(null); return { data, value: useWorkspaceValue(data), save: useSaveWorkspaceSettings(data) }; }, { wrapper });
  await waitFor(() => expect(result.current.data?.revision).toBe(0));
  return { server, result, ask: (values: ScopedSettingChanges) => act(() => result.current.save.mutate({ values })),
    elsewhere: (values: ScopedSettingChanges) => {
      server.reply("/api/commands/scoped-settings/set", { body: JSON.stringify({ expectedRevision: 0, values }) });
      data = { ...data, info: { ...data.info, scopedSettingsRevisions: { global: 1 } } };
      rerender();
    } };
}

test.each([
  ["a switch pressed twice", { "push.review": false }, { "push.review": true }, { "push.review": false }],
  ["a limit typed twice, the first as it was set elsewhere", { [LIMIT]: 7 }, { [LIMIT]: 9 }, { [LIMIT]: 7 }],
])("%s while the connection is being opened does not replace what was saved elsewhere meanwhile", async (_name, once, again, other) => {
  const { server, result, ask, elsewhere } = await workspacePage();
  act(() => useConnection.setState({ state: "connecting" }));
  ask(once);
  ask(again);
  elsewhere(other);
  act(() => useConnection.setState({ state: "live" }));
  await waitFor(() => expect(result.current.save.isError).toBe(true));
  expect(server.sets.map(({ values }) => values)).toEqual([other]);
  const key = Object.keys(other)[0] as keyof typeof other;
  await waitFor(() => expect(result.current.value(key)).toBe(other[key]));
});

test("a change made over one whose save failed replaces what that one was made over", async () => {
  const { server, result, ask } = await workspacePage();
  const answer = vi.mocked(globalThis.fetch).getMockImplementation()!;
  let failed = false;
  vi.mocked(globalThis.fetch).mockImplementation((url, init) => {
    if (failed || !String(url).includes("scoped-settings/set")) return answer(url, init);
    failed = true;
    return Promise.resolve(Response.json({}, { status: 500 }));
  });
  ask({ [LIMIT]: 7 });
  ask({ [LIMIT]: 9 });
  await waitFor(() => expect(server.sets.map(({ values }) => values)).toEqual([{ [LIMIT]: 9 }]));
  await waitFor(() => expect(result.current.save.isSuccess).toBe(true));
  expect(failed).toBe(true);
});
