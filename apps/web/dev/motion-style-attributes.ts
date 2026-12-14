import type { Plugin } from "vite";
import { STYLE_ATTRIBUTES_META, extractStyleAttributes } from "../src/lib/style-attributes.ts";

/**
 * Precompute styled attribute names for every emitted CSS asset and embed the map in built `index.html`
 * via `transformIndexHtml` so content-hashed JS chunks are never mutated after hashing.
 */
export function motionStyleAttributes(): Plugin {
  return {
    name: "motion-style-attributes",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, context) {
        if (!context.bundle || !context.filename.endsWith("/index.html")) return html;
        const byAsset: Record<string, string[]> = {};
        let cssCount = 0;
        for (const item of Object.values(context.bundle)) {
          if (item.type !== "asset" || !item.fileName.endsWith(".css")) continue;
          const css = typeof item.source === "string" ? item.source : new TextDecoder().decode(item.source);
          byAsset[item.fileName] = extractStyleAttributes(css);
          cssCount++;
        }
        if (cssCount === 0) return html;
        return {
          html,
          tags: [
            {
              tag: "meta",
              attrs: { name: STYLE_ATTRIBUTES_META, content: JSON.stringify(byAsset) },
              injectTo: "head",
            },
          ],
        };
      },
    },
  };
}
