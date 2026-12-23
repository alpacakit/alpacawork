import { onTestFinished, vi } from "vitest";
/** A screen whose person asked for less motion, for the rest of this test: what waits for a motion does not wait. */
export function stillScreen() {
  const query = window.matchMedia;
  const spy = vi.spyOn(window, "matchMedia").mockImplementation(text => ({ ...query(text), matches: text.includes("prefers-reduced-motion") }));
  onTestFinished(() => spy.mockRestore());
}
