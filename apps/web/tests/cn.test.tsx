import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { Button } from "../src/components/ui/button";
import { cn } from "../src/lib/utils";

// The size steps tailwind-merge does not have are sizes, not colours: beside a colour both stay, and a later size replaces them.
test("a size step and a colour both stay, and a later size replaces an earlier one", () => {
  expect(cn("text-ink", "text-md").split(" ").sort()).toEqual(["text-ink", "text-md"]);
  expect(cn("text-md", "text-sm")).toBe("text-sm");
  expect(cn("text-sm", "text-md")).toBe("text-md");
  expect(cn("text-done", "text-seal").split(" ").sort()).toEqual(["text-done", "text-seal"]);
  expect(cn("text-micro", "text-on-accent").split(" ").sort()).toEqual(["text-micro", "text-on-accent"]);
});

// A surface's hairline edge and its one shadow (styles.css) are names tailwind-merge does not know by itself:
// a caller's class has to replace the part's, so a swiped copy or a whole sheet draws no shadow, and one edge.
test("a caller's shadow-none replaces a surface's float", () => {
  expect(cn("shadow-float", "shadow-none")).toBe("shadow-none");
  expect(cn("shadow-none", "shadow-float")).toBe("shadow-float");
});

test("a hairline edge replaces the 1px edge and gives way to border-0, keeping the edge's colour", () => {
  expect(cn("rounded-md border border-lit-line shadow-float", "border-hairline")).toBe("rounded-md border-lit-line shadow-float border-hairline");
  expect(cn("border-hairline border-lit-line", "border-0 shadow-none")).toBe("border-lit-line border-0 shadow-none");
  expect(cn("border-t-hairline border-lit-line", "border-t-0")).toBe("border-lit-line border-t-0");
});

// The skeleton's names (layout.css): a part's own padding or corner and the skeleton's replace one another, so the two
// never both stand on an element for the cascade to pick between.
test("a later side, width or pane line replaces an earlier one, and a hanging row is replaced as a whole", () => {
  expect(cn("px-pane", "px-2")).toBe("px-2");
  expect(cn("px-2", "px-pane")).toBe("px-pane");
  expect(cn("px-2 mx-1 w-full", "hang")).toBe("hang");
  expect(cn("hang", "w-auto")).toBe("w-auto");
  expect(cn("pane-read", "pane-side")).toBe("pane-side");
});

test("a frame replaces the corner and padding before it, and an inner corner is a corner step", () => {
  expect(cn("rounded-box p-3", "frame-box-2")).toBe("frame-box-2");
  expect(cn("rounded-control", "rounded-inner")).toBe("rounded-inner");
  expect(cn("rounded-inner", "rounded-full")).toBe("rounded-full");
  // A part's own finger reach replaces the one its base gave it.
  expect(cn("touch-target", "touch-target-y")).toBe("touch-target-y");
  expect(cn("touch-target", "touch-manipulation")).toBe("touch-target touch-manipulation");
});

// Each pair is registered both ways: whichever is written later stands, whichever of the two it is.
test("a skeleton name and a plain class never both stand, in either order", () => {
  for (const [name, plain] of [["frame-box-1", "p-3"], ["frame-box-1", "px-2"], ["frame-box-1", "rounded-control"], ["hang", "pl-8"], ["hang", "ml-1"],
    ["hang-start", "px-3"], ["hang-start", "-ml-2"], ["lead", "flex"], ["lead", "w-5"], ["frame-lined", "border-0"]]) {
    expect(cn(name, plain)).toBe(plain);
    expect(cn(plain, name)).toBe(name);
  }
  // A hanging start leaves the end side to the caller.
  expect(cn("hang-start", "pe-3")).toBe("hang-start pe-3");
  // A part that scrolls keeps scrolling whatever padding a caller adds after it.
  expect(cn("px-5", "scroll-body")).toBe("scroll-body");
  expect(cn("scroll-body", "px-5")).toBe("scroll-body px-5");
});

test("an icon button takes a caller's size, with no minimum left to stretch it", () => {
  const { container } = render(<Button size="icon" className="size-8">x</Button>);
  const classes = container.querySelector("button")!.className.split(/\s+/);
  expect(classes).toContain("size-8");
  expect(classes.filter(name => name.startsWith("min-h"))).toEqual([]);
});
