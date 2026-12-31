import { commandPost } from "./command-post.ts";
import { labelLayer } from "./editor-surface.ts";
import type { Page } from "@playwright/test";
import { test, expect, open, openCoordinator, writeCoordinator } from "./fixtures.ts";
import { configureCoordinator } from "./coordinator-fixture.ts";
import { archiveFixtureProject } from "./fixture-writes.ts";
import { patchTask } from "./fixture/task-state.ts";
import type { Runtime } from "./server.ts";

/**
 * A section is drawn while it holds something, its heading included; Awaiting review is drawn over any list that holds
 * something. A list holding nothing has no section and no clock, and the welcome beside it (in its place on a narrow
 * screen) says how work goes. The conversation, which opens over it, offers examples; an example only goes into the
 * input, and the person sends it. The practice project a new person starts in can go once it is of no more use.
 */
test.use({ isolated: true });

async function post(page: Page, runtime: Runtime, path: string, data: object): Promise<{ task: { id: string } }> {
  const response = await commandPost(page.request, `${runtime.origin}/api/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
async function makePractice(page: Page, runtime: Runtime): Promise<string> {
  const { task: { id } } = await post(page, runtime, "commands/task/new", { kind: "project", color: "#39659b", parent: "none", title: "Sample Project" });
  await post(page, runtime, "first-run", { change: { kind: "practice", project: id } });
  return id;
}
/** Starts the tutorial from How to use, whichever project is in view. */
async function tryFromHowToUse(page: Page, name = "Try") {
  await page.locator("[data-project-trigger]").click();
  await page.locator("[data-bar-menu-how-it-works]").click();
  await page.locator('[data-course-item="computer"]').click();
  await page.locator("[data-course-page]").getByRole("button", { name, exact: true }).click();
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
  const practice = await makePractice(page, runtime);
  await page.goto(`${runtime.origin}/?project=${own.id}`);
  await tryFromHowToUse(page);
  await expect(page.locator('[data-guide-balloon="send"]')).toBeVisible();
  expect(new URL(page.url()).searchParams.get("project")).toBe(practice);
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
  // In a project of their own the tutorial is not offered over again: only where to ask.
  await expect(welcome.locator("[data-welcome-note]")).toBeVisible();
  await expect(welcome.locator("[data-welcome-learn]")).toHaveCount(0);

  // The conversation opens over the list and offers its examples there. An example only goes into the input.
  await openCoordinator(page);
  const start = page.locator("[data-coordinator-start]");
  await expect(start.locator("[data-warm-example]")).toHaveCount(4);
  const example = (name: string) => start.locator(`[data-warm-example="${name}"]`);
  const names = await start.locator("[data-warm-example]").evaluateAll(rows => rows.map(row => row.getAttribute("data-warm-example")!));
  const [first, second] = names as [string, string];
  await example(first).click();
  const firstWords = (await field(page).innerText()).trim();
  // Another example goes after it and after what the person wrote, discarding nothing.
  await field(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(" mine");
  await example(second).click();
  await expect(field(page)).toContainText(firstWords);
  await expect(field(page)).toContainText(" mine");
  expect((await field(page).innerText()).trim().length).toBeGreaterThan(`${firstWords} mine`.length);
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

/** A workspace as setup leaves it: the practice project alone, holding nothing. */
async function startInPractice(page: Page, runtime: Runtime): Promise<string> {
  configureCoordinator(runtime.root);
  const practice = await makePractice(page, runtime);
  archiveFixtureProject(runtime.root, "P1");
  await page.setViewportSize({ width: 1440, height: 900 });
  return practice;
}
const lifecycle = async (page: Page, runtime: Runtime, id: string) =>
  (await (await page.request.get(`${runtime.origin}/api/commands/task/get?task=${id}`)).json()).task.lifecycle as string;

test("once the tutorial is over, the practice project is kept or removed, and a removed one can be put back", async ({ page, runtime }) => {
  const practice = await startInPractice(page, runtime);
  // What the tutorial made and the person finished, beside a Task still open.
  const { task: tried } = await post(page, runtime, "commands/task/new", { parent: practice, title: "Tried" });
  patchTask(runtime.root, tried.id, { state: "done" });
  await post(page, runtime, "commands/task/new", { parent: practice, title: "Left open" });
  const atLastWords = JSON.stringify({ stage: "turn", at: Date.now() - 60_000, cursor: "accept", finished: [tried.id],
    seen: ["send", "send-ready", "working", "question", "answer", "result", "accept"] });
  await page.goto(`${runtime.origin}/?project=${practice}`);
  const end = async () => {
    await page.evaluate(stage => localStorage.setItem("alpacawork.guide.computer", stage), atLastWords);
    await page.reload();
    await page.locator("[data-guide-end]").click();
  };
  const ask = page.locator("[data-clear-practice]");
  await end();
  await expect(ask).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  // Closed without a choice, it is asked again after the next one.
  await end();
  await ask.locator("[data-clear-go]").click();
  await expect(page.locator("[data-toast]").filter({ hasText: "Sample Project was removed" })).toBeVisible();
  expect(await lifecycle(page, runtime, practice)).toBe("archived");
  // With no project left, the ways to one stand there, a project of their own first.
  await expect(page.locator("[data-welcome-own]")).toBeVisible();
  await expect(page.locator("[data-welcome-projects]")).toBeVisible();
  await expect(page.locator("[data-next-steps]")).toHaveCount(0);
  await page.locator("[data-toast]").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => lifecycle(page, runtime, practice)).toBe("active");

  await page.goto(`${runtime.origin}/?project=${practice}`);
  await end();
  await ask.locator("[data-clear-keep]").click();
  await expect(ask).toHaveCount(0);
  // Kept once, it is not asked about again.
  await end();
  await expect(page.locator("[data-guide-balloon]")).toHaveCount(0);
  await expect(ask).toHaveCount(0);
  expect(await lifecycle(page, runtime, practice)).toBe("active");
});

test("the welcome's button starts the tutorial, whose exit can take the practice project with it", async ({ page, runtime }) => {
  const practice = await startInPractice(page, runtime);
  await page.goto(`${runtime.origin}/?project=${practice}`);
  const learn = page.locator("[data-welcome-learn]");
  await expect(learn).toBeVisible();
  await expect(page.locator("[data-guide-balloon]")).toHaveCount(0);
  await learn.click();
  const balloon = page.locator('[data-guide-balloon="send"]');
  await expect(balloon).toBeVisible();
  await expect(learn).toHaveCount(0);
  await balloon.locator("[data-guide-action]").click();
  await expect(field(page)).not.toHaveText("");
  await page.locator("[data-guide-balloon] [data-guide-close]").click();
  await page.locator("[data-guide-clear]").click();
  await expect(page.locator("[data-toast]").filter({ hasText: "Sample Project was removed" })).toBeVisible();
  expect(await lifecycle(page, runtime, practice)).toBe("archived");
  // The request it had put in the input goes with it, and the way to begin again is back.
  await expect(field(page)).toHaveText("");
  await expect(learn).toBeVisible();
  await expect(page.locator("[data-welcome-projects]")).toBeVisible();
  await learn.click();
  await expect(balloon).toBeVisible();
  const another = new URL(page.url()).searchParams.get("project")!;
  expect(another).not.toBe(practice);

  // While its AI is still stopping that is said, and a tutorial started meanwhile waits for a project of its own.
  let stopping = true;
  await page.route("**/api/commands/run/list?*", route => stopping ? route.fulfill({ json: { runs: [{ id: "R1" }] } }) : route.continue());
  await balloon.locator("[data-guide-close]").click();
  await page.locator("[data-guide-clear]").click();
  await expect(page.locator("[data-toast]").filter({ hasText: "Removing Sample Project" })).toBeVisible();
  await tryFromHowToUse(page, "Continue");
  stopping = false;
  await expect(balloon).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("project")).not.toBe(another);
  expect(await lifecycle(page, runtime, another)).toBe("archived");
  expect(await lifecycle(page, runtime, new URL(page.url()).searchParams.get("project")!)).toBe("active");
});

/** Makes a project from the welcome, and waits until it is in view. */
async function makeProject(page: Page, name: string): Promise<string> {
  const before = new URL(page.url()).searchParams.get("project");
  await page.locator("[data-welcome-own]").click();
  await page.locator("#project-new-name").fill(name);
  await page.locator("#project-new-name").press("Enter");
  await expect.poll(() => new URL(page.url()).searchParams.get("project")).not.toBe(before);
  return new URL(page.url()).searchParams.get("project")!;
}

test("a practice project a tutorial was put aside in stays when the person makes one of their own", async ({ page, runtime }) => {
  const practice = await startInPractice(page, runtime);
  await page.goto(`${runtime.origin}/?project=${practice}`);
  await page.locator("[data-welcome-learn]").click();
  await page.locator("[data-guide-balloon] [data-guide-close]").click();
  await page.getByRole("dialog").getByRole("button", { name: "Pause", exact: true }).click();
  await makeProject(page, "My own work");
  await expect(page.locator("[data-welcome-note]")).toBeVisible();
  await expect(page.locator("[data-toast]").filter({ hasText: "Sample Project was removed" })).toHaveCount(0);
  expect(await lifecycle(page, runtime, practice)).toBe("active");
});

test("a project of one's own with the practice project's name is not the one that goes", async ({ page, runtime }) => {
  const practice = await startInPractice(page, runtime);
  await page.goto(`${runtime.origin}/?project=${practice}`);
  const own = await makeProject(page, "Sample Project");
  await expect.poll(() => lifecycle(page, runtime, practice)).toBe("archived");
  expect(await lifecycle(page, runtime, own)).toBe("active");
  // Nor is it taken for the practice project once that one is gone: a tutorial begins in a project of its own.
  await page.goto(runtime.origin);
  await tryFromHowToUse(page);
  await expect(page.locator('[data-guide-balloon="send"]')).toBeVisible();
  expect([own, practice]).not.toContain(new URL(page.url()).searchParams.get("project"));
  expect(await lifecycle(page, runtime, own)).toBe("active");
});

// On a phone the folded input is kept off the page with the label of the task last read still drawn in it.
test("on a phone, a removed project's task last read asks for nothing more", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  configureCoordinator(runtime.root);
  const practice = await makePractice(page, runtime);
  const { task: { id } } = await post(page, runtime, "commands/task/new", { parent: practice, title: "Make a page" });
  await page.goto(`${runtime.origin}/?project=${practice}&task=${id}`);
  await writeCoordinator(page);
  const label = labelLayer(field(page)).locator('[data-label="task"]').filter({ hasText: "Make a page" });
  await expect(label).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(field(page)).toHaveCount(0);
  const refused: string[] = [];
  page.on("response", response => { if (response.status() >= 400 && response.url().endsWith(`task=${id}`)) refused.push(response.url()); });
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/task=/);
  archiveFixtureProject(runtime.root, practice);
  await expect(page.locator("[data-project-trigger]")).not.toContainText("Sample Project");
  await writeCoordinator(page);
  await expect(label).toHaveCount(0);
  expect(refused).toEqual([]);
});

test("a removal that fails says so once and can be tried again, the tutorial still there to go on with", async ({ page, runtime }) => {
  const practice = await startInPractice(page, runtime);
  await page.goto(`${runtime.origin}/?project=${practice}`);
  await page.locator("[data-welcome-learn]").click();
  await page.route("**/api/commands/run/list?*", route => route.fulfill({ status: 500, json: { error: { code: "internal", message: "no", retry: "fix" } } }));
  await page.locator("[data-guide-balloon] [data-guide-close]").click();
  await page.locator("[data-guide-clear]").click();
  const failed = page.locator("[data-toast]").filter({ hasText: "Could not remove Sample Project" });
  await expect(failed).toBeVisible();
  await expect(page.locator("[data-toast]")).toHaveCount(1);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("alpacawork.guide.computer")!))).toMatchObject({ stage: "started", paused: true });
  await page.unroute("**/api/commands/run/list?*");
  await failed.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator("[data-toast]").filter({ hasText: "Sample Project was removed" })).toBeVisible();
  expect(await lifecycle(page, runtime, practice)).toBe("archived");
});

test("making a project of one's own takes an unused practice project away", async ({ page, runtime }) => {
  const practice = await startInPractice(page, runtime);
  await page.goto(`${runtime.origin}/?project=${practice}`);
  await page.locator("[data-welcome-own]").click();
  await page.locator("#project-new-name").fill("My own work");
  await page.locator("#project-new-name").press("Enter");
  await expect(page.locator("[data-toast]").filter({ hasText: "Sample Project was removed" })).toBeVisible();
  expect(await lifecycle(page, runtime, practice)).toBe("archived");
  expect(new URL(page.url()).searchParams.get("project")).not.toBe(practice);
  await expect(page.locator("[data-welcome-note]")).toBeVisible();
});

const REMOVED = "Sample Project was removed", NOT_REMOVED = "Could not remove Sample Project";
const toast = (page: Page, words: string) => page.locator("[data-toast]").filter({ hasText: words });

test("the retry of a removal nobody asked for leaves a practice project a tutorial has begun in since", async ({ page, runtime }) => {
  const practice = await startInPractice(page, runtime);
  await page.goto(`${runtime.origin}/?project=${practice}`);
  await page.route("**/api/commands/run/list?*", route => route.fulfill({ status: 500, json: { error: { code: "internal", message: "no", retry: "fix" } } }));
  await makeProject(page, "My own work");
  await expect(toast(page, NOT_REMOVED)).toBeVisible();
  await page.unroute("**/api/commands/run/list?*");
  await tryFromHowToUse(page);
  await expect(page.locator('[data-guide-balloon="send"]')).toBeVisible();
  await toast(page, NOT_REMOVED).getByRole("button", { name: "Retry" }).click();
  await expect(toast(page, NOT_REMOVED)).toHaveCount(0);
  await expect(toast(page, REMOVED)).toHaveCount(0);
  expect(await lifecycle(page, runtime, practice)).toBe("active");
});

test("a removal whose answer was lost is said once it is checked, and put back, the tutorial goes on in it", async ({ page, runtime }) => {
  const practice = await startInPractice(page, runtime);
  await page.goto(`${runtime.origin}/?project=${practice}`);
  await page.locator("[data-welcome-learn]").click();
  await page.route("**/api/commands/task/archive", route => route.abort());
  await page.locator("[data-guide-balloon] [data-guide-close]").click();
  await page.locator("[data-guide-clear]").click();
  const check = page.locator("[data-toast]").getByRole("button", { name: "Check", exact: true });
  await expect(check).toBeVisible();
  await page.unroute("**/api/commands/task/archive");
  await check.click();
  await expect(toast(page, REMOVED)).toBeVisible();
  expect(await lifecycle(page, runtime, practice)).toBe("archived");
  await toast(page, REMOVED).getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => lifecycle(page, runtime, practice)).toBe("active");
  await page.goto(`${runtime.origin}/?project=${practice}`);
  await page.locator("[data-welcome-learn]").click();
  await expect(page.locator("[data-guide-balloon]")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("project")).toBe(practice);
});

test("beside How to use, a person new to it still finds the way to a project of their own, once", async ({ page, runtime }) => {
  const practice = await startInPractice(page, runtime);
  await page.goto(`${runtime.origin}/?project=${practice}`);
  await page.locator("[data-project-trigger]").click();
  await page.locator("[data-bar-menu-how-it-works]").click();
  await expect(page.locator("[data-course-contents]")).toBeVisible();
  await expect(page.locator("[data-welcome-learn]")).toHaveCount(0);
  await expect(page.locator("[data-welcome-own]")).toBeVisible();
  // Also once the tutorial begun from there took the practice project with it.
  await page.locator('[data-course-item="computer"]').click();
  await page.locator("[data-course-page]").getByRole("button", { name: "Try", exact: true }).click();
  await page.locator("[data-guide-balloon] [data-guide-close]").click();
  await page.locator("[data-guide-clear]").click();
  await expect(toast(page, REMOVED)).toBeVisible();
  await expect(page.locator("[data-course-contents]")).toBeVisible();
  await expect(page.locator("[data-welcome-own]")).toBeVisible();
});

test("a practice project put back after it went by itself stays from then on", async ({ page, runtime }) => {
  const practice = await startInPractice(page, runtime);
  await page.goto(`${runtime.origin}/?project=${practice}`);
  await makeProject(page, "My own work");
  await toast(page, REMOVED).getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => lifecycle(page, runtime, practice)).toBe("active");
  await page.goto(`${runtime.origin}/?project=${practice}`);
  await page.locator("[data-project-trigger]").click();
  await page.locator("[data-project-new]").click();
  await page.locator("#project-new-name").fill("Another of mine");
  await page.locator("#project-new-name").press("Enter");
  await expect.poll(() => new URL(page.url()).searchParams.get("project")).not.toBe(practice);
  await expect(page.locator("[data-welcome-note]")).toBeVisible();
  await expect(toast(page, REMOVED)).toHaveCount(0);
  expect(await lifecycle(page, runtime, practice)).toBe("active");
});

test("with only the strip of How to use beside it, the welcome keeps the ways on", async ({ page, runtime }) => {
  const practice = await startInPractice(page, runtime);
  await page.goto(`${runtime.origin}/?project=${practice}`);
  // One cleared already: How to use, unfolded, would have the way to their own project.
  await page.evaluate(() => localStorage.setItem("alpacawork.guide.computer", JSON.stringify({ stage: "done", read: true })));
  await page.reload();
  await page.locator("[data-project-trigger]").click();
  await page.locator("[data-bar-menu-how-it-works]").click();
  await page.locator('[data-course-item="computer"]').click();
  const own = page.locator("[data-welcome-own]");
  await page.setViewportSize({ width: 960, height: 900 });
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-course-strip]")).toBeVisible();
  await expect(own).toBeVisible();
  await expect(page.locator("[data-welcome-learn]")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator("[data-course-contents]")).toBeVisible();
  await expect(own).toHaveCount(0);
});

test("a practice project made again on one device is the practice one on another, which keeps nothing of the one before", async ({ page, runtime, browser }) => {
  const practice = await startInPractice(page, runtime);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } }), other = await context.newPage();
  try {
    await other.goto(`${runtime.origin}/?project=${practice}`);
    await other.locator("[data-welcome-learn]").click();
    await other.locator('[data-guide-balloon="send"]').locator("[data-guide-close]").click();
    await other.getByRole("dialog").getByRole("button", { name: "Pause", exact: true }).click();

    await page.goto(`${runtime.origin}/?project=${practice}`);
    await page.locator("[data-welcome-learn]").click();
    await page.locator("[data-guide-balloon] [data-guide-close]").click();
    await page.locator("[data-guide-clear]").click();
    await expect(toast(page, REMOVED)).toBeVisible();
    // The first time naming it fails: trying again makes no second one.
    await page.route("**/api/first-run", route => route.fulfill({ status: 500, json: { error: { code: "internal", message: "no", retry: "fix" } } }));
    await page.locator("[data-welcome-learn]").click();
    await expect(page.locator("[data-toast]").filter({ hasNotText: REMOVED })).toBeVisible();
    await page.unroute("**/api/first-run");
    await page.goto(runtime.origin);
    await tryFromHowToUse(page);
    await expect(page.locator('[data-guide-balloon="send"]')).toBeVisible();
    const again = new URL(page.url()).searchParams.get("project")!;
    expect(again).not.toBe(practice);

    await other.goto(`${runtime.origin}/?project=${again}`);
    await expect(other.locator("[data-welcome-learn]")).toBeVisible();
    await expect(other.locator("[data-welcome-own]")).toBeVisible();
    // What was begun in the one before starts over.
    await tryFromHowToUse(other);
    await expect(other.locator('[data-guide-balloon="send"]')).toBeVisible();
    expect(new URL(other.url()).searchParams.get("project")).toBe(again);
    const { projects } = await (await page.request.get(`${runtime.origin}/api/workspace/live`)).json() as { projects: { title: string }[] };
    expect(projects.filter(({ title }) => title === "Sample Project")).toHaveLength(1);
  } finally { await context.close(); }
});
