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
type Container<T> = { type: "text" | "quote" | "item"; blocks: Block<T>[]; mark: number; text: number };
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
  /** Reads one line; says whether it belongs to a block (a blank line between blocks does not). */
  const read = (line: string): boolean => {
    // Where the innermost quote's words start, and the first letter at or after a place, counted from there.
    let base = 0;
    const letter = (from: number) => { while (line[from] === " " || line[from] === "\t") from++; return from - base; };
    let column = letter(0);
    const blank = () => !line.slice(base + column).trim();
    const quoted = (text: number) => {
      if (column - text > 3 || line[base + column] !== ">") return false;
      base += column + (line[base + column + 1] === " " ? 2 : 1);
      column = letter(base);
      return true;
    };

    /** The line in HTML: its indent kept, but for its container's own. */
    const asWritten = () => line.slice(base + Math.min(column, open.at(-1)!.text));

    let depth = 1;
    for (; depth < open.length; depth++) {
      const { type, mark } = open[depth]!;
      if (type === "quote" ? !quoted(open[depth - 1]!.text) : column <= mark && !blank()) break;
    }
    // A fence, or HTML that names its end, holds a list's lines to that end even where they lose the item's indent.
    if (leaf?.type === "code" || leaf?.type === "html") {
      const left = open.slice(depth);
      if (left.length === 0 || (leaf.type === "code" || leaf.end !== "blank") && left.every(each => each.type === "item")) {
        if (leaf.type === "code") {
          const closed: boolean = line.startsWith("```", base + column) && column <= leaf.indent + 3;
          const code = line.slice(base).replace(new RegExp(`^ {0,${leaf.indent}}`), "");
          fences[fences.length - 1] = closed ? { edge: "close" } : { code };
          if (closed) { leaf.block.closed = true; onCode?.(leaf.block); leaf = null; }
          else { leaf.block.text += leaf.empty ? code : `\n${code}`; leaf.empty = false; }
        } else if (leaf.end === "blank" && blank()) leaf = null;
        else {
          const words = asWritten();
          leaf.block.text += `\n${words}`;
          if (leaf.end !== "blank" && leaf.end.test(words)) leaf = null;
        }
        return true;
      }
    }
    if (depth < open.length) { open.length = depth; leaf = null; }

    for (;;) {
      if (blank()) { leaf = null; return base > 0; }
      const holder = open.at(-1)!, near = column - holder.text <= 3;
      const at = base + column, words = line.slice(at);
      const add = (block: Block<T>) => void holder.blocks.push(block);
      // A paragraph line's end is told only by the next line: a "---" or "===" under it makes it a heading (setext).
      if (leaf?.type === "p" && near && column >= holder.text && /^(=+|-+)[ \t]*$/.test(words)) {
        holder.blocks[holder.blocks.length - 1] = { type: "heading", level: words[0] === "=" ? 1 : 2, text: leaf.text };
        leaf = null;
        return true;
      }
      if (near && /^`{3,}[^`]*$/.test(words)) {
        const block: CodeBlock = { type: "code", text: "", language: words.replace(/^`+/, "").trim().split(/\s/)[0]!.toLowerCase(), closed: false };
        add(block);
        leaf = { type: "code", block, indent: column, empty: true };
        fences[fences.length - 1] = { edge: "open" };
        return true;
      }
      const end = near && htmlBlockEnd(words);
      if (end) {
        const block = { type: "html" as const, text: asWritten() };
        add(block);
        leaf = end !== "blank" && end.test(words.slice(2)) ? null : { type: "html", block, end };
        return true;
      }
      if (quoted(holder.text)) {
        const quote: Block<T>[] = [];
        add({ type: "quote", blocks: quote });
        open.push({ type: "quote", blocks: quote, mark: -1, text: 0 });
        leaf = null;
        continue;
      }
      if (near && THEMATIC_BREAK.test(words)) { add({ type: "rule" }); leaf = null; return true; }
      const item = LIST_ITEM.exec(words);
      if (item) {
        // The list just above goes on; a change of kind (bullets, numbers) starts another beside it.
        const ordered = item[2] !== undefined, above = holder.blocks.at(-1);
        const list = above?.type === "list" && above.ordered === ordered ? above
          : { type: "list" as const, ordered, start: ordered ? Number(item[2]) : 1, items: [] };
        if (list !== above) add(list);
        const own: Block<T>[] = [];
        list.items.push({ blocks: own });
        open.push({ type: "item", blocks: own, mark: column, text: column + item[1]!.length });
        column = letter(at + item[1]!.length);
        leaf = null;
        if (blank()) return true;
        continue;
      }
      onLine?.(line);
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
  for (const line of text.split(/\r?\n/)) {
    offset += line.length;
    if (text[offset] === "\r") offset++;
    if (text[offset] === "\n") offset++;
    fences.push(null);
    if (read(line)) ends[blocks.length - 1] = offset;
  }
  return { blocks, ends, fences };
}

/** Each line of a text (split at "\n") as fenced code has it: the same fences the renderer draws, for every other reader. */
export const fencedLines = (text: string): FenceLine[] => parseBlocks(text, { inline: () => null }).fences;
