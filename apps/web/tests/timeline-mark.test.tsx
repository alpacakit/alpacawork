import { expect, test } from "vitest";
import { stylesheet } from "./stylesheet";

const COMPOSITOR_ONLY = new Set(["transform", "translate", "rotate", "scale", "opacity", "animation-timing-function"]);

function keyframesBody(css: string, name: string): string {
  const start = css.indexOf(`@keyframes ${name}`);
  if (start === -1) throw new Error(`Missing @keyframes ${name}`);
  const match = css.slice(start).match(/^@keyframes[^{]*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/);
  if (!match) throw new Error(`Could not parse @keyframes ${name}`);
  return match[1]!;
}

test("every infinite CSS animation in the screen stylesheet animates compositor-only properties", () => {
  const infiniteNames = new Set<string>();
  for (const match of stylesheet.matchAll(/(?:--animate-[a-z-]+|animation)\s*:\s*([a-z0-9-]+)\s+[^;{}]*\binfinite\b/g)) {
    infiniteNames.add(match[1]!);
  }
  for (const match of stylesheet.matchAll(/animation-name\s*:\s*([^;{}]+)/g)) {
    for (const name of match[1]!.split(",").map(part => part.trim()).filter(Boolean)) infiniteNames.add(name);
  }
  expect(infiniteNames.size).toBeGreaterThan(0);

  for (const name of infiniteNames) {
    const body = keyframesBody(stylesheet, name);
    const props = [...new Set([...body.matchAll(/([a-z-]+)\s*:/g)].map(match => match[1]!))];
    expect(props.length, `@keyframes ${name}`).toBeGreaterThan(0);
    expect(props.every(prop => COMPOSITOR_ONLY.has(prop)), `@keyframes ${name}: ${props.join(", ")}`).toBe(true);
  }
});
