/** An SVG read as a browser reads it: as XML, from which both its size and whether it can be drawn follow. */
import { SaxesParser, type SaxesTagNS } from 'saxes';

const NAMESPACE = 'http://www.w3.org/2000/svg';
/** How much is parsed at a time: reading stops at the first fault, or at the root where only that is asked. */
const STEP = 1024;
/** Deeper than any drawing goes. The parser looks every name up through all it stands in, so depth without end takes time without end. */
const DEPTH = 256;

/** A byte order mark tells the encoding, else the XML declaration, else it is UTF-8. */
function decode(bytes: Buffer): string {
  const declared = /^<\?xml[^>]*?\sencoding\s*=\s*["']([\w.:-]+)["']/.exec(bytes.toString('latin1', 0, 256))?.[1];
  const marked = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : undefined;
  return new TextDecoder(marked ?? declared ?? 'utf-8').decode(bytes);
}

function read(text: string, until: 'root' | 'end') {
  const parser = new SaxesParser({ xmlns: true });
  const found: { root?: SaxesTagNS; broken: boolean } = { broken: false };
  let depth = 0;
  parser.on('error', () => { found.broken = true; });
  // Illustrator names its namespaces by entities the document declares; the parser leaves declarations to its user.
  parser.on('doctype', doctype => {
    for (const [, name, double, single] of doctype.matchAll(/<!ENTITY\s+([\w.:-]+)\s+(?:"([^"]*)"|'([^']*)')\s*>/g))
      parser.ENTITIES[name!] = double ?? single!;
  });
  parser.on('opentag', tag => { found.root ??= tag; if (++depth > DEPTH) found.broken = true; });
  parser.on('closetag', () => { depth--; });
  for (let at = 0; at < text.length && !found.broken && !(until === 'root' && found.root); at += STEP) parser.write(text.slice(at, at + STEP));
  if (until === 'end' && !found.broken) parser.close();
  return found;
}

const isSvg = (root: SaxesTagNS | undefined): root is SaxesTagNS => root?.local === 'svg' && root.uri === NAMESPACE;

/** Whether a browser draws it: well-formed XML whose root is an SVG's. One fault in it, and an `<img>` shows nothing. */
export function svgComplete(bytes: Buffer): boolean {
  let text: string;
  try { text = decode(bytes); } catch { return false; } // An encoding no decoder knows.
  const { root, broken } = read(text, 'end');
  return !broken && isSvg(root);
}

const PIXELS: Readonly<Record<string, number>> = { '': 1, px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, em: 16 };
/** A length in pixels; undefined for a share of the room (`100%`), which a picture on its own has none of. */
function length(value: string | undefined): number | undefined {
  const [, number, unit] = /^\s*(\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z]*)\s*$/i.exec(value ?? '') ?? [];
  const pixels = PIXELS[unit?.toLowerCase() ?? ''];
  return number === undefined || pixels === undefined ? undefined : Number(number) * pixels;
}

/**
 * The size of the SVG that starts with `head`, as an `<img>` has it: its own width and height, a missing one by its
 * viewBox's shape, and with neither that shape within the 300 by 150 CSS gives a picture that states no size.
 */
export function svgSize(head: Buffer): [width: number, height: number] | undefined {
  const { root } = read(decode(head), 'root');
  if (!isSvg(root)) return;
  const { width: w, height: h, viewBox } = root.attributes;
  const width = length(w?.value), height = length(h?.value);
  const [, , across = 0, down = 0] = (viewBox?.value ?? '').trim().split(/[\s,]+/).map(Number);
  const shape = across > 0 && down > 0 ? across / down : undefined;
  const size = shape === undefined ? [width ?? 300, height ?? 150]
    : [width ?? (height ?? Math.min(150, 300 / shape)) * shape, height ?? (width ?? Math.min(300, 150 * shape)) / shape];
  return [Math.round(size[0]!), Math.round(size[1]!)];
}
