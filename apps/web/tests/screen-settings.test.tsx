import { afterEach,beforeEach,expect,test,vi } from "vitest";
import { readerWidth } from "../src/state/screen-settings";

beforeEach(() => { localStorage.clear(); history.replaceState(null, "", "/"); });
afterEach(() => vi.restoreAllMocks());

test("partial widths decode only safe px values; mode is never a device value", () => {
  for (const width of ["full", "419", "-9", "NaN", "Infinity", "9007199254740992"]) {
    localStorage.setItem("alpacawork.screen.width", width);
    expect(readerWidth.get()).toBeNull();
  }
  for (const width of [420, 976, 2096]) {
    readerWidth.set(width);
    expect(readerWidth.get()).toBe(width);
    expect(localStorage.getItem("alpacawork.screen.width")).toBe(String(width));
    expect(new URL(location.href).searchParams.get("width")).toBeNull();
  }
});
