import { afterEach, beforeAll, expect, test } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { HistoryButtons } from "../src/features/chrome/HistoryButtons";

type FakeNavigation = EventTarget & {
  canGoBack: boolean;
  canGoForward: boolean;
  currentEntry: { key: string } | null;
  entries: () => { key: string }[];
  traverseTo: (key: string) => { finished: Promise<unknown> };
};

const originalNavigation = (globalThis as { navigation?: unknown }).navigation;

function installNavigation(canGoBack: boolean, canGoForward: boolean): FakeNavigation {
  const nav = Object.assign(new EventTarget(), {
    canGoBack,
    canGoForward,
    currentEntry: { key: "k0" },
    entries: () => [{ key: "k0" }],
    traverseTo: () => ({ finished: Promise.resolve() }),
  });
  Object.defineProperty(globalThis, "navigation", { value: nav, configurable: true, writable: true });
  return nav;
}

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => {
  cleanup();
  if (originalNavigation === undefined) delete (globalThis as { navigation?: unknown }).navigation;
  else Object.defineProperty(globalThis, "navigation", { value: originalNavigation, configurable: true, writable: true });
});

test("HistoryButtons stays hidden when there is no back or forward entry, and appears once history exists", () => {
  const nav = installNavigation(false, false);
  render(<HistoryButtons />);
  expect(document.querySelector("[data-history-buttons]")).toBeNull();

  act(() => {
    nav.canGoBack = true;
    nav.dispatchEvent(new Event("currententrychange"));
  });
  expect(document.querySelector("[data-history-buttons]")).not.toBeNull();
  expect(document.querySelector<HTMLButtonElement>("[data-history-back]")?.disabled).toBe(false);
  expect(document.querySelector<HTMLButtonElement>("[data-history-forward]")?.disabled).toBe(true);

  act(() => {
    nav.canGoBack = false;
    nav.canGoForward = true;
    nav.dispatchEvent(new Event("currententrychange"));
  });
  expect(document.querySelector<HTMLButtonElement>("[data-history-back]")?.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>("[data-history-forward]")?.disabled).toBe(false);

  act(() => {
    nav.canGoForward = false;
    nav.dispatchEvent(new Event("currententrychange"));
  });
  expect(document.querySelector("[data-history-buttons]")).toBeNull();
});
