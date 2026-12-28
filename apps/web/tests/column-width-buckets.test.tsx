import { Profiler } from "react";
import { act, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { startI18n } from "@alpacawork/i18n";
import { queryClient } from "@/data/query-client";
import { analysisHome } from "@/features/analysis/place";
import { automationsHome } from "@/features/automations/place";
import { useConversation } from "@/features/coordinator/coordinator";
import { InboxWorkbench } from "@/features/inbox/InboxWorkbench";
import { ANALYSIS_DESK } from "@/features/inbox/analysis-desk-address";
import { deskModel, openDeskTab } from "@/features/inbox/desk-tabs";
import { overviewPin } from "@/features/inbox/preferences";
import { useInboxStore } from "@/features/inbox/state";
import { TooltipProvider } from "@/features/inbox/ui/tooltip";
import { useViewStore } from "@/state/view-store";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";

test("InboxWorkbench re-renders only when the window crosses a width that changes its columns", () => {
  startI18n();
  const observed = new Map<Element, Set<ResizeObserverCallback>>();
  const OriginalRO = globalThis.ResizeObserver;
  class StubResizeObserver {
    private readonly cb: ResizeObserverCallback;
    private readonly targets = new Set<Element>();
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe(target: Element) {
      this.targets.add(target);
      let set = observed.get(target);
      if (!set) observed.set(target, (set = new Set()));
      set.add(this.cb);
    }
    unobserve(target: Element) {
      this.targets.delete(target);
      observed.get(target)?.delete(this.cb);
    }
    disconnect() {
      for (const target of this.targets) observed.get(target)?.delete(this.cb);
      this.targets.clear();
    }
  }
  const resize = (element: Element, width: number) => {
    const callbacks = observed.get(element);
    if (!callbacks) return;
    const entry = { target: element, contentRect: { width, height: 800 } } as ResizeObserverEntry;
    act(() => {
      for (const cb of callbacks) cb([entry], {} as ResizeObserver);
    });
  };

  let mainWidth = 1400;
  vi.stubGlobal("innerWidth", 1424);
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const width = this.id === "main" ? mainWidth : 0;
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: 800, width, height: 800, toJSON: () => ({}) } as DOMRect;
  });
  globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;

  overviewPin.set(true);
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  useViewStore.setState({
    navigationReady: true,
    selected: "T1",
    reader: { ...useViewStore.getInitialState().reader, open: true },
  });
  let renders = 0;
  const view = render(
    <TestWorkspace data={data}>
      <TooltipProvider>
        <Profiler id="workbench" onRender={() => { renders += 1; }}>
          <InboxWorkbench ready regionReady progress={null} settings={() => {}} dialogs={null} guide={null} />
        </Profiler>
      </TooltipProvider>
    </TestWorkspace>,
  );

  try {
    const main = view.container.querySelector<HTMLElement>("main#main")!;
    expect(main).toBeTruthy();
    expect(main.style.getPropertyValue("--header-room")).toBe("");
    expect(main.querySelector('[data-inbox-side="pinned"]')).toBeTruthy();

    const settledRenders = renders;
    for (const width of [1320, 1240, 1170]) {
      mainWidth = width;
      resize(main, width);
    }
    expect(renders).toBe(settledRenders);

    // Too narrow for the pinned Overview: it goes back to its strip, and the pin itself is kept for a wider window.
    mainWidth = 900;
    resize(main, mainWidth);
    expect(renders).toBeGreaterThan(settledRenders);
    expect(main.querySelector('[data-inbox-side="pinned"]')).toBeNull();
    expect(overviewPin.get()).toBe(true);
    mainWidth = 1400;
    resize(main, mainWidth);
    expect(main.querySelector('[data-inbox-side="pinned"]')).toBeTruthy();

    // The other faces share the desk's columns, and have no Overview.
    act(() => {
      useViewStore.getState().showAnalysis(analysisHome({ period: "7d" }));
      openDeskTab(ANALYSIS_DESK, { kind: "task", owner: "T1" });
    });
    expect(main.querySelector("[data-inbox-side]")).toBeNull();
    expect(main.querySelector('[data-desk-slot="right.top"]')).toBeTruthy();
    const twoColumns = renders;
    for (const width of [1300, 1200, 1120]) {
      mainWidth = width;
      resize(main, width);
    }
    expect(renders).toBe(twoColumns);
    mainWidth = 1000;
    resize(main, mainWidth);
    expect(main.querySelector('[data-desk-slot="right.top"]')).toBeNull();
    expect(main.querySelector('[data-desk-slot="center.top"]')).toBeTruthy();

    mainWidth = 1400;
    resize(main, mainWidth);
    act(() => {
      useViewStore.getState().showAutomations(automationsHome);
      openDeskTab("automations", { kind: "automation-preview", id: "A16", pane: "about" });
    });
    expect(main.querySelector('[data-desk-slot="right.top"]')).toBeTruthy();
    mainWidth = 1000;
    resize(main, mainWidth);
    expect(main.querySelector('[data-desk-slot="right.top"]')).toBeNull();
    mainWidth = 1200;
    resize(main, mainWidth);
    expect(main.querySelector('[data-desk-slot="right.top"]')).toBeTruthy();
  } finally {
    view.unmount();
    globalThis.ResizeObserver = OriginalRO;
    rectSpy.mockRestore();
    vi.unstubAllGlobals();
    overviewPin.remove();
    useViewStore.setState(useViewStore.getInitialState());
    const analysis = deskModel(ANALYSIS_DESK).store;
    analysis.setState(analysis.getInitialState(), true);
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});
