import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type RefObject } from "react";
import { duration, easing, reducedMotion } from "@/lib/motion";
import { listenSheetGrip } from "@/lib/sheet-press";
import { afterPaint } from "@/lib/later";
import { fallSheet, leaveSheet, sheetHand, sheetMotion, SHEET_SHARE_RANGE } from "@/lib/sheet-motion";
import { cn } from "@/lib/utils";
import { useSurfaceReveal } from "./preserved-surface";

/** A surface that rose as a sheet sinks as it goes (leaveSheet). `unname` takes off its copy the marks that name it. */
export function useSheetDeparture(surface: RefObject<HTMLElement | null>, unname?: (copy: HTMLElement) => void) {
  const latest = useRef(unname);
  latest.current = unname;
  useLayoutEffect(() => () => { if (surface.current) leaveSheet(surface.current, undefined, latest.current); }, [surface]);
}

/** Window height changes on resize, not on every parent commit. Reading it can flush pending layout. */
export function useScreenHeight() {
  const [height, setHeight] = useState(() => innerHeight);
  useLayoutEffect(() => {
    const resized = () => setHeight(innerHeight);
    addEventListener("resize", resized);
    resized();
    return () => removeEventListener("resize", resized);
  }, []);
  return height;
}

type SheetOptions = {
  /** The viewport share at rest. Null lets the content determine the height until resized. */
  share: number | null;
  whole: boolean;
  onRest: (share: number) => void;
  onWhole: (whole: boolean) => void;
  /** Closes the sheet slid away; false when it stays open, and it goes back to where it stood. */
  onAway: () => boolean | void;
  /** What the sheet shows, where one sheet goes from one thing to another. */
  shows?: string;
  /** Whether closing leaves the sheet up on what it showed before: let go to be closed, it then sinks and comes back with that. */
  returns?: () => boolean;
  /** Rises in when it is first shown. Shown again after another surface hid it, it already stands. */
  rising: boolean;
  on?: boolean;
  unname?: (copy: HTMLElement) => void;
};

/** The part of its time by which a falling sheet has all but gone: only the slow end of its way is left. */
const SUNK = 0.6;

const GRIP = { "data-task-sheet-grab": "" } as const;

export type SheetControl = {
  frame: RefObject<HTMLDivElement | null>;
  grip: typeof GRIP;
  toggleWhole: () => void;
};

export const restingHeight = (share: number | null, whole: boolean, screen: number) =>
  whole ? screen : share === null ? null : Math.round(share * screen);

/** Moves the shared frame. Callers own how long to keep the resting height and what closing means. */
export function useBottomSheet(options: SheetOptions) {
  const { share, whole, rising, shows, on = true } = options;
  const screen = useScreenHeight();
  const height = restingHeight(share, whole, screen);
  const frame = useRef<HTMLDivElement>(null);
  /** The speed a finger let it go at to be closed, until it is. */
  const sent = useRef<number | undefined>(undefined);
  const falling = useRef<ReturnType<typeof fallSheet>>(null);
  const latest = useRef(options);
  latest.current = options;
  const stand = useCallback(() => restingHeight(latest.current.share, latest.current.whole, innerHeight), []);
  const current = useRef<ReturnType<typeof sheetMotion> | null>(null);
  const motion = useCallback(() => current.current ??= sheetMotion(frame.current!, { stand }), [stand]);

  const reveal = useSurfaceReveal(), firstShown = useRef(reveal);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    if (rising && on && reveal === firstShown.current && typeof el.animate === "function") {
      el.animate(reducedMotion() ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ transform: "translateY(100%)" }, { transform: "translateY(0)" }],
      { duration: duration("slow"), easing: easing("out") });
    }
    return () => {
      if (latest.current.on !== false) leaveSheet(el, sent.current, latest.current.unname, falling.current);
      falling.current?.motion.cancel();
      falling.current = null;
      current.current?.stop();
    };
  }, []);

  // The sheet moves to another height it is to stand at from where it is drawn: on its way for what it showed before, or
  // sunk with it, it goes on from there for what it shows now. A finger's hold is the finger's, and a screen of another
  // size is fitted at once.
  const stood = useRef({ shows, screen });
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const turned = stood.current.shows !== shows, resized = stood.current.screen !== screen;
    stood.current = { shows, screen };
    const moving = turned && (sent.current !== undefined || current.current?.settling());
    if (el.dataset.sheetHeld !== undefined && !moving) return;
    const next = on && height !== null ? `${height}px` : "";
    if (moving || !resized && el.style.height !== "" && next !== "" && el.style.height !== next) {
      falling.current = null;
      sent.current = undefined;
      motion().turn(height ?? motion().shown());
      return;
    }
    el.style.height = next;
    el.style.transform = "";
  }, [height, on, shows, screen, motion, stand]);

  const toWhole = useCallback((speed?: number) => motion().settle(innerHeight, () => latest.current.onWhole(true), () => innerHeight, speed), [motion]);
  const toRest = useCallback((share: number | null, height: number, speed?: number) =>
    motion().settle(height, () => latest.current.onWhole(false), () => restingHeight(share, false, innerHeight), speed), [motion]);

  useEffect(() => {
    const el = frame.current;
    if (!el || !on) return;
    const stop = listenSheetGrip(el, pull => sheetHand(motion(), {
      pull, stand,
      rests: from => [
        Math.min(innerHeight * SHEET_SHARE_RANGE[0], latest.current.share === null ? from : innerHeight),
        innerHeight * SHEET_SHARE_RANGE[1],
      ],
      land: (landing, speed, from) => {
        const sheet = latest.current;
        if (landing.to === "whole") return toWhole(speed);
        if (landing.to === "away") {
          sent.current = speed;
          const close = () => {
            if (sheet.onAway() !== false) return;
            sent.current = undefined;
            motion().settle(stand() ?? from, undefined, stand);
          };
          const fall = falling.current = fallSheet(frame.current!, speed);
          if (!fall) return close();
          // Closed once the fall is on the screen and its start is told here: the copy that takes it over goes on from that
          // start, and a sheet slow to draw is told of it later than two frames, already falling. Or as the next press
          // lands if that comes first (a browser takes input ahead of a frame): what that press opens then comes after
          // the closing, not under it. A sheet that comes back sinks with what it showed first.
          let due = true;
          const finish = () => {
            if (!due) return;
            due = false;
            removeEventListener("pointerdown", finish, true);
            // Not if the sheet was taken away meanwhile.
            if (falling.current === fall) close();
          };
          addEventListener("pointerdown", finish, true);
          if (sheet.returns?.()) setTimeout(finish, fall.timing.duration * SUNK);
          else afterPaint(() => void fall.motion.ready.then(finish, finish));
          return;
        }
        // Keep a short sheet content-sized when a downward nudge settles at the same height.
        if (sheet.share === null && !sheet.whole && landing.height === from) return toRest(null, from, speed);
        const next = landing.height / innerHeight;
        // Commit the destination before an animation that the next gesture may interrupt.
        sheet.onRest(next);
        toRest(next, landing.height, speed);
      },
    }));
    return () => {
      stop();
      current.current?.stop();
      current.current = null;
    };
  }, [on, motion, stand, toWhole, toRest]);

  const toggleWhole = useCallback(() => {
    const { whole: isWhole, share: saved } = latest.current;
    if (!isWhole) return toWhole();
    if (saved !== null) return toRest(saved, saved * innerHeight);
    latest.current.onWhole(false);
  }, [toWhole, toRest]);
  return { frame, grip: GRIP, height, toggleWhole };
}

/** The same fixed frame can be the content of a modal dialog or hold a non-modal panel. */
export function BottomSheetFrame({ on = true, whole, className, children, ...props }: ComponentProps<"div"> & {
  on?: boolean; whole: boolean;
}) {
  return <div {...props} data-sheet={on ? "" : undefined} data-whole={on && whole || undefined}
    className={cn(on ? "group/sheet fixed inset-x-0 bottom-0" : "contents", className)}>
    {/* A finger that lands just above the visible handle still takes the sheet. */}
    {on && <div aria-hidden="true" tabIndex={-1} {...GRIP} data-sheet-handle
      className="absolute bottom-full left-1/2 h-4 w-40 -translate-x-1/2 outline-none group-data-whole/sheet:hidden" />}
    {children}
  </div>;
}

export function SheetGrip({ title }: { title: string }) {
  return <div {...GRIP} tabIndex={-1} data-sheet-handle data-task-sheet-grip title={title} className="flex h-3 flex-none items-end justify-center outline-none">
    <span className="h-1 w-9 rounded-control bg-line" />
  </div>;
}

/** Last child of a sheet scrollport. Keeps its scroll range while the frame moves at full height. */
export function SheetScrollRoom() {
  return <div data-sheet-scroll-room aria-hidden="true" />;
}
