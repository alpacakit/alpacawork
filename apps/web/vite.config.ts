import { defineConfig, mergeConfig, type UserConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { devPerformance } from './dev/performance-plugin.ts';
import { thirdPartyRecord } from '../../scripts/third-party-record.ts';
import { precompressWebAssets } from '../backend/src/receiver/web-asset-policy.ts';

/** Pre-compress static web assets at build time so serve streams them from disk without caching buffers in memory. */
const precompressAssets = {
  name: "precompress-assets",
  apply: "build" as const,
  closeBundle() {
    precompressWebAssets(fileURLToPath(new URL("../backend/public", import.meta.url)));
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

/**
 * Core screens loaded on demand rather than at startup, yet still expected to open after an offline reload.
 * Appended to `index.html`'s `startup` list in `asset-manifest.json` so the service worker precaches them in the
 * background (web-assets.ts) without adding `<script>` or `<link rel="modulepreload">` tags to `index.html`.
 */
const OFFLINE_SURFACES = [
  "src/features/analysis/AnalysisView.tsx",
  "src/features/analysis/Layers.tsx",
  "src/features/automations/AutomationsFace.tsx",
  "src/features/automations/AutomationWindow.tsx",
  "src/features/panels/SettingsDialog.tsx",
  "src/features/panels/DiagnosticsDialog.tsx",
  "src/features/panels/ProjectDialog.tsx",
  "src/features/forms/RunFormDialog.tsx",
  "src/features/checks/CheckCatalogPanel.tsx",
  "src/features/guide/Guide.tsx",
  "src/features/reader/ImageSliderDialog.tsx",
] as const;

const offlineSurfaces = (() => {
  let outDir = fileURLToPath(new URL("../backend/public", import.meta.url));
  return {
    name: "offline-surfaces",
    apply: "build" as const,
    configResolved(config: { root: string; build: { outDir: string } }) {
      outDir = new URL(config.build.outDir.endsWith("/") ? config.build.outDir : `${config.build.outDir}/`, `file://${config.root}/`).pathname;
    },
    closeBundle() {
      const path = `${outDir}asset-manifest.json`;
      const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, { startup?: string[] }>;
      const entry = manifest["index.html"];
      if (!entry) throw new Error("Missing index.html entry in asset-manifest.json");
      for (const key of OFFLINE_SURFACES) {
        if (!manifest[key]) throw new Error(`Missing offline surface entry in asset-manifest.json: ${key}`);
      }
      entry.startup = [...new Set([...(entry.startup ?? []), ...OFFLINE_SURFACES])];
      writeFileSync(path, JSON.stringify(manifest, null, 2));
    },
  };
})();

const appEntry = fileURLToPath(new URL("./index.html", import.meta.url));
const appMain = fileURLToPath(new URL("./src/main.tsx", import.meta.url));

/** True when `moduleId` is statically imported from the main app entry (never only behind a dynamic import). */
function isAppStartupModule(moduleId: string, getModuleInfo: (id: string) => { isEntry?: boolean; importers: readonly string[] } | null): boolean {
  const seen = new Set<string>();
  const stack = [moduleId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (id === appEntry || id === appMain) return true;
    const info = getModuleInfo(id);
    if (!info) continue;
    for (const importer of info.importers) stack.push(importer);
  }
  return false;
}

/** Partition statically required startup modules into a few balanced chunks so lazy surfaces do not shatter initial loads while V8 still compiles chunks in parallel. */
function startupChunkName(moduleId: string, getModuleInfo: (id: string) => { isEntry?: boolean; importers: readonly string[] } | null): string | null {
  if (moduleId === appEntry || moduleId === appMain) return null;
  const info = getModuleInfo(moduleId);
  if (!info || info.isEntry) return null;
  if (!isAppStartupModule(moduleId, getModuleInfo)) return null;
  if (/[\\/]node_modules[\\/]/.test(moduleId)) return "vendor";
  if (/[\\/]packages[\\/]/.test(moduleId)) return "packages";
  return "startup";
}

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
  plugins: [devPerformance(), react(), tailwind(), pwaColors, offlineSurfaces, precompressAssets, thirdParty.plugin],
  resolve: { alias: [
    { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
  ] },
  worker: { format: "es", plugins: () => [thirdParty.worker] },
  build: { rolldownOptions: { output: { entryFileNames: 'assets/[name]-[hash].js',
    // zod with its setting (src/zod-jitless.ts) in one chunk, which runs before every chunk importing zod.
    // Modules statically required by index.html are partitioned into balanced startup chunks (vendor, packages, startup)
    // so lazy surfaces do not shatter initial loading into dozens of tiny modulepreload chunks while V8 still parses in parallel.
    codeSplitting: { groups: [
      { name: 'zod', priority: 20, test: /[\\/]node_modules[\\/]zod[\\/]|[\\/]src[\\/]zod-jitless\.ts$/ },
      { debugName: 'startup', name: (moduleId, ctx) => startupChunkName(moduleId, (id) => ctx.getModuleInfo(id)), priority: 10, includeDependenciesRecursively: false },
    ] } }, input: { app: fileURLToPath(new URL("./index.html", import.meta.url)), mermaidFrame: fileURLToPath(new URL("./mermaid-frame.html", import.meta.url)) } }, manifest: "asset-manifest.json", outDir: "../backend/public", emptyOutDir: true,
  },
}; }
export default defineConfig(({ command, mode }) => {
  const config = webConfig(command === 'build');
  // Keep the existing explicit lab build used by e2e/perf. Release scripts pin --mode production;
  // diagnostic uses its separate config, so neither release edition can select this experiment.
  return mode === 'profiling' ? mergeConfig(config, { resolve: { alias: [{ find: /^react-dom\/client$/, replacement: 'react-dom/profiling' }] },
    build: { minify: false } }) : config;
});
