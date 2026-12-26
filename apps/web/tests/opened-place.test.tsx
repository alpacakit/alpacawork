import { act, cleanup, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useTabWaited } from "@/components/ui/loadable";
import { OpenedPlace, useOpeningState } from "@/components/ui/opened-place";
import { RegionSkeleton } from "@/components/ui/skeleton";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

/** A tab whose head is here at once and whose words are read, one read after another; its reads draw it alone, not the place. */
let left: (reads: number) => void;
function Tab({ id, first }: { id: string; first: number }) {
  const [reads, setReads] = useState(first);
  useEffect(() => { left = count => act(() => setReads(count)); }, []);
  return <><h2>{id}</h2>{reads ? <RegionSkeleton key={reads} shape="text" /> : <p>words</p>}</>;
}
const place = (id: string, reads: number, within = "T1") => <OpenedPlace id={id} within={within}><Tab id={id} first={reads} /></OpenedPlace>;
const seen = (container: HTMLElement) => [...container.querySelectorAll("h2,p,[data-skeleton]")]
  .filter(each => !each.closest(".invisible")).map(each => each.textContent || "wait").join(" ");

test("a place keeps the tab it was on until nothing in the next one is waited for, and gives way to its wait only when that is long", () => {
  const { container, rerender } = render(place("report", 0));
  rerender(place("check", 2));
  act(() => { vi.advanceTimersByTime(300); });
  left(1);
  act(() => { vi.advanceTimersByTime(300); });
  expect(seen(container)).toBe("report words");
  left(0);
  expect(seen(container)).toBe("check words");
  // What a tab already whole reads again is its own to show.
  left(1);
  expect(seen(container)).toBe("check wait");

  rerender(place("slow", 1));
  act(() => { vi.advanceTimersByTime(3_000); });
  expect(seen(container)).toBe("slow wait");
  // A wait that ran out is over with its tab: the next one has its own.
  rerender(place("slower", 1));
  expect(seen(container)).toBe("slow wait");
  act(() => { vi.advanceTimersByTime(3_000); });
  rerender(place("slow", 1));
  expect(seen(container)).toBe("slower wait");
  act(() => { vi.advanceTimersByTime(3_000); });
  // Gone back to, the former tab is opened again: it does not empty the place either.
  rerender(place("check", 1));
  act(() => { vi.advanceTimersByTime(300); });
  expect(seen(container)).toBe("slow wait");
});

test("a tab of another task is never kept", () => {
  const { container, rerender } = render(place("report", 0));
  rerender(place("check", 1, "T2"));
  expect(seen(container)).toBe("check wait");
});

test("what comes later into an opening waits only for the rest of that opening's wait", () => {
  const Part = () => <p>{useTabWaited(true) ? "as it is" : "wait"}</p>;
  const opening = (read: boolean) => <OpenedPlace id="check" within="T1"><RegionSkeleton shape="text" />{read && <Part />}</OpenedPlace>;
  const { container, rerender } = render(opening(false));
  act(() => { vi.advanceTimersByTime(600); });
  rerender(opening(true));
  expect(container.querySelector("p")!.textContent).toBe("wait");
  act(() => { vi.advanceTimersByTime(100); });
  expect(container.querySelector("p")!.textContent).toBe("as it is");
});

test("what an opening does to itself as it opens waits until it is on screen and the place has gone on to it", () => {
  const did: string[] = [];
  const Goes = ({ id }: { id: string }) => {
    const shown = useOpeningState() === "shown";
    useEffect(() => { if (shown) did.push(`focus ${id}`); }, [shown, id]);
    return null;
  };
  const opening = (id: string, reads: number) => <OpenedPlace id={id} within="T1" onShown={() => did.push(`at ${id}`)}><Goes id={id} /><Tab id={id} first={reads} /></OpenedPlace>;
  const { rerender } = render(opening("report", 0));
  rerender(opening("check", 1));
  expect(did).toEqual(["at report", "focus report"]);
  left(0);
  expect(did).toEqual(["at report", "focus report", "at check", "focus check"]);
});

test("a place with nothing before it shows one wait until the first opening is whole", () => {
  const { container } = render(<OpenedPlace id="check" within="T1" waiting={<p>wait</p>}><Tab id="check" first={2} /></OpenedPlace>);
  left(1);
  expect(seen(container)).toBe("wait");
  left(0);
  expect(seen(container)).toBe("check words");
});
