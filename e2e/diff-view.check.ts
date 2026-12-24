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

test("closed diff and patch fences show their rows with and without highlighting, wrap, and copy the original patch", async ({ page, context, runtime }) => {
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

  await page.unroute(RUNTIME);
  await open(page, runtime, url + "&theme=light");
  await overview(page);
  await expect(typescript.locator(PAINTED).first()).toBeAttached({ timeout: 20_000 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await expectCopiedRows(page, code(blocks.nth(2)), MIDDLE.split("\n").slice(4).join("\n"));

  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, runtime, url + "&theme=dark");
  await overview(page);
  await markdown.scrollIntoViewIfNeeded();
  await expect(markdown.locator(PAINTED).first()).toBeAttached({ timeout: 20_000 });
  const scroller = code(markdown);
  const header = markdown.locator("[data-diff-file-head]");
  const wrap = header.getByRole("button", { name: "Wrap lines" });
  await wrap.click();
  await expect(header.getByRole("button", { name: "Show lines unwrapped" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => scroller.evaluate(element => element.scrollWidth === element.clientWidth)).toBe(true);

  const lines = blocks.nth(3);
  await expectCopiedRows(page, code(lines), LINES);
  await header.getByRole("button", { name: "Copy code" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(MD);
});
