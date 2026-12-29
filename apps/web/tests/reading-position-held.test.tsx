import { useLayoutEffect, useRef } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PreservedSurface } from "../src/components/ui/preserved-surface";
import { DisclosureBody } from "../src/components/ui/disclosure";
import { forgetInnerScroll, heldReport, keepPressedRow, readInnerScroll, rememberInnerScroll, restoreClampedScroll, useReaderReportPosition } from "../src/features/reader/reading-position";
import { DetailBody } from "../src/features/reader/turns/TurnJob";
import { scrollReport } from "../src/features/reader/scroll-report";
import { layoutTop } from "../src/lib/reading-scroll";

afterEach(() => { vi.restoreAllMocks(); });

test("a bordered card becoming an offset parent does not shift the pressed row", () => {
  const card = document.createElement("div");
  const row = document.createElement("button");
  card.append(row);
  let positioned = false;
  vi.spyOn(card, "offsetTop", "get").mockReturnValue(100);
  vi.spyOn(card, "clientTop", "get").mockReturnValue(1);
  vi.spyOn(row, "offsetParent", "get").mockImplementation(() => positioned ? card : null);
  vi.spyOn(row, "offsetTop", "get").mockImplementation(() => positioned ? 20 : 121);

  const before = layoutTop(row);
  positioned = true;

  expect(layoutTop(row)).toBe(before);
});

const rebase = () => {};
/** Each row's own key leads the keys it moves by; a row taking others in names theirs after it ("reply b"). */
function Column({ rows }: { rows: string[] }) {
  const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
  useReaderReportPosition(content, "T1", placing, rebase);
  return <div ref={content} data-reader-content><ul data-report-feed>
    {rows.map(row => <li key={row} data-report-key={row.split(" ")[0]} data-motion-key={row} />)}</ul></div>;
}

/** Each report is 100px, one under the other; the column shows 300px of `height` (default 1000) and is scrolled by `scroll.top`. */
function stubLayout() {
  const scroll = { top: 150, height: 1000 };
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    return this.matches("li") ? [...this.parentElement!.children].indexOf(this) * 100 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.matches("li") ? 100 : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-reader-content") ? scroll.top : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { if (this.hasAttribute("data-reader-content")) scroll.top = value; });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => 300);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => scroll.height);
  return scroll;
}

test("a held report that goes, drawn on only as it fades out, leaves the next report in view held", async () => {
  const scroll = stubLayout();
  const { container } = render(<Column rows={["a", "b", "c", "d", "e"]} />);
  const area = container.querySelector<HTMLElement>("[data-reader-content]")!, feed = area.querySelector("ul")!;
  // b, read from its middle, is held.
  expect((heldReport(area)?.row as HTMLElement | undefined)?.dataset.reportKey).toBe("b");
  await act(async () => {
    // Two reports arrive at the top while b goes: it is put back at the list's end, out of the flow, as it fades out.
    const b = feed.querySelector<HTMLElement>('[data-report-key="b"]')!;
    b.toggleAttribute("inert", true);
    feed.append(b);
    for (const key of ["y", "x"]) { const row = document.createElement("li"); row.dataset.reportKey = key; feed.prepend(row); }
    expect((heldReport(area)?.row as HTMLElement | undefined)?.dataset.reportKey).toBe("c");
    await Promise.resolve();
  });
  // c stood 50px down the screen and still does: the column moved by the 100px the reports above it added.
  expect(scroll.top).toBe(250);
  expect((heldReport(area)?.row as HTMLElement | undefined)?.dataset.reportKey).toBe("c");
});

test("a report that moved under the held one is held where it moved to once that one goes", async () => {
  const scroll = stubLayout();
  const { container } = render(<Column rows={["a", "b", "c", "d", "e"]} />);
  const area = container.querySelector<HTMLElement>("[data-reader-content]")!, feed = area.querySelector("ul")!;
  const report = (key: string) => { const row = document.createElement("li"); row.dataset.reportKey = key; return row; };
  // A report arrives under b, which is held: c moves 100px down the screen, to 150px.
  await act(async () => { feed.querySelector('[data-report-key="c"]')!.before(report("y")); await Promise.resolve(); });
  expect(scroll.top).toBe(150);
  expect(heldReport(area)).toMatchObject({ shift: 0 });
  // Then b goes: c is held at 150px down the screen, where it is now, not where it was when the column last moved.
  await act(async () => { feed.querySelector('[data-report-key="b"]')!.remove(); await Promise.resolve(); });
  expect(heldReport(area)?.row).toBe(feed.querySelector('[data-report-key="c"]'));
  expect(scroll.top).toBe(50);
});

test("a held report taken into another (a reply taking in the request it passed on) holds that one where it stood", async () => {
  const scroll = stubLayout();
  const { container, rerender } = render(<Column rows={["a", "b", "c", "d", "e"]} />);
  const area = container.querySelector<HTMLElement>("[data-reader-content]")!;
  expect((heldReport(area)?.row as HTMLElement | undefined)?.dataset.reportKey).toBe("b");
  // A report arrives at the top as the reply takes b's place: the reply, not c, is held, 50px up the screen as b was.
  await act(async () => { rerender(<Column rows={["x", "a", "reply b", "c", "d", "e"]} />); await Promise.resolve(); });
  expect((heldReport(area)?.row as HTMLElement | undefined)?.dataset.reportKey).toBe("reply");
  expect(scroll.top).toBe(250);
});

test("a scrolled working row stays anchored when history rows arrive beneath it as it moves into its turn", async () => {
  const scroll = stubLayout();
  scroll.top = 50;
  function WorkingColumn({ placed }: { placed: boolean }) {
    const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderReportPosition(content, "T1", placing, rebase);
    return <div ref={content} data-reader-content><ul data-report-feed>
      {!placed && <li key="top" data-working-row="" data-motion-key="working" />}
      {placed && <li key="nested" data-working-row="" data-motion-key="working" />}
      {placed && <li key="new-req" data-report-key="new-req" data-motion-key="new-req" />}
      {placed && <li key="prev-done" data-report-key="prev-done" data-motion-key="prev-done" />}
      <li key="old" data-report-key="old" data-motion-key="old" />
    </ul></div>;
  }
  const { container, rerender } = render(<WorkingColumn placed={false} />);
  const area = container.querySelector<HTMLElement>("[data-reader-content]")!;
  expect(heldReport(area)?.key).toBe("working");
  await act(async () => { rerender(<WorkingColumn placed={true} />); await Promise.resolve(); });
  expect(heldReport(area)?.key).toBe("working");
  expect(scroll.top).toBe(50);
});

test("restoreClampedScroll recovers scrollTop clamped by a transient shrink without overriding explicit jumps", async () => {
  const scroll = stubLayout();
  scroll.top = 700;
  const { container } = render(<Column rows={["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]} />);
  const area = container.querySelector<HTMLElement>("[data-reader-content]")!, feed = area.querySelector("ul")!;
  // Browser clamps scrollTop down by 300px while content briefly shrinks to 700px, even if settle() runs before motion braces it back.
  await act(async () => {
    scroll.height = 700;
    scroll.top = 400;
    feed.append(document.createElement("span"));
    await Promise.resolve();
  });
  expect(scroll.top).toBe(400);
  scroll.height = 1000;
  restoreClampedScroll(area, 300);
  expect(scroll.top).toBe(700);

  // Explicit link jump via scrollReport to 400px (coinciding with a 300px bottom-clamp window) must never be rewound.
  const target = feed.querySelector<HTMLElement>('[data-report-key="e"]')!;
  vi.spyOn(area, "getBoundingClientRect").mockImplementation(() => ({ top: 0, bottom: 300, left: 0, right: 400, width: 400, height: 300, x: 0, y: 0, toJSON: () => {} }));
  vi.spyOn(target, "getBoundingClientRect").mockImplementation(() => ({ top: 400 - scroll.top, bottom: 500 - scroll.top, left: 0, right: 400, width: 400, height: 100, x: 0, y: 400 - scroll.top, toJSON: () => {} }));
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => { frames.push(cb); return frames.length; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ matches: query.includes("reduced-motion"), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }));
  const stop = scrollReport(target, "start");
  // Step 1 lands at 400px while the explicit jump still owns the column.
  frames.shift()!(16);
  expect(scroll.top).toBe(400);
  restoreClampedScroll(area, 300);
  expect(scroll.top).toBe(400);
  // Even after the jump completes and settles, a subsequent height restoration does not rewind 400 -> 700.
  frames.shift()!(32);
  restoreClampedScroll(area, 300);
  expect(scroll.top).toBe(400);
  stop?.();
});

test("an opened live report keeps its exact reading position across WorkingCard -> WorkRow handoff when unscrolled and when scrolled with bottom clamp", async () => {
  const scroll = { top: 0, height: 600 };
  let workingTop = 200;
  let settledTop = 337;
  let anchorHeight = 180;
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    if (this.dataset.readingAnchor === "turn-row:t1:report:j1") {
      return this.closest("[data-working-row]") ? workingTop : settledTop;
    }
    return 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.readingAnchor ? anchorHeight : 120;
  });
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-reader-content") ? scroll.top : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { if (this.hasAttribute("data-reader-content")) scroll.top = value; });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => 300);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => scroll.height);

  const preSettle: { current: ReturnType<typeof heldReport> } = { current: null };
  function HandoffColumn({ working, openReport = true, otherTurn = false }: { working: boolean; openReport?: boolean; otherTurn?: boolean }) {
    const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderReportPosition(content, "T1", placing, rebase);
    useLayoutEffect(() => {
      if (content.current) preSettle.current = heldReport(content.current);
    }, [working, openReport, otherTurn]);
    return <div ref={content} data-reader-content><ul data-report-feed>
      {working
        ? <li key="working" data-working-row="" data-motion-key="working work:t1">
            {openReport && <span data-reading-anchor="turn-row:t1:report:j1">reading report</span>}
          </li>
        : <li key="work" data-work-row="t1" data-motion-key="work:t1">
            {openReport && <div data-reading-anchor="turn-row:t1:report:j1">reading report</div>}
          </li>}
      {otherTurn && <li key="work-other" data-work-row="t2" data-motion-key="work:t2"><div data-reading-anchor="turn-row:t2:report:j9">other turn</div></li>}
    </ul></div>;
  }

  // Case 1: Unscrolled (scrollTop === 0) LiveFlow -> WorkRow handoff where WorkRow adds +137px header above the report.
  const first = render(<HandoffColumn working />);
  const area1 = first.container.querySelector<HTMLElement>("[data-reader-content]")!;
  await act(async () => {
    // Trigger initial capture of the visible live reading anchor at scrollTop === 0.
    area1.querySelector("ul")!.append(document.createComment("sync"));
    await Promise.resolve();
  });
  expect(scroll.top).toBe(0);

  // Swap WorkingCard -> WorkRow where the same report now sits 137px lower (offsetTop = 337).
  await act(async () => {
    first.rerender(<HandoffColumn working={false} otherTurn />);
    await Promise.resolve();
  });
  const settledAnchor = first.container.querySelector<HTMLElement>('[data-reading-anchor="turn-row:t1:report:j1"]')!;
  // heldReport() called in useLayoutEffect before MutationObserver (as useListMotion does) stays idempotent and reports the exact shift.
  expect(preSettle.current?.row).toBe(settledAnchor);
  expect(preSettle.current?.shift).toBe(137);
  expect(scroll.top).toBe(137);
  first.unmount();

  // Case 2: Scrolled LiveFlow -> WorkRow handoff where shrinking causes browser bottom clamp to scrollTop = 100.
  scroll.height = 1000;
  scroll.top = 500;
  workingTop = 620; // viewport Y = 620 - 500 = 120px
  anchorHeight = 220;
  const second = render(<HandoffColumn working />);
  const area = second.container.querySelector<HTMLElement>("[data-reader-content]")!;
  await act(async () => {
    area.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
  });
  expect(scroll.top).toBe(500);

  // WorkingCard unmounts -> column shrinks to 400 (max scroll 100) and browser clamps scrollTop to 100 before settle().
  scroll.height = 400;
  scroll.top = 100;
  settledTop = 420; // wants scrollTop = 420 - 120 = 300 to stay at viewport Y = 120px
  await act(async () => {
    second.rerender(<HandoffColumn working={false} />);
    await Promise.resolve();
  });
  const settledScrolledAnchor = second.container.querySelector<HTMLElement>('[data-reading-anchor="turn-row:t1:report:j1"]')!;
  expect(preSettle.current?.row).toBe(settledScrolledAnchor);
  // Anchor stays at viewport Y = 120px, with the scroll range reserved at its new position.
  expect(scroll.top).toBe(300);
  expect(area.style.getPropertyValue("--reader-scroll-floor")).toBe("300px");

  // The same report stays where it was read if a disclosure below it keeps shrinking after the handoff.
  await act(async () => {
    scroll.height = 575; // Simulate the content's height falling below the reserved scroll range.
    scroll.top = 275;
    area.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
  });
  expect(scroll.top).toBe(300);
  expect(area.style.getPropertyValue("--reader-scroll-floor")).toBe("300px");

  // Case 3: Explicitly closing the report clears the anchor without jumping to another turn.
  await act(async () => {
    second.rerender(<HandoffColumn working={false} openReport={false} otherTurn />);
    await Promise.resolve();
  });
  expect(scroll.top).toBe(300);
  second.unmount();
});

test("DetailBody preserves inner scrollTop across handoff remounts, keeps user scrolls while waiting, and clears on close or place change", async () => {
  const innerScroll = new WeakMap<Element, number>();
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return innerScroll.get(this) ?? 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { innerScroll.set(this, value); });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-turn-whole") ? 600 : 800; });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-turn-whole") ? 3000 : 1200; });

  function Column({ place, variant, restoreKey = 1 }: { place: string; variant: "live" | "settled"; restoreKey?: number }) {
    const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderReportPosition(content, place, placing, () => {});
    return <div ref={content} data-reader-content>
      {variant === "live"
        ? <div key="live"><DetailBody readingAnchor="turn-row:t1:report:j1" restoreKey={restoreKey}><p>Long body</p></DetailBody></div>
        : <div key="settled"><DetailBody readingAnchor="turn-row:t1:report:j1" restoreKey={restoreKey}><p>Long body</p></DetailBody></div>}
    </div>;
  }

  const view = render(<Column place="T1" variant="live" />);
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  const liveBox = view.container.querySelector<HTMLElement>("[data-turn-whole]")!;

  // User scrolls inside the opened report body to paragraph 22 (1663px).
  liveBox.scrollTop = 1663;
  liveBox.dispatchEvent(new Event("scroll", { bubbles: true }));
  expect(readInnerScroll(area, "turn-row:t1:report:j1")).toBe(1663);

  // WorkingCard unmounts and History mounts a new DetailBody: inner scroll restores synchronously in useLayoutEffect.
  view.rerender(<Column place="T1" variant="settled" />);
  const settledBox = view.container.querySelector<HTMLElement>("[data-turn-whole]")!;
  expect(settledBox).not.toBe(liveBox);
  expect(settledBox.scrollTop).toBe(1663);

  // User scrolls further while waiting for detail -> detail arrival (restoreKey change) keeps the user's new position.
  settledBox.scrollTop = 1920;
  settledBox.dispatchEvent(new Event("scroll", { bubbles: true }));
  view.rerender(<Column place="T1" variant="settled" restoreKey={2} />);
  expect(settledBox.scrollTop).toBe(1920);

  // Explicit close forgets the saved inner scroll.
  forgetInnerScroll(area, "turn-row:t1:report:j1");
  expect(readInnerScroll(area, "turn-row:t1:report:j1")).toBeUndefined();

  // Changing reader place clears all remembered inner scrolls for the column.
  rememberInnerScroll(area, "turn-row:t1:report:j1", 500);
  view.rerender(<Column place="T2" variant="settled" />);
  expect(readInnerScroll(area, "turn-row:t1:report:j1")).toBeUndefined();
  view.unmount();
});

test("live-flow surface preserves outer and inner scroll position across handoff to settled history", async () => {
  const scroll = { top: 900, height: 2400 };
  const innerScroll = new WeakMap<Element, number>();
  const flowTop = 980;
  const settledTop = 420;
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    if (this.dataset.readingSurface === "live-flow") return flowTop;
    if (this.dataset.readingSurface === "history") return settledTop;
    return 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.readingAnchor ? 500 : 100;
  });
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
    if (this.hasAttribute("data-reader-content")) return scroll.top;
    return innerScroll.get(this) ?? 0;
  });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) {
    if (this.hasAttribute("data-reader-content")) scroll.top = value;
    else innerScroll.set(this, value);
  });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-turn-whole") ? 500 : 600;
  });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-turn-whole") ? 3000 : scroll.height;
  });

  function FlowColumn({ working }: { working: boolean }) {
    const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderReportPosition(content, "T1", placing, rebase);
    return <div ref={content} data-reader-content><ul data-report-feed>
      {working
        ? <li key="working" data-working-row="" data-motion-key="working work:t1">
            <DetailBody readingAnchor="turn-row:t1:report:j1" readingSurface="live-flow"><p>Report body</p></DetailBody>
          </li>
        : <li key="work" data-work-row="t1" data-motion-key="work:t1">
            <DetailBody readingAnchor="turn-row:t1:report:j1" readingSurface="history"><p>Report body</p></DetailBody>
          </li>}
    </ul></div>;
  }

  // User reads live-flow (scrollTop = 900 -> offset = 980 - 900 = +80px, inner scrollTop = 880).
  const view = render(<FlowColumn working />);
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  const flowWhole = view.container.querySelector<HTMLElement>('[data-reading-surface="live-flow"]')!.closest<HTMLElement>("[data-turn-whole]")!;
  await act(async () => { area.dispatchEvent(new Event("scroll")); await Promise.resolve(); });
  flowWhole.scrollTop = 880;
  flowWhole.dispatchEvent(new Event("scroll", { bubbles: true }));
  await act(async () => { view.rerender(<FlowColumn working={false} />); await Promise.resolve(); });
  // Outer scroll aligns settledTop (420) to keep offset +80px -> scrollTop = 340; inner scroll restores 880.
  expect(scroll.top).toBe(340);
  expect(view.container.querySelector<HTMLElement>("[data-turn-whole]")!.scrollTop).toBe(880);
  view.unmount();
});

test("ordinary scrolling reuses cached DOM lists without writing scroll floor, preserves position on immediate prepend, and shrinks a lent floor when scrolling back up", async () => {
  const scroll = stubLayout();
  scroll.top = 0;

  const view = render(<Column rows={["a", "b", "c", "d", "e", "f"]} />);
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  const qsaSpy = vi.spyOn(Element.prototype, "querySelectorAll");
  const setPropSpy = vi.spyOn(area.style, "setProperty");

  // First scroll populates the DOM cache; subsequent scrolls reuse it without re-querying or writing --reader-scroll-floor.
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
  scroll.top = 150;
  area.dispatchEvent(new Event("scroll"));
  await nextFrame();
  const callsAfterFirst = qsaSpy.mock.calls.length;
  scroll.top = 250;
  area.dispatchEvent(new Event("scroll"));
  await nextFrame();
  scroll.top = 350;
  area.dispatchEvent(new Event("scroll"));
  await nextFrame();
  expect(qsaSpy.mock.calls.length).toBe(callsAfterFirst);
  expect(setPropSpy).not.toHaveBeenCalled();
  expect((heldReport(area)?.row as HTMLElement | undefined)?.dataset.reportKey).toBe("d");
  expect(area.style.getPropertyValue("--reader-scroll-floor")).toBe("");

  // A row prepended immediately after scrolling (before any animation frame) preserves the reading position.
  view.rerender(<Column rows={["z", "a", "b", "c", "d", "e", "f"]} />);
  await Promise.resolve();
  expect(scroll.top).toBe(450);
  expect((heldReport(area)?.row as HTMLElement | undefined)?.dataset.reportKey).toBe("d");

  // Lending a floor on press reserves the current range, then scrolling back up shrinks and clears it.
  const rowD = area.querySelector<HTMLElement>('[data-report-key="d"]')!;
  keepPressedRow(rowD);
  expect(area.style.getPropertyValue("--reader-scroll-floor")).toBe("450px");
  scroll.top = 150;
  area.dispatchEvent(new Event("scroll"));
  await nextFrame();
  expect(area.style.getPropertyValue("--reader-scroll-floor")).toBe("150px");
  scroll.top = 0;
  area.dispatchEvent(new Event("scroll"));
  await nextFrame();
  expect(area.style.getPropertyValue("--reader-scroll-floor")).toBe("");
  view.unmount();
});

test("scrolling inside an expanded work row still anchors the enclosing parent row when nested children end above scrollTop", async () => {
  const scroll = stubLayout();
  scroll.top = 0;
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.top ? Number(this.dataset.top) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.height ? Number(this.dataset.height) : 0;
  });
  function NestedColumn({ innerExtra = 0 }: { innerExtra?: number }) {
    const content = useRef<HTMLDivElement>(null);
    const placing = useRef<string | null>(null);
    useReaderReportPosition(content, "T1", placing, () => {});
    return (
      <div ref={content} data-reader-content style={{ position: "relative", height: 400, overflowY: "auto" }}>
        <ul data-report-feed>
          <li data-report-key="top0" data-motion-key="top0" data-top="0" data-height="100" />
          <li data-work-row="w1" data-motion-key="w1" data-top="100" data-height={String(500 + innerExtra)}>
            <ul>
              <li data-report-key="c1" data-motion-key="c1" data-top="120" data-height="80" />
              <li data-report-key="c2" data-motion-key="c2" data-top="200" data-height={String(80 + innerExtra)} />
              <li data-report-key="c3" data-motion-key="c3" data-top={String(280 + innerExtra)} data-height="80" />
            </ul>
          </li>
          <li data-report-key="after" data-motion-key="after" data-top={String(600 + innerExtra)} data-height="100" />
        </ul>
      </div>
    );
  }
  const view = render(<NestedColumn />);
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  // Scroll inside w1 (100..600) past nested c1 (120..200) and c2 (200..280): w1 must still be the first held anchor.
  scroll.top = 345;
  area.dispatchEvent(new Event("scroll"));
  expect((heldReport(area)?.row as HTMLElement | undefined)?.dataset.workRow).toBe("w1");
  // Growing inner c2 above scrollTop keeps w1 anchored at scrollTop 345 instead of shifting to c3 (425).
  view.rerender(<NestedColumn innerExtra={80} />);
  await Promise.resolve();
  expect(scroll.top).toBe(345);
  view.unmount();
});

test("revealing a hidden PreservedSurface after rows arrive above keeps the anchored row at the same viewport offset", () => {
  const scroll = { top: 0, height: 1800, client: 400 };
  vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-reader-content") ? scroll.top : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollTop", "set").mockImplementation(function (this: HTMLElement, value: number) {
    if (this.hasAttribute("data-reader-content")) scroll.top = Math.max(0, Math.min(value, scroll.height - scroll.client));
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-reader-content") ? scroll.height : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-reader-content") ? scroll.client : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.top ? Number(this.dataset.top) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.height ? Number(this.dataset.height) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) {
    const hidden = this.closest('[style*="display: none"]');
    return (hidden ? [] : [{}]) as unknown as DOMRectList;
  });

  function Column({ shiftAbove }: { shiftAbove: number }) {
    const column = useRef<HTMLDivElement>(null);
    const placing = useRef<string | null>(null);
    useReaderReportPosition(column, "T1/task/", placing, () => {});
    return (
      <div ref={column} data-reading-column="">
        <ul data-report-feed>
          {shiftAbove > 0 && <li data-report-key="new-above" data-motion-key="new-above" data-top="0" data-height={String(shiftAbove)} />}
          <li data-report-key="r1" data-motion-key="r1" data-top={String(shiftAbove)} data-height="300" />
          <li data-report-key="r2" data-motion-key="r2" data-top={String(300 + shiftAbove)} data-height="400" />
          <li data-report-key="r3" data-motion-key="r3" data-top={String(700 + shiftAbove)} data-height="400" />
        </ul>
      </div>
    );
  }
  function Harness({ shown, shiftAbove }: { shown: boolean; shiftAbove: number }) {
    return (
      <div data-reader-content style={{ position: "relative", height: 400, overflowY: "auto" }}>
        <PreservedSurface shown={shown}>
          <Column shiftAbove={shiftAbove} />
        </PreservedSurface>
      </div>
    );
  }

  const view = render(<Harness shown={true} shiftAbove={0} />);
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  // Read at scrollTop 450: r2 (top 300, height 400) sits at viewport offset -150.
  scroll.top = 450;
  area.dispatchEvent(new Event("scroll"));
  expect((heldReport(area)?.row as HTMLElement | undefined)?.dataset.reportKey).toBe("r2");

  // Hide behind another tab while 240px of new rows arrive above r2 and the scrollport resets to 0.
  view.rerender(<Harness shown={false} shiftAbove={240} />);
  scroll.top = 0;

  // Reveal: scrollTop is synchronously compensated to 690 so r2 remains at viewport offset -150 on Frame 1.
  view.rerender(<Harness shown={true} shiftAbove={240} />);
  expect(scroll.top).toBe(690);
  expect((heldReport(area)?.row as HTMLElement | undefined)?.dataset.reportKey).toBe("r2");
  view.unmount();
});

function installFoldHarness(getProgress: () => number = () => 0, getTime: () => number = () => 0) {
  const liveAnims = new Map<Element, Set<Animation>>();
  const finishAll = new Set<() => void>();
  vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(function (this: HTMLElement, _frames, options) {
    const id = typeof options === "object" && options && "id" in options ? String(options.id ?? "") : "";
    let resolveFinished!: () => void;
    let rejectFinished!: (reason?: unknown) => void;
    const finished = new Promise<Animation>((res, rej) => {
      resolveFinished = () => res(anim);
      rejectFinished = rej;
    });
    finished.catch(() => {});
    let set = liveAnims.get(this);
    if (!set) liveAnims.set(this, set = new Set());
    let state: AnimationPlayState = "running";
    const anim = {
      id,
      get playState() { return state; },
      get currentTime() { return getTime(); },
      startTime: 0,
      effect: { getComputedTiming: () => ({ progress: getProgress() }) },
      finished,
      cancel() {
        if (state === "idle") return;
        state = "idle";
        set!.delete(anim);
        rejectFinished(new DOMException("Aborted", "AbortError"));
      },
    } as unknown as Animation;
    set.add(anim);
    const complete = () => {
      if (state !== "running") return;
      state = "finished";
      set!.delete(anim);
      resolveFinished();
    };
    finishAll.add(complete);
    return anim;
  });
  vi.spyOn(Element.prototype, "getAnimations").mockImplementation(function (this: Element, opts?: GetAnimationsOptions) {
    const out: Animation[] = [];
    for (const [el, set] of liveAnims) {
      if (el === this || (opts?.subtree && this.contains(el))) out.push(...set);
    }
    return out;
  });

  const bodyHeightOf = (body: HTMLElement | null) => {
    if (!body) return 0;
    if (body.style.height) return Number.parseFloat(body.style.height) || 0;
    return 200;
  };
  const rowHeightOf = (row: HTMLElement) => 100 + bodyHeightOf(row.querySelector<HTMLElement>("[data-disclosure-body]"));
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    if (this.matches("li")) return rowHeightOf(this);
    return this.matches("[data-disclosure-body]") ? bodyHeightOf(this) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    // A body stands under the 100px head of its row.
    if (this.matches("[data-disclosure-body]")) return this.closest("li")!.offsetTop + 100;
    if (!this.matches("li") || !this.parentElement) return 0;
    let top = 0;
    for (const child of this.parentElement.children) {
      if (child === this) return top;
      top += rowHeightOf(child as HTMLElement);
    }
    return top;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("flow-root")) return new DOMRect(0, 0, 300, 200);
    const h = this.matches("[data-disclosure-body]") ? bodyHeightOf(this) : (this.matches("li") ? rowHeightOf(this) : 0);
    return { top: 0, bottom: h, height: h, left: 0, right: 300, width: 300 } as DOMRect;
  });

  return {
    liveAnims,
    finishRunning() {
      for (const complete of [...finishAll]) complete();
      finishAll.clear();
    },
  };
}

test("closing a disclosure above a pressed row keeps the pressed row in place and releases it after fold arrival", async () => {
  const scroll = { top: 250, height: 1000 };
  const harness = installFoldHarness();
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-reader-content") ? scroll.top : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { if (this.hasAttribute("data-reader-content")) scroll.top = value; });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => 300);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => scroll.height);

  function FoldingColumn({ topOpen }: { topOpen: boolean }) {
    const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderReportPosition(content, "T1", placing, rebase);
    return <div ref={content} data-reader-content><ul data-report-feed>
      <li data-report-key="a" data-motion-key="a"><DisclosureBody open={topOpen}><p>Upper body</p></DisclosureBody></li>
      <li data-report-key="b" data-motion-key="b" />
      <li data-report-key="c" data-motion-key="c" />
      <li data-report-key="d" data-motion-key="d" />
      <li data-report-key="e" data-motion-key="e" />
    </ul></div>;
  }

  const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
  const view = render(<FoldingColumn topOpen />);
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  const rowC = area.querySelector<HTMLElement>('[data-report-key="c"]')!;

  // Row c stands at offsetTop 400 with scrollTop 250 -> 150px below the viewport top.
  expect(rowC.offsetTop - scroll.top).toBe(150);

  // User presses row c while the upper disclosure a begins closing.
  keepPressedRow(rowC);
  await act(async () => { view.rerender(<FoldingColumn topOpen={false} />); });
  expect(area.getAnimations({ subtree: true }).length).toBeGreaterThan(0);

  // While the closing fold runs, row c stays held without any sibling transform pulling it upward.
  await act(async () => { await nextFrame(); await nextFrame(); });
  expect(heldReport(area)?.row).toBe(rowC);
  expect(rowC.getAnimations()).toHaveLength(0);
  expect(scroll.top).toBe(250);

  // When the closing fold finishes, row a collapses by 200px; reading-position adjusts scrollTop to keep row c at 150px
  // and then releases `pressed`.
  await act(async () => {
    harness.finishRunning();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(rowC.offsetTop).toBe(200);
  expect(scroll.top).toBe(50);
  expect(rowC.offsetTop - scroll.top).toBe(150);
  // Press has been released, so the normal top-visible row (a, spanning 0..100px at scrollTop 50) is now the held anchor.
  expect((heldReport(area)?.row as HTMLElement | undefined)?.dataset.reportKey).toBe("a");
  view.unmount();
});

// What was read goes with the close, so the column goes back to the row's start, or as near as the column's end allows.
test("a close of the body read takes the column back to its row along the fold, on no lent room", async () => {
  const scroll = { top: 500, height: 700 };
  let time = 0;
  const harness = installFoldHarness(() => 0, () => time);
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-reader-content") ? scroll.top : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { if (this.hasAttribute("data-reader-content")) scroll.top = Math.min(value, scroll.height - 200); });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => 200);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => scroll.height);
  function FootColumn({ open }: { open: boolean }) {
    const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderReportPosition(content, "T1", placing, rebase);
    return <div ref={content} data-reader-content><ul data-report-feed>
      {["a", "b", "c", "d"].map(key => <li key={key} data-report-key={key} data-motion-key={key} />)}
      <li data-report-key="e" data-motion-key="e"><DisclosureBody open={open}><p>Body</p></DisclosureBody></li>
    </ul></div>;
  }
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
  const view = render(<FootColumn open />);
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  keepPressedRow(area.querySelector<HTMLElement>('[data-report-key="e"]')!);
  await act(async () => { view.rerender(<FootColumn open={false} />); });

  // e starts 400px down, and the column ends at 300 once the 200px body is gone.
  time = 60;
  await act(async () => { await nextFrame(); await nextFrame(); });
  expect(scroll.top).toBeLessThan(500);
  expect(scroll.top).toBeGreaterThan(300);
  time = 1000;
  await act(async () => { await nextFrame(); await nextFrame(); });
  expect(scroll.top).toBe(300);
  scroll.height = 500;
  await act(async () => { harness.finishRunning(); await nextFrame(); });
  expect(scroll.top).toBe(300);
  expect(area.style.getPropertyValue("--reader-scroll-floor")).toBe("");
  view.unmount();
});

// A hand's scroll is drawn before its event tells of it, so a row that comes in the same frame meets it first.
test("a scroll not yet told of as a row arrives mid-close still leaves the column where the close and the hand take it", async () => {
  const scroll = { top: 500, height: 1100 };
  let time = 0;
  const harness = installFoldHarness(() => 0, () => time);
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-reader-content") ? scroll.top : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { if (this.hasAttribute("data-reader-content")) scroll.top = Math.min(value, scroll.height - 200); });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => 200);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => scroll.height);
  function ReadColumn({ open, arrived }: { open: boolean; arrived?: boolean }) {
    const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderReportPosition(content, "T1", placing, rebase);
    return <div ref={content} data-reader-content><ul data-report-feed>
      {[...arrived ? ["new"] : [], "a", "b", "c", "d"].map(key => <li key={key} data-report-key={key} data-motion-key={key} />)}
      <li data-report-key="e" data-motion-key="e"><DisclosureBody open={open}><p>Body</p></DisclosureBody></li>
      {["f", "g", "h", "i"].map(key => <li key={key} data-report-key={key} data-motion-key={key} />)}
    </ul></div>;
  }
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
  const view = render(<ReadColumn open />);
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  await act(async () => { area.dispatchEvent(new Event("scroll")); await nextFrame(); });
  await act(async () => { view.rerender(<ReadColumn open={false} />); });
  time = 60;
  await act(async () => { await nextFrame(); await nextFrame(); });
  expect(scroll.top).toBeLessThan(500);

  // 40px on by hand, and 100px of a new row over it.
  await act(async () => { scroll.top += 40; scroll.height += 100; view.rerender(<ReadColumn open={false} arrived />); });
  area.dispatchEvent(new Event("scroll"));
  time = 1000;
  await act(async () => { await nextFrame(); await nextFrame(); });
  scroll.height -= 200;
  await act(async () => { harness.finishRunning(); await nextFrame(); });
  // e starts at 500 now.
  expect(scroll.top).toBe(540);
  view.unmount();
});

test("opposite-direction simultaneous folds keep the pressed lower row stationary in both directions", async () => {
  const scroll = { top: 250, height: 1200 };
  const harness = installFoldHarness();
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-reader-content") ? scroll.top : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { if (this.hasAttribute("data-reader-content")) scroll.top = value; });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => 300);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => scroll.height);

  function PairedColumn({ upperOpen, midOpen }: { upperOpen: boolean; midOpen: boolean }) {
    const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderReportPosition(content, "T1", placing, rebase);
    return <div ref={content} data-reader-content><ul data-report-feed>
      <li data-report-key="upper" data-motion-key="upper"><DisclosureBody open={upperOpen}><p>Upper body</p></DisclosureBody></li>
      <li data-report-key="mid" data-motion-key="mid"><DisclosureBody open={midOpen}><p>Mid body</p></DisclosureBody></li>
      <li data-report-key="after" data-motion-key="after" />
    </ul></div>;
  }

  // Case 1: upper closes while pressed mid opens (rapid sequential presses before first paint).
  const view = render(<PairedColumn upperOpen={true} midOpen={false} />);
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  const upper = area.querySelector<HTMLElement>('[data-report-key="upper"]')!;
  const mid = area.querySelector<HTMLElement>('[data-report-key="mid"]')!;
  const startViewportTop = mid.offsetTop - scroll.top;
  expect(startViewportTop).toBe(50);

  keepPressedRow(upper);
  await act(async () => { view.rerender(<PairedColumn upperOpen={false} midOpen={false} />); });
  keepPressedRow(mid);
  await act(async () => { view.rerender(<PairedColumn upperOpen={false} midOpen={true} />); });

  // Mid must not be pulled upward by upper's closing sibling glide, and stays at its exact viewport top.
  expect(mid.getAnimations()).toHaveLength(0);
  expect(mid.offsetTop - scroll.top).toBe(startViewportTop);

  await act(async () => {
    harness.finishRunning();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(mid.offsetTop - scroll.top).toBe(startViewportTop);
  expect(scroll.top).toBe(50);

  // Case 2: upper opens while pressed mid closes (rapid sequential presses before first paint).
  keepPressedRow(upper);
  await act(async () => { view.rerender(<PairedColumn upperOpen={true} midOpen={true} />); });
  keepPressedRow(mid);
  await act(async () => { view.rerender(<PairedColumn upperOpen={true} midOpen={false} />); });

  // Mid's sibling glide from upper's opening is cancelled and scrollTop compensates immediately so mid never drifts down.
  expect(mid.getAnimations()).toHaveLength(0);
  expect(mid.offsetTop - scroll.top).toBe(startViewportTop);
  expect(scroll.top).toBe(250);

  await act(async () => {
    harness.finishRunning();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(mid.offsetTop - scroll.top).toBe(startViewportTop);
  expect(scroll.top).toBe(250);
  view.unmount();
});

test("pressing a lower row mid-flight keeps both the pressed row and an intervening row stationary", async () => {
  const scroll = { top: 100, height: 1200 };
  let progress = 0;
  const harness = installFoldHarness(() => progress);
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-reader-content") ? scroll.top : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { if (this.hasAttribute("data-reader-content")) scroll.top = value; });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => 500);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => scroll.height);

  function ThreeRowColumn({ upperOpen, lowerOpen }: { upperOpen: boolean; lowerOpen: boolean }) {
    const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderReportPosition(content, "T1", placing, rebase);
    return <div ref={content} data-reader-content><ul data-report-feed>
      <li data-report-key="upper" data-motion-key="upper"><DisclosureBody open={upperOpen}><p>Upper body</p></DisclosureBody></li>
      <li data-report-key="between" data-motion-key="between" />
      <li data-report-key="lower" data-motion-key="lower"><DisclosureBody open={lowerOpen}><p>Lower body</p></DisclosureBody></li>
    </ul></div>;
  }

  const view = render(<ThreeRowColumn upperOpen={true} lowerOpen={false} />);
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  const upper = area.querySelector<HTMLElement>('[data-report-key="upper"]')!;
  const between = area.querySelector<HTMLElement>('[data-report-key="between"]')!;
  const lower = area.querySelector<HTMLElement>('[data-report-key="lower"]')!;

  // Start closing upper (height 200 -> 0): sibling glides pull both between and lower upward from 0 to -200.
  keepPressedRow(upper);
  await act(async () => { view.rerender(<ThreeRowColumn upperOpen={false} lowerOpen={false} />); });
  expect(between.getAnimations()).toHaveLength(1);
  expect(lower.getAnimations()).toHaveLength(1);

  // Mid-flight at 50% progress, both between and lower are visually shifted by -100px.
  progress = 0.5;
  const betweenVisualTop = between.offsetTop - scroll.top - 100;
  const lowerVisualTop = lower.offsetTop - scroll.top - 100;

  // Pressing lower cancels both sibling glides and compensates scrollTop by +100px in the same turn.
  keepPressedRow(lower);
  await act(async () => { view.rerender(<ThreeRowColumn upperOpen={false} lowerOpen={true} />); });
  expect(between.getAnimations()).toHaveLength(0);
  expect(lower.getAnimations()).toHaveLength(0);
  expect(scroll.top).toBe(200);
  expect(between.offsetTop - scroll.top).toBe(betweenVisualTop);
  expect(lower.offsetTop - scroll.top).toBe(lowerVisualTop);

  // When upper finishes closing (layout shrinks by 200px), scrollTop compensates by -200px so neither row jumps.
  await act(async () => {
    harness.finishRunning();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(scroll.top).toBe(0);
  expect(between.offsetTop - scroll.top).toBe(betweenVisualTop);
  expect(lower.offsetTop - scroll.top).toBe(lowerVisualTop);
  view.unmount();
});

test("revealing a column whose read body closed while hidden starts at that row", () => {
  const scroll = stubLayout();
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return Number(this.dataset.top ?? 0); });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return Number(this.dataset.height ?? 0); });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) {
    return (this.closest('[style*="display: none"]') ? [] : [{}]) as unknown as DOMRectList;
  });
  function Column({ open }: { open: boolean }) {
    const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderReportPosition(content, "T1", placing, rebase);
    return <div ref={content}><ul data-report-feed>
      <li data-report-key="read" data-motion-key="read" data-top="100" data-height={open ? "400" : "100"}>
        <div data-disclosure-body data-open={open} data-top="140" data-height={open ? "300" : "0"} />
      </li>
      <li data-report-key="next" data-motion-key="next" data-top={open ? "500" : "200"} data-height="400" />
    </ul></div>;
  }
  const harness = (shown: boolean, open: boolean) =>
    <div data-reader-content><PreservedSurface shown={shown}><Column open={open} /></PreservedSurface></div>;
  const view = render(harness(true, true));
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  scroll.top = 150;
  area.dispatchEvent(new Event("scroll"));
  view.rerender(harness(false, false));
  scroll.top = 0;
  view.rerender(harness(true, false));
  expect(scroll.top).toBe(100);
  view.unmount();
});

test("mid-body outer-scroll handoff anchors to the visible paragraph across live handoff and Activity suspend/resume", async () => {
  const scroll = { top: 520, height: 4000 };
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-reader-content") ? null : this.closest<HTMLElement>("[data-reader-content]");
  });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    return Number(this.dataset.top ?? 0);
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return Number(this.dataset.height ?? 0);
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) {
    const hidden = this.closest('[style*="display: none"]');
    return (hidden ? [] : [{}]) as unknown as DOMRectList;
  });
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-reader-content") ? scroll.top : 0;
  });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) {
    if (this.hasAttribute("data-reader-content")) scroll.top = value;
  });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-turn-whole") ? 2000 : 400;
  });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-turn-whole") ? 2000 : scroll.height;
  });

  function InlineColumn({ working, rowKey, shiftAbove }: { working: boolean; rowKey: string; shiftAbove: number }) {
    const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderReportPosition(content, "T1", placing, () => {});
    // In working card each paragraph is 50px tall; in History's narrower lane each wraps to 70px (+20px each).
    const step = working ? 50 : 70;
    const base = 100 + shiftAbove;
    return <div ref={content} data-reading-column=""><ul data-report-feed>
      <li key={rowKey} data-working-row={working ? "" : undefined} data-work-row={working ? undefined : "t1"}>
        <div data-turn-whole>
          <div data-reading-anchor="turn-row:t1:report:j1" data-reading-surface={working ? "live-flow" : "history"} data-top={String(base)} data-height={String(step * 20)}>
            <div>
              {Array.from({ length: 20 }, (_, i) => (
                <p key={i} data-top={String(base + i * step)} data-height={String(step)}>Paragraph {i + 1}</p>
              ))}
            </div>
          </div>
        </div>
      </li>
    </ul></div>;
  }

  function Harness({ shown, working, rowKey, shiftAbove }: { shown: boolean; working: boolean; rowKey: string; shiftAbove: number }) {
    return <div data-reader-content>
      <PreservedSurface shown={shown}>
        <InlineColumn working={working} rowKey={rowKey} shiftAbove={shiftAbove} />
      </PreservedSurface>
    </div>;
  }

  const view = render(<Harness shown working rowKey="working" shiftAbove={0} />);
  const area = view.container.querySelector<HTMLElement>("[data-reader-content]")!;
  // At scrollTop 520, paragraph index 9 starts at 550 (first paragraph fully inside viewport, offset +30).
  await act(async () => { area.dispatchEvent(new Event("scroll")); await Promise.resolve(); });
  // Live handoff to narrower History: paragraph index 9 now starts at 100 + 9*70 = 730. Keeping offset +30 puts scrollTop at 700.
  await act(async () => { view.rerender(<Harness shown working={false} rowKey="work-1" shiftAbove={0} />); await Promise.resolve(); });
  expect(scroll.top).toBe(700);

  // Suspend behind `<Activity>` while the row remounts with 120px added above and scrollTop resets to 0.
  await act(async () => { view.rerender(<Harness shown={false} working={false} rowKey="work-2" shiftAbove={120} />); });
  scroll.top = 0;

  // Reveal: the shared suspend/resume owner resolves the same paragraph block (top 850) back to offset +30 -> scrollTop 820.
  await act(async () => { view.rerender(<Harness shown working={false} rowKey="work-2" shiftAbove={120} />); });
  expect(scroll.top).toBe(820);
  view.unmount();
});

/** A card on a ground of its own, its people above its checks. */
function CardColumn() {
  const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
  useReaderReportPosition(content, "T1", placing, rebase);
  return <div ref={content} data-reader-content><ul data-report-feed>
    <li data-working-row data-motion-key="working" data-top="100" data-height="200"><div data-motion-ground>
      <div data-top="100" data-height="40" /><div data-top="140" data-height="160" />
    </div></li></ul></div>;
}

test("a card reaching over the top is held by its part in view, so one above that shrinks moves nothing read", () => {
  stubLayout();
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return Number(this.dataset.top ?? 0); });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return Number(this.dataset.height ?? 0); });
  const { container } = render(<CardColumn />);
  const area = container.querySelector<HTMLElement>("[data-reader-content]")!;
  const [people, checks] = area.querySelector("[data-motion-ground]")!.children as unknown as HTMLElement[];
  // Read from 150px: the people are above the view and give up 20px of their height.
  expect(heldReport(area)?.row).toBe(checks);
  people!.dataset.height = "20";
  checks!.dataset.top = "120";
  expect(heldReport(area)).toMatchObject({ shift: -20, scrollTop: 130 });
});
