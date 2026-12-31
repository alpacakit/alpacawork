import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { WEB_BUILD_META } from "@alpacawork/contract/control";
import { draftKey, draftStorageUnavailable, outgoingSlot, useDraftStore } from "@/features/forms/draft-store";
import { desktopWorkAtRisk, reloadByRequest, reloadForVersion, useReloadWhenUpdated } from "@/features/update/update-state";
import { hasWorkAtRisk, useHoldRecentInput, useReloadHolds } from "@/features/update/reload-holds";
import { useToasts } from "@/lib/notify";
import { desktopBridge } from "./desktop-shell-fixture";

afterEach(() => {
  cleanup();
  useReloadHolds.setState({ holds: new Set() });
  useDraftStore.setState({ entries: {}, unavailable: false });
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
    useReloadWhenUpdated({ serverBuild: build, status: { kind: "unmanaged" }, incompatible: false, held: false }),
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

test.each(["browser", "desktop"])("a manual reload in the %s checks current work at the moment it is requested", host => {
  if (host === "desktop") vi.stubGlobal("alpacaworkDesktop", desktopBridge());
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

test("a message being sent survives reloading but triggers a warning before switching servers", () => {
  const reload = vi.fn();
  const confirm = vi.spyOn(window, "confirm");
  expect(desktopWorkAtRisk("switch")).toBe(false);
  useDraftStore.setState({
    entries: {
      [draftKey("/fixture", "coordinator", outgoingSlot("request-1"))]: { status: "editing", values: {
        doc: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "On its way" }] }] }),
        requestId: "request-1", phase: "composing",
      } },
    },
  });
  expect(desktopWorkAtRisk("switch")).toBe(true);
  expect(desktopWorkAtRisk("reload")).toBe(false);
  reloadByRequest(reload);
  expect(reload).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
});

test("an editable field protects recent typing for five seconds and ignores focus alone", () => {
  vi.useFakeTimers();
  renderHook(() => useHoldRecentInput());
  const view = render(<input />);
  const field = view.getByRole("textbox");
  field.focus();
  expect(hasWorkAtRisk()).toBe(false);
  fireEvent.keyDown(field, { key: "a" });
  expect(hasWorkAtRisk()).toBe(true);
  act(() => { vi.advanceTimersByTime(4_999); });
  expect(hasWorkAtRisk()).toBe(true);
  act(() => { vi.advanceTimersByTime(1); });
  expect(hasWorkAtRisk()).toBe(false);
});

test("composition keeps the editing hold until five seconds after it ends", () => {
  vi.useFakeTimers();
  renderHook(() => useHoldRecentInput());
  const view = render(<textarea />);
  const field = view.getByRole("textbox");
  fireEvent.compositionStart(field);
  act(() => { vi.advanceTimersByTime(30_000); });
  expect(hasWorkAtRisk()).toBe(true);
  fireEvent.compositionEnd(field);
  act(() => { vi.advanceTimersByTime(4_999); });
  expect(hasWorkAtRisk()).toBe(true);
  act(() => { vi.advanceTimersByTime(1); });
  expect(hasWorkAtRisk()).toBe(false);
});
