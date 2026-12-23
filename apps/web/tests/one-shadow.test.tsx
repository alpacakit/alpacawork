import { expect, test } from "vitest";
import { shapeOf, type Look } from "../src/features/reader/answer-cue-view";
import { poseOf, resting } from "../src/features/reader/answer-cue-motion";
import { stylesheet } from "./stylesheet";

// The site has one shadow (styles.css): one theme name, with Tailwind's own named steps removed. design-steps.test.tsx
// finds a shadow written beside it. What a real browser draws is not checked.
test("the theme names one shadow and takes Tailwind's own steps away", () => {
  expect(stylesheet).toMatch(/--shadow-\*: initial;/);
  expect(stylesheet).toMatch(/--inset-shadow-\*: initial;/);
  expect(stylesheet).toMatch(/--drop-shadow-\*: initial;/);
  expect([...stylesheet.matchAll(/^\s*(--shadow-[a-z-]+):/gm)].map((m) => m[1])).toEqual(["--shadow-float"]);
  expect(stylesheet).not.toMatch(/box-shadow\s*:/);
});

test("the answered card's flying shape takes the one shadow, shown as much as it has lifted", () => {
  const look: Look = { size: { width: 100, height: 40 }, tokens: [], ground: "white", background: "white", border: "red", radius: 8, content: [], layout: {} };
  const shape = shapeOf("k", look, look);
  try {
    expect(shape.parts.shadow.classList.contains("shadow-float")).toBe(true);
    expect(shape.parts.shadow.style.boxShadow).toBe("");
    const box = { x: 50, y: 50, width: 100, height: 40 }, sizes = { card: look.size, chip: look.size, shadow: look.size };
    expect(poseOf(sizes, resting(box, 0)).shadow.opacity).toBe(0);
    expect(poseOf(sizes, { ...resting(box, 0), lift: 0.5 }).shadow.opacity).toBe(0.5);
  } finally {
    shape.shape.remove();
  }
});
