import { afterEach, expect, test, vi } from "vitest";
import { startLight } from "@/features/inbox/start-light";

const animate = Element.prototype.animate;
afterEach(() => { Element.prototype.animate = animate; document.body.replaceChildren(); });

const settled = () => new Promise(done => setTimeout(done));

test("the light waits for the agent's mark to be drawn, then gathers into it and leaves only the row's own figures", async () => {
  let end = () => {};
  const over = new Promise<void>(done => { end = done; });
  Element.prototype.animate = vi.fn(() => ({ currentTime: 0, cancel() {}, finished: over })) as unknown as Element["animate"];
  document.body.innerHTML = "<ul><li></li></ul>";
  const row = document.querySelector("li")!;
  const drawn = () => ["ring", "gather", "wave"].filter(part => row.querySelector(`[data-signal-${part}]`));
  startLight(row, "red");
  await settled();
  expect(drawn()).toEqual(["ring"]);

  const figures = '<span data-row-running-runs=""><i data-agent-mark=""></i></span><span data-token-speed="">0</span><svg data-minute-bars=""><rect></rect></svg>';
  row.insertAdjacentHTML("beforeend", figures);
  await settled();
  expect(drawn()).toEqual(["ring", "gather", "wave"]);

  end();
  await settled();
  expect(row.innerHTML).toBe(figures);
});
