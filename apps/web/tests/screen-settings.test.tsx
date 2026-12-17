import { beforeEach,expect,test } from "vitest";
import { readerWidth } from "../src/state/screen-settings";

beforeEach(() => localStorage.clear());

test("the saved split width accepts only safe pixel values", () => {
  for (const width of ["419", "-9", "NaN", "Infinity", "9007199254740992"]) {
    localStorage.setItem("alpacawork.screen.width", width);
    expect(readerWidth.get()).toBeNull();
  }
  for (const width of [420, 976, 2096]) {
    readerWidth.set(width);
    expect(readerWidth.get()).toBe(width);
    expect(localStorage.getItem("alpacawork.screen.width")).toBe(String(width));
  }
});
