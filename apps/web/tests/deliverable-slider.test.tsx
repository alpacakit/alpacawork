import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import { deliverablePartPath } from "@alpacawork/contract";
import { startI18n } from "@alpacawork/i18n";
import { queryClient } from "@/data/query-client";
import { deliverableMediumId } from "@/domain/markdown";
import { viewerTarget } from "@/domain/viewer-target";
import { CheckStage } from "@/features/reader/CheckStage";
import { DeliverableMediaGallery } from "@/features/reader/DeliverableMediaGallery";
import { DeliverableStage } from "@/features/reader/DeliverableStage";
import { ReportFeed } from "@/features/reader/ReportFeed";
import { followInput } from "@/state/input-mode";
import { useViewStore } from "@/state/view-store";
import { TestWorkspace, dto, historyFixture, screenData, tree } from "./fixtures";

vi.mock("../src/features/reader/diff/diff-runtime", () => ({
  highlightDiff: async () => [],
  startPainting: () => {},
}));

type PendingCall = { url: string; answer: (body: unknown, status?: number) => void; answerText: (text: string, status?: number) => void };

function mockDeliverableTransport() {
  const calls: PendingCall[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(input => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
    return new Promise<Response>(resolve => {
      calls.push({
        url,
        answer: (body, status = 200) => resolve(new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        })),
        answerText: (text, status = 200) => resolve(new Response(text, {
          status,
          headers: { "content-type": "text/plain; charset=utf-8" },
        })),
      });
    });
  });
  return calls;
}

const FRAME_DOC_V1 = {
  latest: 1,
  deliverable: { id: "D2", name: "Release Guide", note: "", task_id: "T1" },
  version: { turn: null, number: 1, based_on: null, change: "Initial draft", source: "agent", created_at: "2026-10-10T12:00:00Z" },
  parts: [
    { label: "guide", role: "whole", kind: "file", path: "guide.md", ref: null },
  ],
  preceding: null,
  following: null,
  verdicts: [],
  addresses: [],
  run: null,
};

const FRAME_D1_V2 = {
  latest: 2,
  deliverable: { id: "D1", name: "Slider screen", note: "", task_id: "T1" },
  version: { turn: null, number: 2, based_on: 1, change: "Updated slider", source: "agent", created_at: "2026-10-10T12:00:00Z" },
  parts: [
    { label: "phone", role: "whole", kind: "file", path: "phone.png", ref: null },
    { label: "clip", role: "whole", kind: "file", path: "clip.mp4", ref: null },
    { label: "header", role: "change", kind: "file", path: "header.png", ref: null, source_label: "phone", area_x: 10, area_y: 20, area_w: 100, area_h: 40 },
  ],
  preceding: 1,
  following: null,
  verdicts: [],
  addresses: [],
  run: null,
};

const COMPARE_D1_1_2 = {
  id: "D1",
  from: 1,
  to: 2,
  summary: { changed: 1, added: 0, removed: 0, unchanged: 0 },
  parts: [
    {
      label: "phone",
      status: "changed",
      from: { label: "phone", role: "whole", kind: "file", path: "phone-v1.png", ref: null },
      to: { label: "phone", role: "whole", kind: "file", path: "phone.png", ref: null },
      diff: null,
    },
  ],
};

beforeAll(() => startI18n());

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.restoreAllMocks();
  useViewStore.getState().setImage(null);
  useViewStore.getState().openTask("T1", { reader: true });
});

describe("deliverable media slider", () => {
  test("report feed deliverable joins the unified slider in reading order, updates on mode toggle, and keeps header routing", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const calls = mockDeliverableTransport();
    const description = "![Before shot](before.png)\n\n![Slider preview](deliverable:D1@2)\n\n![Demo clip](demo.mp4)";
    const data = screenData(tree({
      tasks: [dto({
        files: [
          { name: "before.png", size: 8, revision: "r1", at: "2026-10-20T10:00:00Z" },
          { name: "demo.mp4", size: 16, revision: "r2", at: "2026-10-20T10:00:00Z" },
        ],
      })],
      history: { T1: historyFixture([{ id: "L1", kind: "report", title: "Ready", summary: description }]) },
    }));
    render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);

    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D1"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D1"))!.answer(FRAME_D1_V2));

    // Deliverable defaults to change mode -> tapping the change image opens the unified slider at item 2 of 3.
    const deliverableTrigger = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('[data-deliverable-frame] button[data-report-image-trigger]');
      expect(el).not.toBeNull();
      return el!;
    });
    fireEvent.click(deliverableTrigger);

    const expectedId = deliverableMediumId("log:T1:L1", 1, 0);
    expect(useViewStore.getState().image).toBe(expectedId);
    const dialog = await screen.findByRole("dialog");
    expect(screen.getByText("2 of 3")).toBeTruthy();

    // Stepping backward reaches the regular image; stepping forward twice reaches the regular video.
    fireEvent.keyDown(dialog, { key: "ArrowLeft" });
    expect(useViewStore.getState().image).toBe(JSON.stringify(["log:T1:L1", 0]));
    expect(screen.getByText("1 of 3")).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(useViewStore.getState().image).toBe(JSON.stringify(["log:T1:L1", 2]));
    expect(screen.getByText("3 of 3")).toBeTruthy();

    // Close slider, switch frame to compare mode, and verify the slider now exposes both before & after focus slides (4 items total).
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(useViewStore.getState().image).toBeNull());

    const compareButton = document.querySelector<HTMLButtonElement>('[data-deliverable-modes] [data-seg="compare"]')!;
    fireEvent.click(compareButton);
    await waitFor(() => expect(calls.some(c => c.url.includes("from=1") && c.url.includes("to=2"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("from=1") && c.url.includes("to=2"))!.answer(COMPARE_D1_1_2));

    const compareTriggers = await waitFor(() => {
      const els = [...document.querySelectorAll<HTMLButtonElement>('[data-deliverable-frame] button[data-report-image-trigger]')];
      expect(els.length).toBe(2);
      return els;
    });
    // Tap the "before" focus image (index 0) and confirm focus annotation renders inside the slider.
    fireEvent.click(compareTriggers[0]!);
    await screen.findByText("2 of 4");
    const sliderImg = document.querySelector<HTMLImageElement>("[data-image-slider-current] img")!;
    Object.defineProperty(sliderImg, "naturalWidth", { value: 400, configurable: true });
    Object.defineProperty(sliderImg, "naturalHeight", { value: 300, configurable: true });
    fireEvent.load(sliderImg);
    await waitFor(() => expect(document.querySelector('[data-image-slider-current] [data-annotation="change"]')).not.toBeNull());

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(document.querySelector('[data-frame-maximize]')).not.toBeNull();
    fireEvent.click(document.querySelector('[data-frame-open]')!);
    expect(viewerTarget(useViewStore.getState().view!)).toMatchObject({ kind: "deliverable", id: "D1", version: 2, mode: "compare" });
  });

  test("deep-linking a deliverable slide URL prefetches uncached deliverable data without clearing the URL", async () => {
    const calls = mockDeliverableTransport();
    const targetId = deliverableMediumId("log:T1:L1", 0, 0);
    useViewStore.getState().setImage(targetId);
    const data = screenData(tree({
      tasks: [dto()],
      history: { T1: historyFixture([
        { id: "L2", kind: "report", title: "Latest", summary: "No images here" },
        { id: "L1", kind: "report", title: "Earlier", summary: "![Preview](deliverable:D1@2)" },
      ]) },
    }));
    render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);

    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D1"))).toBe(true));
    // URL stays set while the prefetch is in flight.
    expect(useViewStore.getState().image).toBe(targetId);

    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D1"))!.answer(FRAME_D1_V2));
    await screen.findByRole("dialog");
    expect(useViewStore.getState().image).toBe(targetId);
  });

  test("DeliverableStage and CheckStage open the shared slider across media parts and NG/OK pairs", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const calls = mockDeliverableTransport();
    const stageView = render(<TestWorkspace><DeliverableStage target={{ kind: "deliverable", id: "D1", version: 2, mode: "whole" }} /></TestWorkspace>);
    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D1"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D1"))!.answer(FRAME_D1_V2));

    const stageImgButton = await waitFor(() => {
      const btn = stageView.container.querySelector<HTMLImageElement>('[data-deliverable-stage] button img')?.closest("button") ?? null;
      expect(btn).not.toBeNull();
      return btn!;
    });
    fireEvent.click(stageImgButton);
    await screen.findByText("1 of 2");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    stageView.unmount();

    const checkCalls = mockDeliverableTransport();
    const checkView = render(<TestWorkspace><CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklist={{ state: "ready" }} /></TestWorkspace>);
    await waitFor(() => expect(checkCalls.some(c => c.url.includes("deliverable/get") && c.url.includes("item=C1"))).toBe(true));
    await act(async () => checkCalls.find(c => c.url.includes("item=C1"))!.answer({
      task: "T1",
      item: "C1",
      text: "Screen check",
      verdicts: [
        {
          seq: 1,
          kind: "ng",
          at: "2026-10-10T10:00:00Z",
          run_id: null,
          note: "Clipped button",
          subjects: [{ deliverable: "D1", name: "Slider screen", version: 1, preview: { label: "phone", kind: "file", path: "phone.png", ref: null } }],
          evidence: [{
            deliverable: "D1",
            version: 1,
            name: "Slider screen",
            parts: [{
              label: "ng-area",
              role: "change",
              kind: "file",
              path: "ng.png",
              ref: null,
              source_version: "D1@1",
              source_label: "phone",
              area_x: 10,
              area_y: 10,
              area_w: 50,
              area_h: 30,
            }],
          }],
          addressedBy: [{ deliverable: "D1", version: 2 }],
        },
        {
          seq: 2,
          kind: "ok",
          at: "2026-10-10T11:00:00Z",
          run_id: null,
          note: "Fixed",
          subjects: [{ deliverable: "D1", name: "Slider screen", version: 2, preview: { label: "phone", kind: "file", path: "phone.png", ref: null } }],
          evidence: [],
          addressedBy: [],
        },
      ],
      now: { status: "ok", verdict: 2 },
      asOf: { status: "ok", verdict: 2 },
    }));

    const ngButton = await waitFor(() => {
      const getCall = checkCalls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D1") && !c.url.includes("from="));
      if (getCall) {
        checkCalls.splice(checkCalls.indexOf(getCall), 1);
        getCall.answer(FRAME_D1_V2);
      }
      const cmpCall = checkCalls.find(c => c.url.includes("deliverable/get") && c.url.includes("from=1") && c.url.includes("to=2"));
      if (cmpCall) {
        checkCalls.splice(checkCalls.indexOf(cmpCall), 1);
        cmpCall.answer(COMPARE_D1_1_2);
      }
      const btn = checkView.container.querySelector<HTMLImageElement>('img[alt*="Version 1"]')?.closest("button") ?? null;
      expect(btn).not.toBeNull();
      return btn!;
    });
    fireEvent.click(ngButton);
    await screen.findByText("1 of 2");
  });

  test("DeliverableStage reveals keyboard focus and keeps partially visible parts clickable", async () => {
    const root = document.documentElement;
    const previousInput = root.getAttribute("data-input");
    const stopInput = followInput(document);
    onTestFinished(() => {
      stopInput();
      if (previousInput === null) root.removeAttribute("data-input");
      else root.setAttribute("data-input", previousInput);
    });
    const calls = mockDeliverableTransport();
    const part = (label: string) => ({
      label, role: "whole" as const, kind: "url" as const, path: null, ref: `https://example.org/${label}`,
    });
    const { container } = render(
      <TestWorkspace>
        <DeliverableStage target={{ kind: "deliverable", id: "D1" }} />
      </TestWorkspace>,
    );
    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D1"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get"))!.answer({
      latest: 1,
      deliverable: { id: "D1", name: "Parts", note: "" },
      version: { turn: null, number: 1, based_on: null, change: null, source: "agent", created_at: "2026-10-10T12:00:00Z" },
      parts: [part("first"), part("second"), part("third")],
      preceding: null, following: null, verdicts: [], addresses: [], run: null,
    }));

    const strip = await waitFor(() => {
      const el = container.querySelector<HTMLElement>("[data-stage-parts]");
      expect(el?.querySelectorAll("[data-stage-toggle]").length).toBe(3);
      return el!;
    });
    const buttons = () => [...strip.querySelectorAll<HTMLButtonElement>("[data-stage-toggle]")];
    const selected = () => strip.querySelector<HTMLButtonElement>('[data-stage-toggle][aria-pressed="true"]')?.textContent;
    strip.getBoundingClientRect = () => new DOMRect(0, 0, 200, 40);
    buttons().forEach((button, index) => {
      button.getBoundingClientRect = () => new DOMRect(index * 90 - strip.scrollLeft, 0, 80, 36);
    });

    buttons()[0]!.focus();
    expect(fireEvent.keyDown(buttons()[0]!, { key: "ArrowRight" })).toBe(false);
    expect(document.activeElement).toBe(buttons()[1]);
    expect(selected()).toBe("second");
    expect(container.querySelector('a[href="https://example.org/second"]')).not.toBeNull();
    expect(fireEvent.keyDown(buttons()[1]!, { key: "ArrowDown" })).toBe(false);
    expect(document.activeElement).toBe(buttons()[2]);
    expect(selected()).toBe("third");
    expect(strip.scrollLeft).toBeGreaterThan(0);

    // Moving focus back onto the already-selected first part still reveals it.
    fireEvent.click(buttons()[0]!);
    expect(selected()).toBe("first");
    strip.scrollLeft = 120;
    buttons()[1]!.focus();
    expect(fireEvent.keyDown(buttons()[1]!, { key: "ArrowLeft" })).toBe(false);
    expect(document.activeElement).toBe(buttons()[0]);
    expect(selected()).toBe("first");
    expect(strip.scrollLeft).toBe(0);
    expect(buttons()[0]!.getBoundingClientRect().left).toBeGreaterThanOrEqual(0);

    const third = buttons()[2]!;
    strip.scrollLeft = 36;
    // The browser focuses the edge button on press, before the pointer is released.
    fireEvent.pointerDown(third, { pointerType: "mouse", clientX: 176 });
    third.focus();
    expect(strip.scrollLeft).toBe(36);
    fireEvent.click(third);
    expect(selected()).toBe("third");

    const second = buttons()[1]!;
    second.focus();
    strip.scrollLeft = 36;
    fireEvent.keyDown(second, { key: "Tab" });
    third.focus();
    expect(strip.scrollLeft).toBeGreaterThan(36);
  });

  test("DeliverableMediaGallery previews on desktop mouse hover, pins on click/tap/step without sliding, and opens slider from main media only", () => {
    const onOpenPart = vi.fn();
    const parts = [
      { label: "01-wide", role: "change" as const, kind: "file" as const, path: "wide.png", ref: null },
      { label: "02-tall", role: "change" as const, kind: "file" as const, path: "tall.png", ref: null },
      { label: "03-square", role: "change" as const, kind: "file" as const, path: "square.png", ref: null },
    ];
    const { container } = render(
      <TestWorkspace>
        <DeliverableMediaGallery kind="parts" id="D9" version={2} titlePrefix="Gallery" parts={parts} onOpenPart={onOpenPart} />
      </TestWorkspace>,
    );

    const label = () => container.querySelector("[data-gallery-active-label]")!.textContent;
    const counter = () => container.querySelector("[data-gallery-counter]")!.textContent;
    const strip = container.querySelector<HTMLElement>("[data-gallery-thumbs]")!;
    const thumb1 = container.querySelector<HTMLButtonElement>('[data-gallery-thumb="1"]')!;
    const thumb2 = container.querySelector<HTMLButtonElement>('[data-gallery-thumb="2"]')!;

    expect(label()).toBe("01-wide");
    expect(counter()).toBe("1 of 3");

    // Touch pointerEnter does NOT preview (no hover on phones).
    fireEvent.pointerEnter(thumb1, { pointerType: "touch" });
    expect(label()).toBe("01-wide");

    // Desktop mouse hover previews 02-tall without pinning, and leaving restores 01-wide.
    fireEvent.pointerEnter(thumb1, { pointerType: "mouse" });
    expect(label()).toBe("02-tall");
    expect(counter()).toBe("2 of 3");
    expect(thumb1.getAttribute("data-previewing")).toBe("true");
    expect(onOpenPart).not.toHaveBeenCalled();

    fireEvent.pointerLeave(strip, { pointerType: "mouse" });
    expect(label()).toBe("01-wide");
    expect(counter()).toBe("1 of 3");

    // Click (or touch tap) pins 02-tall and stays pinned after mouse leave; does not open slider.
    fireEvent.click(thumb1);
    fireEvent.pointerLeave(strip, { pointerType: "mouse" });
    expect(label()).toBe("02-tall");
    expect(thumb1.getAttribute("aria-pressed")).toBe("true");
    expect(onOpenPart).not.toHaveBeenCalled();

    // Next button steps and pins to 03-square without opening slider.
    fireEvent.click(container.querySelector<HTMLButtonElement>("[data-gallery-next]")!);
    expect(label()).toBe("03-square");
    expect(thumb2.getAttribute("aria-pressed")).toBe("true");
    expect(onOpenPart).not.toHaveBeenCalled();

    // Pressing the main displayed image opens the shared full-screen slider at the active slide key.
    fireEvent.click(container.querySelector<HTMLButtonElement>("[data-deliverable-image-trigger]")!);
    expect(onOpenPart).toHaveBeenCalledWith("change:03-square", expect.any(HTMLButtonElement));
  });

  test("DeliverableStage unifies file-viewer controls in compare mode and switches compare base to initial v1", async () => {
    const rect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-reading-column") ? new DOMRect(0, 0, 720, 400) : rect.call(this);
    });
    const calls = mockDeliverableTransport();
    const docV4 = {
      latest: 4,
      deliverable: { id: "D2", name: "Design Spec", note: "", task_id: "T1" },
      version: { turn: null, number: 4, based_on: 3, change: "Refined summary", source: "agent", created_at: "2026-10-10T12:00:00Z" },
      parts: [{ label: "spec", role: "whole", kind: "file", path: "spec.md", ref: null }],
      preceding: 3,
      following: null,
      verdicts: [],
      addresses: [],
      run: null,
    };
    const compare3to4 = {
      id: "D2",
      from: 3,
      to: 4,
      summary: { changed: 1, added: 0, removed: 0, unchanged: 0 },
      parts: [{
        label: "spec",
        status: "changed",
        from: { label: "spec", role: "whole", kind: "file", path: "spec.md", ref: null },
        to: { label: "spec", role: "whole", kind: "file", path: "spec.md", ref: null },
        diff: "--- a/spec.md\n+++ b/spec.md\n@@ -1,2 +1,2 @@\n # Spec\n-Old v3 line.\n+Final v4 line.\n",
      }],
    };
    const compare1to4 = {
      id: "D2",
      from: 1,
      to: 4,
      summary: { changed: 1, added: 0, removed: 0, unchanged: 0 },
      parts: [{
        label: "spec",
        status: "changed",
        from: { label: "spec", role: "whole", kind: "file", path: "spec.md", ref: null },
        to: { label: "spec", role: "whole", kind: "file", path: "spec.md", ref: null },
        diff: "--- a/spec.md\n+++ b/spec.md\n@@ -1,2 +1,2 @@\n # Spec\n-Original v1 draft.\n+Final v4 line.\n",
      }],
    };

    const { container } = render(
      <TestWorkspace>
        <DeliverableStage target={{ kind: "deliverable", id: "D2", version: 4, mode: "compare" }} />
      </TestWorkspace>,
    );

    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D2") && !c.url.includes("from="))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D2") && !c.url.includes("from="))!.answer(docV4));
    await waitFor(() => expect(calls.some(c => c.url.includes("from=3") && c.url.includes("to=4"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("from=3") && c.url.includes("to=4"))!.answer(compare3to4));
    const partUrl = deliverablePartPath("D2", 4, "spec");
    const partCall = calls.find(c => c.url.includes(partUrl));
    if (partCall) await act(async () => partCall.answerText("# Spec\nFinal v4 line.\n"));

    // The desktop top bar offers both layouts when the reading column fits them.
    await waitFor(() => expect(container.querySelector("[data-compare-range]")?.textContent).toBe("Version 3 → Version 4"));
    expect(container.querySelector("[data-inbox-subbar]")).not.toBeNull();
    expect(container.querySelector("[data-deliverable-source-toggle]")).not.toBeNull();
    expect(container.querySelector("[data-deliverable-split-toggle]")).not.toBeNull();
    expect(container.querySelector("[data-viewer-copy-text]")).not.toBeNull();
    expect(container.querySelector("[data-viewer-download]")).not.toBeNull();

    // Switching compare base to Initial (v1) fetches from=1&to=4 and updates the rendered word diff.
    fireEvent.click(container.querySelector<HTMLButtonElement>("[data-compare-base-initial]")!);
    await waitFor(() => expect(calls.some(c => c.url.includes("from=1") && c.url.includes("to=4"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("from=1") && c.url.includes("to=4"))!.answer(compare1to4));
    await waitFor(() => expect(container.querySelector("[data-compare-range]")?.textContent).toBe("Version 1 → Version 4"));
    await screen.findByText(/Original v1 draft/);

    // Toggling Source switches from prose word diff to source line diff.
    const sourceButtons = container.querySelectorAll<HTMLButtonElement>("[data-deliverable-source-toggle] button");
    fireEvent.click(sourceButtons[1]!);
    await waitFor(() => expect(container.querySelector("[data-line-rows]")).not.toBeNull());
  });

  test("CheckStage switches cleanly across multiple N:M verdict subjects using embedded DeliverableStage", async () => {
    const calls = mockDeliverableTransport();
    const { container } = render(
      <TestWorkspace>
        <CheckStage target={{ kind: "checklist", task: "T1", item: "C2" }} checklist={{ state: "ready" }} />
      </TestWorkspace>,
    );

    await waitFor(() => expect(calls.some(c => c.url.includes("item=C2"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("item=C2"))!.answer({
      task: "T1",
      item: "C2",
      text: "Screen and spec match",
      verdicts: [
        {
          seq: 1,
          kind: "ok",
          at: "2026-10-10T11:00:00Z",
          run_id: null,
          note: "Both deliverables match",
          subjects: [
            { deliverable: "D1", name: "Slider screen", version: 2, preview: { label: "phone", kind: "file", path: "phone.png", ref: null } },
            { deliverable: "D2", name: "Release Guide", version: 1, preview: { label: "guide", kind: "file", path: "guide.md", ref: null } },
          ],
          evidence: [],
          addressedBy: [],
        },
      ],
      now: { status: "ok", verdict: 1 },
      asOf: null,
    }));

    // Subject switcher shows both inspected deliverables.
    await waitFor(() => expect(container.querySelectorAll("[data-check-subjects] button").length).toBe(2));
    expect(container.querySelector('[data-check-subject="D1"]')?.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D1") && !c.url.includes("from="))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D1") && !c.url.includes("from="))!.answer(FRAME_D1_V2));
    await waitFor(() => expect(container.querySelector('[data-deliverable-stage="D1"][data-deliverable-embedded]')).not.toBeNull());

    // Switching to the second subject mounts the embedded DeliverableStage for D2.
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-check-subject="D2"]')!);
    expect(container.querySelector('[data-check-subject="D2"]')?.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D2") && !c.url.includes("from="))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D2") && !c.url.includes("from="))!.answer(FRAME_DOC_V1));
    const guideUrl = deliverablePartPath("D2", 1, "guide");
    await waitFor(() => expect(calls.some(c => c.url.includes(guideUrl))).toBe(true));
    await act(async () => calls.find(c => c.url.includes(guideUrl))!.answerText("# Matched Guide"));
    await screen.findByText("Matched Guide");
    expect(container.querySelector('[data-deliverable-stage="D2"][data-deliverable-embedded]')).not.toBeNull();
  });

  test("text deliverables open the document stage and offer file-viewer controls in the resource panel", async () => {
    const calls = mockDeliverableTransport();
    const data = screenData(tree({
      tasks: [dto()],
      history: { T1: historyFixture([{ id: "L1", kind: "report", title: "Docs", summary: "![Release guide](deliverable:D2@1)" }]) },
    }));
    const reportView = render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);

    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D2"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D2"))!.answer(FRAME_DOC_V1));
    const partUrl = deliverablePartPath("D2", 1, "guide");
    await waitFor(() => expect(calls.some(c => c.url.includes(partUrl))).toBe(true));
    await act(async () => calls.find(c => c.url.includes(partUrl))!.answerText("# Heading\n\nCheck [docs](https://example.com) now."));

    // Clicking an inline link inside the document preview does not hijack navigation.
    const link = await screen.findByRole("link", { name: "docs" });
    fireEvent.click(link);
    expect(useViewStore.getState().view).toBeNull();
    expect(useViewStore.getState().image).toBeNull();

    // Clicking the document text opens DeliverableStage (never the image slider).
    fireEvent.click(screen.getByText("Heading"));
    expect(useViewStore.getState().image).toBeNull();
    expect(viewerTarget(useViewStore.getState().view!)).toMatchObject({ kind: "deliverable", id: "D2", version: 1 });
    reportView.unmount();

    render(
      <TestWorkspace data={data}>
        <DeliverableStage target={{ kind: "deliverable", id: "D2", version: 1 }} presentation="panel" />
      </TestWorkspace>,
    );

    await screen.findByText("Heading");
    expect(document.querySelector('[data-deliverable-stage] [data-viewer-copy-text]')).not.toBeNull();
    expect(document.querySelector('[data-deliverable-stage] [data-viewer-download]')?.getAttribute("href")).toContain("?download=1");

    const sourceButtons = document.querySelectorAll<HTMLButtonElement>('[data-deliverable-source-toggle] button');
    expect(sourceButtons.length).toBe(2);
    fireEvent.click(sourceButtons[1]!);
    await waitFor(() => expect(document.querySelector('[data-deliverable-stage] [data-line-rows]')).not.toBeNull());
  });

  test("single-version whole-only deliverable still shows version and creation timestamp on the desktop top bar", async () => {
    const calls = mockDeliverableTransport();
    const { container } = render(
      <TestWorkspace>
        <DeliverableStage target={{ kind: "deliverable", id: "D2", version: 1 }} />
      </TestWorkspace>,
    );

    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D2"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D2"))!.answer(FRAME_DOC_V1));
    const partUrl = deliverablePartPath("D2", 1, "guide");
    await waitFor(() => expect(calls.some(c => c.url.includes(partUrl))).toBe(true));
    await act(async () => calls.find(c => c.url.includes(partUrl))!.answerText("# Solo note"));

    await screen.findByText("Solo note");
    expect(container.querySelector("[data-deliverable-modebar]")).toBeNull();
    const subbar = container.querySelector("[data-inbox-subbar]")!;
    expect(subbar).not.toBeNull();
    expect(subbar.textContent).toContain("Version 1");
    const timeEl = subbar.querySelector("time");
    expect(timeEl?.getAttribute("dateTime")).toBe("2026-10-10T12:00:00Z");
    expect(timeEl?.textContent?.trim()).toBeTruthy();
  });
});

describe("opened check points", () => {
  const verdict = (seq: number, kind: "ok" | "ng", note: string) => ({
    seq, kind, at: "2026-10-10T10:00:00Z", run_id: null, note, subjects: [], evidence: [], addressedBy: [],
  });
  const history = (at: { status: "ok" | "ng"; verdict: number } | null) => ({
    task: "T1", item: "C3", text: "Guide works", verdicts: [verdict(1, "ng", "First NG note"), verdict(2, "ok", "Later OK note")],
    now: { status: "ok", verdict: 2 }, asOf: at,
  });

  test("moving to another point of the same check shows no earlier verdict as the new one while it is read", async () => {
    const calls = mockDeliverableTransport();
    const target = (seq?: number) => ({ kind: "checklist" as const, task: "T1", item: "C3", seq });
    const view = render(<TestWorkspace><CheckStage target={target()} checklist={{ state: "ready" }} /></TestWorkspace>);
    await waitFor(() => expect(calls.some(c => c.url.includes("item=C3"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("item=C3"))!.answer(history(null)));
    await waitFor(() => expect(screen.getByText("Later OK note")).toBeTruthy());

    view.rerender(<TestWorkspace><CheckStage target={target(1)} checklist={{ state: "ready" }} /></TestWorkspace>);
    await waitFor(() => expect(calls.some(c => c.url.includes("item=C3") && c.url.includes("at=1"))).toBe(true));
    expect(screen.queryByText("Later OK note")).toBeNull();
    await act(async () => calls.find(c => c.url.includes("at=1"))!.answer(history({ status: "ng", verdict: 1 })));
    await waitFor(() => expect(screen.getByText("First NG note")).toBeTruthy());
    expect(view.container.querySelector("[data-past-verdict-banner]")).not.toBeNull();
  });
});
