import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ControlStore } from "@alpacawork/db";
import { RunStore } from "@alpacawork/runs";
import { expect, open, openAbout, settleMotion, test } from "./fixtures.ts";
import { patchTask, taskFolder } from "./fixture/task-state.ts";

// A report whose full text has a picture below the first lines, and a task whose body names a deliverable: both fetch
// what fills the open row or card after it is already shown. What arrives late moves by the same motion, not in a snap.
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
const CHART = "iVBORw0KGgoAAAANSUhEUgAAAZAAAADICAIAAABJdyC1AAACrElEQVR4nO3UQQ3AIADAwDGFyEEisrDAjzS5U9BXx1z7Ayj4XwcA3DIsIMOwgAzDAjIMC8gwLCDDsIAMwwIyDAvIMCwgw7CADMMCMgwLyDAsIMOwgAzDAjIMC8gwLCDDsIAMwwIyDAvIMCwgw7CADMMC";
const DELIVERABLE = {
  latest: 4, deliverable: { id: "D7123", name: "Attributes and version comparison design", note: "" },
  version: { number: 4, based_on: 3, change: "Explains how to open changed items and read a partly saved diff.",
    created_at: "2026-12-19T14:13:00Z", source: "agent", turn: null },
  parts: [], preceding: 3, following: null, verdicts: [], addresses: [], run: null,
};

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
    });
  },
});

test("late content glides in a History work row and a reference card", async ({ page, runtime }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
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
  const picture = row.locator("img");
  await expect(picture).toBeVisible();
  await settleMotion(page, row);
  const nextTop = () => row.evaluate(element => element.nextElementSibling!.getBoundingClientRect().top);
  const before = await nextTop();
  const moving = page.evaluate(key => new Promise<number>(resolve => {
    const row = document.querySelector(`[data-flow-row="${key}"]`)!;
    const next = row.nextElementSibling!;
    const frame = () => {
      const running = row.querySelector("[data-disclosure-clip]")!.getAnimations().some(animation => animation.playState === "running");
      if (running) resolve(next.getBoundingClientRect().top); else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }), "report:request-R3");
  releaseImage();
  const during = await moving;
  await settleMotion(page, row);
  const after = await nextTop();
  expect(after - before).toBeGreaterThan(50);
  expect(during).toBeGreaterThanOrEqual(before - 0.5);
  expect(during).toBeLessThan(after - 5);

  let releaseDeliverable!: () => void;
  const deliverableGate = new Promise<void>(resolve => { releaseDeliverable = resolve; });
  await page.route(url => url.pathname.endsWith("/deliverable/get"), async route => {
    await deliverableGate; await route.fulfill({ json: DELIVERABLE });
  });
  await page.goto(`${runtime.origin}/?task=T113&agent=1`);
  await openAbout(page.locator("aside[data-reader-mode]"));
  const reference = page.locator("[data-deliverable-reference]").first();
  await expect(reference).toBeVisible();
  await reference.hover();
  const card = page.locator("[data-badge-card]");
  await expect(card).toBeVisible();
  const growing = page.evaluate(() => new Promise<{ running: number; transforms: string[]; clips: string[] }>(resolve => {
    const frame = () => {
      const card = document.querySelector<HTMLElement>("[data-badge-card]");
      const body = card?.firstElementChild as HTMLElement | null;
      if (!card || card.style.overflow !== "visible" || !body) { requestAnimationFrame(frame); return; }
      const running = body.getAnimations().filter(animation => animation.playState === "running");
      if (!running.length) { requestAnimationFrame(frame); return; }
      const frames = running.flatMap(animation => (animation.effect as KeyframeEffect | null)?.getKeyframes?.() ?? []);
      resolve({
        running: running.length,
        transforms: frames.map(frame => String(frame.transform ?? "")),
        clips: frames.map(frame => String(frame.clipPath ?? "")),
      });
    };
    requestAnimationFrame(frame);
  }));
  releaseDeliverable();
  const grown = await growing;
  expect(grown.running).toBeGreaterThan(0);
  expect(grown.transforms.some(value => value.includes("translate3d") && !value.includes("0px, 0px, 0px"))).toBe(true);
  expect(grown.clips.some(value => value.includes("inset("))).toBe(true);
  await settleMotion(page, card);
  await expect(card).toContainText("Attributes and version comparison design");
  await expect(card).toContainText("Open");
  await expect.poll(() => card.evaluate(element => element.style.overflow)).toBe("");
});
