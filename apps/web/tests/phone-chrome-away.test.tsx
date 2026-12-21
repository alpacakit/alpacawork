import { expect, test } from "vitest";
import { useRef } from "react";
import { render } from "@testing-library/react";
import { usePhoneChromeAway } from "../src/features/shell/phone-chrome-away";
import { flushScroll } from "../src/lib/scroll-hub";
import { useBar } from "../src/state/bar";
import { useViewStore } from "../src/state/view-store";

function PhoneChrome() {
  const root = useRef<HTMLDivElement>(null);
  usePhoneChromeAway(root);
  return <div ref={root} data-inbox="sheet">
    <div data-bar><div data-bar-inner /></div>
    <main id="main"><div data-list-scroll /></main>
    <div data-coordinator-card data-coordinator-folded />
    <div data-coordinator-fold-row />
  </div>;
}

test("leaving change history restores hidden phone controls on a short list", () => {
  useBar.setState({ height: 60 });
  useViewStore.setState({ ...useViewStore.getInitialState(), changes: {} });
  const { container } = render(<PhoneChrome />);
  const root = container.firstElementChild as HTMLElement;
  const scroller = root.querySelector<HTMLElement>("[data-list-scroll]")!;
  Object.defineProperties(scroller, {
    scrollHeight: { configurable: true, value: 2000 },
    clientHeight: { configurable: true, value: 500 },
  });
  const scrollTo = (top: number) => {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event("scroll"));
    flushScroll(document);
  };

  scrollTo(0);
  scrollTo(300);
  expect(root.dataset.barAway).toBe("hidden");
  expect(root.dataset.footAway).toBe("hidden");

  useViewStore.setState({ changes: null });
  expect(root.dataset.barAway).toBe("shown");
  expect(root.dataset.footAway).toBe("shown");
  expect(root.querySelector<HTMLElement>("[data-bar-inner]")!.inert).toBe(false);
  expect(root.querySelector<HTMLElement>("[data-coordinator-card]")!.inert).toBe(false);
  expect(root.querySelector<HTMLElement>("[data-coordinator-fold-row]")!.inert).toBe(false);
});
