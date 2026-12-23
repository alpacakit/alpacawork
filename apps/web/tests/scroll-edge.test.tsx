import { Profiler } from "react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { i18n, startI18n } from "@alpacawork/i18n";
import { Dialog, DialogBody, DialogContent, DialogHeading } from "../src/components/ui/dialog";
import { Reader } from "../src/features/reader/Reader";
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

test("Reader header divider follows scroll and clears on task switch without re-rendering", () => {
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
  Object.defineProperty(area, "scrollTop", {
    configurable: true,
    get: () => currentTop,
    set: (value: number) => { currentTop = value; },
  });

  expect(header.hasAttribute("data-scrolled")).toBe(false);
  readerRenders.mockClear();

  currentTop = 120; fireEvent.scroll(area);
  flushScroll(area);
  expect(header.hasAttribute("data-scrolled")).toBe(true);
  expect(readerRenders).not.toHaveBeenCalled();

  currentTop = 0; fireEvent.scroll(area);
  flushScroll(area);
  expect(header.hasAttribute("data-scrolled")).toBe(false);
  expect(readerRenders).not.toHaveBeenCalled();

  // Switching tasks clears any scrolled divider state immediately.
  currentTop = 90; fireEvent.scroll(area);
  flushScroll(area);
  expect(header.hasAttribute("data-scrolled")).toBe(true);
  act(() => useViewStore.getState().openTask("T2", { reader: true }));
  expect(header.hasAttribute("data-scrolled")).toBe(false);
});

test("DialogBody divider follows scroll without re-rendering", () => {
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
  Object.defineProperty(body, "scrollTop", {
    configurable: true,
    get: () => bodyTop,
    set: (value: number) => { bodyTop = value; },
  });

  expect(body.hasAttribute("data-scrolled")).toBe(false);
  dialogRenders.mockClear();

  bodyTop = 60; fireEvent.scroll(body);
  flushScroll(body);
  expect(body.hasAttribute("data-scrolled")).toBe(true);
  expect(dialogRenders).not.toHaveBeenCalled();

  bodyTop = 0; fireEvent.scroll(body);
  flushScroll(body);
  expect(body.hasAttribute("data-scrolled")).toBe(false);
  expect(dialogRenders).not.toHaveBeenCalled();
});
