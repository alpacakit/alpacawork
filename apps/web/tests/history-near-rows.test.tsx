import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { useNearRows } from "../src/features/reader/near-rows";

type Watched = { target: Element; tell: IntersectionObserverCallback };
let watching: Watched[] = [];
let options: IntersectionObserverInit[] = [];

class Sight {
  constructor(private tell: IntersectionObserverCallback, init?: IntersectionObserverInit) { options.push(init ?? {}); }
  observe(target: Element) { watching.push({ target, tell: this.tell }); }
  unobserve(target: Element) { watching = watching.filter(watch => watch.target !== target); }
  disconnect() { watching = []; }
  takeRecords() { return []; }
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); watching = []; options = []; });

function Feed({ rows }: { rows: string[] }) {
  const list = useRef<HTMLOListElement>(null);
  useNearRows(list);
  return <div data-reader-content><ol ref={list}>{rows.map(row =>
    <li key={row} data-row={row} className="history-row">
      {row === "b" && <ol><li data-row="b-work" className="turn-row" /></ol>}
    </li>)}</ol></div>;
}

const row = (name: string) => document.querySelector(`[data-row="${name}"]`)!;
const see = (names: string[], isIntersecting: boolean) => {
  const targets = names.map(row);
  act(() => {
    for (const watch of watching) if (targets.includes(watch.target))
      watch.tell([{ target: watch.target, isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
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
