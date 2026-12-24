import { expect, test } from "vitest";
import { useRef } from "react";
import { render } from "@testing-library/react";
import { usePhoneChromeAway } from "../src/features/shell/phone-chrome-away";
import { useConversation } from "../src/features/coordinator/coordinator";
import { changeInputDraft } from "../src/features/coordinator/editor/draft";
import { toggleAnswer } from "../src/features/coordinator/editor/document";
import { draftKey } from "../src/features/forms/draft-store";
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

test("an answer put into the input brings the hidden foot up; taking it back does not", () => {
  useBar.setState({ height: 60 });
  useViewStore.setState({ ...useViewStore.getInitialState(), changes: {} });
  const { container } = render(<PhoneChrome />);
  const root = container.firstElementChild as HTMLElement;
  const scroller = root.querySelector<HTMLElement>("[data-list-scroll]")!;
  Object.defineProperties(scroller, {
    scrollHeight: { configurable: true, value: 2000 },
    clientHeight: { configurable: true, value: 500 },
  });
  const hide = () => {
    for (const top of [300, 0, 300]) {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event("scroll"));
      flushScroll(document);
    }
    expect(root.dataset.footAway).toBe("hidden");
  };
  const key = draftKey(useConversation.getState().root, "coordinator", "loading");
  const press = (choice: string) => changeInputDraft(key, doc => toggleAnswer(doc, { id: "T1", title: "Task" },
    { question: "Q1", task: "T1", n: "1", name: choice, answer: `1-${choice}` }));

  hide();
  press("A");
  expect(root.dataset.footAway).toBe("shown");
  hide();
  press("B");
  expect(root.dataset.footAway).toBe("shown");
  hide();
  press("B");
  expect(root.dataset.footAway).toBe("hidden");
});
