import { Profiler, useRef } from "react";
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
import { useInboxStore } from "@/features/inbox/state";
import { TooltipProvider } from "@/features/inbox/ui/tooltip";
import { useWidthBucket } from "@/lib/element-width";
import { useViewStore } from "@/state/view-store";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";

test("InboxWorkbench skips re-renders for width changes inside the same dock or split bucket", () => {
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
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const width = this.id === "main" ? mainWidth : 0;
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: 800, width, height: 800, toJSON: () => ({}) } as DOMRect;
  });
  globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;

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
          <InboxWorkbench ready regionReady progress={null} dialogs={null} guide={null} />
        </Profiler>
      </TooltipProvider>
    </TestWorkspace>,
  );

  try {
    const main = view.container.querySelector<HTMLElement>("main#main")!;
    expect(main).toBeTruthy();
    expect(main.style.getPropertyValue("--inbox-room")).toBe("");
    expect(view.container.querySelector('[data-inbox-side="pinned"]')).toBeTruthy();

    const settledRenders = renders;

    // Resizes within the dockable bucket (>= 900px) must not re-render InboxWorkbench.
    for (const width of [1320, 1180, 960, 900]) {
      mainWidth = width;
      resize(main, width);
    }
    expect(renders).toBe(settledRenders);
    expect(view.container.querySelector('[data-inbox-side="pinned"]')).toBeTruthy();

    // Crossing below the dock threshold switches placement to strip without mirroring width vars onto the strip.
    mainWidth = 850;
    resize(main, 850);
    expect(renders).toBeGreaterThan(settledRenders);
    const strip = view.container.querySelector<HTMLElement>('[data-inbox-side="strip"]');
    expect(strip).toBeTruthy();
    expect(strip!.style.getPropertyValue("--inbox-left-w")).toBe("");
    expect(strip!.style.getPropertyValue("--inbox-mid-min")).toBe("");

    // Analysis uses the main desk width for its own tabs.
    act(() => {
      useViewStore.getState().showAnalysis(analysisHome({ period: "7d" }));
      openDeskTab(ANALYSIS_DESK, { kind: "task", owner: "T1" });
    });
    expect(main.querySelector('[data-inbox-side="strip"]')).toBeTruthy();
    expect(main.querySelector("[data-inbox-face-stage]")).toBeNull();
    mainWidth = 1200;
    resize(main, mainWidth);
    expect(main.querySelector('[data-desk-slot="right.top"]')).toBeTruthy();
    const afterAnalysisDock = renders;
    for (const width of [1130, 990, 900]) {
      mainWidth = width;
      resize(main, width);
    }
    expect(renders).toBe(afterAnalysisDock);
    mainWidth = 850;
    resize(main, mainWidth);
    expect(renders).toBeGreaterThan(afterAnalysisDock);
    expect(main.querySelector('[data-inbox-side="strip"]')).toBeTruthy();

    // Automations still docks its window according to the width of its face stage.
    let faceStageWidth = 1200;
    rectSpy.mockImplementation(function (this: HTMLElement) {
      const width = this.id === "main" ? mainWidth : this.hasAttribute("data-inbox-face-stage") ? faceStageWidth : 0;
      return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: 800, width, height: 800, toJSON: () => ({}) } as DOMRect;
    });
    act(() => {
      useViewStore.getState().showAutomations(automationsHome);
      useViewStore.getState().openAutomation("A16");
    });
    const stage = view.container.querySelector<HTMLElement>('[data-inbox-face-stage="split"]')!;
    expect(stage).toBeTruthy();
    const afterFaceSplit = renders;

    for (const width of [1150, 1020, 900]) {
      faceStageWidth = width;
      resize(stage, width);
    }
    expect(renders).toBe(afterFaceSplit);
    expect(view.container.querySelector('[data-inbox-face-stage="split"]')).toBeTruthy();

    // Crossing below the split threshold switches the face stage to overlay.
    faceStageWidth = 850;
    resize(stage, 850);
    expect(renders).toBeGreaterThan(afterFaceSplit);
    expect(view.container.querySelector('[data-inbox-face-stage="overlay"]')).toBeTruthy();
  } finally {
    view.unmount();
    globalThis.ResizeObserver = OriginalRO;
    rectSpy.mockRestore();
    useViewStore.setState(useViewStore.getInitialState());
    const analysis = deskModel(ANALYSIS_DESK).store;
    analysis.setState(analysis.getInitialState(), true);
    useInboxStore.setState(useInboxStore.getInitialState());
    useConversation.setState(useConversation.getInitialState());
    queryClient.clear();
  }
});

test("useWidthBucket supports custom equality and re-classifies prop changes in a single render", () => {
  const observed = new Map<Element, Set<ResizeObserverCallback>>();
  const OriginalRO = globalThis.ResizeObserver;
  class StubResizeObserver {
    private readonly cb: ResizeObserverCallback;
    private readonly targets = new Set<Element>();
    constructor(cb: ResizeObserverCallback) { this.cb = cb; }
    observe(target: Element) {
      this.targets.add(target);
      let set = observed.get(target);
      if (!set) observed.set(target, (set = new Set()));
      set.add(this.cb);
    }
    unobserve(target: Element) { this.targets.delete(target); observed.get(target)?.delete(this.cb); }
    disconnect() { for (const target of this.targets) observed.get(target)?.delete(this.cb); this.targets.clear(); }
  }
  const resize = (element: Element, width: number) => {
    const entry = { target: element, contentRect: { width, height: 40 } } as ResizeObserverEntry;
    act(() => { for (const cb of observed.get(element) ?? []) cb([entry], {} as ResizeObserver); });
  };

  let width = 300;
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ x: 0, y: 0, left: 0, top: 0, right: width, bottom: 40, width, height: 40, toJSON: () => ({}) } as DOMRect),
  );
  globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;

  type Bucket = { columns: number };
  let renders = 0;
  const seen: number[] = [];
  function Probe({ step }: { step: number }) {
    const ref = useRef<HTMLDivElement>(null);
    const bucket = useWidthBucket<Bucket>(
      ref,
      (w) => ({ columns: Math.max(1, Math.floor(w / step)) }),
      { equal: (a, b) => a.columns === b.columns },
    );
    seen.push(bucket.columns);
    return <div ref={ref} data-cols={bucket.columns} />;
  }

  const view = render(
    <Profiler id="probe" onRender={() => { renders += 1; }}>
      <Probe step={100} />
    </Profiler>,
  );

  try {
    const box = view.container.firstElementChild!;
    expect(box.getAttribute("data-cols")).toBe("3");
    const afterMount = renders;

    // Resizes inside the same bucket (300..399 -> 3 columns) keep the snapshot equal and trigger zero re-renders.
    width = 340;
    resize(box, 340);
    width = 399;
    resize(box, 399);
    expect(renders).toBe(afterMount);

    // Changing a caller input re-classifies synchronously during that single render (no second layout-effect render).
    seen.length = 0;
    view.rerender(
      <Profiler id="probe" onRender={() => { renders += 1; }}>
        <Probe step={150} />
      </Profiler>,
    );
    expect(renders).toBe(afterMount + 1);
    expect(seen).toEqual([2]);
    expect(box.getAttribute("data-cols")).toBe("2");

    // Crossing the threshold at the new step updates once.
    width = 460;
    resize(box, 460);
    expect(renders).toBe(afterMount + 2);
    expect(box.getAttribute("data-cols")).toBe("3");
  } finally {
    view.unmount();
    globalThis.ResizeObserver = OriginalRO;
    rectSpy.mockRestore();
  }
});
