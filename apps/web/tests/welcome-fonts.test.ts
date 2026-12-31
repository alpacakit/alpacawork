import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8");

test("the welcome's fonts hold every character of its words, in every language", () => {
  const holds = new Map([...read("../src/styles/fonts/welcome.css").matchAll(/font-family: "Welcome (\w+)";\s*font-weight: (\d+);[^}]*unicode-range: ([^;]+);/g)]
    .map(([, form, weight, range]) => [`${form} ${weight}`, new Set(range!.split(", ").map(code => String.fromCodePoint(parseInt(code.slice(2), 16))))]));
  for (const language of readdirSync(join(import.meta.dirname, "../../../packages/i18n/src/locales"))) {
    const { title, lead } = JSON.parse(read(`../../../packages/i18n/src/locales/${language}/tree.json`)).welcome as { title: string; lead: string };
    const form = language.startsWith("zh") ? "SC" : "JP";
    for (const [words, weight] of [[title, 900], [lead, 700]] as const)
      expect([...words].filter(letter => !holds.get(`${form} ${weight}`)!.has(letter)), `${language}: run scripts/welcome-fonts.ts`).toEqual([]);
  }
});
