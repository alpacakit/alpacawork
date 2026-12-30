import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { useNearRows } from "../src/features/reader/near-rows";

type Watched = { target: Element; tell: IntersectionObserverCallback };
let watching: Watched[] = [];
let options: IntersectionObserverInit[] = [];
let sights: Sight[] = [];
let observed: Element[] = [];

class Sight {
  private queued: IntersectionObserverEntry[] = [];
  constructor(private report: IntersectionObserverCallback, init?: IntersectionObserverInit) {
    options.push(init ?? {});
    sights.push(this);
  }
  observe(target: Element) { observed.push(target); watching.push({ target, tell: this.report }); }
  unobserve(target: Element) { watching = watching.filter(watch => watch.target !== target); }
  disconnect() { watching = []; }
  takeRecords() { const records = this.queued; this.queued = []; return records; }
  queue(entries: IntersectionObserverEntry[]) { this.queued.push(...entries); }
  deliver() { if (this.queued.length) this.report(this.takeRecords(), this as unknown as IntersectionObserver); }
  deliverEntries(entries: IntersectionObserverEntry[]) { this.report(entries, this as unknown as IntersectionObserver); }
}

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); watching = []; options = []; sights = []; observed = []; });

function Feed({ rows }: { rows: string[] }) {
  const list = useRef<HTMLOListElement>(null);
  useNearRows(list);
  return <div data-reader-content><ol ref={list}>{rows.map(row =>
    <li key={row} data-row={row} className="history-row">
      {row === "b" && <ol><li data-row="b-work" className="turn-row" /></ol>}
    </li>)}</ol></div>;
}

const entry = (target: Element, isIntersecting: boolean) =>
  ({ target, isIntersecting, boundingClientRect: { height: 40 } } as IntersectionObserverEntry);
const row = (name: string) => document.querySelector(`[data-row="${name}"]`)!;
const see = (names: string[], isIntersecting: boolean) => {
  const targets = names.map(row);
  act(() => {
    for (const watch of watching) if (targets.includes(watch.target))
      watch.tell([entry(watch.target, isIntersecting)], {} as IntersectionObserver);
  });
};
const queue = (targets: Element[], isIntersecting: boolean) => {
  for (const sight of sights) sight.queue(targets.map(target => entry(target, isIntersecting)));
};
const deliverQueued = () => { act(() => { for (const sight of sights) sight.deliver(); }); };
const deliver = (targets: Element[], isIntersecting: boolean) => {
  act(() => {
    for (const sight of sights) sight.deliverEntries(targets.map(target => entry(target, isIntersecting)));
  });
};

test("a History row drawn or removed with the work rows inside it takes them with it", async () => {
  vi.stubGlobal("IntersectionObserver", Sight);
  const view = render(<Feed rows={["a"]} />);
  view.rerender(<Feed rows={["a", "b"]} />);
  await act(async () => {});
  expect(watching.map(watch => watch.target)).toEqual(["a", "b", "b-work"].map(row));

  see(["b", "b-work"], true);
  expect(row("b").hasAttribute("data-near")).toBe(true);
  expect(row("b-work").hasAttribute("data-near")).toBe(true);

  const record = row("b"), work = row("b-work");
  view.rerender(<Feed rows={["a"]} />);
  await act(async () => {});
  expect(watching.map(watch => watch.target)).toEqual([row("a")]);
  expect(record.hasAttribute("data-near")).toBe(false);
  expect(work.hasAttribute("data-near")).toBe(false);
});

test("History rows and the work rows inside them are marked near in the column or a screen of it, also after they are drawn", async () => {
  vi.stubGlobal("IntersectionObserver", Sight);
  const view = render(<Feed rows={["a", "b", "c"]} />);
  expect(options[0]?.root).toBe(document.querySelector("[data-reader-content]"));
  expect(options[0]?.rootMargin).toBe("100% 0px");
  expect(watching.map(watch => watch.target)).toEqual(["a", "b", "b-work", "c"].map(row));

  see(["a", "b"], true);
  expect(row("a").hasAttribute("data-near")).toBe(true);
  expect(row("c").hasAttribute("data-near")).toBe(false);

  // The outer record being drawn says nothing about the work row inside it: each carries its own mark.
  expect(row("b-work").hasAttribute("data-near")).toBe(false);
  see(["b-work"], true);
  expect(row("b-work").hasAttribute("data-near")).toBe(true);
  see(["b-work"], false);
  expect(row("b-work").hasAttribute("data-near")).toBe(false);
  expect(row("b").hasAttribute("data-near")).toBe(true);

  see(["a"], false);
  expect(row("a").hasAttribute("data-near")).toBe(false);

  view.rerender(<Feed rows={["a", "b", "c", "d"]} />);
  await act(async () => {});
  expect(watching.map(watch => watch.target)).toContain(row("d"));
  see(["d"], true);
  expect(row("d").hasAttribute("data-near")).toBe(true);

  const gone = row("c");
  view.rerender(<Feed rows={["a", "b"]} />);
  await act(async () => {});
  expect(watching.map(watch => watch.target)).not.toContain(gone);
  expect(gone.hasAttribute("data-near")).toBe(false);
});

test("a row being placed is near at once, and the observer still clears it when far", async () => {
  vi.stubGlobal("IntersectionObserver", Sight);
  const view = render(<Feed rows={["a"]} />);
  view.rerender(<Feed rows={["a", "b"]} />);
  await act(async () => {});
  // A row that merely arrives waits for the observer, as do the work rows inside it.
  expect(row("b").hasAttribute("data-near")).toBe(false);
  expect(row("b-work").hasAttribute("data-near")).toBe(false);

  // The list motion draws the record anew in sight: it is near at once, and the work row inside it says so too.
  act(() => row("b").setAttribute("data-placing-row", ""));
  await act(async () => {});
  expect(row("b").hasAttribute("data-near")).toBe(true);
  expect(row("b-work").hasAttribute("data-near")).toBe(true);

  // Releasing it hands the mark back to the observer.
  act(() => row("b").removeAttribute("data-placing-row"));
  await act(async () => {});
  expect(row("b").hasAttribute("data-near")).toBe(true);
  expect(row("b-work").hasAttribute("data-near")).toBe(true);

  see(["b", "b-work"], false);
  expect(row("b").hasAttribute("data-near")).toBe(false);
  expect(row("b-work").hasAttribute("data-near")).toBe(false);
});

test("a queued observer entry cannot undo a row being placed", async () => {
  vi.stubGlobal("IntersectionObserver", Sight);
  const view = render(<Feed rows={["a"]} />);
  view.rerender(<Feed rows={["a", "b"]} />);
  await act(async () => {});

  // The observer saw the new row as missing before it was placed, but has not delivered that yet.
  queue([row("b"), row("b-work")], false);
  act(() => row("b").setAttribute("data-placing-row", ""));
  await act(async () => {});
  expect(row("b").hasAttribute("data-near")).toBe(true);
  expect(row("b-work").hasAttribute("data-near")).toBe(true);

  // The queued entries were taken and applied before the mark, so the stale false is never delivered.
  deliverQueued();
  expect(row("b").hasAttribute("data-near")).toBe(true);
  expect(row("b-work").hasAttribute("data-near")).toBe(true);
});

test("a work row added under a History row being placed is marked near", async () => {
  vi.stubGlobal("IntersectionObserver", Sight);
  render(<Feed rows={["a", "b"]} />);
  act(() => row("b").setAttribute("data-placing-row", ""));
  await act(async () => {});

  const work = document.createElement("li");
  work.className = "turn-row";
  work.dataset.row = "b-late-work";
  act(() => { row("b").querySelector("ol")!.append(work); });
  await act(async () => {});

  expect(watching.map(watch => watch.target)).toContain(work);
  expect(work.hasAttribute("data-near")).toBe(true);
});

test("an entry delivered for a removed row does not mark it", async () => {
  vi.stubGlobal("IntersectionObserver", Sight);
  const view = render(<Feed rows={["a", "b"]} />);
  await act(async () => {});
  const gone = row("b");
  view.rerender(<Feed rows={["a"]} />);
  await act(async () => {});
  expect(watching.map(watch => watch.target)).not.toContain(gone);

  deliver([gone], true);
  expect(gone.hasAttribute("data-near")).toBe(false);
});

test("a row being placed is watched afresh, so a work row far down it is let go by the observer's next word", async () => {
  vi.stubGlobal("IntersectionObserver", Sight);
  render(<Feed rows={["a", "b"]} />);
  await act(async () => {});
  observed = [];
  act(() => row("b").setAttribute("data-placing-row", ""));
  await act(async () => {});
  // Observed again, each row gets a fresh first entry instead of waiting for its state to change.
  expect(observed).toEqual([row("b"), row("b-work")]);
  expect(watching.filter(watch => watch.target === row("b-work"))).toHaveLength(1);

  see(["b-work"], false);
  expect(row("b").hasAttribute("data-near")).toBe(true);
  expect(row("b-work").hasAttribute("data-near")).toBe(false);
});

test("a History row added and placed in one batch is watched afresh once", async () => {
  vi.stubGlobal("IntersectionObserver", Sight);
  render(<Feed rows={["a"]} />);
  await act(async () => {});
  observed = [];
  const list = row("a").parentElement!;
  const record = document.createElement("li");
  record.className = "history-row";
  record.dataset.row = "c";
  record.innerHTML = `<ol><li class="turn-row" data-row="c-work"></li></ol>`;
  act(() => { list.append(record); record.setAttribute("data-placing-row", ""); });
  await act(async () => {});
  expect(observed).toEqual([row("c"), row("c-work")]);
  expect(row("c").hasAttribute("data-near")).toBe(true);
  expect(row("c-work").hasAttribute("data-near")).toBe(true);
});

const rect = (top: number, height: number): DOMRect =>
  ({ top, bottom: top + height, left: 0, right: 400, width: 400, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

test("rows mounted or added within a screen of the reading column are marked near before paint while far rows wait", () => {
  vi.stubGlobal("IntersectionObserver", Sight);
  const proto = HTMLElement.prototype.getBoundingClientRect;
  const rects = new Map<string, DOMRect>([
    ["near-1", rect(100, 68)],
    ["near-2", rect(950, 68)],
    ["far-1", rect(2200, 68)],
    ["late-near", rect(180, 68)],
    ["late-far", rect(2600, 68)],
  ]);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-reader-content")) return rect(0, 900);
    const name = this.getAttribute("data-row");
    return (name !== null ? rects.get(name) : undefined) ?? proto.call(this);
  });

  const view = render(<Feed rows={["near-1", "near-2", "far-1"]} />);
  // Without waiting for IntersectionObserver, rows in or within one screen of the scroller are already near.
  expect(row("near-1").hasAttribute("data-near")).toBe(true);
  expect(row("near-2").hasAttribute("data-near")).toBe(true);
  expect(row("far-1").hasAttribute("data-near")).toBe(false);

  // Newly added rows (e.g. when History arrives or a turn remounts) follow the same rule synchronously on commit.
  view.rerender(<Feed rows={["near-1", "near-2", "far-1", "late-near", "late-far"]} />);
  expect(row("late-near").hasAttribute("data-near")).toBe(true);
  expect(row("late-far").hasAttribute("data-near")).toBe(false);

  // The observer still owns later reconciliation once layout pushes a row out of the near band.
  see(["near-2"], false);
  expect(row("near-2").hasAttribute("data-near")).toBe(false);
});

test("a row is sized only once it was reported on with a box, and a new width takes that back once it rests", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", Sight);
  let resized = () => {};
  vi.stubGlobal("ResizeObserver", class { constructor(changed: () => void) { resized = changed; } observe() {} unobserve() {} disconnect() {} });
  let width = 400;
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => width);
  render(<Feed rows={["a", "c"]} />);
  const sized = () => ["a", "c"].map(name => row(name).hasAttribute("data-sized"));
  expect(sized()).toEqual([false, false]);
  see(["a", "c"], false);
  expect(sized()).toEqual([true, true]);
  // Only its height changed (a row was added): what was drawn still stands.
  resized();
  expect(sized()).toEqual([true, true]);
  // While an edge is dragged every frame has another width: the rows are left as they are, and marked anew once after it.
  observed = [];
  for (width of [380, 340, 300]) { resized(); vi.advanceTimersByTime(100); }
  expect(sized()).toEqual([true, true]);
  expect(observed).toEqual([]);
  vi.advanceTimersByTime(100);
  expect(sized()).toEqual([false, false]);
  expect(observed).toEqual(["a", "c"].map(row));
  // With no box there is nothing to keep a height of.
  act(() => { for (const sight of sights) sight.deliverEntries([{ target: row("a"), isIntersecting: false, boundingClientRect: { height: 0 } } as IntersectionObserverEntry]); });
  expect(sized()).toEqual([false, false]);
});

test("a row out of reach whose words or images change is drawn again before it may be skipped", async () => {
  vi.stubGlobal("IntersectionObserver", Sight);
  render(<Feed rows={["a", "c"]} />);
  see(["a", "c"], false);
  const sized = () => ["a", "c"].map(name => row(name).hasAttribute("data-sized"));
  expect(sized()).toEqual([true, true]);
  row("a").append(document.createTextNode("more"));
  await act(async () => {});
  expect(sized()).toEqual([false, true]);
  see(["a"], false);
  const image = row("c").appendChild(document.createElement("img"));
  await act(async () => {});
  see(["c"], false);
  image.dispatchEvent(new Event("load"));
  expect(sized()).toEqual([true, false]);
});
