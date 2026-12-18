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
  expect(cn("text-micro", "text-(--inbox-on-accent)").split(" ").sort()).toEqual(["text-(--inbox-on-accent)", "text-micro"]);
});

test("Button resolves conflicting min-height classes for touch size without an extra className", () => {
  const { container } = render(<Button size="touch">Tap</Button>);
  const classes = container.querySelector("button")!.className.split(/\s+/);
  expect(classes).toContain("min-h-11");
  expect(classes).not.toContain("min-h-control-sm");
});
