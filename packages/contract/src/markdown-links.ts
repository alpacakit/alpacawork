const INLINE_MARKDOWN_CODE = /`[^`]+`/g;
const ESCAPABLE = /\\([!"#$%&'()*+,\-./:;<=>?@\[\]\\^_`{|}~])/g;

/** A label's escaped punctuation as it reads (CommonMark). */
export const unescapeMarkdownText = (text: string) => text.replace(ESCAPABLE, '$1');

export type InlineLink = { at: number; image: boolean; label: string; href: string };
/** A link's whole span and its parts, so a writer can rewrite only the destination and preserve the source. */
export type InlineLinkSpan = InlineLink & {
  end: number; labelStart: number; labelEnd: number; hrefStart: number; hrefEnd: number;
};

/** A title's end after `(` and its whitespace (a quoted or parenthesized title), or null when none starts here. */
function titleEnd(line: string, start: number): number | null {
  const open = line[start];
  if (open !== '"' && open !== "'" && open !== '(') return null;
  if (open === '(') {
    let depth = 0;
    for (let i = start; i < line.length; i++) {
      if (line[i] === '\\') { i++; continue; }
      if (line[i] === '(') depth++;
      else if (line[i] === ')' && --depth === 0) return i + 1;
    }
    return null;
  }
  for (let i = start + 1; i < line.length; i++) {
    if (line[i] === '\\') { i++; continue; }
    if (line[i] === open) return i + 1;
  }
  return null;
}

/** The link beginning at `start`, or null: its label may escape brackets, its destination may be angled, and a title may follow. */
function linkAt(line: string, start: number): InlineLinkSpan | null {
  const image = line[start] === '!' && line[start + 1] === '[';
  const open = image ? start + 1 : start;
  if (line[open] !== '[') return null;
  let labelEnd = -1;
  for (let i = open + 1; i < line.length; i++) {
    if (line[i] === '\\') { i++; continue; }
    if (line[i] === '[') return null;
    if (line[i] === ']') { labelEnd = i; break; }
  }
  if (labelEnd < 0 || line[labelEnd + 1] !== '(') return null;
  const labelStart = open + 1;
  let p = labelEnd + 2;
  while (p < line.length && /\s/.test(line[p]!)) p++;
  const link = (end: number, hrefStart: number, hrefEnd: number): InlineLinkSpan => ({
    at: start, end, image, label: unescapeMarkdownText(line.slice(labelStart, labelEnd)),
    href: line.slice(hrefStart, hrefEnd), labelStart, labelEnd, hrefStart, hrefEnd,
  });
  // An angled destination ends at its unescaped `>` and may hold spaces.
  if (line[p] === '<') {
    let end = p + 1;
    for (; end < line.length; end++) {
      if (line[end] === '\\') { end++; continue; }
      if (line[end] === '>') break;
    }
    if (end >= line.length) return null;
    const hrefStart = p + 1, hrefEnd = end;
    p = end + 1;
    while (p < line.length && /\s/.test(line[p]!)) p++;
    const title = titleEnd(line, p);
    if (title !== null) { p = title; while (p < line.length && /\s/.test(line[p]!)) p++; }
    return line[p] === ')' ? link(p + 1, hrefStart, hrefEnd) : null;
  }
  // A bare destination: stop at whitespace (a title may follow) or the closing parenthesis; parentheses nest.
  const hrefStart = p;
  let depth = 0;
  for (; p < line.length; p++) {
    const character = line[p]!;
    if (character === '\\') { p++; continue; }
    if (character === '(') { depth++; continue; }
    if (character === ')') {
      if (depth === 0) return link(p + 1, hrefStart, p);
      depth--;
      continue;
    }
    if (!/\s/.test(character)) continue;
    const hrefEnd = p, beforeTitle = p;
    while (p < line.length && /\s/.test(line[p]!)) p++;
    const title = p > beforeTitle ? titleEnd(line, p) : null;
    if (title !== null) {
      let after = title;
      while (after < line.length && /\s/.test(line[after]!)) after++;
      if (line[after] === ')') return link(after + 1, hrefStart, hrefEnd);
    }
    // No title: the old syntax allowed spaces in a bare destination, so read to the closing parenthesis.
    depth = 0;
    for (p = hrefStart; p < line.length; p++) {
      const bare = line[p]!;
      if (bare === '\\') { p++; continue; }
      if (bare === '(') depth++;
      else if (bare === ')' && depth-- === 0) return link(p + 1, hrefStart, p);
    }
    return null;
  }
  return null;
}

/** A line's links outside inline code, with where each starts and ends: writers check and readers number the same links. */
export function inlineLinkSpans(line: string): InlineLinkSpan[] {
  if (!line.includes('[')) return [];
  const links: InlineLinkSpan[] = [];
  const append = (from: number, to: number) => {
    for (let at = from; at < to;) {
      if (line[at] === '\\') { at += 2; continue; }
      if ((line[at] === '!' && line[at + 1] === '[') || line[at] === '[') {
        const found = linkAt(line, at);
        if (found && found.end <= to) { links.push(found); at = found.end; continue; }
      }
      at++;
    }
  };
  let start = 0;
  for (const code of line.matchAll(INLINE_MARKDOWN_CODE)) {
    append(start, code.index);
    start = code.index + code[0].length;
  }
  append(start, line.length);
  return links;
}

/** A line's links outside inline code, with where each starts. */
export function inlineLinks(line: string): InlineLink[] {
  return inlineLinkSpans(line).map(({ at, image, label, href }) => ({ at, image, label, href }));
}
