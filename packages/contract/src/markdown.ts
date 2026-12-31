import { fenceKind, fileKind, galleryFenceKinds, inGallery, type GalleryFenceKind } from "./markdown-embeds.js";
import { parseBlocks, type Block, type FenceMedium } from "./markdown-blocks.js";
import { inlineLinks } from "./markdown-links.js";

export * from "./markdown-html.js";
export { everyBlock, type Block, type FenceMedium, type ListBlock } from "./markdown-blocks.js";

/** The Markdown line loop, producing blocks instead of HTML. */
export const parseMarkdown = (text: string): Block[] => parseBlocks(text, { inline: words => words }).blocks;

/** Each occurrence keeps its own identity, including invalid file references and repeated diagrams. */
type FileMedium<Kind extends "file" | "link"> = { kind: Kind; occurrence: number; path: string; alt: string };
export type MarkdownMedium =
  | FileMedium<"file"> | FileMedium<"link">
  | FenceMedium;
export type InlineContent = { text: string; media: { at: number; medium: MarkdownMedium }[] };
export type MarkdownBlock = Block<InlineContent>;
export const markdownMediumId = (key: string, medium: MarkdownMedium) => JSON.stringify(
  medium.kind === "file" ? [key, medium.occurrence] : [key, medium.kind, medium.occurrence]);

/** Slide identity for media inside an embedded deliverable frame (`![caption](deliverable:...)`). */
export const deliverableMediumId = (key: string, occurrence: number, slideIndex = 0) =>
  JSON.stringify([key, "deliverable", occurrence, slideIndex]);

/** Parses a deliverable slide identity produced by `deliverableMediumId`, or null for any other value. */
export function parseDeliverableMediumId(value: string): { key: string; occurrence: number; slideIndex: number } | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length !== 4) return null;
    const [key, kind, occurrence, slideIndex] = parsed;
    if (typeof key !== "string" || !key || kind !== "deliverable") return null;
    if (typeof occurrence !== "number" || !Number.isSafeInteger(occurrence) || occurrence < 0) return null;
    if (typeof slideIndex !== "number" || !Number.isSafeInteger(slideIndex) || slideIndex < 0) return null;
    return { key, occurrence, slideIndex };
  } catch { return null; }
}

/** The URL accepts embedded file, media link, fenced gallery, and deliverable slide media identities. */
export function isMarkdownMediumId(value: string): boolean {
  if (parseDeliverableMediumId(value)) return true;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string" || !parsed[0]) return false;
    const occurrence: unknown = parsed.length === 2 ? parsed[1]
      : parsed.length === 3 && (parsed[1] === "link" || (galleryFenceKinds as unknown[]).includes(parsed[1])) ? parsed[2] : null;
    return typeof occurrence === "number" && Number.isSafeInteger(occurrence) && occurrence >= 0;
  } catch { return false; }
}

/** The sole inventory for both the renderer and galleries. Link and embed occurrences have independent URL identities.
 * Inline offsets survive emphasis/code splitting, so duplicate links never depend on a DOM search or their labels. */
export function markdownDocument(text: string): { blocks: MarkdownBlock[]; media: MarkdownMedium[] } {
  const media: MarkdownMedium[] = [];
  let files = 0, links = 0;
  let lineMedia: InlineContent["media"] = [];
  const counts = new Map<GalleryFenceKind, number>();
  const onLine = (text: string) => {
    // Count the original line before headings/lists/tables strip their marks. This keeps the writer's
    // existing image-only numbering even for a malformed table or an invalid/unrendered reference.
    lineMedia = [];
    inlineLinks(text).forEach(({ at, image, label, href }) => {
      if (!image) {
        const kind = fileKind(href);
        // The inline scanner can stop at the inner image of a linked thumbnail.
        if (label.startsWith("![") || !kind || !inGallery(kind)) return;
      }
      const medium: MarkdownMedium = {
        kind: image ? "file" : "link", occurrence: image ? files++ : links++, alt: label, path: href,
      };
      media.push(medium);
      lineMedia.push({ at, medium });
    });
  };
  const inline = (text: string, at: number): InlineContent => ({
    text, media: lineMedia.filter(item => item.at >= at && item.at < at + text.length).map(item => ({ ...item, at: item.at - at })),
  });
  const { blocks } = parseBlocks(text, { inline, onLine, onCode(block) {
    const kind = fenceKind(block.language);
    if (!kind || !inGallery(kind)) return;
    const occurrence = counts.get(kind) ?? 0;
    counts.set(kind, occurrence + 1);
    media.push(block.medium = { kind, occurrence, source: block.text });
  } });
  return { blocks, media };
}

/** Original Markdown, ending only at one of the renderer's complete blocks. A first oversized block stays whole. */
export function markdownHead(text: string, limit = 600): string {
  const { ends } = parseBlocks(text, { inline: () => null });
  let end = ends[0] ?? text.length;
  for (const next of ends.slice(1)) { if (next > limit) break; end = next; }
  return text.slice(0, end);
}
