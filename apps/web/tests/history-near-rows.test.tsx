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
  return <div data-reader-content><ol ref={list}>{rows.map(row => <li key={row} data-row={row} className="history-row" />)}</ol></div>;
}

const row = (name: string) => document.querySelector(`[data-row="${name}"]`)!;
const see = (names: string[], isIntersecting: boolean) => {
  const targets = names.map(row);
  act(() => {
    for (const watch of watching) if (targets.includes(watch.target))
      watch.tell([{ target: watch.target, isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
  });
};

test("History rows in the column or a screen of it are marked near, also after they are drawn", async () => {
  vi.stubGlobal("IntersectionObserver", Sight);
  const view = render(<Feed rows={["a", "b", "c"]} />);
  expect(options[0]?.root).toBe(document.querySelector("[data-reader-content]"));
  expect(options[0]?.rootMargin).toBe("100% 0px");
  expect(watching.map(watch => watch.target)).toEqual(["a", "b", "c"].map(row));

  see(["a", "b"], true);
  expect(row("a").hasAttribute("data-near")).toBe(true);
  expect(row("c").hasAttribute("data-near")).toBe(false);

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
