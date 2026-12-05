import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { WEB_BUILD_META } from "@alpacawork/contract/control";
import { draftKey, draftStorageUnavailable, useDraftStore } from "@/features/forms/draft-store";
import { connectionChangeWarning, reloadByRequest, reloadForVersion, useReloadWhenUpdated } from "@/features/update/update-state";
import { useReloadHolds } from "@/features/update/reload-holds";
import { useToasts } from "@/lib/notify";
import { intentKey, useWriteIntentStore } from "@/data/write-intent";

afterEach(() => {
  cleanup();
  useReloadHolds.setState({ holds: new Set() });
  useDraftStore.setState({ unavailable: false, entries: {} });
  useWriteIntentStore.setState({ unavailable: false, entries: {} });
  document.querySelector(`meta[name="${WEB_BUILD_META}"]`)?.remove();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("an old page can only start one initial reload per build, even after another build appears", () => {
  vi.spyOn(Date, "now").mockReturnValue(0);
  const reload = vi.fn();
  expect(reloadForVersion("build:next", reload)).toBe(true);
  vi.mocked(Date.now).mockReturnValue(120_000);
  expect(reloadForVersion("build:next", reload)).toBe(false);
  expect(reloadForVersion("build:later", reload)).toBe(true);
  expect(reloadForVersion("build:next", reload)).toBe(false);
  expect(reload).toHaveBeenCalledTimes(2);
});

test("a tab without writable session storage leaves the reload to the user", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage unavailable"); });
  const reload = vi.fn();
  expect(reloadForVersion("build:next", reload)).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});

const openOldBuild = (serverBuild: string | null = "new") => {
  const page = document.createElement("meta");
  page.name = WEB_BUILD_META;
  page.content = "old";
  document.head.append(page);
  return renderHook(({ build }: { build: string | null }) =>
    useReloadWhenUpdated({ serverBuild: build, status: { kind: "none" }, incompatible: false, held: false }),
  { initialProps: { build: serverBuild } });
};

test("a new build waits for the unsaved form to finish before attempting a reload", () => {
  const { hold } = useReloadHolds.getState();
  hold("form", true);
  const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Stop at the reload attempt"); });

  openOldBuild();
  expect(storage).not.toHaveBeenCalled();
  act(() => hold("form", false));
  expect(storage).toHaveBeenCalledExactlyOnceWith("alpacawork:reload-attempt:build:new", "initial-reload");
});

test("a draft storage fault prevents reload even when the reload marker could still be stored", () => {
  draftStorageUnavailable();
  const storage = vi.spyOn(Storage.prototype, "setItem");
  openOldBuild();
  expect(storage).not.toHaveBeenCalled();
});

test("manual recovery persists after a failed check without probing the same build on reconnect", async () => {
  vi.useFakeTimers();
  sessionStorage.setItem("alpacawork:reload-attempt:build:new", "initial-reload");
  const fetch = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const { rerender } = openOldBuild();
  const reloadNotice = () => useToasts.getState().toasts.find(({ id }) => id === "browser-reload-required");
  await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(reloadNotice()).toMatchObject({ stays: true, action: expect.anything() });

  rerender({ build: null });
  rerender({ build: "new" });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(reloadNotice()).toBeDefined();
  rerender({ build: "old" });
  expect(reloadNotice()).toBeUndefined();
});

test.each(["reconnection", "editing"])("%s between checks does not reset the build's probe budget", async (interruption) => {
  vi.useFakeTimers();
  sessionStorage.setItem("alpacawork:reload-attempt:build:new", "initial-reload");
  const fetch = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const { rerender } = openOldBuild();
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(fetch).toHaveBeenCalledOnce();

  if (interruption === "reconnection") {
    rerender({ build: null });
    rerender({ build: "new" });
  } else {
    act(() => useReloadHolds.getState().hold("form", true));
    act(() => useReloadHolds.getState().hold("form", false));
  }
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(useToasts.getState().toasts.find(({ id }) => id === "browser-reload-required")).toBeDefined();
});

test("a manual reload checks current work at the moment it is requested", () => {
  const reload = vi.fn();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  useReloadHolds.getState().hold("attachment", true);
  reloadByRequest(reload);
  expect(confirm).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  reloadByRequest(reload);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(reload).toHaveBeenCalledOnce();
  useReloadHolds.getState().hold("attachment", false);
  reloadByRequest(reload);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(reload).toHaveBeenCalledTimes(2);
});

test("changing the connection warns about drafts that survive an ordinary reload", () => {
  const key = draftKey("/workspace", "coordinator", null);
  useDraftStore.setState({ entries: { [key]: { status: "editing", values: { phase: "composing" } } } });
  expect(connectionChangeWarning()).not.toBe("");

  useDraftStore.setState({ entries: { [key]: { status: "editing", values: { phase: "prepared" } } } });
  expect(connectionChangeWarning()).toBe("");
});

test.each(["cancelled", "refused", "conflict"] as const)("a connection change warns about input retained by a %s write", status => {
  const key = intentKey("/workspace", "report", "T1");
  const entry = {
    status, at: "2026-01-01T00:00:00Z", attempt: "attempt", operationId: "operation",
    transport: "receipt" as const, payload: { state: "doing" }, draft: { description: "Unsent report" },
  };
  useWriteIntentStore.setState({ entries: { [key]: entry } });
  expect(connectionChangeWarning()).not.toBe("");
});
