import type { GalleryFenceKind } from "./markdown-embeds.js";
import { isDrawnTag } from "./markdown-html.js";

/** A fenced block in the media list (EMBEDS: a diagram), numbered per kind. */
export type FenceMedium = { kind: GalleryFenceKind; occurrence: number; source: string };
/** `closed`: its closing fence was written. `medium`: set by markdownDocument for a fence in the media list. */
export type CodeBlock = { type: "code"; text: string; language: string; closed: boolean; medium?: FenceMedium };
export type ListBlock<T> = { type: "list"; ordered: boolean; start: number; items: { blocks: Block<T>[] }[] };
/** A text's blocks. A quote and a list's item each hold blocks of their own, of any kind and to any depth. */
export type Block<T = string> =
  | { type: "heading"; level: number; text: T }
  | { type: "p"; text: T }
  | { type: "rule" }
  | { type: "quote"; blocks: Block<T>[] }
  | ListBlock<T>
  | { type: "table"; rows: T[][] }
  | CodeBlock
  /** Its lines as written: HTML, its words not read as Markdown (as GitHub reads an HTML block). */
  | { type: "html"; text: string };

/** Every block of a text in reading order, each before those in it. */
export function* everyBlock<T>(blocks: readonly Block<T>[]): Generator<Block<T>> {
  for (const block of blocks) {
    yield block;
    if (block.type === "quote") yield* everyBlock(block.blocks);
    else if (block.type === "list") for (const item of block.items) yield* everyBlock(item.blocks);
  }
}

/** A list item: "- " bullets, or "1. " numbers; its mark, its number and its text. */
const LIST_ITEM = /^(- |(\d{1,9})\. )/;

/** A thematic break (CommonMark): three or more of one of "-", "*" or "_", spaces between allowed; it is not a list item. */
export const THEMATIC_BREAK = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;

/** CommonMark's HTML block starts (types 1, 2, 6 and 7), each with the line that ends it: a blank line unless named. */
const HTML_BLOCK_TAGS = new Set(("address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt "
  + "fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu menuitem nav "
  + "noframes ol optgroup option p param search section summary table tbody td tfoot th thead title tr track ul").split(" "));
const RAW_HTML = /^<(script|pre|style|textarea)(?=[\s>]|$)/i;
const LONE_TAG = /^(?:<([A-Za-z][A-Za-z0-9-]*)(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>|<\/([A-Za-z][A-Za-z0-9-]*)\s*>)\s*$/;
function htmlBlockEnd(words: string): RegExp | "blank" | null {
  const raw = RAW_HTML.exec(words);
  if (raw) return new RegExp(`</${raw[1]}>`, "i");
  if (words.startsWith("<!--")) return /-->/;
  const name = /^<\/?([A-Za-z][A-Za-z0-9-]*)(?=[\s/>]|$)/.exec(words)?.[1]?.toLowerCase();
  if (name && HTML_BLOCK_TAGS.has(name)) return "blank";
  // A line of one tag alone (type 7) only for a tag that is drawn: "<ID>" alone is words, not the start of HTML.
  const lone = LONE_TAG.exec(words);
  return lone && isDrawnTag((lone[1] ?? lone[2]!).toLowerCase()) ? "blank" : null;
}

/** What a line is to fenced code: a fence's edge, a line inside one (the fence's indent left out), or null outside. */
export type FenceLine = { edge: "open" | "close" } | { code: string } | null;

/** What a reader makes of the text while it is parsed: every call is in the text's order. */
type Reader<T> = {
  /** Words read as Markdown, starting at column `at` of their line. */
  inline: (words: string, at: number) => T;
  /** A whole line whose words are read as Markdown, before `inline` is given them. */
  onLine?: (line: string) => void;
  /** A fenced block, once closed. */
  onCode?: (block: CodeBlock) => void;
};

/**
 * What holds blocks: the text itself, a quote or a list's item. Columns count from the end of the innermost quote's mark.
 * `mark` is where an item's bullet or number stands: a line indented past it goes on in the item, whatever block it is.
 * `text` is where the words in it start: a block may be indented up to three spaces past that (CommonMark).
 */
type Container<T> = { type: "text" | "quote" | "item"; blocks: Block<T>[]; mark: number; text: number;
  /** The ends looked for and not found before this closes, so that many blocks left open are not each looked through to it. */
  unended?: Set<string> };
/** Containers inside one another past this are words: no writer means them, and each costs a level of recursion to draw. */
const MAX_DEPTH = 100;

/** A line as it is read from left to right, past the marks of the quotes that hold it. */
class Line {
  /** Where the innermost quote's words start. */
  base = 0;
  /** The first letter not read yet, counted from there. */
  column: number;
  constructor(readonly raw: string) { this.column = this.letter(0); }
  /** The first letter at or after a place in the line, counted from `base`. */
  letter(from: number): number {
    while (this.raw[from] === " " || this.raw[from] === "\t") from++;
    return from - this.base;
  }
  get words(): string { return this.raw.slice(this.base + this.column); }
  get blank(): boolean { return !this.words.trim(); }
  /** Steps past a quote's mark, when one stands here. `text`: where the words of what holds the quote start. */
  enterQuote(text: number): boolean {
    if (this.column - text > 3 || this.raw[this.base + this.column] !== ">") return false;
    this.base += this.column + (this.raw[this.base + this.column + 1] === " " ? 2 : 1);
    this.column = this.letter(this.base);
    return true;
  }
  /** Steps into the open containers the line goes on in; how many they are. */
  enter(open: readonly Container<unknown>[]): number {
    let depth = 1;
    for (; depth < open.length; depth++) {
      const { type, mark } = open[depth]!;
      if (type === "quote" ? !this.enterQuote(open[depth - 1]!.text) : this.column <= mark && !this.blank) break;
    }
    return depth;
  }
  closesFence(indent: number): boolean { return this.words.startsWith("```") && this.column <= indent + 3; }
}
/** The block the next line may add to; `code` and `html` are gathered line by line until they end. */
type Leaf<T> =
  | { type: "p"; text: T }
  | { type: "table"; rows: T[][] }
  | { type: "code"; block: CodeBlock; indent: number; empty: boolean }
  | { type: "html"; block: { type: "html"; text: string }; end: RegExp | "blank" };

/**
 * The one reading of a text's blocks, a line at a time (CommonMark's way): the containers still open that the line goes
 * on in, then the ones it opens, then the block its words are. What a block is does not depend on where it stands, so
 * a kind added here reads in a quote and a list's item too. Each line of prose is a paragraph of its own.
 *
 * `ends`: the offset after each of `blocks` in the text. `fences`: what each line is to fenced code.
 */
export function parseBlocks<T>(text: string, { inline, onLine, onCode }: Reader<T>): { blocks: Block<T>[]; ends: number[]; fences: FenceLine[] } {
  const blocks: Block<T>[] = [], ends: number[] = [], fences: FenceLine[] = [];
  const open: Container<T>[] = [{ type: "text", blocks, mark: -1, text: 0 }];
  let leaf: Leaf<T> | null = null;
  let offset = 0;
  const lines = text.split(/\r?\n/);
  /** Whether a block opened on a line comes to its own end before what holds it does. */
  const endsInside = (index: number, end: string, isEnd: (line: Line) => boolean): boolean => {
    const unended = open.at(-1)!.unended ??= new Set();
    if (unended.has(end)) return false;
    for (let i = index + 1; i < lines.length; i++) {
      const line = new Line(lines[i]!);
      if (line.enter(open) < open.length) break;
      if (isEnd(line)) return true;
    }
    unended.add(end);
    return false;
  };
  /** Reads one line; says whether it belongs to a block (a blank line between blocks does not). */
  const read = (index: number): boolean => {
    const line = new Line(lines[index]!);
    /** The line in HTML: its indent kept, but for its container's own. */
    const asWritten = () => line.raw.slice(line.base + Math.min(line.column, open.at(-1)!.text));

    const depth = line.enter(open);
    // A fence written under an item's words holds the lines to its end even where they lose the item's indent.
    if (leaf?.type === "code" && open.slice(depth).every(each => each.type === "item")) {
      const closed = line.closesFence(leaf.indent);
      const code = line.raw.slice(line.base).replace(new RegExp(`^ {0,${leaf.indent}}`), "");
      fences[index] = closed ? { edge: "close" } : { code };
      if (closed) { leaf.block.closed = true; onCode?.(leaf.block); leaf = null; }
      else { leaf.block.text += leaf.empty ? code : `\n${code}`; leaf.empty = false; }
      return true;
    }
    if (depth < open.length) { open.length = depth; leaf = null; }
    if (leaf?.type === "html") {
      if (leaf.end === "blank" && line.blank) { leaf = null; return true; }
      const words = asWritten();
      leaf.block.text += `\n${words}`;
      if (leaf.end !== "blank" && leaf.end.test(words)) leaf = null;
      return true;
    }

    // Whether the line's own mark opened the item its words are in.
    let marked = false;
    for (;;) {
      if (line.blank) { leaf = null; return line.base > 0; }
      const holder = open.at(-1)!, near = line.column - holder.text <= 3;
      const at = line.base + line.column, words = line.words;
      const add = (block: Block<T>) => void holder.blocks.push(block);
      // A paragraph line's end is told only by the next line: a "---" or "===" under it makes it a heading (setext).
      if (leaf?.type === "p" && near && line.column >= holder.text && /^(=+|-+)[ \t]*$/.test(words)) {
        holder.blocks[holder.blocks.length - 1] = { type: "heading", level: words[0] === "=" ? 1 : 2, text: leaf.text };
        leaf = null;
        return true;
      }
      // In a quote or an item, a fence or HTML that names its end is one only when it ends there: "- <script> is dropped"
      // is words about a tag, and must not take the text after it. A fence under an item's words may lose its indent.
      const indent = line.column;
      if (near && /^`{3,}[^`]*$/.test(words)
        && (holder.type === "text" || holder.type === "item" && !marked || endsInside(index, `\`\`\`${indent}`, next => next.closesFence(indent)))) {
        const block: CodeBlock = { type: "code", text: "", language: words.replace(/^`+/, "").trim().split(/\s/)[0]!.toLowerCase(), closed: false };
        add(block);
        leaf = { type: "code", block, indent, empty: true };
        fences[index] = { edge: "open" };
        return true;
      }
      const end = near && htmlBlockEnd(words);
      const ended = end instanceof RegExp && end.test(words.slice(2));
      if (end && (end === "blank" || ended || holder.type === "text" || endsInside(index, end.source, next => end.test(next.words)))) {
        const block = { type: "html" as const, text: asWritten() };
        add(block);
        leaf = ended ? null : { type: "html", block, end };
        return true;
      }
      const deep = open.length > MAX_DEPTH;
      if (!deep && line.enterQuote(holder.text)) {
        const quote: Block<T>[] = [];
        add({ type: "quote", blocks: quote });
        open.push({ type: "quote", blocks: quote, mark: -1, text: 0 });
        leaf = null;
        continue;
      }
      if (near && THEMATIC_BREAK.test(words)) { add({ type: "rule" }); leaf = null; return true; }
      const item = deep ? null : LIST_ITEM.exec(words);
      if (item) {
        // The list just above goes on; a change of kind (bullets, numbers) starts another beside it.
        const ordered = item[2] !== undefined, above = holder.blocks.at(-1);
        const list = above?.type === "list" && above.ordered === ordered ? above
          : { type: "list" as const, ordered, start: ordered ? Number(item[2]) : 1, items: [] };
        if (list !== above) add(list);
        const own: Block<T>[] = [];
        list.items.push({ blocks: own });
        open.push({ type: "item", blocks: own, mark: line.column, text: line.column + item[1]!.length });
        line.column = line.letter(at + item[1]!.length);
        leaf = null;
        marked = true;
        if (line.blank) return true;
        continue;
      }
      onLine?.(line.raw);
      // Pipe tables; a row of dashes only parts the head from the rows.
      if (near && words.startsWith("|")) {
        if (leaf?.type !== "table") { leaf = { type: "table", rows: [] }; add(leaf); }
        if (/^\|[\s:|-]+\|\s*$/.test(words)) return true;
        const cells = words.split("|").slice(1);
        if (!cells.at(-1)!.trim()) cells.pop();
        let start = at + 1;
        leaf.rows.push(cells.map(cell => {
          const from = start + cell.length - cell.trimStart().length;
          start += cell.length + 1;
          return inline(cell.trim(), from);
        }));
        return true;
      }
      const heading = near && /^(#{1,6}) +/.exec(words);
      if (heading) {
        add({ type: "heading", level: heading[1]!.length, text: inline(words.slice(heading[0].length), at + heading[0].length) });
        leaf = null;
        return true;
      }
      leaf = { type: "p", text: inline(words, at) };
      add(leaf);
      return true;
    }
  };
  // Lines end in "\n" or "\r\n" alike (a report written on Windows).
  for (const [index, line] of lines.entries()) {
    offset += line.length;
    if (text[offset] === "\r") offset++;
    if (text[offset] === "\n") offset++;
    fences.push(null);
    if (read(index)) ends[blocks.length - 1] = offset;
  }
  return { blocks, ends, fences };
}

/** Each line of a text (split at "\n") as fenced code has it: the same fences the renderer draws, for every other reader. */
export const fencedLines = (text: string): FenceLine[] => parseBlocks(text, { inline: () => null }).fences;
