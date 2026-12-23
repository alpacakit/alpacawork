import { commandPost } from "./command-post.ts";
import type { Page } from "@playwright/test";
import { test, expect, settleMotion } from "./fixtures.ts";
import { startFakeCoordinator } from "./coordinator-fixture.ts";
import { placeResponsible } from "./fixture/responsible.ts";
import { seedReview } from "./fixture/task-state.ts";
import type { Runtime } from "./server.ts";

// An answered card's stamp is held over the next card for a moment: what is pressed then must not reach that card.
const reader = (page: Page) => page.locator("aside[data-reader-mode]");
const shown = (page: Page) => reader(page).locator("header [data-reader-task-id]");
test.use({ locale: "ja-JP", isolated: true, fixedTime: false, viewport: { width: 1440, height: 900 } });
/** How long the coordinator may take to carry a press out: its Run starts, and runs the alpacawork CLI. */
const CARRIED_OUT = { timeout: 30_000 };
const post = async (page: Page, runtime: Runtime, path: string, data: object) => {
  const response = await commandPost(page.request, runtime.origin + "/api/" + path, { data });
  expect(response.ok(), await response.text()).toBe(true); return response.json();
};
/**
 * A project of `count` reviews, each a top Task whose responsible Run reported done on the user's request, and the
 * coordinator that carries out the screen's presses (fixture/fake-coordinator.mjs); the reader opens on the first.
 */
async function prepare(page: Page, runtime: Runtime, count: number) {
  startFakeCoordinator(runtime.root);
  const { task: project } = await post(page, runtime, "commands/task/new", { kind: "project", color: '#39659b', parent: "none", title: "Stamp" });
  const ids: string[] = [];
  for (let n = 0; n < count; n++) {
    const { task } = await post(page, runtime, "commands/task/new", { parent: project.id, title: `確認カード ${n + 1}` });
    await placeResponsible(page.request, runtime.origin, task);
    seedReview(runtime.root, task.id, { title: "確認してください", description: "回答を確認してください。" });
    ids.push(task.id);
  }
  const index = await (await page.request.get(runtime.origin + '/api/workspace/live')).json();
  const order = index.home.filter((row: { taskId: string; section: string }) => row.section === 'review' && ids.includes(row.taskId))
    .map((row: { taskId: string }) => row.taskId);
  expect(order).toHaveLength(count);
  await page.goto(runtime.origin + `/?agent=1&project=${project.id}&task=${order[0]}`);
  await expect(shown(page)).toHaveText(order[0]!);
  // A press goes to the coordinator once its conversation can take one: the card offers holding from then on.
  await expect(page.locator('[data-swipe-mark="hold"]')).toHaveCount(1);
  await settleMotion(page);
  return order;
}

/** ✔ (Done) on the open card: one press sends it to the coordinator. */
const doneButton = (page: Page) => page.locator("[data-task-done]");
/** The answered card's copy has left the screen. */
const gone = (page: Page) => expect(page.locator("[data-flying-card]")).toHaveCount(0);

test("presses and keys during the hold do not reach the next card hidden under the stamp", async ({ page, runtime }) => {
  const ids = await prepare(page, runtime, 4);
  const sent: { task: string; state?: string; decision?: string }[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && ["/api/commands/task/report", "/api/commands/task/decide"].includes(path))
      sent.push(request.postDataJSON());
  });
  /** What each message sent meant: the card it was about, and the press. */
  const pressed = () => sent.map(message => [message.task, message.state ?? message.decision]);
  await shown(page).click();
  await page.keyboard.press("h");
  await expect(shown(page)).toHaveText(ids[1]!);
  // A second H while the stamp holds does not hold the card it hides; moving the focus and the browser's menu key go
  // on as they are.
  await page.evaluate(() => {
    const w = window as unknown as { keysKept: string[] };
    w.keysKept = [];
    document.addEventListener("keydown", event => { if (!event.defaultPrevented && event.key !== "Shift") w.keysKept.push(`${event.shiftKey ? "Shift+" : ""}${event.key}`); });
  });
  await page.keyboard.press("h");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+F10");
  expect(await page.evaluate(() => (window as unknown as { keysKept: string[] }).keysKept)).toEqual(["Shift+Tab", "Shift+F10"]);
  await gone(page);
  await expect(shown(page)).toHaveText(ids[1]!);
  await expect.poll(async () => (await (await page.request.get(runtime.origin + "/api/task/view?task=" + ids[0])).json()).task.state, CARRIED_OUT).toBe("held");
  expect((await (await page.request.get(runtime.origin + "/api/task/view?task=" + ids[1])).json()).task.state).toBe("waiting");
  expect(pressed()).toEqual([[ids[0], "held"]]);

  // A double click of ✔ admits once.
  await doneButton(page).dblclick();
  await expect(shown(page)).toHaveText(ids[2]!);
  await gone(page);
  expect(pressed()).toEqual([[ids[0], "held"], [ids[1], "adopted"]]);

  // A press on the stamped card once it has landed reaches nothing under it.
  const middle = (await reader(page).boundingBox())!;
  await shown(page).click();
  await page.keyboard.press("h");
  await expect(shown(page)).toHaveText(ids[3]!);
  await page.waitForTimeout(250);
  await page.mouse.click(middle.x + middle.width / 2, middle.y + middle.height / 2);
  await gone(page);
  await expect(shown(page)).toHaveText(ids[3]!);
  await expect.poll(async () => (await (await page.request.get(runtime.origin + "/api/task/view?task=" + ids[2])).json()).task.state, CARRIED_OUT).toBe("held");
  expect(pressed()).toEqual([[ids[0], "held"], [ids[1], "adopted"], [ids[2], "held"]]);
});
