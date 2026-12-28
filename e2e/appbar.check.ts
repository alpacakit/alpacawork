import type { AgentLimits } from "@alpacawork/contract/agent-limits";
import type { Page } from "@playwright/test";
import { SAMPLE_NOW } from "./fixture/sample.ts";
import { test, expect } from "./fixtures.ts";

/** Actual layout faults in a shared header row: controls overlap, fall outside it, or cut off their icons/marks. */
const headerProblems = (target: Page, selector = "[data-inbox-left-head]") => target.locator(selector).evaluate(head => {
  const eps = 0.5, problems: string[] = [];
  const rect = (element: Element) => element.getBoundingClientRect();
  const inside = (inner: DOMRect, outer: DOMRect) => inner.left >= outer.left - eps && inner.right <= outer.right + eps
    && inner.top >= outer.top - eps && inner.bottom <= outer.bottom + eps;
  const name = (element: Element) => element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 24) ?? element.tagName;
  const row = rect(head);
  const buttons = [...head.querySelectorAll<HTMLElement>("button")].filter(button => button.getClientRects().length);
  const boxes = buttons.map(button => rect(button));
  if (head.scrollWidth > head.clientWidth + eps) problems.push(`header content overflows by ${(head.scrollWidth - head.clientWidth).toFixed(1)}px`);
  buttons.forEach((button, index) => {
    if (!inside(boxes[index]!, row)) problems.push(`${name(button)} outside header`);
    for (let other = 0; other < index; other++) {
      const overlapX = Math.min(boxes[index]!.right, boxes[other]!.right) - Math.max(boxes[index]!.left, boxes[other]!.left);
      const overlapY = Math.min(boxes[index]!.bottom, boxes[other]!.bottom) - Math.max(boxes[index]!.top, boxes[other]!.top);
      if (overlapX > eps && overlapY > eps) problems.push(`${name(buttons[other]!)} and ${name(button)} overlap by ${overlapX.toFixed(1)}x${overlapY.toFixed(1)}px`);
    }
    for (const icon of button.querySelectorAll("svg")) {
      if (icon.getClientRects().length && !inside(rect(icon), boxes[index]!)) problems.push(`${name(button)} icon outside its button`);
    }
  });
  const trigger = head.querySelector<HTMLElement>("[data-project-trigger]");
  if (trigger) {
    const triggerBox = rect(trigger);
    for (const part of trigger.querySelectorAll<HTMLElement>("[data-project-tile], [data-all-projects-mark], [dir=auto], svg")) {
      if (part.getClientRects().length && !inside(rect(part), triggerBox)) problems.push(`project ${part.tagName} outside its trigger`);
    }
    if (!trigger.querySelector('svg[data-icon="menu"]')) problems.push("project trigger has no menu icon");
  }
  const limitTrigger = head.querySelector<HTMLElement>("[data-limits-trigger]");
  if (limitTrigger) {
    const box = rect(limitTrigger);
    for (const part of limitTrigger.querySelectorAll<HTMLElement>("[data-limits-agent], [data-limits-stopped]")) {
      if (part.getClientRects().length && !inside(rect(part), box)) problems.push(`limit ${part.getAttribute("data-limits-agent") ? "ring" : "time"} outside its trigger`);
    }
  }
  return problems;
});

test("history, two limit rings, and progressive overflow stay on a single desktop row across widths", async ({ page, runtime }) => {
  const agents: AgentLimits[] = (["opencode", "claude"] as const).map(adapter => ({
    adapter, state: "ok", account: null, failedAt: null, observedAt: SAMPLE_NOW,
    windows: [{ kind: "weekly", minutes: 10_080, model: null, usedPercent: 30, resetsAt: null }],
  }));
  await page.route("**/api/limits*", route => route.fulfill({ json: {
    agents, stack: agents.map(({ adapter }) => ({ adapter, model: null })),
  } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(runtime.origin);
  const header = page.locator("[data-inbox-left-head]");
  const overflowTrigger = header.locator("[data-header-overflow-trigger]");
  const setWidth = (width: number) => page.locator("main#main").evaluate((main, width) => main.style.setProperty("--layout-left-w", `${width}px`), width);
  const expectFits = (label: string, selector?: string) =>
    expect.poll(() => headerProblems(page, selector), { message: label }).toEqual([]);
  const expectSingleRow = (label: string, selector = "[data-inbox-left-head]") =>
    expect.poll(() => page.locator(selector).evaluate(head => {
      const barH = parseFloat(getComputedStyle(head).getPropertyValue("--header-h"));
      const height = head.getBoundingClientRect().height;
      const centers = [...head.querySelectorAll<HTMLElement>("button")]
        .filter(button => button.getClientRects().length)
        .map(button => { const box = button.getBoundingClientRect(); return (box.top + box.bottom) / 2; });
      const spread = centers.length ? Math.max(...centers) - Math.min(...centers) : 0;
      return height <= barH + 0.5 && spread <= 2;
    }), { message: label }).toBe(true);
  await expect(header.locator("[data-limits-agent]")).toHaveCount(2);
  for (const width of [520, 360, 300, 240]) {
    await setWidth(width);
    await expectFits(`single-row left column at ${width}px with two limit rings`);
    await expectSingleRow(`single-row height and alignment at ${width}px`);
  }

  const overflowMenu = page.locator("[data-header-overflow-menu]");
  await setWidth(300);
  await overflowTrigger.click();
  await overflowMenu.locator('[data-header-overflow-face="analysis"]').click();
  await expect(overflowMenu).toHaveCount(0);
  await expect(overflowTrigger).toHaveAttribute("data-active", "true");
  await header.locator('[data-face="inbox"]').click();

  await page.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
  await setWidth(520);
  await expect(header.locator("[data-history-back]")).toBeEnabled();

  for (const width of [520, 360, 300, 240]) {
    await setWidth(width);
    await expectFits(`left column at ${width}px with history and two limit rings`);
    await expectSingleRow(`single-row height with history at ${width}px`);
  }

  // The tabs over the list stand alike whichever list is open; what acts on the automations shares their row where there is room.
  const modes = page.locator("[data-inbox-mode-bar] [data-seg]"), gear = page.locator("[data-inbox-mode-bar] [data-automations-open-screen]");
  const places = () => modes.evaluateAll(all => all.map(each => { const { x, y, width } = each.getBoundingClientRect(); return [x, y, width]; }));
  for (const [width, shared] of [[640, true], [360, false]] as const) {
    await setWidth(width);
    await expect(gear).toHaveCount(shared ? 1 : 0); // its place is kept in a shared row
    const resting = await places();
    await page.locator('[data-inbox-mode-bar] [data-seg="automations"]').click();
    await expect(gear).toBeVisible();
    expect(await places(), `tabs at ${width}px`).toEqual(resting);
    const tab = (await modes.first().boundingBox())!, tool = (await gear.boundingBox())!;
    expect(tool.y < tab.y + tab.height, `tools beside the tabs at ${width}px`).toBe(shared);
    await page.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
  }

  // Which order the automations stand in never moves the tools between the tabs' row and the next.
  const arrangements = async () => {
    const found: boolean[] = [];
    for (let width = 440; width <= 640; width += 10) {
      await setWidth(width);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      found.push(await gear.count() > 0);
    }
    return found;
  };
  const byId = await arrangements();
  expect(new Set(byId).size).toBe(2);
  await page.evaluate(() => localStorage.setItem("alpacawork.automationOrder", "working"));
  await page.reload();
  await page.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
  expect(await arrangements()).toEqual(byId);

  // At 240px with history + 2 rings, history folds into the overflow menu and remains operable.
  await setWidth(240);
  await expect(header.locator("[data-history-buttons]")).toHaveCount(0);
  await overflowTrigger.click();
  await expect(overflowMenu.locator("[data-header-overflow-back]")).toBeEnabled();
});

test("with every agent stopped, the header stays single-row on desktop and a narrow phone and exposes full reset details", async ({ page, runtime, browser }) => {
  const limits = (): { agents: AgentLimits[]; stack: { adapter: AgentLimits["adapter"]; model: string | null }[] } => {
    const agents = (["opencode", "claude"] as const).map((adapter, at) => ({
      adapter, state: "ok" as const, account: null, failedAt: null, observedAt: SAMPLE_NOW,
      windows: [{ kind: "weekly" as const, minutes: 10_080, model: null, usedPercent: 100,
        resetsAt: new Date(Date.parse(SAMPLE_NOW) + (30 + 20 * at) * 3_600_000).toISOString() }],
    }));
    return { agents, stack: agents.map(({ adapter }) => ({ adapter, model: null })) };
  };
  const useStoppedLimits = (target: Page) => target.route("**/api/limits*", route => route.fulfill({ json: limits() }));
  const expectHeaderFits = (target: Page, label: string, selector = "[data-inbox-left-head]") =>
    expect.poll(() => headerProblems(target, selector), { message: label }).toEqual([]);
  const expectSingleRow = (target: Page, label: string, selector = "[data-inbox-left-head]") =>
    expect.poll(() => target.locator(selector).evaluate(head => {
      const barH = parseFloat(getComputedStyle(head).getPropertyValue("--header-h"));
      const height = head.getBoundingClientRect().height;
      const centers = [...head.querySelectorAll<HTMLElement>("button")]
        .filter(button => button.getClientRects().length)
        .map(button => { const box = button.getBoundingClientRect(); return (box.top + box.bottom) / 2; });
      const spread = centers.length ? Math.max(...centers) - Math.min(...centers) : 0;
      return height <= barH + 0.5 && spread <= 2;
    }), { message: label }).toBe(true);
  const expectStoppedWholeIfShown = async (target: Page, label: string) => {
    const stopped = target.locator("[data-limits-stopped]");
    if (!(await stopped.count())) return;
    await expect.poll(() => stopped.evaluate(element => ({
      text: element.textContent ?? "",
      whole: element.scrollWidth <= element.clientWidth + 0.5
        && element.getBoundingClientRect().right <= element.closest("[data-limits-trigger]")!.getBoundingClientRect().right + 0.5,
    })), { message: label }).toMatchObject({ whole: true, text: expect.stringMatching(/\d{1,2}\/\d{1,2}/) });
    await expect(stopped, label).not.toContainText("…");
  };

  await useStoppedLimits(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(runtime.origin);
  const header = page.locator("[data-inbox-left-head]");
  const trigger = page.locator("header [data-limits-trigger]");
  await expect(trigger).toHaveAttribute("aria-label", /Stopped until /);
  await page.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
  await page.locator("main#main").evaluate((main) => main.style.setProperty("--layout-left-w", "520px"));
  await expect(header.locator("[data-history-back]")).toBeEnabled();
  for (const width of [520, 360, 300, 240]) {
    await page.locator("main#main").evaluate((main, width) => main.style.setProperty("--layout-left-w", `${width}px`), width);
    await expectHeaderFits(page, `desktop stopped with history, left ${width}px`);
    await expectSingleRow(page, `desktop stopped single-row with history, left ${width}px`);
    await expectStoppedWholeIfShown(page, `desktop stopped with history, left ${width}px`);
  }
  await expect(trigger).toHaveAttribute("aria-label", /Stopped until /);
  await trigger.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("[data-limit-agent]")).toHaveCount(2);
  await expect(dialog.locator("[data-limit-window]").first()).toContainText("100%");
  await expect(dialog.locator("[data-limit-window]").first()).toContainText(/Resets /);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 900 }, locale: "en-US" });
  const phone = await phoneContext.newPage();
  try {
    await phone.clock.setFixedTime(new Date(SAMPLE_NOW));
    await useStoppedLimits(phone);
    await phone.goto(runtime.origin);
    await expect(phone.locator("header [data-limits-trigger]")).toHaveAttribute("aria-label", /Stopped until /);
    await phone.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
    await expect(phone.locator("[data-history-back]")).toBeEnabled();
    await phone.setViewportSize({ width: 320, height: 900 });
    await expectHeaderFits(phone, "phone stopped with history, 320px");
    const modes = phone.locator("[data-inbox-mode-bar] button");
    await expect(modes).toHaveCount(3);
    expect(await modes.evaluateAll(buttons => new Set(buttons.map(button => button.getBoundingClientRect().top)).size)).toBe(1);
    await expectSingleRow(phone, "phone stopped single-row with history, 320px");
    await expect(phone.locator("[data-limits-stopped]")).toHaveCount(0);
  } finally {
    await phoneContext.close();
  }
});
