import type { AgentLimits } from "@alpacawork/contract/agent-limits";
import type { Page } from "@playwright/test";
import { SAMPLE_NOW } from "./fixture/sample.ts";
import { test, expect, open, openDiagnostics, settleMotion, touch } from "./fixtures.ts";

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
    const desktop = !head.closest('[data-inbox="sheet"]');
    if (desktop && ![...trigger.querySelectorAll<SVGElement>('svg[data-icon="down"]')].some(icon => icon.getClientRects().length)) {
      problems.push("desktop project trigger has no disclosure mark");
    }
    if (!desktop && !trigger.querySelector('svg[data-icon="menu"]')) problems.push("phone project trigger is not integrated with its menu");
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

test("the search shortcut and pinned rail refocus an existing query without clearing its results", async ({ page, runtime }) => {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${runtime.origin}/?q=${encodeURIComponent("Invoice")}`);
    const search = page.locator("input[data-search-input]:visible");
    await expect(search).toHaveValue("Invoice");
    await expect(page.locator("[data-result-list]")).toBeVisible();
    await search.press("Tab");
    await expect(search).not.toBeFocused();
    await page.keyboard.press("Meta+k");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("Invoice");
    await expect(page.locator("[data-result-list]")).toBeVisible();
  }

  const search = page.locator("input[data-search-input]:visible");
  const pin = page.locator("[data-inbox-rail-pin]");
  const railSearch = page.locator("[data-inbox-rail-foot] [data-search-toggle]");
  await page.mouse.move(5, 300);
  await pin.click();
  await expect(pin).toHaveAttribute("aria-pressed", "true");
  await expect(search).not.toBeFocused();
  await railSearch.click();
  await expect(railSearch).toHaveAttribute("aria-pressed", "true");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("Invoice");
  await expect(page.locator("[data-result-list]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(railSearch).toBeFocused();
  await expect(railSearch).toHaveAttribute("aria-pressed", "false");
});

test("the settings shortcut opens the right face from a field and after another dialog", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(runtime.origin);
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  for (const key of ["Meta+,", "Control+,"]) {
    const search = page.locator("input[data-search-input]:visible");
    await page.keyboard.press("Meta+k");
    await search.click();
    await page.keyboard.press(key);
    await expect(settings).toBeVisible();
    await expect(search).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(settings).toBeVisible();
    const input = page.locator("[data-one-input]:visible");
    await input.focus();
    await page.keyboard.press("Escape");
    await expect(settings).toBeVisible();
    await settings.getByRole("button", { name: "Close", exact: true }).focus();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
  }
  await openDiagnostics(page);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Control+,");
  await expect(settings).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("[data-one-input]:visible")).toBeEditable();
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
    await expect(popup.getByText(model)).toHaveCount(0);
  }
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
  const setWidth = (width: number) => page.locator("main#main").evaluate((main, width) => main.style.setProperty("--inbox-left-w", `${width}px`), width);
  const expectFits = (label: string, selector?: string) =>
    expect.poll(() => headerProblems(page, selector), { message: label }).toEqual([]);
  const expectSingleRow = (label: string, selector = "[data-inbox-left-head]") =>
    expect.poll(() => page.locator(selector).evaluate(head => {
      const barH = parseFloat(getComputedStyle(head).getPropertyValue("--inbox-bar-h"));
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

  // Wide and 1280px default (380px) show all primary views inline with no search button or overflow trigger;
  // narrow folds primary views into `⋯` before dropping a readable project name to mark-only,
  // and the right-anchored inbox button never jumps horizontally across the fold-views <-> full boundary (369 -> 370px).
  await setWidth(520);
  await expect(overflowTrigger).toHaveCount(0);
  await expect(header.locator("[data-search-toggle]")).toHaveCount(0);
  await expect(header.locator('[data-face="analysis"]')).toBeVisible();
  await setWidth(380);
  await expect(header).toHaveAttribute("data-header-mode", "full");
  await expect(overflowTrigger).toHaveCount(0);
  await expect(header.locator('[data-face="analysis"]')).toBeVisible();
  const inboxRightInset = () => header.evaluate(head => {
    const inbox = head.querySelector<HTMLElement>('[data-face="inbox"]');
    if (!inbox) return NaN;
    return head.getBoundingClientRect().right - inbox.getBoundingClientRect().right;
  });
  const baseInboxInset = await inboxRightInset();
  await setWidth(369);
  await expect(header).toHaveAttribute("data-header-mode", "fold-views");
  const inbox369 = (await header.locator('[data-face="inbox"]').boundingBox())!;
  const inset369 = await inboxRightInset();
  await setWidth(370);
  await expect(header).toHaveAttribute("data-header-mode", "full");
  const inbox370 = (await header.locator('[data-face="inbox"]').boundingBox())!;
  const inset370 = await inboxRightInset();
  expect(Math.abs(inset369 - baseInboxInset)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(inset370 - baseInboxInset)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(inbox370.x - inbox369.x)).toBeLessThanOrEqual(2);

  await setWidth(300);
  await expect(overflowTrigger).toBeVisible();
  await expect(header.locator('[data-face="inbox"]')).toBeVisible();
  await expect(header.locator('[data-face="analysis"]')).toHaveCount(0);
  expect(Math.abs((await inboxRightInset()) - baseInboxInset)).toBeLessThanOrEqual(0.5);

  // Keyboard focus survives width transitions that remove `⋯` (300 -> 380) and promote a focused overflow item inline.
  await overflowTrigger.click();
  const overflowMenu = page.locator("[data-header-overflow-menu]");
  await expect(overflowMenu).toBeVisible();
  await expect(overflowMenu.locator('[data-header-overflow-face="analysis"]')).toBeFocused();
  await setWidth(380);
  await expect(overflowMenu).toHaveCount(0);
  await expect(header.locator('[data-face="analysis"]')).toBeFocused();

  await setWidth(300);
  await overflowTrigger.click();
  await expect(overflowMenu).toBeVisible();
  await expect(overflowMenu.locator('[data-header-overflow-face="analysis"]')).toBeVisible();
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

  // At 240px with history + 2 rings, history folds into the overflow menu and remains operable; widening promotes focus back inline.
  await setWidth(240);
  await expect(header.locator("[data-history-buttons]")).toHaveCount(0);
  await overflowTrigger.click();
  await expect(overflowMenu.locator("[data-header-overflow-back]")).toBeEnabled();
  await expect(overflowMenu.locator("[data-header-overflow-back]")).toBeFocused();
  await setWidth(300);
  await expect(overflowMenu).toHaveCount(0);
  await expect(header.locator("[data-history-back]")).toBeFocused();

  await page.context().setOffline(true);
  await expect(header.locator("[data-offline-mark]")).toBeVisible();
  for (const width of [520, 360, 300, 240]) {
    await setWidth(width);
    await expectFits(`left column at ${width}px offline with two limit rings`);
    await expectSingleRow(`single-row height offline at ${width}px`);
  }
  // At 240px with history + offline + 2 rings, opening the hover rail must still keep the inbox tray inside the header.
  await setWidth(240);
  await page.mouse.move(5, 300);
  await expect(page.locator("[data-inbox-rail]")).toHaveAttribute("data-inbox-rail-open", /.+/);
  await expectFits("left column at 240px with hover rail open, offline, and two limit rings");
  await expectSingleRow("single-row height at 240px with hover rail open");
  await page.mouse.move(700, 450);

  // Low-priority search opens from the left rail utility footer or ⌘K, stays single-row across widths,
  // keeps the inbox tray and primary limits ring entry visible down to 240px, and never pops a closed hover rail open.
  for (const width of [520, 300, 260, 240]) {
    await setWidth(width);
    if (width === 520) {
      await page.mouse.move(5, 300);
      await expect(page.locator("[data-inbox-rail]")).toHaveAttribute("data-inbox-rail-open", /.+/);
      await page.locator("[data-inbox-rail-foot] [data-search-toggle]").click();
      await page.mouse.move(700, 450);
    } else {
      await page.keyboard.press("Meta+k");
    }
    const searchHeader = page.locator("[data-inbox-search]");
    await expect(searchHeader).toBeVisible();
    await expectFits(`search header at ${width}px offline with two limit rings`, "[data-inbox-search]");
    await expectSingleRow(`search header single-row at ${width}px`, "[data-inbox-search]");
    await expect(searchHeader.locator('[data-face="inbox"]')).toBeVisible();
    if (width >= 520) await expect(searchHeader.locator("[data-limits-agent]")).toHaveCount(2);
    else await expect(searchHeader.locator("[data-limits-agent]")).toHaveCount(1);
    const input = searchHeader.locator("[data-search-input]");
    const box = await input.boundingBox();
    expect(box, `search input at ${width}px`).not.toBeNull();
    expect(box!.width, `search input at ${width}px`).toBeGreaterThanOrEqual(width >= 300 ? 120 : 60);
    await page.getByRole("search").getByRole("button", { name: "Close search" }).click();
    await expect(header).toBeVisible();
    await expect(header.locator("[data-project-trigger]")).toBeFocused();
    await expect(page.locator("[data-inbox-rail]")).not.toHaveAttribute("data-inbox-rail-open");
  }
  await page.context().setOffline(false);

  // Narrowing while the limits popup is open during search keeps the primary ring entry and focus intact down to 260px.
  await setWidth(520);
  await expect(header).toHaveAttribute("data-header-mode", "full");
  await page.keyboard.press("Meta+k");
  const searchHeader = page.locator("[data-inbox-search]");
  await expect(searchHeader.locator("[data-limits-agent]")).toHaveCount(2);
  await searchHeader.locator("[data-limits-trigger]").click();
  const limitsSettings = page.locator("[data-limits-settings]");
  await expect(limitsSettings).toBeVisible();
  await limitsSettings.focus();
  await expect(limitsSettings).toBeFocused();
  await setWidth(300);
  await expect(searchHeader.locator("[data-limits-agent]")).toHaveCount(1);
  await expect(limitsSettings).toBeFocused();
  await setWidth(260);
  await expect(searchHeader.locator("[data-limits-agent]")).toHaveCount(1);
  await expect(limitsSettings).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-limits-menu]")).toHaveCount(0);
  await expect(searchHeader.locator("[data-limits-trigger]")).toBeFocused();
  await page.getByRole("search").getByRole("button", { name: "Close search" }).click();
  await expect(header).toBeVisible();
});

test("with every agent stopped, the header stays single-row across desktop and phone widths and exposes full reset details", async ({ page, runtime, browser }) => {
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
      const barH = parseFloat(getComputedStyle(head).getPropertyValue("--inbox-bar-h"));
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
  for (const width of [520, 360, 300, 240]) {
    await page.locator("main#main").evaluate((main, width) => main.style.setProperty("--inbox-left-w", `${width}px`), width);
    await expectHeaderFits(page, `desktop stopped without history, left ${width}px`);
    await expectSingleRow(page, `desktop stopped single-row without history, left ${width}px`);
    await expectStoppedWholeIfShown(page, `desktop stopped without history, left ${width}px`);
  }
  await page.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
  await page.locator("main#main").evaluate((main) => main.style.setProperty("--inbox-left-w", "520px"));
  await expect(header.locator("[data-history-back]")).toBeEnabled();
  for (const width of [520, 360, 300, 240]) {
    await page.locator("main#main").evaluate((main, width) => main.style.setProperty("--inbox-left-w", `${width}px`), width);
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
  await page.context().setOffline(true);
  await expect(page.locator("[data-inbox-left-head] [data-offline-mark]")).toBeVisible();
  for (const width of [520, 360, 300, 240]) {
    await page.locator("main#main").evaluate((main, width) => main.style.setProperty("--inbox-left-w", `${width}px`), width);
    await expectHeaderFits(page, `desktop stopped offline with history, left ${width}px`);
    await expectSingleRow(page, `desktop stopped offline single-row with history, left ${width}px`);
    await expectStoppedWholeIfShown(page, `desktop stopped offline with history, left ${width}px`);
  }
  await page.context().setOffline(false);

  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 900 }, locale: "en-US" });
  const phone = await phoneContext.newPage();
  try {
    await phone.clock.setFixedTime(new Date(SAMPLE_NOW));
    await useStoppedLimits(phone);
    await phone.goto(runtime.origin);
    await expect(phone.locator("header [data-limits-trigger]")).toHaveAttribute("aria-label", /Stopped until /);
    for (const width of [390, 320]) {
      await phone.setViewportSize({ width, height: 900 });
      await expectHeaderFits(phone, `phone stopped without history, ${width}px`);
      await expectSingleRow(phone, `phone stopped single-row without history, ${width}px`);
      await expect(phone.locator("[data-limits-stopped]")).toHaveCount(0);
    }
    await phone.locator('[data-inbox-mode-bar] [data-seg="other"]').click();
    await expect(phone.locator("[data-history-back]")).toBeEnabled();
    for (const width of [390, 320]) {
      await phone.setViewportSize({ width, height: 900 });
      await expectHeaderFits(phone, `phone stopped with history, ${width}px`);
      await expectSingleRow(phone, `phone stopped single-row with history, ${width}px`);
      await expect(phone.locator("[data-limits-stopped]")).toHaveCount(0);
    }
    await expect(phone.locator("header [data-limits-trigger]")).toHaveAttribute("aria-label", /Stopped until /);
    await phone.locator("[data-list-scroll]").first().evaluate(element => { element.scrollTop = 0; element.dispatchEvent(new Event("scroll")); });
    await expect(phone.locator('[data-inbox="sheet"]')).toHaveAttribute("data-bar-away", "shown");
    await phone.locator("header [data-limits-trigger]").click();
    const phoneDialog = phone.getByRole("dialog");
    await expect(phoneDialog.locator("[data-limit-agent]")).toHaveCount(2);
    await expect(phoneDialog.locator("[data-limit-window]").first()).toContainText("100%");
    await expect(phoneDialog.locator("[data-limit-window]").first()).toContainText(/Resets /);
    await phone.keyboard.press("Escape");
    await expect(phoneDialog).toHaveCount(0);

    // Phone 320px during search with all agents stopped still keeps the limits ring entry and >= 120px typing room.
    await phone.setViewportSize({ width: 320, height: 900 });
    await phone.locator("[data-project-trigger]").click();
    await phone.locator("[data-bar-menu-search]").click();
    const phoneSearch = phone.locator("[data-inbox-search]");
    await expect(phoneSearch).toBeVisible();
    await expectHeaderFits(phone, "phone 320px stopped search", "[data-inbox-search]");
    await expectSingleRow(phone, "phone 320px stopped search single-row", "[data-inbox-search]");
    await expect(phoneSearch.locator("[data-limits-trigger]")).toBeVisible();
    await expect(phoneSearch.locator('[data-face="inbox"]')).toBeVisible();
    const phoneSearchInput = await phoneSearch.locator("[data-search-input]").boundingBox();
    expect(phoneSearchInput, "phone 320px stopped search input").not.toBeNull();
    expect(phoneSearchInput!.width, "phone 320px stopped search input").toBeGreaterThanOrEqual(120);
    await phoneSearch.locator("[data-limits-trigger]").click();
    await expect(phoneDialog.locator("[data-limit-window]").first()).toContainText(/Resets /);
    await phone.keyboard.press("Escape");
    await expect(phoneDialog).toHaveCount(0);
    await phone.getByRole("search").getByRole("button", { name: "Close search" }).click();
    await expect(phone.locator("[data-inbox-left-head]")).toBeVisible();
  } finally {
    await phoneContext.close();
  }
});

test("an open project rail leaves the project name and waiting heading clear at wide and narrow desktop widths", async ({ page, runtime }) => {
  type CloseFrame = { x: number; right: number; nameLeft: number; headingLeft: number; padding: number };
  const bodyX = () => page.locator("[data-inbox-rail-body]").evaluate(element => element.getBoundingClientRect().x);
  const leftPadding = () => page.locator("[data-inbox-left]").evaluate(element => parseFloat(getComputedStyle(element).paddingInlineStart));
  const textLeft = (locator: import("@playwright/test").Locator) => locator.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const left = Math.min(...Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0).map(rect => rect.left));
    return Number.isFinite(left) ? left : NaN;
  });
  const expectClear = async (label: string) => {
    const rail = (await page.locator("[data-inbox-rail-body]").boundingBox())!;
    const name = page.locator("[data-project-trigger] span[dir=auto]");
    const heading = page.locator('[data-inbox-mode-bar] [data-seg="inbox"]').first();
    const [nameLeft, headingLeft] = await Promise.all([textLeft(name), textLeft(heading)]);
    expect(nameLeft, `${label}: project name`).toBeGreaterThanOrEqual(rail.x + rail.width - 0.5);
    expect(headingLeft, `${label}: waiting heading`).toBeGreaterThanOrEqual(rail.x + rail.width - 0.5);
    await expect(page.locator('[data-rail-project="P1"]')).toBeVisible();
  };
  const watchClose = async (label: string, trigger: () => Promise<void>, closedPadding: number) => {
    await page.evaluate(() => {
      const store: { active: boolean; frames: CloseFrame[] } = { active: true, frames: [] };
      (window as Window & { __railCloseWatch?: typeof store }).__railCloseWatch = store;
      const linesLeft = (element: Element | null) => {
        if (!element) return NaN;
        const range = document.createRange();
        range.selectNodeContents(element);
        const lefts = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0).map(rect => rect.left);
        return lefts.length ? Math.min(...lefts) : NaN;
      };
      const tick = () => {
        if (!store.active) return;
        const body = document.querySelector("[data-inbox-rail-body]");
        const left = document.querySelector("[data-inbox-left]");
        if (body && left) {
          const box = body.getBoundingClientRect();
          store.frames.push({
            x: box.x,
            right: box.right,
            nameLeft: linesLeft(document.querySelector("[data-project-trigger] span[dir=auto]")),
            headingLeft: linesLeft(document.querySelector('[data-inbox-mode-bar] [data-seg="inbox"]')),
            padding: parseFloat(getComputedStyle(left).paddingInlineStart),
          });
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await trigger();
    await expect.poll(bodyX).toBeLessThanOrEqual(-55.5);
    await page.waitForTimeout(120);
    const frames = await page.evaluate(() => {
      const store = (window as Window & { __railCloseWatch?: { active: boolean; frames: CloseFrame[] } }).__railCloseWatch;
      if (!store) return [];
      store.active = false;
      return store.frames;
    });
    const covering = frames.filter(frame => frame.right > 0.01);
    expect(covering.length, `${label}: frames while the rail covers the list`).toBeGreaterThan(0);
    expect(covering.some(frame => frame.x > -55.5 && frame.x < -0.5), `${label}: frames while the rail moves out`).toBe(true);
    for (const frame of covering) {
      expect(frame.nameLeft, `${label}: project name at rail x=${frame.x.toFixed(1)}`).toBeGreaterThanOrEqual(frame.right - 0.5);
      expect(frame.headingLeft, `${label}: waiting heading at rail x=${frame.x.toFixed(1)}`).toBeGreaterThanOrEqual(frame.right - 0.5);
    }
    const settled = frames.at(-1);
    expect(settled, `${label}: settled frame`).toBeDefined();
    expect(settled!.x, `${label}: closed rail`).toBeLessThanOrEqual(-55.5);
    expect(settled!.padding, `${label}: restored left margin`).toBeCloseTo(closedPadding, 0);
  };
  const pin = page.locator("[data-inbox-rail-pin]");
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page, runtime);
    await page.mouse.move(700, 450);
    await expect.poll(bodyX).toBeLessThanOrEqual(-40);
    const closedPadding = await leftPadding();
    await expect(page.locator("[data-inbox-rail-handle]")).toBeVisible();
    await page.mouse.move(5, 300);
    await expect.poll(bodyX).toBeGreaterThanOrEqual(-0.01);
    await expectClear(`${width}px hover`);
    await watchClose(`${width}px hover close`, () => page.mouse.move(700, 450), closedPadding);

    await page.evaluate(() => { const active = document.activeElement; if (active instanceof HTMLElement) active.blur(); });
    await page.keyboard.press("Tab");
    await expect(page.locator("[data-inbox-rail-handle]")).toBeFocused();
    await expect.poll(bodyX).toBeLessThanOrEqual(0);
    await page.keyboard.press("Enter");
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("[data-inbox-rail-body]"))).toBe(true);
    await expect.poll(bodyX).toBeGreaterThanOrEqual(-0.01);
    await expectClear(`${width}px keyboard`);
    await watchClose(`${width}px keyboard close`, () => page.evaluate(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement) active.blur();
    }), closedPadding);

    await page.mouse.move(5, 300);
    await expect.poll(bodyX).toBeGreaterThanOrEqual(-0.01);
    await pin.click();
    await page.mouse.move(700, 450);
    await expect.poll(bodyX).toBeGreaterThanOrEqual(-0.01);
    await expectClear(`${width}px pinned`);
    await watchClose(`${width}px pinned close`, async () => {
      await pin.click();
      await page.mouse.move(700, 450);
    }, closedPadding);
  }
});

test("Escape closes the hovered project rail, returns focus to its handle, and keeps pinned and settings views coherent", async ({ page, runtime }) => {
  const bodyX = () => page.locator("[data-inbox-rail-body]").evaluate(element => element.getBoundingClientRect().x);
  const handle = page.locator("[data-inbox-rail-handle]");
  const pin = page.locator("[data-inbox-rail-pin]");
  const settings = page.locator("[data-inbox-settings]");
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page, runtime);
    await page.mouse.move(700, 450);
    await expect.poll(bodyX).toBeLessThanOrEqual(-40);

    // Clicking the handle leaves the pointer on it; Escape must close the panel and return focus without moving the pointer.
    await handle.click();
    await expect(handle).toHaveAttribute("aria-expanded", "true");
    await expect.poll(bodyX).toBeGreaterThanOrEqual(-0.01);
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("[data-inbox-rail-body]"))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(handle).toHaveAttribute("aria-expanded", "false");
    await expect.poll(bodyX).toBeLessThanOrEqual(-55.5);
    await expect(handle).toBeFocused();
    expect(await handle.evaluate(element => {
      const style = getComputedStyle(element);
      return element.getBoundingClientRect().left - parseFloat(style.outlineWidth) - parseFloat(style.outlineOffset);
    })).toBeGreaterThanOrEqual(-0.5);
    await page.keyboard.press("Enter");
    await expect(handle).toHaveAttribute("aria-expanded", "true");
    await expect.poll(bodyX).toBeGreaterThanOrEqual(-0.01);
    await page.keyboard.press("Escape");
    await expect.poll(bodyX).toBeLessThanOrEqual(-55.5);

    // Hover reports the same open state, and Escape in pinned mode leaves the rail and focus in place.
    await page.mouse.move(700, 450);
    await page.mouse.move(5, 300);
    await expect(handle).toHaveAttribute("aria-expanded", "true");
    await expect.poll(bodyX).toBeGreaterThanOrEqual(-0.01);
    await pin.click();
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    await expect(handle).toHaveAttribute("aria-expanded", "true");
    await expect.poll(bodyX).toBeGreaterThanOrEqual(-0.01);
    await expect(pin).toBeFocused();
    await pin.click();
    await expect(pin).toHaveAttribute("aria-pressed", "false");
    await page.mouse.move(700, 450);
    await expect.poll(bodyX).toBeLessThanOrEqual(-40);
    await expect(handle).toHaveAttribute("aria-expanded", "false");

    // Escape closes only the settings popover first; the next Escape closes the rail from its settings trigger.
    await page.mouse.move(5, 300);
    await expect.poll(bodyX).toBeGreaterThanOrEqual(-0.01);
    await settings.click();
    const popup = page.getByRole("dialog");
    await expect(popup).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await expect(settings).toBeFocused();
    await expect.poll(bodyX).toBeGreaterThanOrEqual(-0.01);
    await expect(handle).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(handle).toHaveAttribute("aria-expanded", "false");
    await expect.poll(bodyX).toBeLessThanOrEqual(-55.5);
    await expect(handle).toBeFocused();
  }
});

test("the project rail settles hover intent and input switches without losing its handle, focus or open detail", async ({ page, runtime }) => {
  const rail = page.locator("[data-inbox-rail]:not([data-inbox-rail-skeleton])");
  const handle = page.locator("[data-inbox-rail-handle]");
  const body = page.locator("[data-inbox-rail-body]");
  const pin = page.locator("[data-inbox-rail-pin]");
  const detail = page.locator("aside[data-reader-mode]:visible");
  const bodyX = () => body.evaluate(element => element.getBoundingClientRect().x);
  const closed = async () => {
    await expect(handle).toHaveAttribute("aria-expanded", "false");
    await expect.poll(bodyX).toBeLessThanOrEqual(-55.5);
    await expect(rail).not.toHaveAttribute("data-inbox-rail-open");
  };
  const opened = async () => {
    await expect(handle).toHaveAttribute("aria-expanded", "true");
    await expect.poll(bodyX).toBeGreaterThanOrEqual(-0.01);
    await expect(rail).toHaveAttribute("data-inbox-rail-open", /.+/);
  };
  const focusedInView = () => page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || active === document.body) return true;
    const box = active.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight;
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, runtime, "?task=T111");
  await expect(detail).toBeVisible();
  await page.mouse.move(700, 450);
  await closed();

  // Leaving while the pointer is only resting at the edge keeps the rail closed.
  await page.mouse.move(5, 300);
  expect(await handle.getAttribute("aria-expanded")).toBe("false");
  expect(await rail.getAttribute("data-inbox-rail-open")).toBeNull();
  await page.mouse.move(700, 450);
  await page.waitForTimeout(360);
  await closed();

  // Pressing the visible pull tab during that rest opens the rail at once, with the handle and panel in step.
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  expect(await handle.getAttribute("aria-expanded")).toBe("false");
  await page.mouse.down();
  await page.mouse.up();
  await opened();
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("[data-inbox-rail-body]"))).toBe(true);

  // Escape releases the handle's hold so the next opening is only hover's own.
  await page.keyboard.press("Escape");
  await closed();
  await expect(handle).toBeFocused();

  // Hover alone opens after its rest, and returning while it is still resting open cancels the old close.
  await page.mouse.move(700, 450);
  await page.mouse.move(5, 300);
  await opened();
  await page.mouse.move(700, 450);
  await page.waitForTimeout(120);
  await page.mouse.move(5, 300);
  await page.waitForTimeout(360);
  await opened();
  await page.mouse.move(700, 450);
  await closed();

  // Keyboard focus in the rail opens it and moving the pointer over and away does not hide it.
  await expect(handle).toBeFocused();
  await page.keyboard.press("Enter");
  await opened();
  const firstTile = page.locator("[data-inbox-rail-projects] button").first();
  await expect(firstTile).toBeFocused();
  await page.mouse.move(5, 300);
  await page.mouse.move(700, 450);
  await page.waitForTimeout(500);
  await opened();
  await expect(firstTile).toBeFocused();

  // Mouse pin and unpin move to pointer use: leaving closes even while the focus remains on the pin.
  await pin.click();
  await expect(pin).toHaveAttribute("aria-pressed", "true");
  await pin.click();
  await expect(pin).toHaveAttribute("aria-pressed", "false");
  await expect(pin).toBeFocused();
  await page.mouse.move(700, 450);
  await closed();

  // An arrow key after that unpin shows the focused pin again, and it stays visible after the pointer leaves.
  await page.keyboard.press("ArrowRight");
  await opened();
  await expect(pin).toBeFocused();
  await page.mouse.move(5, 300);
  await page.mouse.move(700, 450);
  await page.waitForTimeout(500);
  await opened();
  await expect(pin).toBeVisible();
  await expect(pin).toBeFocused();

  // Escape inside the rail closes only the rail, keeps the open task detail and returns to the handle.
  await page.keyboard.press("Escape");
  await closed();
  await expect(handle).toBeFocused();
  await expect(detail).toBeVisible();

  // Tab and Shift+Tab leaving the rail close it without leaving focus outside the viewport.
  await page.keyboard.press("Enter");
  await opened();
  await expect(firstTile).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => page.evaluate(() => !document.activeElement?.closest("[data-inbox-rail]"))).toBe(true);
  await closed();
  await expect.poll(focusedInView).toBe(true);

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Tab");
  for (let step = 0; step < 20 && await page.evaluate(() => !!document.activeElement?.closest("[data-inbox-rail]")); step++) {
    await page.keyboard.press("Tab");
  }
  await closed();
  await expect.poll(() => page.evaluate(() => !document.activeElement?.closest("[data-inbox-rail]"))).toBe(true);
  await expect.poll(focusedInView).toBe(true);

  // Outside the rail, Escape still belongs to the work behind it.
  await page.mouse.move(5, 300);
  await opened();
  await expect(detail).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await page.mouse.move(700, 450);
  await closed();
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("the phone drawer opens from the project name and search takes focus on tap", async ({ page, runtime }) => {
    const presence = page.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/presence" && response.request().method() === "POST" && response.ok());
    await page.goto(runtime.origin);
    const drawer = page.locator("[data-bar-menu]");
    await page.locator("[data-project-trigger]").tap();
    await presence;
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('[data-face="use"][aria-current="true"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await page.locator("[data-bar-menu-trigger]").tap();
    await expect(drawer).toBeVisible();
    const search = page.locator("input[data-search-input]");
    await drawer.locator("[data-bar-menu-search]").tap();
    await expect(drawer).toHaveCount(0);
    await expect(search).toBeFocused();
    await search.fill("Invoice");
    await expect(page.locator("[data-result-list]")).toBeVisible();
    await page.getByRole("search").getByRole("button", { name: "Close search" }).tap();
    await expect(search).toHaveCount(0);
    await expect(page.locator('[data-inbox-task-list="inbox"]')).toBeVisible();
    await expect(page.locator("[data-bar-menu-trigger]")).toBeFocused();
  });

  test("phone list controls show press feedback before a touch ends", async ({ page, runtime }) => {
    const agent: AgentLimits = { adapter: "claude", state: "ok", account: null, observedAt: new Date().toISOString(), failedAt: null,
      windows: [{ kind: "weekly", minutes: 10_080, model: null, usedPercent: 30, resetsAt: null }] };
    await page.route("**/api/limits*", route => route.fulfill({ json: { stack: [{ adapter: "claude", model: null }], agents: [agent] } }));
    await page.goto(runtime.origin);
    const session = await page.context().newCDPSession(page);
    try {
      for (const control of [page.locator("[data-inbox-mode-bar] [data-seg=other]"), page.locator("header [data-limits-trigger]")]) {
        await expect(control).toBeVisible();
        const { x, y, width, height } = (await control.boundingBox())!;
        const background = () => control.evaluate(element => getComputedStyle(element).backgroundColor);
        const resting = await background();
        await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
        await expect.poll(background).not.toBe(resting);
        await session.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
        await expect.poll(background).toBe(resting);
      }
      await expect(page.locator("[data-inbox-mode-bar] [data-seg=inbox]")).toHaveAttribute("aria-current", "true");
      await expect(page.locator("[data-limits-menu]")).toHaveCount(0);
    } finally {
      await session.detach();
    }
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
    await page.getByRole("button", { name: "Open “Default AI” in settings" }).tap();
    await expect(page.locator("[data-limits-menu]")).toHaveCount(0);
    const heading = page.getByRole("dialog").getByRole("heading", { name: "Default AI", exact: true });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
  });

  test("scrolling down hides the phone header and folded coordinator foot, and scrolling up or reaching the end restores them", async ({ page, runtime }) => {
    await page.setViewportSize({ width: 390, height: 420 });
    await page.goto(runtime.origin);
    const sheet = page.locator('[data-inbox="sheet"]');
    const scroller = page.locator('[data-list-scroll]');
    const foot = page.locator("[data-coordinator-card][data-coordinator-folded]");
    await expect(scroller).toBeVisible();
    await expect(sheet).toHaveAttribute("data-bar-away", "shown");
    await expect(sheet).toHaveAttribute("data-foot-away", "shown");
    const scrollable = await scroller.evaluate(el => el.scrollHeight > el.clientHeight + 60);
    if (!scrollable) {
      await scroller.evaluate(el => {
        const spacer = document.createElement("div");
        spacer.style.height = "1200px";
        el.append(spacer);
      });
    }
    const barHeightBefore = await page.locator("[data-bar]").evaluate(el => el.getBoundingClientRect().height);
    const stepScroll = async (top: number) => {
      await scroller.evaluate((el, next) => {
        el.scrollTop = next;
        el.dispatchEvent(new Event("scroll"));
      }, top);
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    };
    await stepScroll(0);
    await stepScroll(140);
    await stepScroll(220);
    await expect(sheet).toHaveAttribute("data-bar-away", "hidden");
    await expect(sheet).toHaveAttribute("data-foot-away", "hidden");
    await expect(page.locator("[data-bar-inner]")).not.toBeInViewport();
    await expect(foot).not.toBeInViewport();
    expect(await page.locator("[data-bar]").evaluate(el => el.getBoundingClientRect().height)).toBe(barHeightBefore);
    await stepScroll(180);
    await expect(sheet).toHaveAttribute("data-bar-away", "shown");
    await expect(sheet).toHaveAttribute("data-foot-away", "shown");
    await expect(foot).toBeInViewport();
    await stepScroll(260);
    await expect(sheet).toHaveAttribute("data-bar-away", "hidden");
    const endTop = await scroller.evaluate(el => el.scrollHeight - el.clientHeight);
    await stepScroll(endTop);
    await expect(sheet).toHaveAttribute("data-bar-away", "shown");
    await expect(sheet).toHaveAttribute("data-foot-away", "shown");
    await stepScroll(140);
    await stepScroll(220);
    await expect(sheet).toHaveAttribute("data-bar-away", "hidden");
    await page.keyboard.press("Control+k");
    const search = page.locator("[data-search-input]");
    await expect(search).toBeFocused();
    await page.keyboard.type("Invoice");
    await expect(search).toHaveValue("Invoice");
  });
});
