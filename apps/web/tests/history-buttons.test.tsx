import { afterEach, beforeAll, expect, test } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { HistoryButtons } from "../src/features/chrome/HistoryButtons";

beforeAll(() => startI18n());
afterEach(() => {
  cleanup();
  delete (globalThis as { navigation?: unknown }).navigation;
});

function stubNavigation(initial: { canGoBack: boolean; canGoForward: boolean }) {
  const target = new EventTarget();
  const nav = Object.assign(target, {
    canGoBack: initial.canGoBack,
    canGoForward: initial.canGoForward,
    currentEntry: { key: "k0" },
    entries: () => [{ key: "k0" }],
    traverseTo: () => ({ finished: Promise.resolve() }),
  });
  (globalThis as { navigation?: unknown }).navigation = nav;
  return nav;
}

test("HistoryButtons renders nothing when neither back nor forward is reachable", () => {
  stubNavigation({ canGoBack: false, canGoForward: false });
  const { container } = render(<HistoryButtons />);
  expect(container.firstChild).toBeNull();
});

test("HistoryButtons renders both controls once either direction is reachable and tracks reach changes", () => {
  const nav = stubNavigation({ canGoBack: false, canGoForward: false });
  render(<HistoryButtons />);
  expect(document.querySelector("[data-history-buttons]")).toBeNull();

  act(() => {
    nav.canGoBack = true;
    nav.dispatchEvent(new Event("currententrychange"));
  });
  const back = document.querySelector<HTMLButtonElement>("[data-history-back]")!;
  const forward = document.querySelector<HTMLButtonElement>("[data-history-forward]")!;
  expect(back.disabled).toBe(false);
  expect(forward.disabled).toBe(true);

  act(() => {
    nav.canGoBack = false;
    nav.canGoForward = true;
    nav.dispatchEvent(new Event("currententrychange"));
  });
  expect(back.disabled).toBe(true);
  expect(forward.disabled).toBe(false);

  act(() => {
    nav.canGoForward = false;
    nav.dispatchEvent(new Event("currententrychange"));
  });
  expect(document.querySelector("[data-history-buttons]")).toBeNull();
});
