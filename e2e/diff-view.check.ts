import type { Locator, Page } from "@playwright/test";
import { commandPost } from "./command-post.ts";
import { test, expect, open, openAbout } from "./fixtures.ts";
import { SAMPLE_PROJECT } from "./fixture/sample.ts";

test.use({ isolated: true });

// Both files start at line 1, so their rows can be painted (diff-policy.ts).
const TS = [
  "diff --git a/src/greeting.ts b/src/greeting.ts", "--- a/src/greeting.ts", "+++ b/src/greeting.ts", "@@ -1,4 +1,4 @@",
  " export function greet(name: string): string {", "-  const label = \"こんにちは\";", "-  return label + name;",
  "+  const label = \"こんばんは\";", "+  return `${label}、${name}さん`;", " }",
  "diff --git a/src/Card.tsx b/src/Card.tsx", "--- a/src/Card.tsx", "+++ b/src/Card.tsx", "@@ -1,6 +1,6 @@",
  " type Props = { title: string };", " export const Card = ({ title }: Props) => (", "-  <section className=\"card\">",
  "-    <h2>{title}</h2>", "+  <section className=\"card active\">", "+    <h2 aria-label=\"見出し\">{title.toUpperCase()}</h2>",
  "   </section>", " );"].join("\n");
// A new Markdown file in Japanese with a line longer than a phone's width.
const MD = [
  "diff --git a/docs/steps.md b/docs/steps.md", "new file mode 100644", "--- /dev/null", "+++ b/docs/steps.md", "@@ -0,0 +1,4 @@",
  "+# 手順", "+", "+- 分けるなら、成果物の種類だけで区切らず、必要な入力と共通の前提があれば、他の担当の内部を全部追わずに判断・制作・検証できる責務を目安にする。",
  "+- `pnpm test:quick` を実行する。"].join("\n");
// A hunk from the middle of a file shows its starting line.
const MIDDLE = ["diff --git a/src/comment.ts b/src/comment.ts", "--- a/src/comment.ts", "+++ b/src/comment.ts", "@@ -5,3 +5,3 @@",
  "  * hidden context 3", "-const message = \"old\";", "+const message = \"new\";", "  * hidden context 4"].join("\n");
const LINES = "-  retries: 2,\n\n+  retries: 4,\n+\nplain line\n context with a space";
const BODY = [
  ["diff", TS], ["patch", MD], ["diff", MIDDLE], ["patch", LINES],
].map(([language, text]) => "```" + language + "\n" + text + "\n```").join("\n\n");
const RUNTIME = /diff[.-](worker|runtime)|shiki|@pierre/;

async function diffTask(page: Page, origin: string, body = BODY) {
  // Large reader samples use a workspace field; app-provided field definitions are fixed.
  const field = "diff_sample";
  const defined = await commandPost(page.request, `${origin}/api/commands/field/set`,
    { data: { field, title: "Diff sample", type: "text", maxChars: body.length } });
  expect(defined.ok(), await defined.text()).toBe(true);
  const project = await (await page.request.get(`${origin}/api/commands/task/get?task=${SAMPLE_PROJECT.id}`)).json();
  const schema = await (await page.request.get(`${origin}/api/commands/field/get?task=${SAMPLE_PROJECT.id}`)).json();
  const used = await commandPost(page.request, `${origin}/api/commands/field/use`, { data: { task: SAMPLE_PROJECT.id,
    fields: [...new Set([...schema.fields, field])], expectedTaskHash: project.task.hash } });
  expect(used.ok(), await used.text()).toBe(true);
  const made = await commandPost(page.request, `${origin}/api/commands/task/new`, { data: { parent: SAMPLE_PROJECT.id, title: "Diff view", values: { [field]: body } } });
  expect(made.ok(), await made.text()).toBe(true);
  return (await made.json()).task.id as string;
}
async function overview(page: Page) {
  const reader = page.locator("aside[data-reader-mode]");
  await openAbout(reader);
  const about = page.locator("[data-task-about]:visible").first();
  await expect(about.locator("[data-code-block]")).toHaveCount(4);
  return about;
}
const PAINTED = "[data-line] [style*='--code-light']";
const code = (block: Locator) => block.locator("[data-diff-code]");

/** Layout as seen by the reader, including whether syntax colours changed where the text wraps. */
function shape(block: Locator) {
  return block.locator("[data-line]").evaluateAll(rows => rows.map(row => {
    const text = row.lastElementChild!;
    const range = row.ownerDocument.createRange();
    range.selectNodeContents(text);
    const bands = [...range.getClientRects()].filter(rect => rect.width).map(rect => Math.round(rect.top - row.getBoundingClientRect().top));
    return { text: text.textContent, height: row.getBoundingClientRect().height, bands: [...new Set(bands)] };
  }));
}

/**
 * Every word and painted letter's colour against the ground it is read on (its band's or row's, the frame's, the page's), in
 * sRGB through a canvas (a computed colour may be OKLCH), with the colour it should show in the applied theme: a painted
 * letter's is the diff's (--code-light, --code-dark), a +/- is its row's hue, a band's words and a quiet row their own.
 */
function letters(block: Locator) {
  return block.evaluate((frame: HTMLElement) => {
    const doc = frame.ownerDocument, view = doc.defaultView!;
    const canvas = doc.createElement("canvas"); canvas.width = canvas.height = 1;
    const paint = canvas.getContext("2d", { willReadFrequently: true })!;
    // A colour as shown over what lies under it (a ground may be see-through: a band is a tint of ink).
    const srgb = (...colours: string[]) => { paint.clearRect(0, 0, 1, 1); for (const colour of colours) { paint.fillStyle = colour; paint.fillRect(0, 0, 1, 1); } return [...paint.getImageData(0, 0, 1, 1).data.slice(0, 3)]; };
    const lum = (c: number[]) => c.map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4).reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i]!, 0);
    const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + .05) / (y! + .05); };
    const dark = doc.documentElement.dataset.theme === "dark";
    // Down to the page: a frame's ground may be see-through too, so what it is read on is the whole stack.
    const grounds = (element: Element) => {
      const under: string[] = [];
      for (let at: Element | null = element; at; at = at.parentElement) under.unshift(view.getComputedStyle(at).backgroundColor);
      return under;
    };
    // Every element holding a word of its own: a band's pieces, a quiet row, a +/- or a painted run.
    const words = [...frame.querySelectorAll<HTMLElement>("[data-diff-file-head] *, [data-line-band] *, [data-line] span")]
      .filter(element => [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent!.trim()));
    return words.map(span => {
      const ground = srgb(...grounds(span));
      const shown = srgb(...grounds(span), view.getComputedStyle(span).color);
      const given = span.style.getPropertyValue(dark ? "--code-dark" : "--code-light");
      const meant = given ? srgb(given) : shown;
      return { kind: span.closest<HTMLElement>("[data-line]")?.dataset.line ?? "band", text: span.textContent, contrast: ratio(shown, ground), shown: shown.join(), meant: meant.join(),
        weight: view.getComputedStyle(span).fontWeight, style: view.getComputedStyle(span).fontStyle };
    });
  });
}

async function expectCopiedRows(page: Page, block: Locator, expected: string) {
  await block.scrollIntoViewIfNeeded();
  const selected = await block.locator("[data-line]").evaluateAll(rows => {
    const first = rows[0]!.lastElementChild!, last = rows.at(-1)!.lastElementChild!;
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(last, last.childNodes.length);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
  expect(selected).toBe(expected);
  await page.keyboard.press("ControlOrMeta+C");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
}

test("closed diff and patch fences keep headings fixed, show readable rows, and copy the original patch", async ({ page, context, runtime }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1680, height: 900 });
  const asked: string[] = [];
  page.on("request", request => { if (RUNTIME.test(request.url())) asked.push(request.url()); });
  await open(page, runtime, "?agent=1&theme=light");
  expect(asked).toEqual([]);

  const task = await diffTask(page, runtime.origin);
  const url = `?agent=1&task=${task}`;
  await page.route(RUNTIME, route => route.abort());
  await open(page, runtime, url + "&theme=light");
  const blocks = (await overview(page)).locator("[data-code-block]");
  const typescript = blocks.nth(0), markdown = blocks.nth(1);
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  await expect(typescript.locator("[data-diff-file-name]")).toHaveText(["greeting.ts", "Card.tsx"]);
  await expect(typescript.locator("[data-diff-file-stats]")).toHaveText(["+2 −2", "+2 −2"]);
  await expect(typescript.locator("[data-line=add]").first()).toContainText('const label = "こんばんは";');
  await expect(typescript.locator("[data-line-band]")).toHaveCount(0);
  await expect(blocks.nth(2).locator("[data-line-band]")).toContainText(/5/);
  await expect(markdown.locator("[data-line=raw]")).toContainText("new file mode 100644");
  await expect(typescript.locator(PAINTED)).toHaveCount(0);
  const unpainted = await shape(typescript);

  await page.unroute(RUNTIME);
  await open(page, runtime, url + "&theme=light");
  await overview(page);
  await expect(typescript.locator(PAINTED).first()).toBeAttached({ timeout: 20_000 });
  expect(await shape(typescript)).toEqual(unpainted);
  for (const { text, kind, contrast, shown, meant } of await letters(typescript)) {
    expect(contrast, `${text} (${kind})`).toBeGreaterThanOrEqual(4.5);
    expect(shown).toBe(meant);
  }
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await expectCopiedRows(page, code(blocks.nth(2)), MIDDLE.split("\n").slice(4).join("\n"));

  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, runtime, url + "&theme=dark");
  await overview(page);
  await markdown.scrollIntoViewIfNeeded();
  await expect(markdown.locator(PAINTED).first()).toBeAttached({ timeout: 20_000 });
  for (const { text, kind, contrast, shown, meant } of await letters(markdown)) {
    expect(contrast, `${text} (${kind})`).toBeGreaterThanOrEqual(4.5);
    expect(shown).toBe(meant);
  }
  const scroller = code(markdown);
  const header = markdown.locator("[data-diff-file-head]");
  const wrap = header.getByRole("button", { name: "Wrap lines" });
  const before = await header.boundingBox();
  expect(await scroller.evaluate(element => {
    element.scrollLeft = element.scrollWidth;
    return element.scrollLeft;
  })).toBeGreaterThan(0);
  expect(await header.boundingBox()).toEqual(before);
  await wrap.click();
  await expect(header.getByRole("button", { name: "Show lines unwrapped" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => scroller.evaluate(element => element.scrollWidth === element.clientWidth)).toBe(true);
  const heights = await markdown.locator("[data-line=add]").evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height));
  expect(heights[1]).toBe(heights[0]);
  expect(heights[2]).toBeGreaterThan(heights[0]!);

  const lines = blocks.nth(3);
  await expectCopiedRows(page, code(lines), LINES);
  expect(await lines.locator("[data-line=add]").last().evaluate(row => row.getBoundingClientRect().height)).toBeGreaterThan(0);
  await header.getByRole("button", { name: "Copy code" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(MD);
});
