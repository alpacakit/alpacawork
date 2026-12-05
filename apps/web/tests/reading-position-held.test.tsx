import { useRef } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { heldReport, useReaderReportPosition } from "../src/features/reader/reading-position";

afterEach(() => { vi.restoreAllMocks(); });

function Column({ rows }: { rows: string[] }) {
  const content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
  useReaderReportPosition(content, "T1", placing, () => {});
  return <div ref={content} data-reader-content><ul data-report-feed>{rows.map(row => <li key={row} data-report-key={row} />)}</ul></div>;
}

/** Each report is 100px, one under the other; the column shows 300px of 1000 and is scrolled by `scroll.top`. */
function stubLayout() {
  const scroll = { top: 150 };
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    return this.matches("li") ? [...this.parentElement!.children].indexOf(this) * 100 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.matches("li") ? 100 : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-reader-content") ? scroll.top : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { if (this.hasAttribute("data-reader-content")) scroll.top = value; });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => 300);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => 1000);
  return scroll;
}

test("a held report that goes, drawn on only as it fades out, leaves the next report in view held", async () => {
  const scroll = stubLayout();
  const { container } = render(<Column rows={["a", "b", "c", "d", "e"]} />);
  const area = container.querySelector<HTMLElement>("[data-reader-content]")!, feed = area.querySelector("ul")!;
  // b, read from its middle, is held.
  expect(heldReport(area)?.dataset.reportKey).toBe("b");
  await act(async () => {
    // Two reports arrive at the top while b goes: it is put back at the list's end, out of the flow, as it fades out.
    const b = feed.querySelector<HTMLElement>('[data-report-key="b"]')!;
    b.inert = true;
    feed.append(b);
    for (const key of ["y", "x"]) { const row = document.createElement("li"); row.dataset.reportKey = key; feed.prepend(row); }
    expect(heldReport(area)?.dataset.reportKey).toBe("c");
    await Promise.resolve();
  });
  // c stood 50px down the screen and still does: the column moved by the 100px the reports above it added.
  expect(scroll.top).toBe(250);
  expect(heldReport(area)?.dataset.reportKey).toBe("c");
});
