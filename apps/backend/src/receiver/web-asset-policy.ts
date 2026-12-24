import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

export const WEB_ASSET_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
};

export const MERMAID_FRAME = "/mermaid-frame.html";
/** Explains a blank screen in a browser too old for the bundle; it sits outside `/assets/`, so it is not content-hashed. */
export const BROWSER_CHECK = "/browser-check.js";
/** Gives the page its theme before it is first painted; outside `/assets/` like `BROWSER_CHECK`. */
export const THEME_START = "/theme-start.js";
export const WEB_ASSET_FOLDERS = ["assets", "icons"] as const;
export const WEB_ASSET_ROOT_PATHS = [MERMAID_FRAME, BROWSER_CHECK, THEME_START] as const;

export type WebAssetEncoding = "br" | "gzip";
export const WEB_ASSET_ENCODINGS = [["br", ".br"], ["gzip", ".gz"]] as const satisfies readonly (readonly [WebAssetEncoding, string])[];

export const isCompressibleWebAsset = (type: string) =>
  type.startsWith("text/") || type === "image/svg+xml; charset=utf-8" || type === "application/manifest+json; charset=utf-8";

export function compressWebAsset(encoding: WebAssetEncoding, bytes: Buffer): Buffer {
  if (encoding === "br") {
    return brotliCompressSync(bytes, { params: {
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_QUALITY]: 5,
    } });
  }
  return gzipSync(bytes);
}

export type WebAssetFile = {
  readonly pathname: string;
  readonly file: string;
  readonly type: string;
};

/** Enumerates every packaged static file in `directory` that serve exposes. */
export function listWebAssetFiles(directory: string): WebAssetFile[] {
  const files: WebAssetFile[] = [];
  const push = (pathname: string, file: string) => {
    const type = WEB_ASSET_TYPES[extname(file)];
    if (type) files.push({ pathname, file, type });
  };
  for (const folder of WEB_ASSET_FOLDERS) {
    let entries;
    try { entries = readdirSync(join(directory, folder), { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; continue; }
    for (const entry of entries) if (entry.isFile()) push(`/${folder}/${entry.name}`, join(directory, folder, entry.name));
  }
  for (const pathname of WEB_ASSET_ROOT_PATHS) {
    const file = join(directory, pathname.slice(1));
    try { if (statSync(file).isFile()) push(pathname, file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return files;
}

/** Pre-compresses every compressible static web asset in `directory` alongside its raw file. */
export function precompressWebAssets(directory: string): void {
  for (const { file, type } of listWebAssetFiles(directory)) {
    if (!isCompressibleWebAsset(type)) continue;
    const bytes = readFileSync(file);
    for (const [encoding, suffix] of WEB_ASSET_ENCODINGS) {
      writeFileSync(file + suffix, compressWebAsset(encoding, bytes));
    }
  }
}
