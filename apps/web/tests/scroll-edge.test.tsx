import { Profiler } from "react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { i18n, startI18n } from "@alpacawork/i18n";
import { Dialog, DialogBody, DialogContent, DialogHeading } from "../src/components/ui/dialog";
import { Reader } from "../src/features/reader/Reader";
import { watchScrollAway } from "../src/lib/scroll-away";
import { watchScrollEdge } from "../src/lib/scroll-edge";
import { flushScroll } from "../src/lib/scroll-hub";
import { useViewStore } from "../src/state/view-store";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";

beforeAll(async () => {
  startI18n();
  await i18n.changeLanguage("en");
});

beforeEach(() => {
  useViewStore.setState(useViewStore.getInitialState());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("Reader and DialogBody toggle data-scrolled via scroll-hub without re-rendering, and read layout before write-phase marks", () => {
  // 1. Reader header divider toggles via scroll-hub with one coalesced scrollTop read and zero React commits.
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "First" }), dto({ id: "T2", title: "Second" })] }));
  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  const readerRenders = vi.fn();
  const readerView = render(
    <I18nextProvider i18n={i18n}>
      <TestWorkspace data={data}>
        <Profiler id="reader-scroll-edge" onRender={readerRenders}>
          <Reader mode="embedded" />
        </Profiler>
      </TestWorkspace>
    </I18nextProvider>,
  );

  const area = readerView.container.querySelector<HTMLElement>("[data-reader-content]")!;
  const header = readerView.container.querySelector<HTMLElement>("header.reader-header")!;
  let currentTop = 0;
  let topReads = 0;
  Object.defineProperty(area, "scrollTop", {
    configurable: true,
    get: () => { topReads++; return currentTop; },
    set: (value: number) => { currentTop = value; },
  });

  expect(header.hasAttribute("data-scrolled")).toBe(false);
  readerRenders.mockClear();
  topReads = 0;

  currentTop = 40; fireEvent.scroll(area);
  currentTop = 80; fireEvent.scroll(area);
  currentTop = 120; fireEvent.scroll(area);
  flushScroll(area);

  expect(topReads).toBe(1);
  expect(header.hasAttribute("data-scrolled")).toBe(true);
  expect(readerRenders).not.toHaveBeenCalled();

  topReads = 0;
  currentTop = 0; fireEvent.scroll(area);
  flushScroll(area);
  expect(topReads).toBe(1);
  expect(header.hasAttribute("data-scrolled")).toBe(false);
  expect(readerRenders).not.toHaveBeenCalled();

  // Switching tasks clears any scrolled divider state immediately.
  currentTop = 90; fireEvent.scroll(area);
  flushScroll(area);
  expect(header.hasAttribute("data-scrolled")).toBe(true);
  act(() => useViewStore.getState().openTask("T2", { reader: true }));
  expect(header.hasAttribute("data-scrolled")).toBe(false);
  readerView.unmount();

  // 2. DialogBody toggles data-scrolled via ScrollEdgeBox + scroll-hub with one coalesced read and zero re-renders.
  const dialogRenders = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <Profiler id="dialog-scroll-edge" onRender={dialogRenders}>
        <Dialog open onOpenChange={() => {}}>
          <DialogContent>
            <DialogHeading title="Settings" />
            <DialogBody><p>Line</p></DialogBody>
          </DialogContent>
        </Dialog>
      </Profiler>
    </I18nextProvider>,
  );

  const body = document.querySelector<HTMLElement>('[data-slot="dialog-body"]')!;
  let bodyTop = 0;
  let bodyReads = 0;
  Object.defineProperty(body, "scrollTop", {
    configurable: true,
    get: () => { bodyReads++; return bodyTop; },
    set: (value: number) => { bodyTop = value; },
  });

  expect(body.hasAttribute("data-scrolled")).toBe(false);
  dialogRenders.mockClear();
  bodyReads = 0;

  bodyTop = 20; fireEvent.scroll(body);
  bodyTop = 60; fireEvent.scroll(body);
  flushScroll(body);
  expect(bodyReads).toBe(1);
  expect(body.hasAttribute("data-scrolled")).toBe(true);
  expect(dialogRenders).not.toHaveBeenCalled();

  bodyTop = 0; fireEvent.scroll(body);
  flushScroll(body);
  expect(body.hasAttribute("data-scrolled")).toBe(false);
  expect(dialogRenders).not.toHaveBeenCalled();

  // 3. On a shared scroll-hub source, watchScrollAway's layout reads run in the read phase before watchScrollEdge writes data-scrolled.
  const scroller = document.createElement("div");
  const layer = document.createElement("div");
  document.body.append(layer, scroller);
  const order: string[] = [];
  let hidden = false;
  Object.defineProperties(scroller, {
    scrollHeight: { configurable: true, get: () => { order.push("read:scrollHeight"); return 2000; } },
    clientHeight: { configurable: true, value: 800 },
  });
  const origToggle = scroller.toggleAttribute.bind(scroller);
  scroller.toggleAttribute = (name: string, force?: boolean) => {
    if (name === "data-scrolled") order.push("write:data-scrolled");
    return origToggle(name, force);
  };
  // Register the write-phase edge watcher BEFORE watchScrollAway so only phase separation can enforce read-before-write.
  const stopEdge = watchScrollEdge(scroller);
  const away = watchScrollAway({
    source: scroller,
    accepts: el => el === scroller,
    height: () => 60,
    hidden: () => hidden,
    setHidden: value => { order.push(`write:hidden=${value}`); hidden = value; },
    controls: () => layer,
  });
  try {
    order.length = 0;
    scroller.scrollTop = 100;
    scroller.dispatchEvent(new Event("scroll"));
    flushScroll(scroller);
    const readAt = order.indexOf("read:scrollHeight");
    const writeAt = order.indexOf("write:data-scrolled");
    expect(readAt).toBeGreaterThanOrEqual(0);
    expect(writeAt).toBeGreaterThan(readAt);
  } finally {
    away.stop();
    stopEdge();
    layer.remove();
    scroller.remove();
  }
});
