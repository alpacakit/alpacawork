import { projectRows } from './fixture/list-rows.ts';
import { commandPost } from "./command-post.ts";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import type { Page } from "@playwright/test";
import { projectedIndexSchema } from "@alpacawork/contract/control";
import { test, expect, open } from "./fixtures.ts";
import { SAMPLE_PROJECT } from "./fixture/sample.ts";
import { placeResponsible } from "./fixture/responsible.ts";
import { patchTask, seedQuestion, seedReview } from "./fixture/task-state.ts";
import type { Runtime } from "./server.ts";
import { decideValues } from '../tests/helpers/task-values.ts';

// These interaction scenarios need independent rows, rather than hidden ordinary children.
test.use({ isolated: true, runtimePrepare: async ({}, use) => { await use(root => projectRows(root, ['T111'])); } });

/**
 * The screen of every project on a real server. A project is a Task of kind project, at the top or in
 * another project; its tasks join the one list under their own IDs (one numbering). The header's name narrows the list
 * to a project and what is nested in it, its menu lists the projects nested under theirs with each one's numbers (its
 * whole subtree's, counted by the server), and the URL keeps the choice. A dot on the name's menu icon tells a project
 * outside the view waits. The groups' counts are those of what is in view.
 */
test.use({ isolated: true });

type Written = { task: { id: string; hash: string } };
async function post(page: Page, runtime: Runtime, path: string, data: object): Promise<Written> {
  const response = await commandPost(page.request, `${runtime.origin}/api/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
/** Wait for the page's first read baseline before adding news it should count as unread. */
async function baselineReady(page: Page, runtime: Runtime) {
  await expect.poll(async () =>
    (await (await page.request.get(`${runtime.origin}/api/person/notices`)).json()).revision).not.toBeNull();
}
/** A Task in `parent` that asks for the person's review after their saved read baseline. */
async function addWaitingTask(page: Page, runtime: Runtime, parent: string, title: string) {
  const { task } = await post(page, runtime, "commands/task/new", { parent, title });
  await placeResponsible(page.request, runtime.origin, task);
  seedReview(runtime.root, task.id, { title: "Look", description: "Please look." });
  return task.id;
}
/** The marker dot is drawn whole: each edge of it is hit where it is, nothing around it clipping it off. */
const dotDrawnWhole = (page: Page, selector: string) => page.locator(selector).evaluate((dot) => {
  const { left, right, top, bottom } = dot.getBoundingClientRect(), x = (left + right) / 2, y = (top + bottom) / 2;
  return [[x, top + 0.5], [x, bottom - 0.5], [left + 0.5, y], [right - 0.5, y]]
    .every(([px, py]) => document.elementFromPoint(px!, py!) === dot);
});
/**
 * A project (at the top, or in `parent`) with two tasks that wait for the person: a review, and a question its
 * responsible asks at work (its text is the body's decide section, which the sample's extracts, inherited by a project
 * made in it, read once they have the decide item).
 */
async function addProject(page: Page, runtime: Runtime, parent = "none") {
  const { task: project } = await post(page, runtime, "commands/task/new", { kind: "project", color: '#39659b', parent, title: "Mobile rewrite" });
  const tasks: string[] = [];
  for (const title of ["Mob waits", "Mob asks"]) {
    const { task } = await post(page, runtime, "commands/task/new", { parent: project.id, title });
    await placeResponsible(page.request, runtime.origin, task);
    tasks.push(task.id);
  }
  const [waits, asks] = tasks as [string, string];
  seedReview(runtime.root, waits, { title: "Look", description: "Please look." });
  patchTask(runtime.root, asks, { state: "doing", values: decideValues(['Which one?', ['A first', 'This'], ['B second', 'That']]) });
  seedQuestion(runtime.root, asks, { to: "user", title: "Look", description: "Please look." });
  return { project: project.id, tasks };
}
/** The projects as the server lists them for the menu. */
const listed = async (page: Page, runtime: Runtime) =>
  projectedIndexSchema.parse(await (await page.request.get(`${runtime.origin}/api/workspace/live`)).json()).projects;
/** Where this PC keeps a project's code, as config.yaml holds it. */
const location = (runtime: Runtime, project: string): unknown =>
  parse(readFileSync(join(runtime.root, "config.yaml"), "utf8"))?.projects?.[project]?.cwd;
const row = (page: Page, id: string) => page.locator(`li[data-row="${id}"]`);
const turnCount = (page: Page) => page.locator('[data-inbox-mode-bar] [data-seg="inbox"]').innerText();

test("a second project's tasks join the list under their own IDs; the header's menu narrows it and the URL keeps it", async ({ page, runtime, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime);
  await baselineReady(page, runtime);
  const before = await turnCount(page);
  const mob = await addProject(page, runtime);
  await addWaitingTask(page, runtime, SAMPLE_PROJECT.id, "Sample fresh wait");
  await expect(row(page, mob.tasks[0]!)).toBeVisible();
  await expect(page.locator("h1")).toHaveText("All projects");
  // One numbering: a row shows its task's own ID, whichever project holds it.
  await expect(row(page, mob.tasks[0]!)).toContainText(mob.tasks[0]!);
  await expect(row(page, "T111")).toContainText("T111");
  await expect.poll(() => turnCount(page)).not.toBe(before);

  await page.locator("[data-project-trigger]").click();
  const menu = page.getByRole("menu", { name: "Projects" });
  await expect(menu.locator('[data-project-item="all"]')).toHaveAttribute("aria-checked", "true");
  const projectUnread = menu.locator(`[data-project-item="${mob.project}"] [data-count="unread"]`);
  await expect(projectUnread).toHaveText("2");
  await expect(projectUnread).toHaveAttribute("title", "2 unread to review");
  await expect(menu.locator(`[data-project-item="${SAMPLE_PROJECT.id}"]`)).toContainText(SAMPLE_PROJECT.title);
  await expect(menu.getByRole("menuitem", { name: "New project" })).toBeVisible();
  await menu.locator(`[data-project-item="${mob.project}"]`).click();

  await expect(page.locator("h1")).toHaveText("Mobile rewrite");
  await expect(page.locator("li[data-row]")).toHaveCount(2);
  for (const id of mob.tasks) await expect(row(page, id)).toBeVisible();
  // The menu icon says another project waits; the menu says which, and how many.
  await expect(page.locator("h1 [data-turn-elsewhere]")).toBeVisible();
  const trigger = page.locator("[data-project-trigger]");
  await expect(trigger).toHaveAttribute("aria-description", "Another project has unread tasks awaiting review");
  await trigger.click();
  await expect(menu.locator(`[data-project-item="${SAMPLE_PROJECT.id}"] [data-count="unread"]`)).toHaveText("3");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.locator('[data-inbox-mode-bar] [data-seg="inbox"]')).toContainText("2");
  await expect.poll(() => new URL(page.url()).searchParams.get("project")).toBe(mob.project);
  await page.reload();
  await expect(page.locator("h1")).toHaveText("Mobile rewrite");
  await expect(page.locator("li[data-row]")).toHaveCount(2);
  // Back returns to every project.
  await page.goBack();
  await expect(page.locator("h1")).toHaveText("All projects");

  const phone = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
  try {
    let updateAvailable = true;
    await phone.route("**/api/update/status", (route) => route.fulfill({ json: {
      kind: "managed", automatic: false, checkOverdue: false, completion: null,
      phase: updateAvailable
        ? { kind: "available", candidateId: "c1", version: "999.0.0", runs: 0, requiresNoRuns: false }
        : { kind: "current" },
    } }));
    for (const updateShown of [true, false]) {
      updateAvailable = updateShown;
      for (const width of [320, 390]) {
        await phone.setViewportSize({ width, height: 640 });
        await phone.goto(`${runtime.origin}/?project=${mob.project}`);
        const trigger = phone.locator("h1 [data-project-trigger]");
        const updateMark = trigger.locator("[data-update-mark]");
        const waitingMark = trigger.locator("[data-turn-elsewhere]");
        const menuBox = await trigger.locator('svg[data-icon="menu"]').boundingBox();
        await expect(waitingMark).toBeVisible();
        const [waiting, tile] = await Promise.all([waitingMark.boundingBox(), trigger.locator("[data-project-tile]").boundingBox()]);
        if (updateShown) {
          await expect(updateMark).toBeVisible();
          const update = (await updateMark.boundingBox())!;
          expect(update.y + update.height, `${width}px: update mark above waiting mark`).toBeLessThan(waiting!.y);
          // With both marks, the waiting dot takes the menu's lower shoulder, below the update mark.
          expect(waiting!.y + waiting!.height, `${width}px: waiting mark on lower shoulder`).toBeGreaterThan(menuBox!.y + menuBox!.height);
        } else {
          await expect(updateMark).toHaveCount(0);
          // Alone, the waiting dot sits on the menu icon's upper shoulder.
          expect(waiting!.y, `${width}px: waiting mark above menu centre`).toBeLessThan(menuBox!.y + menuBox!.height / 2);
          expect(waiting!.x + waiting!.width, `${width}px: waiting mark toward menu end`).toBeGreaterThan(menuBox!.x + menuBox!.width / 2);
        }
        // The waiting mark belongs to the menu, clear of the project's own tile.
        expect(tile!.x - (waiting!.x + waiting!.width), `${width}px: waiting mark away from project tile`).toBeGreaterThanOrEqual(8);
        await expect.poll(() => dotDrawnWhole(phone, "h1 [data-turn-elsewhere]")).toBe(true);
      }
    }
  } finally { await phone.close(); }
});

test("New project makes it in the project in view, names each wrong field, and keeps the folder", async ({ page, runtime }) => {
  const code = mkdtempSync(join(tmpdir(), "alpacawork-e2e-code-"));
  const folder = join(code, "shop-app");
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, runtime, `?project=${SAMPLE_PROJECT.id}`);
    await page.locator("[data-project-trigger]").click();
    await page.locator("[data-project-new]").click();
    const form = page.getByRole("region", { name: "New project", exact: true });
    const name = form.getByLabel("Name", { exact: true });
    const cwd = form.locator("#project-cwd");
    await expect(name).toBeEditable();
    // Its parent is the project in view until another is chosen.
    await expect(form.getByLabel("Parent project", { exact: true })).toHaveValue(SAMPLE_PROJECT.id);
    await name.fill("Shop redesign");
    // The screen finds a relative folder.
    await cwd.fill("shop-app");
    await form.getByRole("button", { name: "Create", exact: true }).click();
    await expect(form).toContainText("Enter a path starting with / or ~.");
    await expect(cwd).toHaveAttribute("aria-invalid", "true");
    // The server finds a folder that is not on this PC, at its field.
    await cwd.fill(folder);
    await form.getByRole("button", { name: "Create", exact: true }).click();
    await expect(form).toBeHidden();
    await expect(page.locator('[data-toast][data-kind="error"]')).toContainText('This folder does not exist on this PC.');
    await page.locator('[data-project-trigger]').click();
    await page.locator('[data-project-new]').click();
    await expect(name).toHaveValue('Shop redesign');
    await expect(cwd).toHaveValue(folder);
    // A refused folder made nothing: the project and its folder are one write.
    expect((await listed(page, runtime)).map(({ title }) => title)).not.toContain("Shop redesign");
    // Made with its folder: the list opens the project, inside the one in view, and the project keeps where its
    // agents start.
    mkdirSync(folder);
    await form.getByRole("button", { name: "Create", exact: true }).click();
    await expect(form).toBeHidden();
    await expect(page.locator("h1")).toHaveText("Shop redesign");
    const made = (await listed(page, runtime)).find(({ title }) => title === "Shop redesign")!;
    expect(made.parentId).toBe(SAMPLE_PROJECT.id);
    await expect.poll(() => new URL(page.url()).searchParams.get("project")).toBe(made.id);
    expect(location(runtime, made.id)).toBe(realpathSync(folder));
  } finally {
    rmSync(code, { recursive: true, force: true });
  }
});
