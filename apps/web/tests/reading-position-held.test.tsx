import { useRef } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { heldReport, restoreClampedScroll, useReaderReportPosition } from "../src/features/reader/reading-position";
import { scrollReport } from "../src/features/reader/scroll-report";

afterEach(() => { vi.restoreAllMocks(); });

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
