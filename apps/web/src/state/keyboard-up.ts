import { useEffect } from "react";
import { writing } from "./input-mode";

/**
 * How much shorter than its tallest the visual viewport is with a keyboard up: more than a browser's own bars take as
 * they come and go (Safari's, about 80px), less than any phone's keyboard.
 */
const KEYBOARD = 150;

/**
 * `<html data-keyboard-up>`: a phone's keyboard stands at the screen's foot, so what stands on the foot keeps no room
 * for the home indicator under it (surfaces.css). Safari covers the page with the keyboard and keeps reporting that
 * room; Android shrinks the page. Either way a field is being written in and the visual viewport is well shorter than
 * the tallest it has been at this width (a turn of the phone starts again); a window made lower with nothing being
 * written in is not a keyboard. It is measured at the page's scale, so a pinch's zoom is not a keyboard. Mounted once,
 * by the shell.
 */
export function useKeyboardUp() {
  useEffect(() => followKeyboard(window), []);
}

export function followKeyboard(view: Window) {
  const viewport = view.visualViewport, root = view.document.documentElement;
  if (!viewport) return () => {};
  let width = view.innerWidth, tallest = 0;
  const follow = () => {
    if (view.innerWidth !== width) { width = view.innerWidth; tallest = 0; }
    const height = viewport.height * viewport.scale;
    tallest = Math.max(tallest, height, view.innerHeight);
    root.toggleAttribute("data-keyboard-up", tallest - height > KEYBOARD && writing(view.document.activeElement));
  };
  follow();
  viewport.addEventListener("resize", follow);
  view.document.addEventListener("focusin", follow);
  view.document.addEventListener("focusout", follow);
  return () => {
    viewport.removeEventListener("resize", follow);
    view.document.removeEventListener("focusin", follow);
    view.document.removeEventListener("focusout", follow);
    root.removeAttribute("data-keyboard-up");
  };
}
