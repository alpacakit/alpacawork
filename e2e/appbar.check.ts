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

test("the search shortcut refocuses an existing query without clearing its results", async ({ page, runtime }) => {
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

  // From 364px of header up, all primary views stand inline with no overflow trigger;
  // narrow folds primary views into `⋯` before dropping a readable project name to mark-only,
  // and the right-anchored inbox button never jumps horizontally across the fold-views <-> full boundary.
  // The column that leaves the header that much is wider by its side room: the list's line, which a scrollbar widens.
  const full = 364 + await header.evaluate(head => 2 * parseFloat(getComputedStyle(head).paddingLeft));
  await setWidth(520);
  await expect(overflowTrigger).toHaveCount(0);
  await expect(header.locator('[data-face="analysis"]')).toBeVisible();
  await setWidth(full);
  await expect(header).toHaveAttribute("data-header-mode", "full");
  await expect(overflowTrigger).toHaveCount(0);
  await expect(header.locator('[data-face="analysis"]')).toBeVisible();
  const inboxRightInset = () => header.evaluate(head => {
    const inbox = head.querySelector<HTMLElement>('[data-face="inbox"]');
    if (!inbox) return NaN;
    return head.getBoundingClientRect().right - inbox.getBoundingClientRect().right;
  });
  const baseInboxInset = await inboxRightInset();
  await setWidth(full - 1);
  await expect(header).toHaveAttribute("data-header-mode", "fold-views");
  const inboxFolded = (await header.locator('[data-face="inbox"]').boundingBox())!;
  const insetFolded = await inboxRightInset();
  await setWidth(full);
  await expect(header).toHaveAttribute("data-header-mode", "full");
  const inboxFull = (await header.locator('[data-face="inbox"]').boundingBox())!;
  const insetFull = await inboxRightInset();
  expect(Math.abs(insetFolded - baseInboxInset)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(insetFull - baseInboxInset)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(inboxFull.x - inboxFolded.x)).toBeLessThanOrEqual(2);

  await setWidth(300);
  await expect(overflowTrigger).toBeVisible();
  await expect(header.locator('[data-face="inbox"]')).toBeVisible();
  await expect(header.locator('[data-face="analysis"]')).toHaveCount(0);
  expect(Math.abs((await inboxRightInset()) - baseInboxInset)).toBeLessThanOrEqual(0.5);

  // The empty part of the row beside the project name names nothing.
  expect(await header.evaluate(head => {
    const name = head.querySelector("[data-project-trigger]")!.getBoundingClientRect();
    const actions = head.querySelector("[data-inbox-header-actions]")!.getBoundingClientRect();
    const beside = document.elementFromPoint((name.right + actions.left) / 2, (name.top + name.bottom) / 2);
    return head.contains(beside) && beside!.closest("[title], [data-inbox-tip]") === null;
  })).toBe(true);

  // Keyboard focus survives width transitions that remove `⋯` (300 -> full) and promote a focused overflow item inline.
  await overflowTrigger.click();
  const overflowMenu = page.locator("[data-header-overflow-menu]");
  await expect(overflowMenu).toBeVisible();
  await expect(overflowMenu.locator('[data-header-overflow-face="analysis"]')).toBeFocused();
  await setWidth(full);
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
  await setWidth(520);
  await expect(overflowMenu).toHaveCount(0);
  await expect(header.locator("[data-history-back]")).toBeFocused();

  await page.context().setOffline(true);
  await expect(header.locator("[data-offline-mark]")).toBeVisible();
  for (const width of [520, 360, 300, 240]) {
    await setWidth(width);
    await expectFits(`left column at ${width}px offline with two limit rings`);
    await expectSingleRow(`single-row height offline at ${width}px`);
  }
  // Low-priority search opens from the project menu or ⌘K, stays single-row across widths,
  // and keeps the inbox tray and primary limits ring entry visible down to 240px.
  for (const width of [520, 300, 260, 240]) {
    await setWidth(width);
    if (width === 520) {
      await header.locator("[data-project-trigger]").click();
      await page.locator("[data-bar-menu-search]").click();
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
  for (const width of [520, 360, 300, 240]) {
    await page.locator("main#main").evaluate((main, width) => main.style.setProperty("--layout-left-w", `${width}px`), width);
    await expectHeaderFits(page, `desktop stopped without history, left ${width}px`);
    await expectSingleRow(page, `desktop stopped single-row without history, left ${width}px`);
    await expectStoppedWholeIfShown(page, `desktop stopped without history, left ${width}px`);
  }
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
  await page.context().setOffline(true);
  await expect(page.locator("[data-inbox-left-head] [data-offline-mark]")).toBeVisible();
  for (const width of [520, 360, 300, 240]) {
    await page.locator("main#main").evaluate((main, width) => main.style.setProperty("--layout-left-w", `${width}px`), width);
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
