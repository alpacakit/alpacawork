import { useEffect } from "react";

/**
 * How much shorter than its tallest the visual viewport is with a keyboard up: more than a browser's own bars take as
 * they come and go (Safari's, about 80px), less than any phone's keyboard.
 */
const KEYBOARD = 150;

/**
 * `<html data-keyboard-up>`: a phone's keyboard stands at the screen's foot, so what stands on the foot keeps no room
 * for the home indicator under it (surfaces.css). Safari covers the page with the keyboard and keeps reporting that
 * room; Android shrinks the page. Either way the visual viewport is then well shorter than the tallest it has been at
 * this width (a turn of the phone starts again). It is measured at the page's scale, so a pinch's zoom is not a
 * keyboard. Mounted once, by the shell.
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
    root.toggleAttribute("data-keyboard-up", tallest - height > KEYBOARD);
  };
  follow();
  viewport.addEventListener("resize", follow);
  return () => {
    viewport.removeEventListener("resize", follow);
    root.removeAttribute("data-keyboard-up");
  };
}
