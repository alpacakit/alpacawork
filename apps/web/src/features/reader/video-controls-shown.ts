import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";

/** How long the controls stay over a playing picture once nothing is done (ms), and once the mouse has left it. */
const REST = 3000;
const LEFT = 100;
/** A card or a list opened from a control. `:is` passes over `:open` where the browser does not know it. */
const OPEN = "[data-video-controls] :is([data-state=open], :open)";
const FOCUSED = "[data-video-controls] :focus";

/**
 * Whether a video's controls stand over its picture. One rule: always while it is not playing; while it plays, from the
 * last thing the person did to it until they rest. `wake` is that thing, whatever it was (the mouse, a tap, a key, a start).
 * A control in use without a move is no rest: the mouse lies on it, it is held down, the keyboard walked to it, or
 * what it opened is open.
 */
export function useControlsShown(frame: RefObject<HTMLElement | null>, playing: boolean) {
  const [awake, setAwake] = useState(false);
  const timer = useRef(0);
  /** The mouse lies still on a control: its next click must land there, not on the picture under it. */
  const onControl = useRef(false);
  const held = useRef(false);
  /** The keyboard brought the focus here. `:focus-visible` does not tell: a range matches it when pressed, too. */
  const walked = useRef(false);
  const inUse = () => onControl.current || held.current || !!frame.current?.querySelector(OPEN) ||
    (walked.current && !!frame.current?.querySelector(FOCUSED));
  const sleepIn = (ms: number) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { if (inUse()) sleepIn(REST); else setAwake(false); }, ms);
  };
  const wake = (control = onControl.current) => { onControl.current = control; setAwake(true); sleepIn(REST); };
  const left = () => { onControl.current = false; sleepIn(LEFT); };
  const focused = () => { walked.current = document.documentElement.dataset.input === "keyboard"; wake(); };
  /** A press on a control, by the mouse or a finger: it may be let go anywhere. A list is open instead, and the system's own may keep the letting go to itself. */
  const press = (event: PointerEvent) => { held.current = !(event.target as Element).closest("select"); wake(event.pointerType === "mouse"); };
  const release = useRef(() => {});
  release.current = () => { if (held.current) { held.current = false; sleepIn(REST); } };
  useEffect(() => {
    const letGo = () => release.current();
    document.addEventListener("pointerup", letGo, true);
    document.addEventListener("pointercancel", letGo, true);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener("pointerup", letGo, true);
      document.removeEventListener("pointercancel", letGo, true);
    };
  }, []);
  return { shown: !playing || awake, wake, left, focused, press };
}
