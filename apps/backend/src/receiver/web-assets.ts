import { appRoot } from '../app-paths.js';
/** Only packaged build files are public. This never serves workspace/RAW paths. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import { WEB_BUILD_HEADER, WEB_BUILD_META } from '@alpacawork/contract/control';
import { offeredVoice } from '../voice.js';
import { savedLanguage, savedTheme } from './person-state.js';
import {
  MERMAID_FRAME,
  WEB_ASSET_ENCODINGS,
  WEB_ASSET_TYPES,
  compressWebAsset,
  isCompressibleWebAsset,
  listWebAssetFiles,
  type WebAssetEncoding,
} from './web-asset-policy.js';
const WEB_DIRECTORY = join(appRoot(import.meta.url), 'apps/backend/public');
/** The Service Worker is written with this build's files; the manifest uses the saved theme. */
const SERVICE_WORKER = "sw.js";
// Browser policy, independent of Mermaid grammar and diagram type. Only packaged JS can be fetched.
const MERMAID_CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'none'; media-src 'none'; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
/** The images every notification shows; serve inlines them into sw.js so showing one needs no network.
 * Chrome on Android shrinks an icon wider than 64dp (128px on a 2x screen) without smoothing, so this one stays
 * below that. */
const NOTIFICATION_IMAGES = { icon: "/icons/notification-120-x4.png", badge: "/icons/badge-96-x4.png" };
/** Placeholder in sw.js that serve replaces with `{ version, files, precache, images }` for the Service Worker. */
const BUILD_PLACEHOLDER = `/*__PWA_BUILD__*/{ version: "dev", files: [], precache: [], images: ${JSON.stringify(NOTIFICATION_IMAGES)} }`;
/** Vite names `/assets/` files by their content, so a browser may keep them for good. */
const IMMUTABLE = "max-age=31536000, immutable";
const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("base64url");
const entityTag = (bytes: Buffer) => `"${digest(bytes).slice(0, 27)}"`;
type DiskRepresentation = { readonly file: string; readonly tag: string };
type DiskAsset = DiskRepresentation & {
  readonly kind: 'disk';
  readonly type: string;
  readonly encoded?: Readonly<Record<WebAssetEncoding, DiskRepresentation>>;
};
type MemoryAsset = { readonly kind: 'memory'; readonly type: string; readonly bytes: Buffer; readonly tag: string };
type Asset = DiskAsset | MemoryAsset;
function readAssetFile(file: string): Buffer | undefined {
  try { return readFileSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
/** Honor explicit refusals and prefer Brotli when both encodings are equally acceptable. */
function preferredEncoding(header: string | undefined): WebAssetEncoding | undefined {
  const qualities = new Map<string, number>();
  for (const item of header?.split(',') ?? []) {
    const [coding, ...parameters] = item.trim().toLowerCase().split(';').map(part => part.trim());
    const quality = parameters.find(parameter => parameter.startsWith('q='))?.slice(2) ?? '1';
    qualities.set(coding!, /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(quality) ? Number(quality) : 0);
  }
  const qualityOf = (coding: WebAssetEncoding) => qualities.get(coding) ?? qualities.get('*') ?? 0;
  const preferred = qualityOf('br') >= qualityOf('gzip') ? 'br' : 'gzip';
  const quality = qualityOf(preferred);
  return quality > 0 && quality >= (qualities.get('identity') ?? 0) ? preferred : undefined;
}
/**
 * Serves packaged web assets from `directory`.
 * Built files in `directory` are assumed not to change while `serve` is running; restart `serve` after rebuilding.
 */
export function createWebAssets(root: string, directory = WEB_DIRECTORY) {
  // Exact build manifest avoids arbitrary path resolution or SPA fallback into private files.
  const assets = new Map<string, Asset>();
  let index: string | undefined;
  let manifest: Record<string, unknown> | undefined;
  let colors: { light: string; dark: string } | undefined;
  let version: string | undefined;
  const add = (pathname: string, file: string, type: string) => {
    const tag = entityTag(readFileSync(file));
    let encoded: Record<WebAssetEncoding, DiskRepresentation> | undefined;
    if (isCompressibleWebAsset(type)) {
      const pairs = {} as Record<WebAssetEncoding, DiskRepresentation>;
      for (const [coding, suffix] of WEB_ASSET_ENCODINGS) {
        const candidate = file + suffix;
        const bytes = readAssetFile(candidate);
        if (bytes === undefined) throw new Error(`Missing pre-compressed web asset: ${candidate}. Rebuild the browser application with pnpm build.`);
        pairs[coding] = { file: candidate, tag: entityTag(bytes) };
      }
      encoded = pairs;
    }
    assets.set(pathname, { kind: 'disk', file, type, tag, encoded });
  };
  try {
    index = readFileSync(join(directory, "index.html"), "utf8");
    manifest = JSON.parse(readFileSync(join(directory, "manifest.webmanifest"), "utf8"));
    colors = JSON.parse(readFileSync(join(directory, "pwa-colors.json"), "utf8"));
    for (const { pathname, file, type } of listWebAssetFiles(directory)) add(pathname, file, type);
    // Vite's static imports and explicit startup dependencies are the offline startup set. Dynamic imports remain in `files`, so the
    // worker caches them on first use without downloading every optional renderer at each upgrade.
    const build = (() => {
      try {
        return JSON.parse(readFileSync(join(directory, "asset-manifest.json"), "utf8")) as Record<string,
          { file: string; isEntry?: boolean; imports?: string[]; startup?: string[]; css?: string[]; assets?: string[] }>;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return null;
      }
    })();
    // A build without Vite metadata still serves its worker and keeps every known file.
    const precache = new Set(["/", ...[...assets.keys()].filter(path => !build || (!path.startsWith("/assets/") && path !== MERMAID_FRAME))]);
    const visited = new Set<string>();
    const keepEntry = (key: string) => {
      if (visited.has(key)) return;
      visited.add(key);
      const entry = build?.[key];
      if (!entry) throw new Error(`Missing Vite build entry: ${key}`);
      for (const file of [entry.file, ...entry.css ?? [], ...entry.assets ?? []]) {
        if (!assets.has("/" + file)) throw new Error(`Missing Vite startup asset: ${file}`);
        precache.add("/" + file);
      }
      for (const imported of [...entry.imports ?? [], ...entry.startup ?? []]) keepEntry(imported);
    };
    if (build) {
      if (!build["index.html"]?.isEntry) throw new Error("Missing Vite HTML entry: index.html");
      keepEntry("index.html");
    }
    // One identity covers the offline shell, its graph and the worker's storage policy.
    const kept = [...assets.keys()].sort();
    try {
      const source = readFileSync(join(directory, SERVICE_WORKER), "utf8");
      if (!source.includes(BUILD_PLACEHOLDER)) throw new Error(`${SERVICE_WORKER} has lost its build placeholder`);
      const startup = [...precache].sort();
      version = digest(JSON.stringify([index, manifest, colors, source, MERMAID_CSP, startup,
        kept.map(pathname => [pathname, assets.get(pathname)!.tag])])).slice(0, 16);
      const images = Object.fromEntries(Object.entries(NOTIFICATION_IMAGES).map(([name, pathname]) => {
        const image = assets.get(pathname);
        if (image?.kind !== 'disk') throw new Error(`Missing notification image: ${pathname}`);
        return [name, `data:${image.type};base64,${readFileSync(image.file).toString("base64")}`];
      }));
      const bytes = Buffer.from(source.replace(BUILD_PLACEHOLDER, () => JSON.stringify({ version, files: ["/", ...kept], precache: startup, images })));
      assets.set("/" + SERVICE_WORKER, { kind: 'memory', bytes, type: WEB_ASSET_TYPES[".js"]!, tag: entityTag(bytes) });
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  function serve(pathname: string, headers: IncomingHttpHeaders, response: ServerResponse): boolean {
    let asset = assets.get(pathname);
    const voice = pathname === '/' ? offeredVoice(root) : null;
    if (index && manifest && colors && (pathname === "/" || pathname === "/manifest.webmanifest")) {
      // The saved theme is the one choice that holds between visits, so the page starts in it: its first frame and the
      // window's bar take their colour from the document's first parse, and a browser can miss a later change of the bar.
      const saved = savedTheme(root);
      if (pathname === "/") {
        const savedLang = savedLanguage(root);
        const buildMeta = version ? `<meta name="${WEB_BUILD_META}" content="${version}">` : '';
        const voiceMeta = voice ? '<meta name="alpacawork-voice" content="enabled">' : '';
        const bytes = Buffer.from(index.replace('</head>', `${buildMeta}${voiceMeta}</head>`)
          .replace('<html lang="en"', `<html lang="${savedLang ?? 'en'}"`)
          .replace("__PWA_LANGUAGE__", savedLang ?? "auto")
          .replace("__PWA_THEME__", saved ?? "system").replaceAll("__PWA_LIGHT__", saved ? colors[saved] : colors.light)
          .replaceAll("__PWA_DARK__", saved ? colors[saved] : colors.dark));
        asset = { kind: 'memory', bytes, type: "text/html; charset=utf-8", tag: entityTag(bytes) };
      } else {
        // An installed app keeps these colours from its last update and paints Android's navigation bar with theme_color;
        // the page cannot change it at runtime.
        const color = saved === "dark" ? colors.dark : colors.light;
        const bytes = Buffer.from(JSON.stringify({ ...manifest, theme_color: color, background_color: color }));
        asset = { kind: 'memory', bytes, type: "application/manifest+json; charset=utf-8", tag: entityTag(bytes) };
      }
    }
    if (!asset) return false;
    // Serve packaged static files from disk (using build-time pre-compressed sidecars) without retaining buffers in memory.
    const compressible = isCompressibleWebAsset(asset.type);
    const encoding = compressible ? preferredEncoding(headers['accept-encoding']) : undefined;
    // Files outside `/assets/` may be kept but are checked each time; an unchanged one costs a 304.
    const ifNoneMatch = headers['if-none-match'];
    const matches = (tag: string) =>
      ifNoneMatch !== undefined && ifNoneMatch.split(",").some(item => item.trim().replace(/^W\//, "") === tag);
    let tag: string;
    let fresh: boolean;
    let body: Buffer | undefined;
    if (asset.kind === 'disk') {
      const representation = encoding ? asset.encoded![encoding] : asset;
      tag = representation.tag;
      fresh = matches(tag);
      if (!fresh) {
        body = readAssetFile(representation.file);
        if (body === undefined) return false;
      }
    } else {
      const bytes = encoding ? compressWebAsset(encoding, asset.bytes) : asset.bytes;
      tag = encoding ? entityTag(bytes) : asset.tag;
      fresh = matches(tag);
      if (!fresh) body = bytes;
    }
    response.writeHead(fresh ? 304 : 200, {
      "Content-Type": asset.type,
      "Cache-Control": pathname.startsWith("/assets/") ? IMMUTABLE : "no-cache",
      ETag: tag,
      ...(version ? { [WEB_BUILD_HEADER]: version } : {}),
      ...(compressible ? { Vary: 'Accept-Encoding' } : {}),
      ...(encoding ? { 'Content-Encoding': encoding } : {}),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": pathname === MERMAID_FRAME ? MERMAID_CSP :
        `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'${voice && voice.provider !== 'local' ? ` ${new URL(voice.endpoint).origin}` : ''}; img-src 'self' data:; media-src 'self'; frame-src 'self'; font-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    });
    response.end(body);
    return true;
  }
  return { build: version, serve };
}
