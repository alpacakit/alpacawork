import { expect, test } from "vitest";
import { headingRead } from "../src/features/inbox/list-counts";

// A count leaves its heading only while what stands over the list's foot hides the heading: scrolling the list alone
// never shows it in the header or the conversation's head.
test("a heading scrolled out of the list keeps its count; one under the conversation gives it up", () => {
  const listTop = 100;
  // Scrolled above the list's top or below its foot, with nothing over the list.
  expect(headingRead({ shown: 0, top: -400, listTop, overlaid: false })).toBe(true);
  expect(headingRead({ shown: 0, top: 2000, listTop, overlaid: false })).toBe(true);
  // Scrolled above the list's top while the conversation stands over its foot.
  expect(headingRead({ shown: 0, top: -400, listTop, overlaid: true })).toBe(true);
  // Under the conversation.
  expect(headingRead({ shown: 0.25, top: 600, listTop, overlaid: true })).toBe(false);
  expect(headingRead({ shown: 0.75, top: 600, listTop, overlaid: true })).toBe(true);
});
