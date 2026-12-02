import { expect, test } from "vitest";
import { unfoldTime } from "@/components/ui/disclosure";

test("a disclosure moves a few lines in the base step and a window's height in the slow one, in proportion between", () => {
  expect(unfoldTime(40, 200, 320)).toBe(200);
  expect(unfoldTime(400, 200, 320)).toBe(260);
  expect(unfoldTime(1900, 200, 320)).toBe(320);
});
