import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDesktopRemoving } from "@/features/desktop-removed/desktop-removed-state";
import { useUpdateSwitching } from "@/features/update/update-state";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { useConnection } from "@/data/connection";
import { useOfflineShown } from "@/data/reach";
import { notify } from "@/lib/notify";

/**
 * The feed's state as one thin line at the very top of the screen, above the bar whether it is shown or hidden.
 * The line is only ever a wait under way: opening a subscription (the page opening, a pull to refresh, a return to the
 * page) flows along a faint track, and going live fills the line once and lets it go. Out of reach (`useOfflineShown`,
 * never a subscription still opening) draws no line, as one standing still reads as progress that stopped; the bar's
 * offline mark says it for as long as it lasts, explains it and reconnects. What each phase draws is `LOOK`, and
 * nowhere else.
 *
 * The moment it goes out of reach a toast says so once (an info, which goes by itself: the mark says it meanwhile), and
 * going live takes that toast away. Retrying goes on meanwhile.
 */
type Phase = "idle" | "loading" | "offline" | "done" | "back";
const LOOK: Record<Phase, "none" | "flow" | "fill"> = {
  idle: "none",
  loading: "flow",
  offline: "none",
  // A wait over: `back` after being out of reach, `done` after a load (a place's read again included).
  done: "fill",
  back: "fill",
};
const LOOK_CLASS = {
  flow: "w-2/5 animate-progress-flow bg-[linear-gradient(90deg,transparent,currentColor_35%,currentColor_65%,transparent)] motion-reduce:w-full motion-reduce:bg-none motion-reduce:bg-progress-track",
  fill: "w-full origin-left animate-progress-fill bg-current",
};
/** The toast slot of the moment the screen went out of reach. */
export const OFFLINE_TOAST = "offline";
/** How long "Updates resumed" stays for a screen reader to say, whatever the fill's length (reduced motion: none). */
const BACK_SAID_MS = 4000;

export function ProgressLine() {
  const { t } = useTranslation("chrome");
  const offline = useOfflineShown();
  const live = useConnection((connection) => connection.state === "live");
  const now: Phase = live ? "idle" : offline ? "offline" : "loading";
  // The server goes away on purpose, and what makes it go says so itself.
  const updating = useUpdateSwitching(), removing = useDesktopRemoving(), expected = updating || removing;
  // Going live from another phase fills the line once; its animation's end lets it go.
  const [phase, setPhase] = useState<Phase>(now);
  const [backSaid, setBackSaid] = useState(false);
  const troubled = useRef(false);
  useLayoutEffect(() => {
    // The shared display predicate also ends an observation when the page goes away. Retire its notice before paint,
    // even while the next foreground connection is still being checked; a later real failure is a new notification.
    // Known only later to be expected: the notice already shown goes too.
    if (now !== "offline" || expected) notify.dismiss(OFFLINE_TOAST);
    if (now !== "idle") {
      if (now === "offline" && !troubled.current && !expected) { troubled.current = true; notify.info(t("translation:offline.toast"), { id: OFFLINE_TOAST }); }
      if (now === "loading") troubled.current = false;
      setPhase(now); setBackSaid(false); return;
    }
    const end = troubled.current ? "back" : "done";
    troubled.current = false;
    setPhase((was) => was === "idle" ? "idle" : end);
    if (end !== "back") return;
    setBackSaid(true);
    const timer = setTimeout(() => setBackSaid(false), BACK_SAID_MS);
    return () => clearTimeout(timer);
  }, [now, t, expected]);
  return <>
    <Line phase={phase} name="progress-line" onEnded={() => setPhase("idle")} className="fixed inset-x-0 top-0 z-(--layer-progress)" />
    {/* The end, for a screen reader: the toast already said the start. */}
    <p role="status" className="sr-only">{backSaid ? t("notice.back") : ""}</p>
  </>;
}

/** A read again shows once it has lasted this long: a shorter one is over before a person waits for it. */
export const READING_SHOWN_AFTER_MS = 1000;
/** A line shown stays this long after a slow read ends, so slow reads that follow one another are one wait. */
export const READING_HELD_MS = 400;

/**
 * A place being read again shows it with the same line, at its own edge (the reader under its head), only while a
 * person waits for it: it flows once a read has lasted `READING_SHOWN_AFTER_MS`, stays `READING_HELD_MS` past the end of
 * the last read that lasted that long (and through a read under way when that runs out, until it proves quick), then
 * fills and goes as the screen's line does when it goes live. Quick reads neither show it nor keep it: what is shown is
 * current meanwhile. Drawn only over what was read: a placeholder says its own wait.
 */
export function ReadingLine({ reading, className }: { reading: boolean; className?: string }) {
  const [phase, setPhase] = useState<Phase>("idle");
  // The read under way (`active`) has lasted the wait (`slow`); the hold ran out during it (`due`).
  const active = useRef(false), slow = useRef(false), due = useRef(false);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    const finish = () => setPhase((was) => was === "loading" ? "done" : was);
    active.current = reading;
    if (reading) {
      slow.current = false;
      const shown = setTimeout(() => { slow.current = true; due.current = false; clearTimeout(hold.current); setPhase("loading"); }, READING_SHOWN_AFTER_MS);
      return () => clearTimeout(shown);
    }
    // A slow read holds the line; a quick one only ends a hold that ran out while it was under way.
    if (slow.current) {
      slow.current = false;
      hold.current = setTimeout(() => { if (active.current) due.current = true; else finish(); }, READING_HELD_MS);
    } else if (due.current) { due.current = false; finish(); }
  }, [reading]);
  useEffect(() => () => clearTimeout(hold.current), []);
  return <Line phase={phase} name="reading-line" onEnded={() => setPhase("idle")} className={className} />;
}

/**
 * The line as `phase` draws it (LOOK), marked `data-<name>` with its phase; a fill ends by calling `onEnded`. Its ends
 * fade out, so neither a window's rounded corner nor a panel's edge cuts it off.
 */
function Line({ phase, name, onEnded, className }: { phase: Phase; name: string; onEnded: () => void; className?: string }) {
  const look = LOOK[phase];
  if (look === "none") return null;
  return <div aria-hidden="true" {...{ [`data-${name}`]: phase }} className={cn("pointer-events-none [mask-image:linear-gradient(90deg,transparent,black_12%,black_88%,transparent)]", className)}>
    <div className={cn("h-0.5 overflow-hidden text-accent", look === "flow" && "bg-progress-track")}
      onAnimationEnd={() => { if (look === "fill") onEnded(); }}>
      <div className={cn("h-full", LOOK_CLASS[look])} />
    </div>
  </div>;
}
