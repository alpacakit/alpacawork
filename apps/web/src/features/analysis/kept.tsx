import { createContext, useContext, useLayoutEffect, type ComponentProps, type ReactNode } from "react";
import { create } from "zustand";
import type { AnalysisListOrder } from "@alpacawork/contract/analysis-place";
import { Disclosure } from "@/components/ui/disclosure";
import { Seg } from "@/components/ui/tabs";

/**
 * What the analysis keeps of a tab or a detail while the page lives and the URL does not say: the order of a table, the
 * rows unfolded, which of two counts is shown, how far it was read. In the URL each would be one more step for Back.
 */
const useKeptStore = create<Record<string, unknown>>(() => ({}));
const Within = createContext("");

/** What is kept inside belongs to `name` (a tab, a check, a row), apart from the same names elsewhere. */
export function KeptIn({ name, children }: { name: string; children: ReactNode }) {
  const outer = useContext(Within);
  return <Within value={`${outer}${name}/`}>{children}</Within>;
}

/** As `useState`, kept under one name for the whole analysis: every part that uses the name shows and changes the same. */
export function useKeptEverywhere<T>(name: string, first: T): [T, (next: T) => void] {
  const held = useKeptStore(state => state[name]) as T | undefined;
  return [held === undefined ? first : held, next => useKeptStore.setState({ [name]: next })];
}
/** As `useState`, kept for the tab or detail it stands in (`KeptIn`): coming back finds it as it was left. */
export const useKept = <T,>(name: string, first: T) => useKeptEverywhere(useContext(Within) + name, first);
/**
 * A part of the analysis folded under its name, found as it was left. Every one has this one row, on a line of its own; it
 * does not hang: the face's overlaid scrollbar is drawn where it would reach.
 */
export function KeptDisclosure({ name, ...props }: { name: string } & Omit<ComponentProps<typeof Disclosure>, "open" | "onOpenChange" | "className" | "rowClassName" | "bodyClassName">) {
  const [open, setOpen] = useKept(`unfolded:${name}`, false);
  return <Disclosure className="border-t border-line" rowClassName="[--hang:0px] min-h-9 text-sm hover:bg-hover narrow:min-h-11" bodyClassName="min-w-0 pt-2 pb-5"
    {...props} open={open} onOpenChange={setOpen} />;
}

/**
 * A choice kept under `name` as its buttons. It reads the choice itself, so inside a part that stands as it was drawn
 * while the answer comes (`ReadPart`) it still shows what was just pressed.
 */
export function KeptSeg<T extends string>({ name, first, ...props }: { name: string; first: T } & Omit<ComponentProps<typeof Seg<T>>, "value" | "onChange">) {
  const [value, setValue] = useKept<T>(name, first);
  return <Seg {...props} value={value} onChange={setValue} />;
}

/** The order and the search of a detail's list of tasks; no `order` is the order it comes in, `text` as it is searched for. */
export type Arranged = { order?: AnalysisListOrder; text: string };
export const ARRANGED = "arranged", NOT_ARRANGED: Arranged = { text: "" };
/** A list longer than this is searched by its words. */
export const SEARCHED = 12;

const tops = new Map<string, number>();
/** A detail that is closed opens again from its top, its list of tasks whole and in the order of the number pressed. */
export const forgetLayer = (name: string) => {
  tops.delete(name);
  useKeptStore.setState(({ [`${name}/${ARRANGED}`]: _arranged, ...rest }) => rest, true);
};

/**
 * The scroll box stands where `name` was last read, from the top the first time. What is still being read makes the page
 * shorter than that place, so the box follows its content's growth there until it arrives or the person moves it.
 */
export function useKeptScroll(box: HTMLElement | null, name: string) {
  useLayoutEffect(() => {
    if (!box) return;
    const goal = tops.get(name) ?? 0;
    const go = () => { box.scrollTop = goal; return Math.abs(box.scrollTop - goal) <= 1; };
    const listeners = new AbortController();
    let arriving: ResizeObserver | null = null;
    const arrived = () => { arriving?.disconnect(); arriving = null; };
    if (!go() && typeof ResizeObserver !== "undefined") {
      arriving = new ResizeObserver(() => { if (go()) arrived(); });
      for (const child of box.children) arriving.observe(child);
    }
    for (const move of ["wheel", "touchstart", "pointerdown", "keydown"]) box.addEventListener(move, arrived, { passive: true, signal: listeners.signal });
    // A box out of sight has no place of its own, and one on its way there is not where the person left it.
    box.addEventListener("scroll", () => { if (!arriving && box.clientHeight) tops.set(name, box.scrollTop); }, { passive: true, signal: listeners.signal });
    return () => { listeners.abort(); arrived(); };
  }, [box, name]);
}
