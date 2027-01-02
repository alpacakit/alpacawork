import { commandPost } from "./command-post.ts";
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { stringify } from "yaml";
import { initialFirstRun } from "@alpacawork/contract";
import { fixtureAgentSetting } from "../tests/helpers/agent-stub.ts";
import { archiveFixtureProject, writeFixtureConfig } from "./fixture-writes.ts";
import { test, expect } from "./fixtures.ts";
import type { Runtime } from "./server.ts";

/**
 * A new person's way in, against the real server: the setup's three steps (language and theme, agents, skills), then the page
 * opening with its welcome, in the same document; and the practice project it comes with, kept or cleared away.
 */
test.use({ isolated: true });

/** The workspace setup makes: one empty Sample Project, its setup not done, and nothing else listed. */
async function enroll(page: Page, runtime: Runtime): Promise<string> {
  const response = await commandPost(page.request, `${runtime.origin}/api/commands/task/new`, { data: { kind: "project", color: "#39659b", parent: "none", title: "Sample Project" } });
  expect(response.ok(), await response.text()).toBe(true);
  const sample = (await response.json()).task.id as string;
  archiveFixtureProject(runtime.root, "P1");
  writeFixtureConfig(runtime.root, stringify({ agents: {
    claude: { ...fixtureAgentSetting("claude"), enabled: false },
    codex: fixtureAgentSetting("codex"),
  } }));
  writeFileSync(join(runtime.root, ".alpacawork/first-run.json"),
    JSON.stringify({ version: 1, revision: randomUUID(), value: initialFirstRun(sample) }));
  return sample;
}

/** Keep a read outstanding until the assertions about the waiting screen have run. */
async function holdRead(page: Page, pattern: string) {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(pattern, async route => {
    await held;
    await route.continue();
  });
  return release;
}

test("a new person goes through the setup steps and lands on the welcome of their project", async ({ page, runtime }) => {
  const sample = await enroll(page, runtime);
  await page.setViewportSize({ width: 1440, height: 900 });
  // The page's feed answers late, as through a tunnel from another PC: nothing may be written before
  // it is connected, and nothing is said meanwhile.
  await page.route("**/api/events*", async route => { await new Promise(done => setTimeout(done, 1500)); await route.continue().catch(() => {}); });
  await page.goto(runtime.origin);
  expect(new URL(page.url()).pathname).toBe("/welcome");
  const setup = page.locator("[data-setup-screen]");
  await expect(setup.locator('[data-setup-step="display"]')).toHaveAttribute("aria-current", "step");

  // 1 Language and theme: each applies at once, and the theme stays after setup.
  await setup.locator("[data-setup-language]").selectOption("es");
  await expect(setup.locator("h1")).toHaveText("Idioma y tema");
  await setup.locator("[data-setup-language]").selectOption("en");
  await expect(setup.locator("h1")).toHaveText("Language and theme");
  // The page changes theme in one step: no control is left fading from its old colour against the new ground.
  await page.evaluate(() => new MutationObserver((_, observer) => {
    observer.disconnect();
    document.documentElement.dataset.themeFading = String(document.getAnimations()
      .filter(each => each instanceof CSSTransition && /color|background/.test(each.transitionProperty)).length);
  }).observe(document.documentElement, { attributeFilter: ["data-theme"] }));
  await setup.locator('[data-theme-option="dark"]').click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme-fading", "0");

  let releaseInspection!: () => void;
  const inspection = new Promise<void>(resolve => { releaseInspection = resolve; });
  await page.route("**/api/commands/config/inspect", async route => {
    await inspection;
    await route.continue();
  }, { times: 1 });
  try {
    await setup.locator("[data-setup-next]").click();
    await expect(setup.locator('[data-setup-step="agents"]')).toHaveAttribute("aria-current", "step");
    const agents = setup.locator('[data-setup-panel="agents"]');
    const firstRow = agents.getByRole("listitem").filter({ hasText: "Claude Code" });
    await expect(firstRow.getByText("Claude Code", { exact: true })).toBeVisible();
    await expect(firstRow.getByText("Checking…", { exact: true })).toBeVisible();
    await expect(firstRow.locator('[data-agent-mark="claude"]')).toBeVisible();
    await expect(agents.getByRole("switch")).toHaveCount(0);
    await expect(setup.getByRole("heading", { level: 1, name: "Agents for your tasks" })).toBeVisible();
    await expect(setup.getByRole("button", { name: "Back", exact: true })).toBeEnabled();
    const next = setup.getByRole("button", { name: "Next", exact: true });
    await expect(next).toBeVisible();
    await expect(next).toBeDisabled();
  } finally {
    releaseInspection();
  }

  // 2 Agents: none is enabled here (Claude Code and Codex signed out; Grok Build found, its sign-in not checkable), so
  // Next waits until one is. Usage data, where it is asked, starts ticked.
  await expect(setup.locator("[data-setup-no-agent]")).toBeVisible();
  await expect(setup.locator("[data-setup-next]")).toBeDisabled();
  await expect(setup.locator('[data-setup-agent="grok"]')).toHaveAttribute("data-setup-agent-status", "found");
  await setup.locator('[data-setup-agent="grok"] [role=switch]').click();
  await expect(setup.locator("[data-setup-next]")).toBeEnabled();
  const consent = setup.locator("[data-setup-consent] input");
  if (await consent.count()) await expect(consent).toBeChecked();
  const documents: string[] = [];
  page.on("request", request => { if (request.resourceType() === "document") documents.push(request.url()); });

  // 3 Skills: the two recommended are ticked and the add-ons are not; with only one add-on ticked, the button names one skill.
  const skills = setup.locator('[data-setup-panel="skills"]');
  const releaseSkills = await holdRead(page, "**/api/skills");
  try {
    await setup.locator("[data-setup-next]").click();
    await expect(skills.getByText("alpacawork-betterreport", { exact: true })).toBeVisible();
    await expect(skills.getByRole("checkbox")).toHaveCount(0);
    await expect(skills.getByRole("button", { name: "Loading", exact: true })).toBeDisabled();
    await expect(skills.locator("[data-setup-skip]")).toBeDisabled();
    await expect(skills.getByRole("button", { name: "Back", exact: true })).toBeEnabled();
  } finally {
    releaseSkills();
  }
  await expect(skills.locator("[data-setup-install]")).toHaveText("Install 2 skills");
  // The list is longer than the screen; what goes on from it stays in sight.
  await expect(skills.locator("[data-setup-install]")).toBeInViewport({ ratio: 1 });
  for (const name of ["alpacawork-betterquality", "alpacawork-modelpickoptimizer"]) await expect(skills.locator(`[data-setup-skill="${name}"] input`)).not.toBeChecked();
  for (const name of ["alpacawork-betterreport", "alpacawork-betterdecision"]) await skills.locator(`[data-setup-skill="${name}"] input`).uncheck();
  await skills.locator('[data-setup-skill="alpacawork-betterquality"] input').check();
  await expect(skills.locator("[data-setup-install]")).toHaveText("Install 1 skill");
  await skills.locator("[data-setup-install]").click();
  await expect(page.locator("[data-toast]").filter({ hasText: "Installed 1 skill" })).toBeVisible();

  // The page opens on the project, drawn in place: no second document, and nothing said.
  await expect(setup).toHaveCount(0);
  await expect(page.locator("[data-welcome]")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/");
  expect(new URL(page.url()).searchParams.get("project")).toBe(sample);
  expect(documents).toEqual([]);
  await expect(page.locator("[data-toast]").filter({ hasNotText: "Installed 1 skill" })).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // The kind enabled in setup is now in the agent settings, enabled.
  const config = await (await page.request.get(`${runtime.origin}/api/commands/config/get`)).json();
  expect(config.agentsText).toMatch(/^\s*grok:/m);
  const saved = await (await page.request.get(`${runtime.origin}/api/first-run`)).json();
  expect(saved.state.finishedAt).not.toBeNull();
});

test("agent choices can be made while setup waits for the usage data decision", async ({ page, runtime }) => {
  await enroll(page, runtime);
  let releaseUsage!: () => void;
  const usage = new Promise<void>(resolve => { releaseUsage = resolve; });
  await page.route("**/api/telemetry/status", async route => {
    await usage;
    await route.fulfill({ json: { state: "not_asked", blockedBy: null, digest: null, id: null } });
  });
  await page.goto(runtime.origin);
  const setup = page.locator("[data-setup-screen]");
  await setup.locator("[data-setup-language]").selectOption("en");
  await setup.locator("[data-setup-next]").click();
  const agents = setup.locator('[data-setup-panel="agents"]');
  const grok = agents.locator('[data-setup-agent="grok"]').getByRole("switch");
  const next = agents.getByRole("button", { name: "Next", exact: true });

  try {
    await grok.click();
    await expect(agents.getByRole("status", { name: "Loading" })).toBeVisible();
    await expect(grok).toBeChecked();
    await expect(agents.getByRole("checkbox")).toHaveCount(0);
    await expect(next).toBeDisabled();
  } finally {
    releaseUsage();
  }

  await expect(agents.getByRole("checkbox")).toBeChecked();
  await expect(grok).toBeChecked();
  await expect(next).toBeEnabled();
});

test("on a phone, no agent's row changes its height once the check answers", async ({ page, runtime }) => {
  await enroll(page, runtime);
  // The words are longest for their width here.
  await page.setViewportSize({ width: 360, height: 740 });
  const release = await holdRead(page, "**/api/commands/config/inspect");
  await page.goto(runtime.origin);
  const setup = page.locator("[data-setup-screen]");
  await setup.locator("[data-setup-language]").selectOption("ja");
  await setup.locator("[data-setup-next]").click();
  const rows = setup.locator("[data-setup-agent]");
  const heights = () => rows.evaluateAll(all => all.map(row => row.getBoundingClientRect().height));
  await expect(rows.first()).toHaveAttribute("data-setup-agent-status", "checking");
  const checking = await heights();
  release();
  await expect(rows.first()).toHaveAttribute("data-setup-agent-status", "signedOut");
  expect(await heights()).toEqual(checking);
});

test("what the keyboard reaches in a step longer than the screen is never under its buttons", async ({ page, runtime }) => {
  await enroll(page, runtime);
  await page.goto(runtime.origin);
  const setup = page.locator("[data-setup-screen]");
  await setup.locator("[data-setup-language]").selectOption("ja");
  await setup.locator("[data-setup-next]").click();
  await setup.locator('[data-setup-agent="grok"] [role=switch]').click();
  await setup.locator("[data-setup-next]").click();
  await expect(setup.locator("[data-setup-install]")).toBeVisible();
  for (const size of [{ width: 360, height: 740 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(size);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); scrollTo(0, 0); });
    await setup.locator("[data-setup-skill] input").first().focus();
    const hidden: string[] = [];
    let reached = 0;
    for (;; reached++) {
      const at = await page.evaluate(() => {
        const buttons = document.querySelector("[data-setup-buttons]")!, focused = document.activeElement!;
        if (buttons.contains(focused) || focused === document.body) return null;
        const over = focused.getBoundingClientRect().bottom - buttons.getBoundingClientRect().top;
        return { over, name: focused.outerHTML.slice(0, 90) };
      });
      if (!at) break;
      if (at.over > 0) hidden.push(`${size.width}: ${at.name} (${at.over})`);
      await page.keyboard.press("Tab");
    }
    expect(reached).toBeGreaterThan(4);
    expect(hidden).toEqual([]);
  }
});

test("beside their description only the settings scroll; in one column or a low window the page does", async ({ page, runtime }) => {
  await enroll(page, runtime);
  await page.goto(runtime.origin);
  const setup = page.locator("[data-setup-screen]");
  await setup.locator("[data-setup-language]").selectOption("en");
  await setup.locator("[data-setup-next]").click();
  await setup.locator('[data-setup-agent="grok"] [role=switch]').click();
  await setup.locator("[data-setup-next]").click();
  await expect(setup.locator("[data-setup-install]")).toBeVisible();
  const last = setup.locator("[data-setup-skill]").last(), more = setup.locator("[data-setup-more]");
  const places = () => page.evaluate(() => ["[data-setup-steps]", "[data-setup-buttons]"]
    .map(part => document.querySelector(part)!.getBoundingClientRect().top));
  for (const { width, height, panel } of [{ width: 1024, height: 640, panel: true }, { width: 1280, height: 480, panel: true },
    { width: 1280, height: 420, panel: false }, { width: 900, height: 640, panel: false }, { width: 390, height: 844, panel: false }]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => { scrollTo(0, 0); document.querySelector("[data-setup-body]")!.scrollTop = 0; });
    await expect(last).not.toBeInViewport();
    // Only what scrolls inside the panel says that it goes on; the page is cut by the screen itself.
    await expect(more, `${width}x${height}`).toHaveCount(panel ? 1 : 0);
    const before = await places();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    const size = `${width}x${height}`, after = await places();
    if (panel) expect(after, size).toEqual(before);
    else expect(after[0], size).toBeLessThan(before[0]!);
    expect(await page.evaluate(() => scrollY > 0), size).toBe(!panel);
  }
  // The step opens with the keys on its settings, and the mark leads down to the end of them and then goes.
  await page.setViewportSize({ width: 1024, height: 640 });
  await setup.locator('[data-setup-step="agents"] button').click();
  await setup.locator("[data-setup-next]").click();
  await expect(setup.locator("[data-setup-install]")).toBeVisible();
  await expect(last).not.toBeInViewport();
  await more.click();
  await expect.poll(() => page.evaluate(() => document.querySelector("[data-setup-body]")!.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press("End");
  await expect(last).toBeInViewport();
  await expect(more).toHaveCount(0);
});
