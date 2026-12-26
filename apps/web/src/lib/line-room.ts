import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { sizeObserver } from "./surface";

const NONE: readonly number[] = [];

/**
 * How many of its parts a line gives up so that the rest stands whole: none where all of it fits, else one more at a time
 * in the caller's order, up to `most`. It is told by the line as laid out (one of its `words` that is cut), so no width is
 * named that one language or one name fits and another does not. A part comes back once there is the room it asked for,
 * and all of them are tried again when what the line says (`said`) changes. Settled before the line is painted. Lines that
 * are to look alike decide as one: `line` is then the box around them.
 */
export function useGivenUp(line: RefObject<HTMLElement | null>, most: number, said: string, words = ".truncate"): number {
  // The room the line asked for with none, one, two… of its parts given up.
  const [kept, setKept] = useState({ said, asked: NONE });
  const asked = kept.said === said ? kept.asked : NONE;
  const read = useRef(() => {});
  useLayoutEffect(() => {
    read.current = () => {
      const box = line.current, room = box?.clientWidth;
      if (!box || !room || !most) return;
      const over = Math.max(0, ...[...box.querySelectorAll(words)].map(each => each.scrollWidth - each.clientWidth));
      if (over > 0 && asked.length < most) setKept({ said, asked: [...asked, room + over] });
      else if (asked.length > 0 && room >= asked.at(-1)!) setKept({ said, asked: asked.slice(0, -1) });
    };
    read.current();
  });
  useLayoutEffect(() => {
    if (!line.current || !most || typeof ResizeObserver === "undefined") return;
    const watch = sizeObserver(line.current, () => flushSync(() => read.current()));
    watch.observe(line.current);
    return () => watch.disconnect();
  }, [line, most]);
  return asked.length;
}
