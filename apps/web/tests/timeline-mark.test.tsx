import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { ON_RAIL, TimelineMark } from "../src/components/ui/timeline-mark";
import { RolesPicture } from "../src/features/guide/RolesPicture";
import { stylesheet } from "./stylesheet";

beforeAll(async () => { await startI18n(); });
afterEach(cleanup);

const COMPOSITOR_ONLY = new Set(["transform", "translate", "rotate", "scale", "opacity", "animation-timing-function"]);

function keyframesBody(css: string, name: string): string {
  const start = css.indexOf(`@keyframes ${name}`);
  if (start === -1) throw new Error(`Missing @keyframes ${name}`);
  const match = css.slice(start).match(/^@keyframes[^{]*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/);
  if (!match) throw new Error(`Could not parse @keyframes ${name}`);
  return match[1]!;
}

test("TimelineMark pulses the inner svg root while keeping its disc still on the outer span", () => {
  const { container, rerender } = render(
    <TimelineMark kind="start" tone="working" live className={`${ON_RAIL} top-(--dot)`} />,
  );
  const disc = container.querySelector<HTMLElement>("[data-live-mark]");
  expect(disc?.tagName).toBe("SPAN");
  expect(disc?.className).toContain("rounded-full");
  expect(disc?.className).toContain("bg-lit");
  expect(disc?.className).toContain("size-3.5");
  expect(disc?.className).toContain("left-(--rail)");
  expect(disc?.className).toContain("text-working");
  expect(disc?.className).not.toContain("animate-pulse");

  const svg = disc?.querySelector<SVGSVGElement>("svg[data-icon='run']");
  expect(svg).toBeTruthy();
  const svgClass = svg?.getAttribute("class") ?? "";
  expect(svgClass).toContain("motion-safe:animate-pulse");
  expect(svgClass).not.toContain("*:animate-pulse");

  rerender(<TimelineMark kind="start" tone="working" />);
  expect(container.querySelector("[data-live-mark]")).toBeNull();
  expect(container.querySelector("svg[data-icon='run']")?.getAttribute("class") ?? "").not.toContain("animate-pulse");
});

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

test("RolesPicture renders dot tracks only when sent flow is active", () => {
  const { container, rerender } = render(<RolesPicture lit="sent" />);
  const dots = [...container.querySelectorAll("[data-roles-flow-dot]")].map(el => el.getAttribute("data-roles-flow-dot"));
  expect(dots).toEqual(["2", "4", "6", "5"]);

  rerender(<RolesPicture lit="owner" />);
  expect(container.querySelectorAll("[data-roles-flow-dot]")).toHaveLength(0);
});
