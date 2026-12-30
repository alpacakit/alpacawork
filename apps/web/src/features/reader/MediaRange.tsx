import type { InputHTMLAttributes, PointerEvent } from "react";
import { useLayoutEffect, useRef } from "react";
import type { DataAttributes } from "@/lib/data-attributes";
import { cn } from "@/lib/utils";

/** Further off than this, the drawn place was left behind (a PC that slept, a hidden page) and is set anew. */
const LOST = 500;
/** Nearer than this (ms) no one sees it, and the running animation is left alone: a new pace has it drawn anew. */
const NEAR = 40;
/** The knob's width, which its way along the line is short of. */
export const MEDIA_KNOB = 11;
const focusRange = (event: PointerEvent<HTMLInputElement>) => event.currentTarget.focus({ preventScroll: true });

type MediaRangeProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "min" | "max" | "value" | "className"> & DataAttributes & {
  value: number; max: number; className?: string;
  /** How much the value grows in a second by itself: a playing video's speed. 0 (paused, seeking, waiting for data) or left out,
   *  it stands at `value`, so even a short move shows at once. */
  pace?: number;
};

/**
 * A Task video's seek and volume, white over the picture, on a dark line that tells them from a white one. The browser's range
 * takes the pointer and the keys, unseen; the line and the knob are drawn over it, since a range's own parts can be
 * neither moved between two pixels nor animated.
 * A playing video tells its time about four times a second. Between two of them the bar runs on at the video's pace.
 */
export function MediaRange({ value, max, pace = 0, className, disabled, ...input }: MediaRangeProps) {
  const played = useRef<HTMLSpanElement>(null);
  const knob = useRef<HTMLSpanElement>(null);
  const runs = useRef<Animation[]>([]);
  const running = pace > 0 && max > 0;
  /** Both parts come in from the left: what lies off that side adds nothing to scroll to. */
  const place = { transform: `translateX(${((max > 0 ? value / max : 0) - 1) * 100}%)` };
  const latest = useRef(value);
  latest.current = value;
  useLayoutEffect(() => {
    if (!running) return;
    runs.current = [played.current!, knob.current!].flatMap(part => {
      const run = part.animate?.({ transform: ["translateX(-100%)", "translateX(0)"] }, { duration: max * 1000, fill: "both" });
      if (!run) return [];
      run.currentTime = latest.current * 1000;
      return [run];
    });
    return () => { runs.current.forEach(run => run.cancel()); runs.current = []; };
  }, [running, max]);
  // The time told corrects the pace, not the place, so the bar never jumps for the few ms the two are apart.
  useLayoutEffect(() => {
    for (const run of runs.current) {
      const off = value * 1000 - Number(run.currentTime);
      const apart = Math.abs(off);
      if (apart > LOST) run.currentTime = value * 1000;
      const rate = apart > LOST || apart < NEAR ? pace : Math.max(0, pace + off / 1000);
      if (rate !== run.playbackRate) run.updatePlaybackRate(rate);
    }
  }, [value, pace, running, max]);
  return <span className={cn("relative flex items-center", disabled && "opacity-40", className)}>
    <input type="range" min={0} max={max} value={value} disabled={disabled} onPointerDown={focusRange} {...input} className="media-range peer absolute inset-0 size-full" />
    <span aria-hidden="true" className="pointer-events-none flex-1 rounded-full bg-scrim/60 p-px">
      <span className="relative block h-1 overflow-hidden rounded-full">
        <span className="absolute inset-0 bg-current opacity-30" />
        <span ref={played} className="absolute inset-0 bg-current" style={place} />
      </span>
    </span>
    {/* As wide as the knob's way, so that its own width is how far it goes. */}
    <span ref={knob} aria-hidden="true" className="pointer-events-none absolute left-[11px] right-0 flex justify-end drop-shadow-media keys:peer-focus-visible:*:outline-2" style={place}>
      <span className="size-[11px] flex-none rounded-full bg-current outline-offset-2 outline-current" />
    </span>
  </span>;
}
