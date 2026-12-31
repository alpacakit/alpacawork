import { fencedLines } from './markdown-blocks.js';
import { EMBEDS, fileKind, reportEmbeds, type ReportFileKind } from './markdown-embeds.js';
import { inlineLinkSpans, inlineLinks, type InlineLink } from './markdown-links.js';

export * from './markdown-links.js';

/** The one path rule for media in a report description. Existence is checked by the writer. */
function taskRelativePath(href: string): string | null {
  if (!href || href.startsWith('/') || href.includes('\\') || href.includes('\0') ||
      /^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
  const segments = href.split('/');
  return segments.every(segment => segment && segment !== '.' && segment !== '..') ? href : null;
}
/**
 * A reference a report may embed with ![purpose](path) (EMBEDS: an image, video, audio, diff or HTML page): its Task-relative path and
 * the kind the writer checks and the screen draws it as. Null for a path outside the Task folder or a file no embed.
 */
export function reportEmbed(href: string): { path: string; kind: ReportFileKind } | null {
  const path = taskRelativePath(href), kind = path ? fileKind(path) : null;
  return path && kind && reportEmbeds(kind) ? { path, kind } : null;
}

/** Explicit Markdown links outside fenced and inline code, shared by writers and readers. */
export function markdownLinks(text: string): Omit<InlineLink, 'at'>[] {
  const fences = fencedLines(text);
  return text.split('\n').flatMap((line, i) => fences[i] ? [] : inlineLinks(line));
}

/** Includes invalid paths so the writer can reject them, rather than silently ignoring media. */
export function reportMediaReferences(description: string): { alt: string; path: string }[] {
  return markdownLinks(description).filter(link => link.image && !link.href.startsWith(EMBEDS.deliverable.written.scheme)).map(link => ({ alt: link.label, path: link.href }));
}

export type DeliverableReference = { id: string; version?: number; against?: number; part?: string; show?: 'whole' | 'change' | 'compare' };

export function deliverableReference(href: string): DeliverableReference | null {
  const match = /^deliverable:(D[1-9]\d*)(?:@([1-9]\d*)(?:\.\.([1-9]\d*))?)?(?:#([^\s()<>\[\]#@=:,]+?))?(?:\?show=(whole|change|compare))?$/.exec(href);
  if (!match) return null;
  const [, id, first, last, part, show] = match;
  if (![id!.slice(1), first, last].every(n => !n || Number.isSafeInteger(Number(n)))) return null;
  return { id: id!, version: last || first ? Number(last ?? first) : undefined,
    against: last ? Number(first) : undefined, part, show: last ? 'compare' : show as DeliverableReference['show'] };
}

/** Rewrite just the destination of each real Markdown reference, preserving its label, angle brackets, title and source. */
export function mapDeliverableLinks(text: string, rewrite: (href: string, image: boolean) => string): string {
  if (!text.includes(EMBEDS.deliverable.written.scheme)) return text;
  const fences = fencedLines(text);
  return text.split('\n').map((line, i) => {
    if (fences[i]) return line;
    for (const link of inlineLinkSpans(line).reverse()) {
      if (!link.href.startsWith(EMBEDS.deliverable.written.scheme)) continue;
      line = line.slice(0, link.hrefStart) + rewrite(link.href, link.image) + line.slice(link.hrefEnd);
    }
    return line;
  }).join('\n');
}
