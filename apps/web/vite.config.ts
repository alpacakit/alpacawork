import { defineConfig, mergeConfig, type UserConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { devPerformance } from './dev/performance-plugin.ts';
import { thirdPartyRecord } from '../../scripts/third-party-record.ts';

/** Pre-compress static web assets at build time so serve streams them from disk without caching buffers in memory. */
const COMPRESSIBLE_EXTENSIONS = new Set([".html", ".js", ".css", ".svg", ".webmanifest"]);
const precompressAssets = {
  name: "precompress-assets",
  apply: "build" as const,
  closeBundle() {
    const publicDir = fileURLToPath(new URL("../backend/public", import.meta.url));
    const files: string[] = [];
    for (const folder of ["assets", "icons"]) {
      const dir = join(publicDir, folder);
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; continue; }
      for (const entry of entries) if (entry.isFile()) files.push(join(dir, entry.name));
    }
    for (const name of ["mermaid-frame.html", "browser-check.js"]) {
      const file = join(publicDir, name);
      try { if (statSync(file).isFile()) files.push(file); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    for (const file of files) {
      if (!COMPRESSIBLE_EXTENSIONS.has(extname(file))) continue;
      const bytes = readFileSync(file);
      writeFileSync(`${file}.br`, brotliCompressSync(bytes, { params: {
        [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
        [constants.BROTLI_PARAM_QUALITY]: 5,
      } }));
      writeFileSync(`${file}.gz`, gzipSync(bytes));
    }
  },
};

/** The CSS ground is also the source for the browser's launch and chrome colours. */
const pwaColors = {
  name: "pwa-colors",
  apply: "build" as const,
  closeBundle() {
    const css = readFileSync(fileURLToPath(new URL("./src/styles/tokens.css", import.meta.url)), "utf8");
    const backgrounds = [...css.matchAll(/--bg:\s*(#[0-9a-fA-F]{6})\s*;/g)].map(match => match[1]!.toLowerCase());
    if (backgrounds.length !== 2) throw new Error("Expected light and dark --bg colours in styles/tokens.css");
    writeFileSync(fileURLToPath(new URL("../backend/public/pwa-colors.json", import.meta.url)),
      JSON.stringify({ light: backgrounds[0], dark: backgrounds[1] }));
  },
};

/** The version this page is built as: the app's own (root package.json), drawn at the foot of settings. */
const appVersion = JSON.parse(readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8")).version as string;

export function webConfig(optimized = true): UserConfig {
  const thirdParty = thirdPartyRecord({
    app: new URL('.', import.meta.url),
    packages: ['tailwindcss'],
    assets: [{
      name: 'Codex agent mark (lobe-icons)',
      version: '1.106.0',
      license: 'MIT',
      author: 'LobeHub',
      repository: 'https://github.com/lobehub/lobe-icons',
      texts: [{ file: 'LICENSE', text: readFileSync(new URL('./licenses/lobe-icons.txt', import.meta.url), 'utf8').trim() }],
    }, {
      name: 'Pi agent marks',
      version: '7a534dd19c631df1e8788f807d61423406e9aa50',
      license: 'MIT',
      author: 'Earendil Inc.',
      repository: 'https://github.com/earendil-works/pi',
      texts: [{ file: 'LICENSE', text: readFileSync(new URL('./licenses/pi.txt', import.meta.url), 'utf8').trim() }],
    }, {
      name: 'OpenCode agent mark',
      version: '43a85e81ee284745b61c3866439eff722b2dd673',
      license: 'MIT',
      author: 'opencode',
      repository: 'https://github.com/anomalyco/opencode',
      texts: [{ file: 'LICENSE', text: readFileSync(new URL('./licenses/opencode.txt', import.meta.url), 'utf8').trim() }],
    }, {
      // The npm package declares MIT but ships neither a license file nor an author; the text is the repository's LICENSE at v5.22.0.
      name: '@event-calendar/core',
      version: '5.22.0',
      license: 'MIT',
      author: 'vkurko',
      repository: 'https://github.com/vkurko/calendar',
      texts: [{ file: 'LICENSE', text: readFileSync(new URL('./licenses/event-calendar.txt', import.meta.url), 'utf8').trim() }],
    }],
  });
  return {
  // Force React's optimized conditions even when invoked from a development shell.
  define: { __APP_VERSION__: JSON.stringify(appVersion), ...optimized ? { 'process.env.NODE_ENV': JSON.stringify('production') } : {} },
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [devPerformance(), react(), tailwind(), pwaColors, precompressAssets, thirdParty.plugin],
  resolve: { alias: [
    { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
  ] },
  worker: { format: "es", plugins: () => [thirdParty.worker] },
  build: { rolldownOptions: { output: { entryFileNames: 'assets/[name]-[hash].js',
    // zod with its setting (src/zod-jitless.ts) in one chunk, which runs before every chunk importing zod.
    codeSplitting: { groups: [{ name: 'zod', test: /[\\/]node_modules[\\/]zod[\\/]|[\\/]src[\\/]zod-jitless\.ts$/ }] } }, input: { app: fileURLToPath(new URL("./index.html", import.meta.url)), mermaidFrame: fileURLToPath(new URL("./mermaid-frame.html", import.meta.url)) } }, manifest: "asset-manifest.json", outDir: "../backend/public", emptyOutDir: true,
  },
}; }
export default defineConfig(({ command, mode }) => {
  const config = webConfig(command === 'build');
  // Keep the existing explicit lab build used by e2e/perf. Release scripts pin --mode production;
  // diagnostic uses its separate config, so neither release edition can select this experiment.
  return mode === 'profiling' ? mergeConfig(config, { resolve: { alias: [{ find: /^react-dom\/client$/, replacement: 'react-dom/profiling' }] },
    build: { minify: false } }) : config;
});
