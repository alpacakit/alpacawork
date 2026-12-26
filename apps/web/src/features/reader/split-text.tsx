import { Fragment, type ReactNode } from "react";

/** A piece found in a text: where it stands and what it names. */
type Found = { index: number; length: number; captured: string };

/**
 * Cut `text` at each match of `pattern` (global, one capture group) or each piece `pattern` finds: matches
 * go through `match`, the text between them through `rest` (as is by default).
 * Each piece is keyed by where it starts, so nested pieces never share a key.
 */
export function splitText(
  text: string,
  pattern: RegExp | ((text: string) => Found[]),
  match: (captured: string, at: number) => ReactNode,
  rest: (between: string, at: number) => ReactNode = (between) => between,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  const between = (end: number) => {
    if (end > last) nodes.push(<Fragment key={`t${last}`}>{rest(text.slice(last, end), last)}</Fragment>);
  };
  const pieces = typeof pattern === "function" ? pattern(text)
    : Array.from(text.matchAll(pattern), found => ({ index: found.index, length: found[0].length, captured: (found[1] ?? found[2])! }));
  for (const found of pieces) {
    between(found.index);
    nodes.push(<Fragment key={`m${found.index}`}>{match(found.captured, found.index)}</Fragment>);
    last = found.index + found.length;
  }
  between(text.length);
  return nodes;
}
