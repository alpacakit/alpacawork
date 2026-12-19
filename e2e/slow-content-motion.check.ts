import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { ControlStore } from "@alpacawork/db";
import { RunStore } from "@alpacawork/runs";
import { expect, open, openAbout, settleMotion, test } from "./fixtures.ts";
import { patchTask, taskFolder } from "./fixture/task-state.ts";

// A report whose full text has a picture below the first lines, a task whose body names a deliverable, and a task
// reference whose answer arrives late: each changes the height of what is already open.
const REPORT = [
  "The synthetic check passed after the earlier findings were cleared.",
  "",
  "- First finding: the embedded view keeps its own scroll and the version can still be changed.",
  "- Second finding: the phone lays the two previews one below the other and names which is which.",
  "- Third finding: copying an ID selects it and the action stays next to the words that describe it.",
  "",
  "![Synthetic chart](chart.png)",
  "",
  "Words under the picture stay under the picture.",
].join("\n");
const CHART = "iVBORw0KGgoAAAANSUhEUgAAAZAAAADICAIAAABJdyC1AAACrElEQVR4nO3UQQ3AIADAwDGFyEEisrDAjzS5U9BXx1z7Ayj4XwcA3DIsIMOwgAzDAjIMC8gwLCDDsIAMwwIyDAvIMCwgw7CADMMCMgwLyDAsIMOwgAzDAjIMC8gwLCDDsIAMwwIyDAvIMCwgw7CADMMCM";
const DELIVERABLE = {
  latest: 4, deliverable: { id: "D7123", name: "Attributes and version comparison design", note: "" },
  version: { number: 4, based_on: 3, change: "Explains how to open changed items and read a partly saved diff.",
    created_at: "2026-12-19T14:13:00Z", source: "agent", turn: null },
  parts: [], preceding: 3, following: null, verdicts: [], addresses: [], run: null,
};
const LONG_TITLE = "Synthetic long task title that keeps wrapping across many lines to exceed the height of the screen. ".repeat(30);
const SHORT_TITLE = "Synthetic referenced task whose title wraps onto a second line.";

test.use({
  isolated: true, fixedTime: false,
  runtimePrepare: async ({}, use) => {
    await use(root => {
      const store = new RunStore(root, { busyTimeoutMs: 1000 });
      try { writeFileSync(join(store.prepareFolder("R3"), "stdout.log"), `${REPORT}\n`); } finally { store.close(); }
      const control = new ControlStore(root, { busyTimeoutMs: 1000 });
      try { control.write(db => db.prepare("UPDATE runs SET result = ? WHERE id = 3").run(REPORT)); } finally { control.close(); }
      writeFileSync(join(taskFolder(root, "T111"), "chart.png"), Buffer.from(CHART, "base64"));
      patchTask(root, "T113", { values: { notes: "See deliverable D7123@4." } });
      patchTask(root, "T111", { values: { notes: "Related tasks: T114, T999 and T998.\n\n" + Array.from({ length: 12 },
        () => "Following notes keep the task reference near the top reachable while the screen scrolls.").join("\n\n") } });
    });
  },
});

type BoundarySample = { t: number; value: number; inside?: boolean };
type BoundaryTrace = { samples: BoundarySample[]; settled: boolean; error?: string };
type BoundaryTarget = { kind: "row"; key: string } | { kind: "card"; key: string };

/** Watches the drawn edge of a following row, or the drawn head of the open card, across a late answer. */
async function observeBoundary(page: Page, target: BoundaryTarget, trigger: () => Promise<void>, timeout = 1500): Promise<BoundaryTrace> {
  const trace = page.evaluate(({ target: { kind, key }, timeout }) => new Promise<BoundaryTrace>(resolve => {
    const read = (): { value: number; inside?: boolean } | null => {
      if (kind === "row") {
        const row = document.querySelector(`[data-flow-row="${key}"]`);
        const next = row?.nextElementSibling as HTMLElement | null;
        if (!next) return null;
        return { value: next.getBoundingClientRect().top };
      }
      const card = document.querySelector<HTMLElement>("[data-badge-card]");
      const head = card?.querySelector<HTMLElement>("[data-badge-head]");
      if (!card || !head) return null;
      const box = head.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + Math.min(box.width / 2, 24), box.top + box.height / 2);
      return { value: box.top, inside: !!hit && card.contains(hit) };
    };
    const first = read();
    if (!first) { resolve({ samples: [], settled: false, error: `${kind} ${key}: nothing visible to measure` }); return; }
    const samples: BoundarySample[] = [];
    const started = performance.now();
    let last = first.value, moved = false, stillSince: number | null = null;
    // Measure after the frame is painted, so a layout the browser is about to hide behind a compositor move is not counted.
    const frame = () => {
      requestAnimationFrame(() => {
        setTimeout(() => {
          const t = performance.now() - started;
          const now = read();
          if (!now) { resolve({ samples, settled: false, error: `${kind} ${key}: disappeared while moving` }); return; }
          samples.push({ t, ...now });
          if (Math.abs(now.value - last) > 0.01) { last = now.value; moved = true; stillSince = t; }
          else if (moved && stillSince !== null && t - stillSince > 100) { resolve({ samples, settled: true }); return; }
          if (t > timeout) {
            resolve({ samples, settled: moved, error: moved ? undefined : `${kind} ${key}: edge never moved within ${timeout}ms` });
            return;
          }
          frame();
        }, 0);
      });
    };
    frame();
  }), { target, timeout });
  await page.waitForTimeout(50);
  await trigger();
  return await trace;
}

function expectGlide(trace: BoundaryTrace, target: string, { moving = true } = {}) {
  expect(trace.error, `${target}: ${trace.error ?? ""}`).toBeUndefined();
  expect(trace.settled, `${target}: the boundary did not settle within the observation window`).toBe(true);
  const before = trace.samples[0]!.value, after = trace.samples.at(-1)!.value;
  const total = after - before;
  expect(Math.abs(total), `${target}: the content should change the boundary by more than 20px (got ${total.toFixed(1)}px)`).toBeGreaterThan(20);
  const progress = (value: number) => (value - before) / total;
  const midway = trace.samples.filter(sample => progress(sample.value) > 0.02 && progress(sample.value) < 0.98);
  if (moving) {
    expect(midway.length, `${target}: expected intermediate boundaries between ${before.toFixed(1)} and ${after.toFixed(1)}, got ${trace.samples.map(s => s.value.toFixed(1)).slice(0, 8).join(", ")}`).toBeGreaterThanOrEqual(2);
    const steps = trace.samples.slice(1).map((sample, index) => Math.abs(sample.value - trace.samples[index]!.value));
    const largest = Math.max(0, ...steps);
    expect(largest, `${target}: a single frame jumped ${largest.toFixed(1)}px of ${Math.abs(total).toFixed(1)}px`).toBeLessThan(Math.abs(total) * 0.6);
    const backwards = trace.samples.slice(1).map((sample, index) => (sample.value - trace.samples[index]!.value) * Math.sign(total));
    const worst = Math.min(0, ...backwards);
    expect(worst, `${target}: the boundary reversed by ${(-worst).toFixed(1)}px while moving`).toBeGreaterThan(-1);
  } else {
    expect(midway.length, `${target}: reduced motion should change the boundary at once, but it passed through ${midway.map(s => s.value.toFixed(1)).join(", ")}`).toBe(0);
    const between = trace.samples.filter(sample => Math.abs(sample.value - before) > 0.6 && Math.abs(sample.value - after) > 0.6);
    expect(between.length, `${target}: reduced motion should not leave the boundary between its before and after positions`).toBe(0);
  }
  for (const sample of trace.samples) if (sample.inside === false) {
    expect(sample.inside, `${target}: the card head was not hit-testable inside the card at ${sample.t.toFixed(0)}ms`).toBe(true);
  }
}

async function syntheticTask(page: Page, origin: string, id: string, title: string) {
  const response = await page.request.get(`${origin}/api/task/view?task=T114`);
  expect(response.ok(), "the fixture task view should be readable").toBe(true);
  const view = await response.json();
  view.task.id = id; view.task.path = `tasks/${id}`; view.task.title = title;
  view.row = { ...view.row, id, path: `tasks/${id}`, title };
  return view;
}

test("late content moves rows and cards smoothly and keeps the user's place", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  await test.step("a work row glides when its picture arrives and while closing inside the open work details", async () => {
    let releaseImage!: () => void;
    const imageGate = new Promise<void>(resolve => { releaseImage = resolve; });
    await page.route(url => url.toString().includes("chart.png"), async route => { await imageGate; await route.continue(); });
    await open(page, runtime, "?task=T111&agent=1");
    const head = page.locator("[data-turn-work-head]").first();
    if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
    await settleMotion(page, page.locator("aside[data-reader-mode]"));
    const row = page.locator('[data-flow-row="report:request-R3"]');
    await row.evaluate(element => {
      const area = element.closest("[data-reader-content]")!, box = area.getBoundingClientRect();
      area.scrollTop += element.getBoundingClientRect().top - box.top - 180;
    });
    await row.locator('[data-turn-open="report"]').click();
    await expect(row.locator("img")).toBeVisible();
    await settleMotion(page, row);
    const grew = await observeBoundary(page, { kind: "row", key: "report:request-R3" }, async () => { releaseImage(); });
    expectGlide(grew, "History work row after the picture arrives");
    await settleMotion(page, row);
    await expect(row.locator('[data-turn-open="report"]')).toHaveAttribute("aria-expanded", "true");
    const closed = await observeBoundary(page, { kind: "row", key: "report:request-R3" }, async () => {
      await row.locator('[data-turn-open="report"]').click();
    });
    expectGlide(closed, "History work row while closing inside the open work details");
    await settleMotion(page, row);
    await expect(row.locator('[data-turn-open="report"]')).toHaveAttribute("aria-expanded", "false");
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  await test.step("a task reference card and a deliverable card glide when their answers arrive", async () => {
    const taskView = await syntheticTask(page, runtime.origin, "T999", SHORT_TITLE);
    let releaseTask!: () => void;
    const taskGate = new Promise<void>(resolve => { releaseTask = resolve; });
    let taskRequests = 0;
    await page.route(url => url.pathname === "/api/task/view" && url.searchParams.get("task") === "T999", async route => {
      taskRequests++;
      await taskGate;
      await route.fulfill({ json: taskView });
    });
    await page.goto(`${runtime.origin}/?task=T111&agent=1`);
    await openAbout(page.locator("aside[data-reader-mode]"));
    const taskReference = page.locator('[data-task-reference="T999"]').first();
    await expect(taskReference).toBeVisible();
    await taskReference.hover();
    const taskCard = page.locator("[data-badge-card]");
    await expect(taskCard).toBeVisible();
    await page.waitForTimeout(220);
    await settleMotion(page, taskCard);
    const taskGrew = await observeBoundary(page, { kind: "card", key: "T999" }, async () => { releaseTask(); });
    expectGlide(taskGrew, "task reference card when its answer arrives");
    await settleMotion(page, taskCard);
    await expect(taskCard).toContainText(SHORT_TITLE);
    expect(taskRequests, "the task reference should read its task once").toBe(1);
    await page.mouse.move(20, 20);
    await expect(taskCard).toHaveCount(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });

    let releaseDeliverable!: () => void;
    const deliverableGate = new Promise<void>(resolve => { releaseDeliverable = resolve; });
    let deliverableRequests = 0;
    await page.route(url => url.pathname.endsWith("/deliverable/get"), async route => {
      deliverableRequests++;
      await deliverableGate;
      await route.fulfill({ json: DELIVERABLE });
    });
    await page.goto(`${runtime.origin}/?task=T113&agent=1`);
    await openAbout(page.locator("aside[data-reader-mode]"));
    const reference = page.locator("[data-deliverable-reference]").first();
    await expect(reference).toBeVisible();
    await reference.hover();
    const card = page.locator("[data-badge-card]");
    await expect(card).toBeVisible();
    await page.waitForTimeout(220);
    await settleMotion(page, card);
    const deliverableGrew = await observeBoundary(page, { kind: "card", key: "deliverable" }, async () => { releaseDeliverable(); });
    expectGlide(deliverableGrew, "deliverable reference card when its answer arrives");
    await settleMotion(page, card);
    await expect(card).toContainText("Attributes and version comparison design");
    await expect(card).toContainText("Open");
    expect(deliverableRequests, "the deliverable card should read its deliverable once").toBe(1);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  await test.step("a touch opens a deliverable directly without a card while its answer is late", async () => {
    const browser = page.context().browser()!;
    const touchContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "en-US" });
    try {
      const touch = await touchContext.newPage();
      let releaseDeliverable!: () => void;
      const deliverableGate = new Promise<void>(resolve => { releaseDeliverable = resolve; });
      let deliverableRequests = 0;
      await touch.route(url => url.pathname.endsWith("/deliverable/get"), async route => {
        deliverableRequests++;
        await deliverableGate;
        await route.fulfill({ json: DELIVERABLE });
      });
      await touch.goto(`${runtime.origin}/?task=T113&agent=1`);
      await openAbout(touch.locator("aside[data-reader-mode]"));
      const reference = touch.locator("[data-deliverable-reference]").first();
      await expect(reference).toBeVisible();
      await expect(reference).not.toHaveAttribute("aria-haspopup", "dialog");
      await reference.tap();
      await expect.poll(() => deliverableRequests, "the pressed deliverable should read its deliverable once").toBe(1);
      await expect(touch.locator("[data-badge-card]"), "a touch should not show a preview card for a deliverable").toHaveCount(0);
      await expect(touch.locator("[data-deliverable-stage]"), "the deliverable should wait for its answer").toHaveCount(0);
      releaseDeliverable();
      await expect(touch.locator("[data-deliverable-stage]")).toHaveAttribute("data-deliverable-stage", "D7123");
      await expect(touch.locator("[data-badge-card]")).toHaveCount(0);
      expect(deliverableRequests).toBe(1);
    } finally { await touchContext.close(); }
  });

  await test.step("a card being resized takes pointer input only inside its painted frame", async () => {
    const review = await page.context().newPage();
    try {
      await review.setViewportSize({ width: 1440, height: 900 });
      const taskViews: Record<string, Awaited<ReturnType<typeof syntheticTask>>> = {
        T999: await syntheticTask(review, runtime.origin, "T999", SHORT_TITLE),
        T998: await syntheticTask(review, runtime.origin, "T998", SHORT_TITLE),
      };
      const gate = () => {
        let release!: () => void;
        const promise = new Promise<void>(resolve => { release = resolve; });
        return { promise, release };
      };
      const gates: Record<string, ReturnType<typeof gate>> = { T999: gate(), T998: gate() };
      let taskRequests = 0;
      await review.route(url => url.pathname === "/api/task/view" && !!taskViews[url.searchParams.get("task") ?? ""], async route => {
        const id = new URL(route.request().url()).searchParams.get("task") ?? "";
        taskRequests++;
        await gates[id]!.promise;
        await route.fulfill({ json: taskViews[id]! });
      });

      // Find the moving card while its painted frame is smaller than its laid-out popup, and hold it there.
      const movingSpot = () => review.evaluate(() => new Promise<{
        x: number; y: number; insideX: number; insideY: number; paintedTop: number; paintedBottom: number; laidTop: number; laidBottom: number;
      } | null>(resolve => {
        const started = performance.now();
        (window as Window & { __spotSampler?: boolean }).__spotSampler = true;
        const read = () => {
          const popup = document.querySelector<HTMLElement>("[data-badge-card]");
          const frame = popup?.querySelector<HTMLElement>("[data-clip-frame]");
          if (popup && frame) {
            const laid = popup.getBoundingClientRect();
            const layer = [...frame.children].find(child => getComputedStyle(child).clipPath.startsWith("inset("));
            const raw = layer ? getComputedStyle(layer).clipPath : "";
            const parts = (raw.slice(6).split(/ round |\)/)[0]?.match(/[-.0-9]+px/g) ?? []).map(Number.parseFloat);
            if (parts.length > 0) {
              const [top = 0, right = top, bottom = top, left = right] = parts;
              const union = frame.getBoundingClientRect();
              const painted = { top: union.top + top, right: union.right - right, bottom: union.bottom - bottom, left: union.left + left };
              const y = painted.top - 12 > laid.top + 2 ? Math.round(laid.top + 3)
                : painted.bottom + 12 < laid.bottom - 2 ? Math.round(laid.bottom - 3) : -1;
              if (y >= 0) {
                const x = laid.left + laid.width / 2;
                for (const animation of popup.getAnimations({ subtree: true })) animation.pause();
                resolve({ x, y, insideX: Math.round((painted.left + painted.right) / 2), insideY: Math.round((painted.top + painted.bottom) / 2),
                  paintedTop: painted.top, paintedBottom: painted.bottom, laidTop: laid.top, laidBottom: laid.bottom });
                return;
              }
            }
          }
          if (performance.now() - started > 3000) resolve(null);
          else requestAnimationFrame(read);
        };
        requestAnimationFrame(read);
      }));

      const openDelayedCard = async (id: string) => {
        await review.goto(`${runtime.origin}/?task=T111&agent=1`);
        await openAbout(review.locator("aside[data-reader-mode]"));
        const reference = review.locator(`[data-task-reference="${id}"]`).first();
        await expect(reference).toBeVisible();
        await reference.hover();
        const card = review.locator("[data-badge-card]");
        await expect(card).toBeVisible();
        await review.waitForTimeout(220);
        await settleMotion(review, card);
        return card;
      };
      const releaseAndHoldMoving = async (card: Locator, id: string) => {
        const pending = movingSpot();
        await review.waitForFunction(() => (window as Window & { __spotSampler?: boolean }).__spotSampler === true);
        gates[id]!.release();
        const spot = await pending;
        await expect(card).toContainText(SHORT_TITLE);
        expect(spot, "the card should be caught while its painted frame moves").not.toBeNull();
        expect(spot!.y < spot!.paintedTop || spot!.y > spot!.paintedBottom, "the chosen press should be outside the painted frame").toBe(true);
        return spot!;
      };

      // A press outside the painted frame closes the card even while its laid-out popup is already larger.
      let card = await openDelayedCard("T999");
      const outside = await releaseAndHoldMoving(card, "T999");
      await review.mouse.move(outside.x, outside.y);
      await review.mouse.click(outside.x, outside.y);
      await expect(card, "a press outside the painted frame should close the card").toHaveCount(0);

      // The pointer can move from the reference into the painted frame, and a press there works, while the card moves.
      card = await openDelayedCard("T998");
      const inside = await releaseAndHoldMoving(card, "T998");
      await review.mouse.move(inside.insideX, inside.insideY, { steps: 12 });
      await review.waitForTimeout(260);
      await expect(card, "the card should stay once the pointer reaches its painted frame").toBeVisible();
      await review.mouse.click(inside.insideX, inside.insideY);
      await expect(card, "a press inside the painted frame should keep the card usable").toBeVisible();
      await review.evaluate(() => {
        for (const animation of document.querySelector("[data-badge-card]")?.getAnimations({ subtree: true }) ?? []) animation.play();
      });
      await settleMotion(review, card);
      await card.locator("[data-task-card-open]").click();
      await expect(card, "the card action should work after reaching the card").toHaveCount(0);

      // At the top of the screen a growing card moves from above the reference to below it. A press on its visible
      // frame while it crosses must stay with the card, not reach the reference drawn behind it.
      gates.T999 = gate();
      await review.goto(`${runtime.origin}/?task=T111&agent=1`);
      await openAbout(review.locator("aside[data-reader-mode]"));
      const topReference = review.locator('[data-task-reference="T999"]').first();
      await expect(topReference).toBeVisible();
      await topReference.evaluate(element => {
        const area = element.closest("[data-reader-content]")!;
        area.scrollTop += element.getBoundingClientRect().top - 110;
      });
      await review.waitForTimeout(100);
      await topReference.hover();
      const topCard = review.locator("[data-badge-card]");
      await expect(topCard).toBeVisible();
      await review.waitForTimeout(220);
      await settleMotion(review, topCard);
      const shortBox = (await topCard.boundingBox())!;
      const referenceBox = (await topReference.boundingBox())!;
      expect(shortBox.y + shortBox.height, "the short card before the answer should open above the reference near the top")
        .toBeLessThan(referenceBox.y);
      const crossingSpot = review.evaluate(() => new Promise<{
        x: number; y: number; paintedTop: number; paintedBottom: number; laidTop: number; referenceTop: number; referenceBottom: number;
      } | null>(resolve => {
        const started = performance.now();
        (window as Window & { __topSpotSampler?: boolean }).__topSpotSampler = true;
        const read = () => {
          const popup = document.querySelector<HTMLElement>("[data-badge-card]");
          const frame = popup?.querySelector<HTMLElement>("[data-clip-frame]");
          const reference = document.querySelector<HTMLElement>('[data-task-reference="T999"]');
          if (popup && frame && reference) {
            const laid = popup.getBoundingClientRect(), ref = reference.getBoundingClientRect();
            const layer = [...frame.children].find(child => getComputedStyle(child).clipPath.startsWith("inset("));
            const raw = layer ? getComputedStyle(layer).clipPath : "";
            const parts = (raw.slice(6).split(/ round |\)/)[0]?.match(/[-.0-9]+px/g) ?? []).map(Number.parseFloat);
            if (parts.length > 0) {
              const [top = 0, right = top, bottom = top, left = right] = parts;
              const union = frame.getBoundingClientRect();
              const painted = { top: union.top + top, right: union.right - right, bottom: union.bottom - bottom, left: union.left + left };
              const overlapX = Math.min(painted.right, ref.right) - Math.max(painted.left, ref.left);
              const overlapY = Math.min(painted.bottom, ref.bottom) - Math.max(painted.top, ref.top);
              const x = Math.round(Math.max(painted.left, ref.left) + 3);
              const y = Math.round((Math.max(painted.top, ref.top) + Math.min(painted.bottom, ref.bottom)) / 2);
              if (overlapX > 12 && overlapY > 12 && x < Math.min(painted.left + 12, ref.right) && y < laid.top - 2) {
                for (const animation of popup.getAnimations({ subtree: true })) animation.pause();
                resolve({ x, y, paintedTop: painted.top, paintedBottom: painted.bottom, laidTop: laid.top, referenceTop: ref.top, referenceBottom: ref.bottom });
                return;
              }
            }
          }
          if (performance.now() - started > 3000) resolve(null);
          else requestAnimationFrame(read);
        };
        requestAnimationFrame(read);
      }));
      await review.waitForFunction(() => (window as Window & { __topSpotSampler?: boolean }).__topSpotSampler === true);
      gates.T999.release();
      const crossing = await crossingSpot;
      await expect(topCard).toContainText(SHORT_TITLE);
      expect(crossing, "the card should be caught crossing the reference on its way from above it to below it").not.toBeNull();
      await review.mouse.click(crossing!.x, crossing!.y);
      await expect(topCard, "a press inside the visible moving frame should stay with the card").toBeVisible();
      await expect(review, "a press inside the moving card should not navigate to the reference behind it").toHaveURL(/[?&]task=T111(?:&|$)/);
      await expect(review.locator("[data-reader-task-id]")).toHaveText("T111");
      await review.evaluate(() => {
        for (const animation of document.querySelector("[data-badge-card]")?.getAnimations({ subtree: true }) ?? []) animation.play();
      });
      await settleMotion(review, topCard);
      await expect(topCard).toContainText(SHORT_TITLE);
      expect(taskRequests).toBe(3);
    } finally { await review.close(); }
  });

  await test.step("a task reference card keeps the pointer, fits the screen and stays gone after leaving", async () => {
    const taskView = await syntheticTask(page, runtime.origin, "T999", LONG_TITLE);
    let releaseTask!: () => void;
    const taskGate = new Promise<void>(resolve => { releaseTask = resolve; });
    let taskRequests = 0;
    await page.route(url => url.pathname === "/api/task/view" && url.searchParams.get("task") === "T999", async route => {
      taskRequests++;
      await taskGate;
      await route.fulfill({ json: taskView });
    });
    await page.goto(`${runtime.origin}/?task=T111&agent=1`);
    await openAbout(page.locator("aside[data-reader-mode]"));
    const reference = page.locator('[data-task-reference="T999"]').first();
    await expect(reference).toBeVisible();
    const referenceBox = (await reference.boundingBox())!;
    await page.mouse.move(referenceBox.x + referenceBox.width / 2, referenceBox.y + referenceBox.height / 2);
    const card = page.locator("[data-badge-card]");
    await expect(card).toBeVisible();
    const firstCardBox = (await card.boundingBox())!;
    await page.mouse.move(firstCardBox.x + firstCardBox.width / 2, firstCardBox.y + firstCardBox.height / 2, { steps: 12 });
    await page.waitForTimeout(320);
    await expect(card, "the card should stay while the pointer crosses to it").toBeVisible();
    await page.mouse.move(20, 20);
    await expect(card, "the card should close after the pointer leaves").toHaveCount(0);
    releaseTask();
    await page.waitForTimeout(350);
    await expect(card, "a late answer must not reopen a card the pointer left").toHaveCount(0);
    expect(taskRequests, "leaving before the answer should not ask again").toBe(1);

    // The answer is now held, so the card opens at its full height; put the reference near each edge in turn.
    await reference.evaluate(element => {
      const area = element.closest("[data-reader-content]")!, box = area.getBoundingClientRect();
      area.scrollTop += element.getBoundingClientRect().top - box.top - 12;
    });
    await page.waitForTimeout(100);
    const nearTop = (await reference.boundingBox())!;
    await page.mouse.move(nearTop.x + nearTop.width / 2, nearTop.y + nearTop.height / 2);
    await expect(card).toBeVisible();
    await settleMotion(page, card);
    const topBox = (await card.boundingBox())!;
    expect(topBox.x, "card left edge near the top should stay inside the screen").toBeGreaterThanOrEqual(8);
    expect(topBox.y, "card top edge near the top should stay inside the screen").toBeGreaterThanOrEqual(8);
    expect(topBox.x + topBox.width, "card right edge near the top should stay inside the screen").toBeLessThanOrEqual(1440 - 8);
    expect(topBox.y + topBox.height, "card bottom edge near the top should stay inside the screen").toBeLessThanOrEqual(900 - 8);
    await page.mouse.move(20, 20);
    await expect(card).toHaveCount(0);
    await reference.evaluate(element => {
      const area = element.closest("[data-reader-content]")!, box = area.getBoundingClientRect();
      area.scrollTop += element.getBoundingClientRect().bottom - box.bottom + 12;
    });
    await page.waitForTimeout(100);
    const nearBottom = (await reference.boundingBox())!;
    await page.mouse.move(nearBottom.x + nearBottom.width / 2, nearBottom.y + nearBottom.height / 2);
    await expect(card).toBeVisible();
    await settleMotion(page, card);
    const bottomBox = (await card.boundingBox())!;
    expect(bottomBox.x, "card left edge near the bottom should stay inside the screen").toBeGreaterThanOrEqual(8);
    expect(bottomBox.y, "card top edge near the bottom should stay inside the screen").toBeGreaterThanOrEqual(8);
    expect(bottomBox.x + bottomBox.width, "card right edge near the bottom should stay inside the screen").toBeLessThanOrEqual(1440 - 8);
    expect(bottomBox.y + bottomBox.height, "card bottom edge near the bottom should stay inside the screen").toBeLessThanOrEqual(900 - 8);
    await page.mouse.move(20, 20);
    await expect(card).toHaveCount(0);

    // A phone opens the same card by a press; it fits there too.
    const browser = page.context().browser()!;
    const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "en-US" });
    try {
      const phone = await phoneContext.newPage();
      await phone.goto(`${runtime.origin}/?task=T111&agent=1`);
      await openAbout(phone.locator("aside[data-reader-mode]"));
      const phoneReference = phone.locator('[data-task-reference="T999"]').first();
      await expect(phoneReference).toBeVisible();
      await phoneReference.tap();
      const phoneCard = phone.locator("[data-badge-card]");
      await expect(phoneCard).toBeVisible();
      await settleMotion(phone, phoneCard);
      const phoneBox = (await phoneCard.boundingBox())!;
      expect(phoneBox.x).toBeGreaterThanOrEqual(8);
      expect(phoneBox.y).toBeGreaterThanOrEqual(8);
      expect(phoneBox.x + phoneBox.width).toBeLessThanOrEqual(390 - 8);
      expect(phoneBox.y + phoneBox.height).toBeLessThanOrEqual(844 - 8);
    } finally { await phoneContext.close(); }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  await test.step("closing a row before its late answer leaves it closed", async () => {
    let releaseRun!: () => void;
    const runGate = new Promise<void>(resolve => { releaseRun = resolve; });
    let runRequests = 0;
    const fresh = await page.context().newPage();
    try {
      await fresh.setViewportSize({ width: 1440, height: 900 });
      await fresh.route(url => url.pathname.endsWith("/run/get") && url.searchParams.get("run") === "R3", async route => {
        runRequests++;
        await runGate;
        await route.continue();
      });
      await open(fresh, runtime, "?task=T111&agent=1");
      const workHead = fresh.locator("[data-turn-work-head]").first();
      if ((await workHead.getAttribute("aria-expanded")) !== "true") await workHead.click();
      await settleMotion(fresh, fresh.locator("aside[data-reader-mode]"));
      const reportRow = fresh.locator('[data-flow-row="report:request-R3"]');
      await reportRow.evaluate(element => {
        const area = element.closest("[data-reader-content]")!, box = area.getBoundingClientRect();
        area.scrollTop += element.getBoundingClientRect().top - box.top - 180;
      });
      await reportRow.locator('[data-turn-open="report"]').click();
      await expect.poll(() => runRequests, "opening the report should ask for its run result").toBe(1);
      await reportRow.locator('[data-turn-open="report"]').click();
      await expect(reportRow.locator('[data-turn-open="report"]')).toHaveAttribute("aria-expanded", "false");
      const answered = fresh.waitForResponse(response => new URL(response.url()).pathname.endsWith("/run/get") && new URL(response.url()).searchParams.get("run") === "R3").catch(() => null);
      releaseRun();
      await answered;
      await settleMotion(fresh, reportRow);
      const closedHeight = (await reportRow.boundingBox())!.height;
      await fresh.waitForTimeout(250);
      await expect(reportRow.locator('[data-turn-open="report"]'), "the row should stay closed after its late answer").toHaveAttribute("aria-expanded", "false");
      await expect(reportRow.locator("[data-turn-whole]"), "a closed row should not show the late result").toHaveCount(0);
      const afterHeight = (await reportRow.boundingBox())!.height;
      expect(Math.abs(afterHeight - closedHeight), `the closed row height changed from ${closedHeight} to ${afterHeight} after the late answer`).toBeLessThan(1);
      expect(runRequests).toBe(1);
    } finally { await fresh.close(); }
  });

  await test.step("reduced motion changes the boundaries at once, and a scrolled card keeps its place when resized", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
    let releaseImage!: () => void;
    const imageGate = new Promise<void>(resolve => { releaseImage = resolve; });
    await page.route(url => url.toString().includes("chart.png"), async route => { await imageGate; await route.continue(); });
    await open(page, runtime, "?task=T111&agent=1");
    const head = page.locator("[data-turn-work-head]").first();
    if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
    await settleMotion(page, page.locator("aside[data-reader-mode]"));
    const row = page.locator('[data-flow-row="report:request-R3"]');
    await row.evaluate(element => {
      const area = element.closest("[data-reader-content]")!, box = area.getBoundingClientRect();
      area.scrollTop += element.getBoundingClientRect().top - box.top - 180;
    });
    await row.locator('[data-turn-open="report"]').click();
    await expect(row.locator("img")).toBeVisible();
    await settleMotion(page, row);
    const jumped = await observeBoundary(page, { kind: "row", key: "report:request-R3" }, async () => { releaseImage(); }, 600);
    expectGlide(jumped, "History work row with reduced motion", { moving: false });

    const taskView = await syntheticTask(page, runtime.origin, "T999", SHORT_TITLE);
    let releaseTask!: () => void;
    const taskGate = new Promise<void>(resolve => { releaseTask = resolve; });
    await page.route(url => url.pathname === "/api/task/view" && url.searchParams.get("task") === "T999", async route => {
      await taskGate;
      await route.fulfill({ json: taskView });
    });
    await page.goto(`${runtime.origin}/?task=T111&agent=1`);
    await openAbout(page.locator("aside[data-reader-mode]"));
    const localReference = page.locator('[data-task-reference="T999"]').first();
    await localReference.hover();
    const localCard = page.locator("[data-badge-card]");
    await expect(localCard).toBeVisible();
    await page.waitForTimeout(220);
    await settleMotion(page, localCard);
    const cardJumped = await observeBoundary(page, { kind: "card", key: "T999" }, async () => { releaseTask(); }, 600);
    expectGlide(cardJumped, "task reference card with reduced motion", { moving: false });
    await expect(localCard).toContainText(SHORT_TITLE);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.mouse.move(20, 20);

    // The long card scrolls; changing the height it is given must keep what was read where it was and leave it on screen.
    const longPage = await page.context().newPage();
    try {
      await longPage.setViewportSize({ width: 1440, height: 900 });
      const longView = await syntheticTask(longPage, runtime.origin, "T999", LONG_TITLE);
      await longPage.route(url => url.pathname === "/api/task/view" && url.searchParams.get("task") === "T999", async route => {
        await route.fulfill({ json: longView });
      });
      await longPage.goto(`${runtime.origin}/?task=T111&agent=1`);
      await openAbout(longPage.locator("aside[data-reader-mode]"));
      const longReference = longPage.locator('[data-task-reference="T999"]').first();
      await longReference.hover();
      const longCard = longPage.locator("[data-badge-card]");
      await expect(longCard).toBeVisible();
      await settleMotion(longPage, longCard);
      const scrollable = await longCard.evaluate(element => ({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }));
      expect(scrollable.scrollHeight - scrollable.clientHeight, "the long title should make the card scrollable").toBeGreaterThan(100);
      const box = (await longCard.boundingBox())!;
      await longPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await longPage.mouse.wheel(0, 300);
      await expect.poll(() => longCard.evaluate(element => element.scrollTop), "the card should scroll with the wheel").toBeGreaterThan(50);
      const scrolled = await longCard.evaluate(element => element.scrollTop);
      await longPage.setViewportSize({ width: 1440, height: 700 });
      await longPage.waitForTimeout(250);
      const resizedBox = (await longCard.boundingBox())!;
      expect(resizedBox.x).toBeGreaterThanOrEqual(8);
      expect(resizedBox.y).toBeGreaterThanOrEqual(8);
      expect(resizedBox.x + resizedBox.width).toBeLessThanOrEqual(1440 - 8);
      expect(resizedBox.y + resizedBox.height).toBeLessThanOrEqual(700 - 8);
      const afterResize = await longCard.evaluate(element => element.scrollTop);
      expect(Math.abs(afterResize - scrolled), `resizing the card jumped its scroll position from ${scrolled} to ${afterResize}`).toBeLessThan(1);
      await longPage.setViewportSize({ width: 1440, height: 900 });
      await longPage.waitForTimeout(200);
      const afterRestore = await longCard.evaluate(element => element.scrollTop);
      expect(Math.abs(afterRestore - scrolled), `restoring the size jumped the scroll position from ${scrolled} to ${afterRestore}`).toBeLessThan(1);
      await longCard.evaluate(element => { element.scrollTop = element.scrollHeight; });
      const openAction = longCard.locator("[data-task-card-open]");
      await expect(openAction).toBeVisible();
      const hitInside = await openAction.evaluate(button => {
        const hitBox = button.getBoundingClientRect(), dialog = button.closest("[data-badge-card]")!;
        const hit = document.elementFromPoint(hitBox.left + hitBox.width / 2, hitBox.top + hitBox.height / 2);
        return !!hit && dialog.contains(hit) && (hit === button || button.contains(hit));
      });
      expect(hitInside, "the Open action should stay pressable after scrolling and resizing the card").toBe(true);
    } finally { await longPage.close(); }
  });
});
