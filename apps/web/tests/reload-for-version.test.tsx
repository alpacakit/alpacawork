import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { WEB_BUILD_META } from "@alpacawork/contract/control";
import { draftStorageUnavailable, useDraftStore } from "@/features/forms/draft-store";
import { reloadForVersion, useReloadWhenUpdated } from "@/features/update/update-state";
import { useReloadHolds } from "@/features/update/reload-holds";

afterEach(() => {
  cleanup();
  useReloadHolds.setState({ holds: new Set() });
  useDraftStore.setState({ unavailable: false });
  document.querySelector(`meta[name="${WEB_BUILD_META}"]`)?.remove();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

test("an old page can only try a given build once, even after time passes or another build appears", () => {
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

const openOldBuild = () => {
  const page = document.createElement("meta");
  page.name = WEB_BUILD_META;
  page.content = "old";
  document.head.append(page);
  return renderHook(() => useReloadWhenUpdated({ serverBuild: "new", status: { kind: "none" }, incompatible: false, held: false }));
};

test("a new build waits for the unsaved form to finish before attempting a reload", () => {
  const { hold } = useReloadHolds.getState();
  hold("form", true);
  const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Stop at the reload attempt"); });

  openOldBuild();
  expect(storage).not.toHaveBeenCalled();
  act(() => hold("form", false));
  expect(storage).toHaveBeenCalledExactlyOnceWith("alpacawork:reload-attempt:build:new", "1");
});

test("a draft storage fault prevents reload even when the reload marker could still be stored", () => {
  draftStorageUnavailable();
  const storage = vi.spyOn(Storage.prototype, "setItem");
  openOldBuild();
  expect(storage).not.toHaveBeenCalled();
});
