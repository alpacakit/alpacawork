import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, pressFileRow } from "./fixtures.ts";
import { taskFolder } from "./fixture/task-state.ts";

const special = '---\nname: "<img src=x onerror=alert(1)>"\nnumber: 007\ndescription: |\n  first line\n  last line\n---\n# Body after YAML\n[Next](other.md)\n![Pixel](pixel.png)\n\n```diff\n+kept diff\n```\n';
function prepare(root: string) {
  const folder = taskFolder(root, "T111");
  mkdirSync(join(folder, "notes"), { recursive: true });
  writeFileSync(join(folder, "notes", "safe.md"), special);
  writeFileSync(join(folder, "notes", "other.md"), "# Linked file\n");
  writeFileSync(join(folder, "notes", "pixel.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9vRhcAAAAASUVORK5CYII=", "base64"));
}
test.use({ isolated: true, runtimePrepare: async ({}, use) => { await use(prepare); } });

test("a file's metadata shows its values literally, and its body keeps relative links, images and diffs", async ({ page, runtime }) => {
  await pressFileRow(page, runtime, "T111", "notes/safe.md", "&agent=1");
  const table = page.getByRole("table", {name:"YAML metadata"});
  await expect(table).toContainText("<img src=x onerror=alert(1)>");
  await expect(table).toContainText("007");
  await expect(table.locator("img")).toHaveCount(0);
  await expect(page.getByRole("heading",{name:"Body after YAML"})).toBeVisible();
  await expect(page.getByRole("img",{name:"Pixel"})).toBeVisible();
  await expect(page.locator("[data-diff-code]")).toBeVisible();
  await page.getByRole("link",{name:"Next",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Linked file"})).toBeVisible();

});
