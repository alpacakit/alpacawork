import { describe,expect,it } from "vitest";
import { stylesheet } from "./stylesheet";

const STEPS = ["micro", "xs", "sm", "base", "read", "md", "lg", "xl", "seal", "display", "display-compact", "figure", "figure-compact"];

describe("type steps", () => {
  it("gives every size step its line height and letter spacing, in one place", () => {
    for (const step of STEPS) {
      expect(stylesheet, step).toMatch(new RegExp(`--text-${step}:`));
      expect(stylesheet, step).toMatch(new RegExp(`--text-${step}--line-height:`));
      expect(stylesheet, step).toMatch(new RegExp(`--text-${step}--letter-spacing:`));
      // Sizes in rem follow the reader's own text size; a line height is a bare ratio and a letter spacing em, so both
      // follow the size.
      expect(stylesheet, step).toMatch(new RegExp(`--text-${step}:\\s*(?:[\\d.]+rem|clamp\\([\\d.]+rem, [\\d.]+vw, [\\d.]+rem\\));`));
      expect(stylesheet, step).toMatch(new RegExp(`--text-${step}--line-height:\\s*(?:calc\\(\\d+ / \\d+\\)|1);`));
      expect(stylesheet, step).toMatch(new RegExp(`--text-${step}--letter-spacing:\\s*-?[\\d.]+em;`));
    }
    // Tailwind's own names are taken away, and none is named again.
    expect(stylesheet).toMatch(/--leading-\*:\s*initial;/);
    expect(stylesheet).toMatch(/--tracking-\*:\s*initial;/);
    expect(stylesheet).not.toMatch(/--leading-(?!\*)[a-z]+:/);
    expect(stylesheet).not.toMatch(/--tracking-(?!\*)[a-z]+:/);
  });
});
