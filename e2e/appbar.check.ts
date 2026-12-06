import type { AgentLimits } from "@alpacawork/contract/agent-limits";
import { SAMPLE_NOW } from "./fixture/sample.ts";
import { test, expect, openDiagnostics, settleMotion, touch } from "./fixtures.ts";

// The compact bar, ⌘K and Escape are apps/web/tests/chrome-bar.test.tsx; a real page keeps the query and results it already had.
test("the search shortcut focuses an existing query without clearing its results", async ({ page, runtime }) => {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${runtime.origin}/?q=${encodeURIComponent("Invoice")}`);
    const search = page.locator("input[data-search-input]:visible");
    await expect(search).toHaveValue("Invoice");
    await expect(page.locator("[data-result-list]")).toBeVisible();
    // Focus leaves the search. The header's name is a button that opens the project menu: where the press lands on it
    // (the phone, whose name fills its place), Escape closes the menu and leaves focus on the name.
    const projects = page.getByRole("menu", { name: "Projects" });
    await page.locator("header h1").click();
    if (await projects.isVisible()) {
      await page.keyboard.press("Escape");
      await expect(projects).toHaveCount(0);
      await expect(page.locator("[data-project-trigger]")).toBeFocused();
    }
    await expect(search).not.toBeFocused();
    await page.keyboard.press("Meta+k");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("Invoice");
    await expect(page.locator("[data-result-list]")).toBeVisible();
  }
});

// ⌘, (Ctrl+, off a Mac) opens the settings from a text field, and in place of another dialog.
test("the settings shortcut opens the settings from a field and over another dialog", async ({ page, runtime }) => {
  await page.goto(runtime.origin);
  const settings = page.getByRole("dialog").filter({ has: page.getByRole("tab", { name: "AI", exact: true }) });
  for (const key of ["Meta+,", "Control+,"]) {
    const search = page.locator("input[data-search-input]:visible");
    await search.click();
    await page.keyboard.press(key);
    await expect(settings).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await openDiagnostics(page);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(settings).toHaveCount(0);
  await page.keyboard.press("Control+,");
  await expect(settings).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  // The closing diagnostics hand focus back to their opener first; it must not stay outside the settings.
  await expect.poll(() => settings.evaluate(dialog => dialog.contains(document.activeElement))).toBe(true);
});

test("limits show the full account and update time, without the stack's model, on desktop and a narrow phone", async ({ page, runtime }) => {
  const model = "opencode-go/deepseek-v4.1-flash#high";
  const account = "team.workspace.owner@long-company-domain.example.com";
  const agent: AgentLimits = { adapter: "opencode", state: "ok", account, failedAt: null,
    observedAt: new Date(Date.parse(SAMPLE_NOW) - 3 * 60_000).toISOString(),
    windows: [{ kind: "weekly", minutes: 10_080, model: null, usedPercent: 30, resetsAt: null }] };
  await page.route("**/api/limits*", route => route.fulfill({ json: { stack: [{ adapter: "opencode", model }], agents: [agent] } }));

  for (const width of [960, 320]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(runtime.origin);
    await page.locator("header [data-limits-trigger]").click();
    const popup = page.getByRole("dialog");
    await expect(popup.getByText(model)).toHaveCount(0);
    for (const text of [account, "Updated 3 min ago"]) {
      const value = popup.getByText(text, { exact: true });
      await expect(value).toBeVisible();
      // An ellipsis leaves the full value in the DOM, but its text runs extend past the displayed box.
      expect(await value.evaluate(element => {
        const box = element.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(element);
        return Array.from(range.getClientRects()).every(run => run.left >= box.left - 1 && run.right <= box.right + 1);
      }), `${width}px: ${text}`).toBe(true);
    }
  }
});

// A phone's bar is one row: ☰ opens its menu, and the notification state's menu from there comes up from the bottom and
// closes as every sheet there does: by its × and by its grip pulled down.
test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("the bar's menu opens the notification sheet, which closes by its × and by its grip pulled down", async ({ page, runtime }) => {
    await page.goto(runtime.origin);
    const sheet = page.locator("[data-slot=sheet]");
    const fromMenu = async () => {
      await page.locator("[data-bar-menu-trigger]").tap();
      await page.locator("[data-bar-menu-presence]").tap();
      await settleMotion(page);
    };
    await fromMenu();
    await sheet.getByRole("button", { name: "Close", exact: true }).tap();
    await expect(sheet).toHaveCount(0);
    await fromMenu();
    const grip = (await sheet.locator("[data-task-sheet-grip]").boundingBox())!;
    const x = grip.x + grip.width / 2, y = grip.y + 6;
    await touch(page, [[{ x, y }], [{ x, y: y + 80 }], [{ x, y: y + 160 }], [{ x, y: y + 240 }]]);
    await expect(sheet).toHaveCount(0);
  });

  test("the limits sheet rests where its grip is dragged, can fill the screen, and closes by pulling down", async ({ page, runtime }) => {
    const agent: AgentLimits = { adapter: "claude", state: "ok", account: null, observedAt: new Date().toISOString(), failedAt: null,
      windows: [{ kind: "weekly", minutes: 10_080, model: null, usedPercent: 30, resetsAt: null }] };
    await page.route("**/api/limits*", route => route.fulfill({ json: { stack: [{ adapter: "claude", model: null }], agents: [agent] } }));
    await page.goto(runtime.origin);
    const trigger = page.locator("header [data-limits-trigger]");
    const sheet = page.locator("[data-sheet][data-slot=sheet]");
    const grip = sheet.locator("[data-task-sheet-grip]");
    await trigger.tap();
    await settleMotion(page);
    const { x, y, width, height } = (await grip.boundingBox())!;
    const center = x + width / 2, start = y + height / 2;
    const top = async () => (await sheet.boundingBox())!.y;
    const initial = await top();

    await page.mouse.move(center, start);
    await page.mouse.down();
    await page.mouse.move(center, start - 260, { steps: 8 });
    // Let the pointer come to rest before lifting, so this is a drag rather than a flick.
    await page.waitForTimeout(120);
    await page.mouse.up();
    await settleMotion(page);
    await expect.poll(top).toBeLessThan(initial - 240);
    expect(await top()).toBeGreaterThan(0);

    const raised = (await grip.boundingBox())!.y + height / 2;
    await touch(page, [[{ x: center, y: raised }], [{ x: center, y: raised / 2 }], [{ x: center, y: 10 }]]);
    await expect(sheet).toHaveAttribute("data-whole", "true");
    await settleMotion(page);
    expect(await top()).toBe(0);

    const full = (await grip.boundingBox())!.y + height / 2;
    await touch(page, [[{ x: center, y: full }], [{ x: center, y: 180 }], [{ x: center, y: 760 }]]);
    await expect(sheet).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test("dragging a scrolled limits sheet keeps its reading position and follows the grip across a viewport resize", async ({ page, runtime }) => {
    const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
    const agents: AgentLimits[] = (["codex", "claude", "agy", "grok", "opencode"] as const).map(adapter => ({
      adapter, state: "ok", account: "alex@example.com", observedAt: new Date().toISOString(), failedAt: null,
      windows: [
        { kind: "session", minutes: 300, model: null, usedPercent: 30, resetsAt },
        { kind: "weekly", minutes: 10_080, model: null, usedPercent: 50, resetsAt },
        { kind: "weekly", minutes: 10_080, model: "Sample model", usedPercent: 80, resetsAt: null },
      ],
    }));
    await page.route("**/api/limits*", route => route.fulfill({ json: { stack: [{ adapter: "codex", model: null }], agents } }));
    await page.goto(runtime.origin);
    await page.locator("header [data-limits-trigger]").tap();

    const sheet = page.locator("[data-sheet][data-slot=sheet]");
    const content = sheet.locator(".overflow-auto").filter({ has: page.locator("[data-limits-menu]") });
    const scroll = () => content.evaluate(element => element.scrollTop);
    const top = async () => (await sheet.boundingBox())!.y;
    await settleMotion(page);
    await content.evaluate(element => { element.scrollTop = 80; });
    await expect.poll(scroll).toBe(80);

    const grip = (await sheet.locator("[data-task-sheet-grip]").boundingBox())!;
    const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 25);
    await expect(sheet).toHaveAttribute("data-sheet-held", "");
    const heldTop = await top();
    await expect.poll(scroll).toBe(80);

    await page.setViewportSize({ width: 390, height: 744 });
    await expect.poll(async () => Math.abs(await top() - heldTop)).toBeLessThanOrEqual(1);
    await page.mouse.move(x, y + 40);
    await expect.poll(async () => Math.abs(await top() - heldTop - 15)).toBeLessThanOrEqual(1);
    await page.waitForTimeout(120);
    await page.mouse.up();
    await settleMotion(page);
    await expect(sheet).not.toHaveAttribute("data-sheet-held");
    await expect.poll(scroll).toBe(80);
  });

  // The limits sheet's gear closes it and opens the settings onto the order that decides the agent the bar shows.
  test("the limits sheet's gear opens the settings onto the tasks' AI", async ({ page, runtime }) => {
    const ok = (adapter: AgentLimits["adapter"]): AgentLimits => ({ adapter, state: "ok", account: null, observedAt: new Date().toISOString(), failedAt: null,
      windows: [{ kind: "weekly", minutes: 10_080, model: null, usedPercent: 30, resetsAt: null }] });
    await page.route("**/api/limits*", route => route.fulfill({ json: { stack: [{ adapter: "claude", model: null }], agents: [ok("claude"), ok("codex")] } }));
    await page.goto(runtime.origin);
    await page.locator("header [data-limits-trigger]").tap();
    await page.getByRole("button", { name: "Open “AI for tasks” in settings" }).tap();
    await expect(page.locator("[data-limits-menu]")).toHaveCount(0);
    const heading = page.getByRole("dialog").getByRole("heading", { name: "AI for tasks", exact: true });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
  });
});
