import { commandPost } from "./command-post.ts";
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { stringify } from "yaml";
import { initialFirstRun, PROJECT_POLICY, type ServerSettings } from "@alpacawork/contract";
import { fixtureAgentSetting } from "../tests/helpers/agent-stub.ts";
import { archiveFixtureProject, writeFixtureConfig } from "./fixture-writes.ts";
import { test, expect } from "./fixtures.ts";
import type { Runtime } from "./server.ts";

/**
 * A new person's way in, against the real server: the setup's four steps (language and theme, agents, skills, project), then the page
 * opening on that project with its welcome, in the same document.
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

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`a new person goes through the setup steps and lands on the welcome of their project at ${width}px`, async ({ page, runtime }) => {
    const sample = await enroll(page, runtime);
    await page.setViewportSize({ width, height });
    // On a computer the page's feed answers late, as through a tunnel from another PC: nothing may be written before
    // it is connected, and nothing is said meanwhile.
    if (width === 1440) await page.route("**/api/events*", async route => { await new Promise(done => setTimeout(done, 1500)); await route.continue().catch(() => {}); });
    await page.goto(runtime.origin);
    expect(new URL(page.url()).pathname).toBe("/welcome");
    const setup = page.locator("[data-setup-screen]");
    await expect(setup.locator('[data-setup-step="display"]')).toHaveAttribute("aria-current", "step");

    // 1 Language and theme: each applies at once, and the theme stays after setup.
    await setup.locator("[data-setup-language]").selectOption("es");
    await expect(setup.locator("h1")).toHaveText("Idioma y tema");
    await setup.locator("[data-setup-language]").selectOption("en");
    await expect(setup.locator("h1")).toHaveText("Language and theme");
    await setup.locator('[data-theme-option="dark"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // Hold the agent check so the first row's position can be compared across the loading handoff.
    let releaseInspection!: () => void;
    const inspection = new Promise<void>(resolve => { releaseInspection = resolve; });
    await page.route("**/api/commands/config/inspect", async route => {
      await inspection;
      await route.continue();
    }, { times: 1 });
    let firstRowTop: number;
    try {
      await setup.locator("[data-setup-next]").click();
      await expect(setup.locator('[data-setup-step="agents"]')).toHaveAttribute("aria-current", "step");
      const agents = setup.locator('[data-setup-panel="agents"]');
      const firstRow = agents.getByRole("listitem").filter({ hasText: "Claude Code" });
      await expect(firstRow.getByText("Claude Code", { exact: true })).toBeVisible();
      await expect(firstRow.getByText("Checking…", { exact: true })).toBeVisible();
      await expect(firstRow.locator('[data-agent-mark="claude"]')).toBeVisible();
      await expect(agents.getByRole("switch")).toHaveCount(0);
      firstRowTop = (await firstRow.boundingBox())!.y;
      await expect(setup.getByRole("heading", { level: 1, name: "Agents for your tasks" })).toBeVisible();
      await expect(setup.getByRole("button", { name: "Back", exact: true })).toBeEnabled();
      const next = setup.getByRole("button", { name: "Next", exact: true });
      await expect(next).toBeVisible();
      await expect(next).toBeDisabled();
      // Only Codex is enabled in the saved config, so there is no first-AI choice to make room for.
      await expect(agents.getByText("Default AI", { exact: true })).toHaveCount(0);
    } finally {
      releaseInspection();
    }

    // 2 Agents: none is enabled here (Claude Code and Codex signed out; Grok Build found, its sign-in not checkable), so
    // Next waits until one is. Usage data, where it is asked, starts ticked.
    await expect(setup.locator("[data-setup-no-agent]")).toBeVisible();
    const firstAgent = setup.locator("[data-setup-agent]").first();
    expect((await firstAgent.boundingBox())!.y).toBeCloseTo(firstRowTop, 0);
    await expect(setup.locator("[data-setup-next]")).toBeDisabled();
    await expect(setup.locator('[data-setup-agent="grok"]')).toHaveAttribute("data-setup-agent-status", "found");
    await setup.locator('[data-setup-agent="grok"] [role=switch]').click();
    await expect(setup.locator('[data-setup-panel="agents"]').getByRole("textbox", {
      name: "AI priority order · Change reason (optional)", exact: true,
    })).toHaveValue("");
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
    for (const name of ["alpacawork-betterquality", "alpacawork-modelpickoptimizer"]) await expect(skills.locator(`[data-setup-skill="${name}"] input`)).not.toBeChecked();
    for (const name of ["alpacawork-betterreport", "alpacawork-betterdecision"]) await skills.locator(`[data-setup-skill="${name}"] input`).uncheck();
    await skills.locator('[data-setup-skill="alpacawork-betterquality"] input').check();
    await expect(skills.locator("[data-setup-install]")).toHaveText("Install 1 skill");
    // 4 Project: known settings are visible while a save dependency is still outstanding.
    const project = setup.locator('[data-setup-panel="project"]');
    const releaseProject = await holdRead(page, `**/api/commands/field/get?task=${sample}`);
    try {
      await skills.locator("[data-setup-install]").click();
      await expect(page.locator("[data-toast]").filter({ hasText: "Installed 1 skill" })).toBeVisible();
      await expect(project.locator("#project-name")).toHaveValue("Sample Project");
      await expect(project.locator("#project-name")).toBeDisabled();
      await expect(project.locator("#project-location")).toBeDisabled();
      await expect(project.locator("[data-folder-walk]")).toBeDisabled();
      await expect(project.locator("#project-policy")).toBeDisabled();
      await expect(project.locator("[data-setup-finish]")).toBeDisabled();
      await expect(project.getByRole("button", { name: "Back", exact: true })).toBeEnabled();
    } finally {
      releaseProject();
    }

    const policy = width === 1440 ? "" : "Use the repository guide.";
    await expect(project.locator("[data-setup-finish]")).toBeEnabled();
    await expect(project.locator("#project-policy")).toHaveValue("");
    if (policy) {
      await project.locator("#project-policy").fill(policy);
      await expect(project.getByRole("textbox", { name: "Change reason (optional)", exact: true })).toHaveValue("");
      await expect(project.locator("[data-setup-finish]")).toBeEnabled();
    }
    await project.locator("#project-name").fill("My project");
    await project.locator("[data-setup-finish]").click();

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
    const savedProject = await (await page.request.get(`${runtime.origin}/api/commands/task/get?task=${sample}`)).json();
    expect(savedProject.task.values?.[PROJECT_POLICY] ?? "").toBe(policy);
    await page.screenshot({ path: test.info().outputPath(`welcome-${width}.png`) });
  });
}

test("agent rows and navigation keep their place when a setup status wraps", async ({ page, runtime }, testInfo) => {
  await enroll(page, runtime);
  writeFixtureConfig(runtime.root, stringify({ agents: {
    "claude-work": fixtureAgentSetting("claude"),
    "codex-work": fixtureAgentSetting("codex"),
  } }));
  let releaseInspection!: () => void;
  const inspection = new Promise<void>(resolve => { releaseInspection = resolve; });
  await page.route("**/api/commands/config/inspect", async route => {
    const response = await route.fetch();
    const result = await response.json() as ServerSettings;
    for (const observations of [result.availability, result.detected]) {
      for (const agent of Object.values(observations ?? {})) {
        if (agent.command) agent.status = "unknown";
      }
    }
    await inspection;
    await route.fulfill({ response, json: result });
  }, { times: 1 });
  await page.route("**/api/telemetry/status", route => route.fulfill({
    json: { state: "not_asked", blockedBy: null, digest: null, id: null },
  }));

  const setup = page.locator("[data-setup-screen]");
  const panel = setup.locator('[data-setup-panel="agents"]');
  const next = panel.locator("[data-setup-next]");
  const list = panel.getByRole("list");
  const rows = list.getByRole("listitem");
  const measured = panel.locator("[data-setup-agent], [data-setup-next]");
  const geometry = () => measured.evaluateAll(elements => elements.map(element => {
    const { y, height } = element.getBoundingClientRect();
    const panelTop = element.closest("[data-setup-panel]")!.getBoundingClientRect().top;
    return { agent: element.getAttribute("data-setup-agent"), y: y - panelTop, height };
  }));
  const capture = async (phase: string) => {
    const sizes = [];
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      sizes.push(await geometry());
      await list.screenshot({ path: testInfo.outputPath(`agents-${width}-${phase}.png`), animations: "disabled" });
    }
    return sizes;
  };
  let pending;
  try {
    await page.goto(runtime.origin);
    await setup.locator("[data-setup-language]").selectOption("ja");
    await setup.locator('[data-theme-option="dark"]').click();
    await setup.locator("[data-setup-next]").click();
    await expect(rows.filter({ hasText: "codex-work" }).getByText("確認中…", { exact: true })).toBeVisible();
    await expect(panel.getByRole("checkbox")).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    pending = await capture("checking");
  } finally {
    releaseInspection();
  }
  for (const name of ["claude-work", "codex-work"]) {
    await expect(panel.getByRole("switch", { name })).toBeVisible();
  }
  expect(await capture("ready")).toEqual(pending);
  await panel.getByRole("textbox").fill("利用できる AI を優先する");
  await expect(next).toBeEnabled();
});

test("setup switches stay aligned and rows stay still when on and off labels differ in width", async ({ page, runtime }) => {
  await enroll(page, runtime);
  writeFixtureConfig(runtime.root, stringify({ agents: {
    "developer-super-assistant": fixtureAgentSetting("claude"),
    "codex-work": { ...fixtureAgentSetting("codex"), enabled: false },
  } }));
  let releaseInspection!: () => void;
  const inspection = new Promise<void>(resolve => { releaseInspection = resolve; });
  await page.route("**/api/commands/config/inspect", async route => {
    const response = await route.fetch();
    const result = await response.json() as ServerSettings;
    for (const [name, agent] of Object.entries(result.availability ?? {})) {
      if (agent.command) agent.status = name === "developer-super-assistant" ? "ready" : "unknown";
    }
    for (const agent of Object.values(result.detected ?? {})) {
      if (agent.command) agent.status = "unknown";
    }
    await inspection;
    await route.fulfill({ response, json: result });
  }, { times: 1 });
  await page.route("**/api/telemetry/status", route => route.fulfill({
    json: { state: "not_asked", blockedBy: null, digest: null, id: null },
  }));

  const setup = page.locator("[data-setup-screen]");
  const panel = setup.locator('[data-setup-panel="agents"]');
  const rows = panel.getByRole("list").getByRole("listitem");
  const measured = panel.locator("[data-setup-agent], [data-setup-next]");
  const geometry = () => measured.evaluateAll(elements => elements.map(element => {
    const { y, height } = element.getBoundingClientRect();
    const panelTop = element.closest("[data-setup-panel]")!.getBoundingClientRect().top;
    return { agent: element.getAttribute("data-setup-agent"), y: y - panelTop, height };
  }));
  const controls = () => panel.locator("[data-setup-agent]").evaluateAll(items => items.map(item => {
    const panelLeft = item.closest("[data-setup-panel]")!.getBoundingClientRect().left;
    const toggle = item.querySelector('[role="switch"]')!.getBoundingClientRect();
    const control = item.querySelector("label")!.getBoundingClientRect();
    return {
      agent: item.getAttribute("data-setup-agent"),
      switchX: toggle.left - panelLeft,
      switchWidth: toggle.width,
      controlX: control.left - panelLeft,
      controlWidth: control.width,
    };
  }));
  const measure = async () => {
    const sizes = [];
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      sizes.push(await geometry());
    }
    return sizes;
  };
  const measureControls = async () => {
    const boxes = [];
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      boxes.push(await controls());
    }
    return boxes;
  };

  let pending;
  try {
    await page.goto(runtime.origin);
    await setup.locator("[data-setup-language]").selectOption("es");
    await setup.locator('[data-theme-option="dark"]').click();
    await setup.locator("[data-setup-next]").click();
    await expect(rows.filter({ hasText: "developer-super-assistant" }).getByText("Comprobando…", { exact: true })).toBeVisible();
    await expect(panel.getByRole("checkbox")).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    pending = await measure();
  } finally {
    releaseInspection();
  }

  const assistantSwitch = panel.getByRole("switch", { name: "developer-super-assistant" });
  const codexSwitch = panel.getByRole("switch", { name: "codex-work" });
  await expect(assistantSwitch).toBeChecked();
  await expect(codexSwitch).not.toBeChecked();
  expect(await measure()).toEqual(pending);
  const readyControls = await measureControls();
  for (const viewportControls of readyControls) {
    const [first] = viewportControls;
    expect(viewportControls.map(({ switchX, switchWidth, controlX, controlWidth }) => ({ switchX, switchWidth, controlX, controlWidth })))
      .toEqual(viewportControls.map(() => ({
        switchX: first!.switchX,
        switchWidth: first!.switchWidth,
        controlX: first!.controlX,
        controlWidth: first!.controlWidth,
      })));
  }

  await codexSwitch.click();
  await assistantSwitch.click();
  await expect(codexSwitch).toBeChecked();
  await expect(assistantSwitch).not.toBeChecked();
  expect(await measure()).toEqual(pending);
  expect(await measureControls()).toEqual(readyControls);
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
    await agents.getByRole("textbox").fill("Use the available agent");
    await expect(agents.getByRole("checkbox")).toHaveCount(0);
    await expect(next).toBeDisabled();
  } finally {
    releaseUsage();
  }

  await expect(agents.getByRole("checkbox")).toBeChecked();
  await expect(grok).toBeChecked();
  await expect(next).toBeEnabled();
});
