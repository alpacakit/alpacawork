/** An SVG read as a browser reads it: as XML, from which both its size and whether it can be drawn follow. */
import { SaxesParser, type SaxesTagNS } from 'saxes';
import type { Read } from './picture-size.js';

const NAMESPACE = 'http://www.w3.org/2000/svg';
/** How much is parsed at a time: reading stops at the first fault, or at the root where only that is asked. */
const STEP = 1024;
/** Deeper than any drawing goes. The parser looks every name up through all it stands in, so depth without end takes time without end. */
const DEPTH = 256;

/** A byte order mark tells the encoding, else the XML declaration, else it is UTF-8. Bytes that encoding has no letter for are a fault. */
function decoder(head: Buffer): TextDecoder {
  const declared = /^<\?xml[^>]*?\sencoding\s*=\s*["']([\w.:-]+)["']/.exec(head.toString('latin1', 0, 256))?.[1];
  const marked = head[0] === 0xff && head[1] === 0xfe ? 'utf-16le' : head[0] === 0xfe && head[1] === 0xff ? 'utf-16be' : undefined;
  return new TextDecoder(marked ?? declared ?? 'utf-8', { fatal: true });
}

/** Throws for text that cannot be decoded, or that its entities make longer than a string can be. */
function read(bytes: Read, until: 'root' | 'end') {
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
  const text = decoder(bytes(0, STEP));
  for (let at = 0; !found.broken && !(until === 'root' && found.root); at += STEP) {
    const step = bytes(at, STEP), last = step.length < STEP;
    parser.write(text.decode(step, { stream: !last }));
    if (!last) continue;
    if (!found.broken) parser.close();
    break;
  }
  return found;
}

const isSvg = (root: SaxesTagNS | undefined): root is SaxesTagNS => root?.local === 'svg' && root.uri === NAMESPACE;

/** Whether a browser draws it: well-formed XML whose root is an SVG's. One fault in it, and an `<img>` shows nothing. */
export function svgComplete(bytes: Buffer): boolean {
  try {
    const { root, broken } = read((offset, length) => bytes.subarray(offset, offset + length), 'end');
    return !broken && isSvg(root);
  } catch { return false; }
}

const PIXELS: Readonly<Record<string, number>> = { '': 1, px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, em: 16 };
/** A length in pixels; undefined for a share of the room (`100%`), which a picture on its own has none of. */
function length(value: string | undefined): number | undefined {
  const [, number, unit] = /^\s*(\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z]*)\s*$/i.exec(value ?? '') ?? [];
  const pixels = PIXELS[unit?.toLowerCase() ?? ''];
  const size = Number(number) * pixels!;
  return Number.isFinite(size) ? size : undefined;
}

/** The room CSS gives a picture that states no size. */
const ROOM = { width: 300, height: 150 };

/**
 * The size an SVG is shown at: its own width and height, a missing one by its viewBox's shape. With neither, it is the
 * viewBox's own, in whose units its text and lines were sized, or what a browser makes of that shape where that is larger.
 */
export function svgSize(bytes: Read): [width: number, height: number] | undefined {
  const { root } = read(bytes, 'root');
  if (!isSvg(root)) return;
  const { width: w, height: h, viewBox } = root.attributes;
  const width = length(w?.value), height = length(h?.value);
  const [, , across = 0, down = 0] = (viewBox?.value ?? '').trim().split(/[\s,]+/).map(Number);
  const boxed = across > 0 && down > 0 && Number.isFinite(across / down);
  const scale = width !== undefined ? width / across : height !== undefined ? height / down
    : Math.max(1, Math.min(ROOM.width / across, ROOM.height / down));
  const size = boxed ? [width ?? across * scale, height ?? down * scale] : [width ?? ROOM.width, height ?? ROOM.height];
  return [Math.round(size[0]!), Math.round(size[1]!)];
}
