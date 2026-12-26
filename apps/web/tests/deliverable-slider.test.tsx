import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import { deliverablePartPath } from "@alpacawork/contract";
import { startI18n } from "@alpacawork/i18n";
import { queryClient } from "@/data/query-client";
import { deliverableMediumId } from "@/domain/markdown";
import { viewerTarget } from "@/domain/viewer-target";
import { CheckStage } from "@/features/reader/CheckStage";
import { DeliverableItemList } from "@/features/reader/DeliverableItemList";
import { DeliverableMediaGallery } from "@/features/reader/DeliverableMediaGallery";
import { DeliverablePartCompare } from "@/features/reader/DeliverablePartView";
import { DeliverableStage } from "@/features/reader/DeliverableStage";
import { ReportFeed } from "@/features/reader/ReportFeed";
import { useViewStore } from "@/state/view-store";
import { TestWorkspace, dto, historyFixture, narrowScreen, screenData, tree } from "./fixtures";

vi.mock("../src/features/reader/diff/diff-runtime", () => ({
  highlightDiff: async () => [],
  startPainting: () => {},
}));

// Pictures never load here, so none is waited for.
vi.mock("@/features/reader/media-size", async original => ({ ...await original<object>(), mediaMeasured: () => true, measureMedia: async () => {} }));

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
    const stageView = render(<TestWorkspace><DeliverableStage onFollow={() => {}} target={{ kind: "deliverable", id: "D1", version: 2, mode: "whole" }} /></TestWorkspace>);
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
    await waitFor(() => expect(document.querySelector("[data-image-slider-modal]")).not.toBeNull());
    expect(document.querySelector("[data-image-slider-current] img")?.getAttribute("src")).toBe("/api/deliverables/D1/versions/1/parts/phone");
  });

  test("DeliverableStage opens comparison images with the clicked side's version media and keeps annotations", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const calls = mockDeliverableTransport();
    const frame = {
      latest: 2,
      deliverable: { id: "D1", name: "Gallery", note: "", task_id: "T1" },
      version: { turn: null, number: 2, based_on: 1, change: "Updated media", source: "agent", created_at: "2026-10-10T12:00:00Z" },
      parts: [
        { label: "phone", role: "whole", kind: "file", path: "phone.png", ref: null },
        { label: "clip", role: "whole", kind: "file", path: "clip.mp4", ref: null },
        { label: "header", role: "change", kind: "file", path: "header.png", ref: null, source_label: "phone", area_x: 10, area_y: 20, area_w: 100, area_h: 40 },
      ],
      preceding: 1, following: null, verdicts: [], addresses: [], run: null,
    };
    const comparison = {
      id: "D1", from: 1, to: 2, summary: { changed: 1, added: 0, removed: 0, unchanged: 1 },
      parts: [
        {
          label: "phone", status: "changed",
          from: { label: "phone", role: "whole", kind: "file", path: "phone-v1.png", ref: null },
          to: { label: "phone", role: "whole", kind: "file", path: "phone.png", ref: null },
          diff: null,
        },
        {
          label: "clip", status: "unchanged",
          from: { label: "clip", role: "whole", kind: "file", path: "clip-v1.mp4", ref: null },
          to: { label: "clip", role: "whole", kind: "file", path: "clip.mp4", ref: null },
          diff: null,
        },
      ],
    };
    const view = render(
      <TestWorkspace>
        <DeliverableStage onFollow={() => {}} target={{ kind: "deliverable", id: "D1", version: 2, mode: "compare", against: 1 }} />
      </TestWorkspace>,
    );
    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D1") && !c.url.includes("from="))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D1") && !c.url.includes("from="))!.answer(frame));
    await waitFor(() => expect(calls.some(c => c.url.includes("from=1") && c.url.includes("to=2"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("from=1") && c.url.includes("to=2"))!.answer(comparison));

    const triggers = await waitFor(() => {
      const buttons = [...view.container.querySelectorAll<HTMLButtonElement>('[data-focus-compare] [data-deliverable-image-trigger]')];
      expect(buttons).toHaveLength(2);
      return buttons;
    });

    const currentSrc = () => document.querySelector("[data-image-slider-current] [data-image-slider-large]")?.getAttribute("src");
    fireEvent.click(triggers[0]!);
    await screen.findByText("1 of 2");
    expect(document.querySelector("[data-image-slider-current] img")?.getAttribute("src")).toBe("/api/deliverables/D1/versions/1/parts/phone");
    const fromImage = document.querySelector<HTMLImageElement>("[data-image-slider-current] img")!;
    Object.defineProperty(fromImage, "naturalWidth", { value: 400, configurable: true });
    Object.defineProperty(fromImage, "naturalHeight", { value: 300, configurable: true });
    fireEvent.load(fromImage);
    await waitFor(() => expect(document.querySelector('[data-image-slider-current] [data-annotation="change"]')).not.toBeNull());
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
    await waitFor(() => expect(currentSrc()).toContain("/api/deliverables/D1/versions/1/parts/clip"));
    expect(screen.getByText("2 of 2")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(document.querySelector("[data-image-slider-modal]")).toBeNull());

    fireEvent.click(triggers[1]!);
    await screen.findByText("1 of 2");
    expect(currentSrc()).toBe("/api/deliverables/D1/versions/2/parts/header");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
    await waitFor(() => expect(currentSrc()).toContain("/api/deliverables/D1/versions/2/parts/clip"));
  });

  test("an unchanged item names both versions once, on its column, also when it carries a verdict", () => {
    const part = { label: "phone", role: "whole" as const, kind: "file" as const, path: "phone.png", ref: null };
    const { container } = render(
      <TestWorkspace>
        <DeliverablePartCompare onFollow={() => {}} id="D1" fromVersion={1} toVersion={2} toVerdictBadge="ng"
          pair={{ label: "phone", status: "unchanged", from: part, to: part, diff: null }} />
      </TestWorkspace>,
    );
    expect(within(container).getAllByText("Version 2")).toHaveLength(1);
    expect(within(container).getByText("Same as version 1")).not.toBeNull();
    expect(container.querySelector("[data-compare-range]")).toBeNull();
  });

  test("DeliverableItemList keeps unchanged options searchable without previous-turn marks when no base exists", () => {
    const onPick = vi.fn();
    const { container } = render(
      <DeliverableItemList
        layout="sidebar"
        options={[{ label: "changed" }]}
        unchangedOptions={[{ label: "same" }, { label: "returned" }]}
        selected="same"
        onPick={onPick}
      />,
    );
    const rows = () => [...container.querySelectorAll<HTMLButtonElement>("[data-deliverable-item]")];
    expect(rows()).toHaveLength(3);
    expect(rows()[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector('[data-deliverable-item-mark]')).toBeNull();
    expect(within(container.querySelector('[data-deliverable-item-group="unchanged"]')!).getByRole("button", { name: "returned" })).not.toBeNull();

    fireEvent.change(container.querySelector("[data-deliverable-item-search]")!, { target: { value: "RETURNED" } });
    expect(rows()).toHaveLength(1);
    fireEvent.click(rows()[0]!);
    expect(onPick).toHaveBeenCalledWith("returned");

    fireEvent.change(container.querySelector("[data-deliverable-item-search]")!, { target: { value: "missing" } });
    expect(container.querySelector("[data-deliverable-item-empty]")).not.toBeNull();
  });

  test("the item list follows the selected comparison and shows previous-turn changes only in whole view", async () => {
    const calls = mockDeliverableTransport();
    const { container } = render(
      <TestWorkspace>
        <DeliverableStage onFollow={() => {}} target={{ kind: "deliverable", id: "D1", version: 2, mode: "whole" }} />
      </TestWorkspace>,
    );
    const request = (predicate: (url: string) => boolean) => waitFor(() => {
      const call = calls.find(entry => entry.url.includes("deliverable/get") && predicate(entry.url));
      expect(call).toBeDefined();
      return call!;
    });
    const frame = await request(url => url.includes("version=2"));
    await act(async () => frame.answer({ ...FRAME_D1_V2, itemChanges: { base: 1, turn: 3, changed: [], added: ["phone"] } }));
    const list = () => container.querySelector('[data-deliverable-items="sidebar"]');
    const row = (label: string) => list()?.querySelector(`[data-deliverable-item="${label}"]`);
    await waitFor(() => expect(row("phone")?.querySelector('[data-deliverable-item-mark="added"]')).toBeTruthy());
    expect(list()?.querySelector("[data-deliverable-turn-diff]")).toBeTruthy();

    fireEvent.click(container.querySelector('[data-deliverable-modes] [data-seg="compare"]')!);
    const compare = await request(url => url.includes("from=1") && url.includes("to=2"));
    const removed = { label: "old", role: "whole", kind: "file", path: "old.png", ref: null };
    await act(async () => compare.answer({ ...COMPARE_D1_1_2,
      summary: { changed: 1, added: 0, removed: 1, unchanged: 0 },
      parts: [...COMPARE_D1_1_2.parts, { label: "old", status: "removed", from: removed, to: null, diff: null }],
    }));
    // Each item says in words what happened to it, as nothing else on the screen explains the dots.
    await waitFor(() => expect(row("old")?.textContent).toContain("Removed"));
    expect(row("phone")?.textContent).toContain("Changed");
    expect(list()?.querySelector("[data-deliverable-turn-diff]")).toBeNull();

    fireEvent.click(container.querySelector('[data-deliverable-modes] [data-seg="change"]')!);
    await waitFor(() => expect(list()).toBeNull());
  });

  test("wide DeliverableStage searches the item list, selects the last item, and moves with arrow keys", async () => {
    const calls = mockDeliverableTransport();
    const labels = [...Array.from({ length: 23 }, (_, index) => `item-${String(index + 1).padStart(2, "0")}`), "last-item"];
    const { container } = render(
      <TestWorkspace>
        <DeliverableStage onFollow={() => {}} target={{ kind: "deliverable", id: "D1" }} />
      </TestWorkspace>,
    );
    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D1"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D1"))!.answer({
      latest: 1,
      deliverable: { id: "D1", name: "Parts", note: "" },
      version: { turn: null, number: 1, based_on: null, change: null, source: "agent", created_at: "2026-10-10T12:00:00Z" },
      parts: labels.map(label => ({ label, role: "whole", kind: "url", path: null, ref: `https://example.org/${label}` })),
      preceding: null, following: null, verdicts: [], addresses: [], run: null,
    }));

    const list = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('[data-deliverable-items="sidebar"] [data-deliverable-item-scroll]');
      expect(el?.querySelectorAll("[data-deliverable-item]").length).toBe(24);
      return el!;
    });
    const rows = () => [...list.querySelectorAll<HTMLButtonElement>("[data-deliverable-item]")];
    const selected = () => list.querySelector<HTMLButtonElement>('[data-deliverable-item][aria-pressed="true"]')?.dataset.deliverableItem;

    rows()[0]!.focus();
    expect(fireEvent.keyDown(rows()[0]!, { key: "ArrowRight" })).toBe(false);
    expect(document.activeElement).toBe(rows()[1]);
    expect(selected()).toBe("item-02");
    expect(container.querySelector('a[href="https://example.org/item-02"]')).not.toBeNull();
    expect(fireEvent.keyDown(rows()[1]!, { key: "ArrowDown" })).toBe(false);
    expect(selected()).toBe("item-03");
    expect(fireEvent.keyDown(rows()[2]!, { key: "ArrowLeft" })).toBe(false);
    expect(selected()).toBe("item-02");

    const search = container.querySelector<HTMLInputElement>("[data-deliverable-item-search]")!;
    fireEvent.change(search, { target: { value: "LAST" } });
    expect(rows()).toHaveLength(1);
    fireEvent.click(rows()[0]!);
    expect(selected()).toBe("last-item");
    expect(container.querySelector('a[href="https://example.org/last-item"]')).not.toBeNull();
  });

  test("narrow DeliverableStage opens the searchable item list from the current item and steps with previous/next", async () => {
    const narrow = narrowScreen(true);
    onTestFinished(() => narrow.restore());
    const calls = mockDeliverableTransport();
    const labels = [...Array.from({ length: 23 }, (_, index) => `item-${String(index + 1).padStart(2, "0")}`), "last-item"];
    const { container } = render(
      <TestWorkspace>
        <DeliverableStage onFollow={() => {}} presentation="panel" target={{ kind: "deliverable", id: "D1" }} />
      </TestWorkspace>,
    );
    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D1"))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D1"))!.answer({
      latest: 1,
      deliverable: { id: "D1", name: "Parts", note: "" },
      version: { turn: null, number: 1, based_on: null, change: null, source: "agent", created_at: "2026-10-10T12:00:00Z" },
      parts: labels.map(label => ({ label, role: "whole", kind: "url", path: null, ref: `https://example.org/${label}` })),
      preceding: null, following: null, verdicts: [], addresses: [], run: null,
    }));

    const bar = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('[data-deliverable-items="compact"]');
      expect(el).not.toBeNull();
      return el!;
    });
    const trigger = bar.querySelector<HTMLButtonElement>("[data-open-item-sheet]")!;
    const prev = bar.querySelector<HTMLButtonElement>("[data-deliverable-item-prev]")!;
    const next = bar.querySelector<HTMLButtonElement>("[data-deliverable-item-next]")!;
    expect(trigger.textContent).toContain("item-01");
    expect(trigger.textContent).toContain("24");
    expect(prev.disabled).toBe(true);
    fireEvent.click(next);
    expect(trigger.textContent).toContain("item-02");
    expect(prev.disabled).toBe(false);
    fireEvent.click(prev);
    expect(trigger.textContent).toContain("item-01");

    fireEvent.click(trigger);
    const search = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>("[data-deliverable-item-search]");
      expect(input).not.toBeNull();
      return input!;
    });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "last" } });
    const only = document.querySelector<HTMLButtonElement>("[data-deliverable-item]")!;
    expect(only.dataset.deliverableItem).toBe("last-item");
    fireEvent.click(only);
    await waitFor(() => expect(document.querySelector("[data-deliverable-item-search]")).toBeNull());
    expect(trigger.textContent).toContain("last-item");
    expect(trigger.textContent).toContain("24");
    expect(container.querySelector('a[href="https://example.org/last-item"]')).not.toBeNull();

    fireEvent.click(trigger);
    const selected = await waitFor(() => {
      const row = document.querySelector<HTMLButtonElement>('[data-deliverable-item="last-item"]');
      expect(row).not.toBeNull();
      return row!;
    });
    expect(selected.getAttribute("aria-pressed")).toBe("true");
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
        <DeliverableStage onFollow={() => {}} target={{ kind: "deliverable", id: "D2", version: 4, mode: "compare" }} />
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
    const base = () => container.querySelector<HTMLSelectElement>("[data-compare-base-select]")!;
    await screen.findByText(/Old v3 line/);
    expect([...base().options].map(option => option.text)).toEqual(["Previous (Version 3)", "Version 2", "Initial (Version 1)"]);
    expect(base().value).toBe("3");
    expect(container.querySelector("[data-inbox-subbar]")).not.toBeNull();
    expect(container.querySelector("[data-deliverable-source-toggle]")).not.toBeNull();
    expect(container.querySelector("[data-deliverable-split-toggle]")).not.toBeNull();
    expect(container.querySelector("[data-viewer-copy-text]")).not.toBeNull();
    expect(container.querySelector("[data-viewer-download]")).not.toBeNull();

    // Switching compare base to Initial (v1) fetches from=1&to=4 and updates the rendered word diff.
    fireEvent.change(base(), { target: { value: "1" } });
    await waitFor(() => expect(calls.some(c => c.url.includes("from=1") && c.url.includes("to=4"))).toBe(true));
    // Until that comparison is here the last one stays drawn, and the control already shows what was chosen.
    expect(base().value).toBe("1");
    expect(screen.queryByText(/Old v3 line/)).not.toBeNull();
    await act(async () => calls.find(c => c.url.includes("from=1") && c.url.includes("to=4"))!.answer(compare1to4));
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

    await waitFor(() => expect(calls.some(c => c.url.includes("deliverable/get") && c.url.includes("id=D1") && !c.url.includes("from="))).toBe(true));
    await act(async () => calls.find(c => c.url.includes("deliverable/get") && c.url.includes("id=D1") && !c.url.includes("from="))!.answer(FRAME_D1_V2));
    await waitFor(() => expect(container.querySelector('[data-deliverable-stage="D1"][data-deliverable-embedded]')).not.toBeNull());

    // Subject switcher shows both inspected deliverables.
    await waitFor(() => expect(container.querySelectorAll("[data-check-subjects] button").length).toBe(2));
    expect(container.querySelector('[data-check-subject="D1"]')?.getAttribute("aria-pressed")).toBe("true");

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
        <DeliverableStage onFollow={() => {}} target={{ kind: "deliverable", id: "D2", version: 1 }} presentation="panel" />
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
        <DeliverableStage onFollow={() => {}} target={{ kind: "deliverable", id: "D2", version: 1 }} />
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
