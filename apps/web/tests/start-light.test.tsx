import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { startLight } from "@/features/inbox/start-light";
import { justBegun } from "@/features/tree/token-speed";

const { animate, getClientRects } = Element.prototype;
let end = () => {};
beforeEach(() => {
  const over = new Promise<void>(done => { end = done; });
  Element.prototype.animate = vi.fn(() => ({ currentTime: 0, cancel() {}, finished: over })) as unknown as Element["animate"];
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
});
afterEach(() => { Object.assign(Element.prototype, { animate, getClientRects }); document.body.replaceChildren(); });

const settled = () => new Promise(done => setTimeout(done));
const place = (html: string) => { document.body.innerHTML = `<div>${html}</div>`; return document.body.firstElementChild as HTMLElement; };
const drawn = (at: HTMLElement) => ["ring", "gather"].filter(part => at.querySelector(`[data-signal-${part}]`));

test("the light waits for the agent's mark to be drawn, then gathers into it and leaves only the row's own figures", async () => {
  const row = place("");
  startLight(row, "red", "claude");
  await settled();
  expect(drawn(row)).toEqual(["ring"]);

  const figures = '<span data-row-running-runs=""><svg data-agent-mark="claude"></svg></span><span data-token-speed="">0</span><svg data-minute-bars=""><rect></rect></svg>';
  row.insertAdjacentHTML("beforeend", figures);
  await settled();
  expect(drawn(row)).toEqual(["ring", "gather"]);

  end();
  await settled();
  expect(row.innerHTML).toBe(figures);
});

test("round the closed heading the light waits for its count of agents, then tints the bars it shows and draws none of its own", async () => {
  const heading = place('<span data-heading-agents=""><svg data-agent-mark="claude"></svg><b>2</b></span>'
    + '<span data-token-speed="">170</span><svg data-minute-bars=""><rect data-bar=""></rect><rect data-bar=""></rect></svg>'
    + '<span data-passing-light=""><span data-heading-agents=""><svg data-agent-mark="claude"></svg></span></span>');
  startLight(heading, "red", "claude");
  heading.insertAdjacentHTML("afterbegin", "<i>a line for the task</i>");
  await settled();
  expect(drawn(heading)).toEqual(["ring"]);

  heading.querySelector("b")!.textContent = "3";
  await settled();
  expect(drawn(heading)).toEqual(["ring", "gather"]);
  expect(vi.mocked(Element.prototype.animate).mock.instances).toEqual(expect.arrayContaining([...heading.querySelectorAll("[data-bar]")]));
  // It goes to the mark itself, not to the copy the work light shows.
  const [mark, copy] = heading.querySelectorAll("[data-agent-mark]");
  expect(vi.mocked(Element.prototype.animate).mock.instances).toContain(mark);
  expect(vi.mocked(Element.prototype.animate).mock.instances).not.toContain(copy);
  expect(heading.querySelector('[data-light="bar"]')).toBeNull();
});

test("a row's speed counts up only for output that has just begun, not for a minute read late after a reload", () => {
  expect(justBegun([0, 0, 0, 0])).toBe(false);
  expect(justBegun([0, 0, 0, 40])).toBe(true);
  expect(justBegun([0, 0, 40, 60])).toBe(true);
  expect(justBegun([0, 30, 40, 60])).toBe(false);
});
