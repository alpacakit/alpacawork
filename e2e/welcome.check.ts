import { commandPost } from "./command-post.ts";
import type { Page } from "@playwright/test";
import { test, expect, open, openCoordinator } from "./fixtures.ts";
import { configureCoordinator } from "./coordinator-fixture.ts";
import type { Runtime } from "./server.ts";

/**
 * A section is drawn while it holds something, its heading included; Awaiting review is drawn over any list that holds
 * something. A list holding nothing has no section and no clock, and its place says how work goes. The conversation, which opens over it, offers examples; an example only goes
 * into the input, and the person sends it.
 */
test.use({ isolated: true });

async function post(page: Page, runtime: Runtime, path: string, data: object): Promise<{ task: { id: string } }> {
  const response = await commandPost(page.request, `${runtime.origin}/api/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
const field = (page: Page) => page.locator("[data-one-input]");

const sections = (page: Page) => page.locator("[data-section]").evaluateAll(heads => heads.map(head => head.getAttribute("data-section")));

test("the tutorial stays when its exit is cancelled, and once put aside it waits under How to use", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime);
  await page.locator('[data-project-trigger]').click();
  await page.locator('[data-bar-menu-settings]').click();
  await page.getByRole("tab", { name: "General", exact: true }).click();
  await page.locator('button[aria-describedby="setting-guide-label"]').click();
  await page.locator('[data-course-item="computer"]').click();
  await page.locator("[data-course-page]").getByRole("button", { name: "Try", exact: true }).click();
  const balloon = page.locator('[data-guide-balloon="send"]');
  const exit = page.getByRole("dialog");
  await balloon.locator("[data-guide-close]").click();
  await exit.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(exit).toHaveCount(0);
  await expect(balloon).toBeVisible();

  await balloon.locator("[data-guide-close]").click();
  await exit.getByRole("button", { name: "Pause", exact: true }).click();
  // A balloon is also away for a moment while it is placed, so its end is read from what the browser keeps.
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("alpacawork.guide.computer")!).paused)).toBe(true);
  await expect(balloon).toHaveCount(0);
  // The tutorial asked in the practice project, so that is the one in view on the next visit.
  await page.goto(runtime.origin);
  await expect(page.locator("[data-inbox-task-list]")).toBeVisible();
  await expect(page.locator("[data-guide-balloon]")).toHaveCount(0);
});

test("the first tutorial, started while another project is in view, asks in the practice project", async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { task: own } = await post(page, runtime, "commands/task/new", { kind: "project", color: "#39659b", parent: "none", title: "My own work" });
  const { task: practice } = await post(page, runtime, "commands/task/new", { kind: "project", color: "#39659b", parent: "none", title: "Sample Project" });
  await page.goto(`${runtime.origin}/?project=${own.id}`);
  await page.locator("[data-project-trigger]").click();
  await page.locator("[data-bar-menu-how-it-works]").click();
  await page.locator('[data-course-item="computer"]').click();
  await page.locator("[data-course-page]").getByRole("button", { name: "Try", exact: true }).click();
  await expect(page.locator('[data-guide-balloon="send"]')).toBeVisible();
  expect(new URL(page.url()).searchParams.get("project")).toBe(practice.id);
  // Words written while back in their own project are not its request: it asks again on return, and sets them aside for its own.
  await page.goto(`${runtime.origin}/?project=${own.id}`);
  await expect(page.locator('[data-guide-balloon="computer-away"]')).toBeVisible();
  await field(page).click();
  await page.keyboard.insertText("About my own work");
  await page.locator('[data-guide-balloon="computer-away"] [data-guide-action]').click();
  await expect(page.locator('[data-guide-balloon="send"]')).toBeVisible();
  await expect(field(page)).toContainText("About my own work");
  await page.locator('[data-guide-balloon="send"] [data-guide-action]').click();
  await expect(page.locator('[data-guide-balloon="send-ready"]')).toBeVisible();
  await expect(field(page)).not.toContainText("About my own work");
  await expect(field(page).locator('[data-label-slot="taskLabel"]')).toHaveAttribute("aria-label", /Sample Project/);
});

test("an empty project shows the welcome alone; the conversation's examples go into the input; any first task takes it away", async ({ page, runtime }) => {
  configureCoordinator(runtime.root);
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime);
  await expect(page.locator("[data-inbox-task-list]")).toBeVisible();
  await expect(page.locator("[data-welcome]")).toHaveCount(0);

  const { task: project } = await post(page, runtime, "commands/task/new", { kind: "project", color: "#39659b", parent: "none", title: "Empty one" });
  await page.goto(`${runtime.origin}/?project=${project.id}`);
  const welcome = page.locator("[data-welcome]");
  await expect(welcome).toBeVisible();
  await expect(welcome.getByRole("heading", { name: "Welcome to alpacawork" })).toBeVisible();
  await expect(page.locator("[data-section]")).toHaveCount(0);
  await expect(page.locator("[data-inbox-task-list]")).toHaveCount(0);

  // The conversation opens over the list and offers its examples there. An example only goes into the input.
  await openCoordinator(page);
  const start = page.locator("[data-coordinator-start]");
  await expect(start.locator("[data-warm-example]")).toHaveCount(4);
  const example = (name: string) => start.locator(`[data-warm-example="${name}"]`);
  const names = await start.locator("[data-warm-example]").evaluateAll(rows => rows.map(row => row.getAttribute("data-warm-example")!));
  const [first, second] = names as [string, string];
  await example(first).click();
  const firstWords = (await field(page).innerText()).trim();
  // Trying another example takes the untouched one's place, so reading them mixes nothing.
  await example(second).click();
  await expect(field(page)).not.toContainText(firstWords);
  const secondWords = (await field(page).innerText()).trim();
  // Once the person has written in it, what is there is theirs: an example goes after it, discarding nothing.
  await field(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(" mine");
  await example(first).click();
  await expect(field(page)).toContainText(secondWords);
  await expect(field(page)).toContainText(" mine");
  await expect(field(page)).toContainText(firstWords);
  // Nothing is sent: the project stays empty until the person sends it.
  await page.keyboard.press("Escape");
  await expect(welcome).toBeVisible();

  // A Task an agent made is a Task too: no welcome, and as a top Task it is a row like the user's.
  await post(page, runtime, "commands/task/new", { parent: project.id, title: "Agent's own", fromUser: false });
  await expect(welcome).toHaveCount(0);
  await expect(page.locator('[data-inbox-task-list="inbox"]')).toBeVisible();
  await page.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
  await expect.poll(() => sections(page)).toEqual(["todo"]);
  await post(page, runtime, "commands/task/new", { parent: project.id, title: "First one" });
  await expect(page.locator('[data-inbox-section="todo"] [data-row]')).toHaveCount(2);
});
