import { useEffect, useRef, useState, type RefObject } from "react";

/** How long the controls stay over a playing picture once nothing is done (ms), and once the mouse has left it. */
const REST = 3000;
const LEFT = 100;
/** What is being used without the pointer moving: a control the keyboard stands on, a card opened from one. */
const IN_USE = "[data-video-controls] :is(:focus-visible, [data-state=open])";

/**
 * Whether a video's controls stand over its picture. One rule: always while it is not playing; while it plays, from the
 * last thing the person did to it until they rest. `wake` is that thing, whatever it was (the mouse, a tap, a key, a start);
 * only the mouse says whether it is on a control.
 */
export function useControlsShown(frame: RefObject<HTMLElement | null>, playing: boolean) {
  const [awake, setAwake] = useState(false);
  const timer = useRef(0);
  /** The mouse lies still on a control: its next click must land there, not on the picture under it. */
  const onControl = useRef(false);
  const sleepIn = (ms: number) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (onControl.current || frame.current?.querySelector(IN_USE)) sleepIn(REST);
      else setAwake(false);
    }, ms);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const wake = (control = onControl.current) => { onControl.current = control; setAwake(true); sleepIn(REST); };
  const left = () => { onControl.current = false; sleepIn(LEFT); };
  return { shown: !playing || awake, wake, left };
}
