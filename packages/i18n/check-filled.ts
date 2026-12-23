// Fails when any catalog entry is empty. The extractor writes every new key as
// "" in every language, so this is how `pnpm i18n:check` finds text that no
// person has written yet in a supported language. It also fails when a language
// drops or renames a {{value}} of the English text, which would hide that value
// from the reader. See packages/i18n/README.md.
import { readFileSync, readdirSync } from "node:fs";
import config from "./i18next.config.ts";

type Catalog = { [key: string]: string | Catalog };

function entries(catalog: Catalog, prefix = ""): [string, string][] {
  return Object.entries(catalog).flatMap(([key, value]) =>
    typeof value === "string" ? [[prefix + key, value] as [string, string]] : entries(value, `${prefix}${key}.`),
  );
}

const placeholders = (text: string) =>
  [...new Set([...text.matchAll(/\{\{\s*([^\s,}]+)/g)].map(match => match[1]))].sort().join(", ");

const read = (locale: string, file: string) =>
  entries(JSON.parse(readFileSync(new URL(`./src/locales/${locale}/${file}`, import.meta.url), "utf8")) as Catalog);

let failed = false;
const report = (message: string) => {
  console.error(message);
  failed = true;
};
for (const locale of config.locales) {
  for (const file of readdirSync(new URL(`./src/locales/${locale}/`, import.meta.url)).filter(file => file.endsWith(".json"))) {
    const english = new Map(read("en", file));
    for (const [key, text] of read(locale, file)) {
      const source = english.get(key);
      if (text === "") report(`${locale}/${file}: empty ${key}`);
      else if (source && placeholders(source) !== placeholders(text))
        report(`${locale}/${file}: ${key} has values "${placeholders(text)}", English has "${placeholders(source)}"`);
    }
  }
}
if (failed) process.exit(1);
