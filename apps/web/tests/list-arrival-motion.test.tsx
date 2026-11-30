import { expect, test } from "vitest";
import { arrivalStarts } from "../src/lib/motion";

const items = (...names: string[]) => names.map(name => ({ name, contains: () => false }));

test("rows arriving under rows that close up come in with them, not against them; with nothing moving above, they settle from a little above", () => {
  // The first row left: the rows under it glide up by a row's height, and the rows shown from under the list's foot arrive.
  const [head, second, last, arriving, next, more] = items("head", "second", "last", "arriving", "next", "more");
  const closing = arrivalStarts([head!, second!, last!, arriving!, next!, more!], [arriving!, next!], new Map([second!, last!].map(each => [each, { by: 33, on: null }])), 6);
  expect([closing.get(arriving!)?.by, closing.get(next!)?.by]).toEqual([33, 33]);
  const [top, first, after] = items("top", "first", "after");
  const still = arrivalStarts([top!, first!, after!], [first!, after!], new Map(), 6);
  expect([still.get(first!)?.by, still.get(after!)?.by]).toEqual([-6, -6]);
});
