import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

/** The page's plain scripts, which run before or without the bundle. Files of `public/`, so the dev server serves them as they are. */
const BOOT_SCRIPTS = ["theme-start.js", "browser-check.js"] as const;
/** Their keys in Vite's manifest. */
export const BOOT_SCRIPT_ENTRIES = BOOT_SCRIPTS.map(name => `public/${name}`);

/**
 * Names the boot scripts by their content, like every other build file, so a browser that holds them starts without
 * asking the server: they stand before the first paint, so on a slow line each start waited one more round trip.
 */
export function hashedBootScripts(): Plugin {
  return {
    name: "hashed-boot-scripts",
    apply: "build",
    buildStart() {
      BOOT_SCRIPTS.forEach((name, at) => this.emitFile({ type: "asset", name, originalFileName: BOOT_SCRIPT_ENTRIES[at]!,
        source: readFileSync(new URL(`../public/${name}`, import.meta.url)) }));
    },
    transformIndexHtml: {
      order: "post",
      handler(html, { bundle, filename }) {
        if (!bundle || !filename.endsWith("/index.html")) return html;
        return BOOT_SCRIPTS.reduce((page, name, at) => {
          const file = Object.values(bundle).find(item => item.type === "asset" && item.originalFileNames.includes(BOOT_SCRIPT_ENTRIES[at]!));
          if (!file || !page.includes(`src="/${name}"`)) throw new Error(`index.html has lost its boot script: ${name}`);
          return page.replace(`src="/${name}"`, `src="/${file.fileName}"`);
        }, html);
      },
    },
  };
}
