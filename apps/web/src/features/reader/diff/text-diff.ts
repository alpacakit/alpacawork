import { createTwoFilesPatch, diffLines } from "diff";
import { pairChanges } from "./diff-files";
import { excerpt, similar, wordChanges, type ExcerptPiece, type WordPiece } from "./word-changes";

/**
 * Unified git-style patch and line change counts for two file maps (used by automation version diffs and change history
 * code diffs). Files with identical presence and content are omitted.
 */
export type FilesPatchSummary = {
  patch: string;
  added: number;
  removed: number;
};

export function buildFilesPatch(
  oldFiles: ReadonlyMap<string, string>,
  newFiles: ReadonlyMap<string, string>,
): FilesPatchSummary {
  const paths = new Set([...oldFiles.keys(), ...newFiles.keys()]);
  const chunks: string[] = [];
  let added = 0;
  let removed = 0;

  for (const path of paths) {
    const oldText = oldFiles.get(path) ?? "";
    const newText = newFiles.get(path) ?? "";
    if (oldFiles.has(path) === newFiles.has(path) && oldText === newText) continue;
    const raw = createTwoFilesPatch(
      oldFiles.has(path) ? `a/${path}` : "/dev/null",
      newFiles.has(path) ? `b/${path}` : "/dev/null",
      oldText,
      newText,
    );
    const headerIndex = raw.indexOf("\n--- ");
    const body = headerIndex >= 0 ? raw.slice(headerIndex + 1) : raw;
    chunks.push(`diff --git a/${path} b/${path}\n${body}`);
    for (const line of body.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++ ")) added += 1;
      else if (line.startsWith("-") && !line.startsWith("--- ")) removed += 1;
    }
  }

  return { patch: chunks.join("\n"), added, removed };
}

export type TextDiffLine =
  | { kind: "ctx"; oldLine: number; newLine: number; text: string }
  | { kind: "add"; oldLine: null; newLine: number; text: string }
  | { kind: "del"; oldLine: number; newLine: null; text: string }
  | { kind: "change"; oldLine: number; newLine: number; pieces: WordPiece[] };

export type TextDiffFold = {
  kind: "fold";
  id: string;
  /** Nearest Markdown heading applying to the lines that follow this fold, when present. */
  heading: string | null;
  rows: Extract<TextDiffLine, { kind: "ctx" }>[];
};

export type TextDiffBlock =
  | { kind: "lines"; rows: TextDiffLine[] }
  | TextDiffFold;

export type TextDiffModel =
  | { kind: "empty" }
  | { kind: "whole"; side: "add" | "del"; text: string; lines: string[] }
  | { kind: "replace"; before: string; after: string }
  | { kind: "inline"; pieces: WordPiece[]; excerptPieces: ExcerptPiece[]; truncated: boolean }
  | {
      kind: "lines";
      blocks: TextDiffBlock[];
      added: number;
      removed: number;
      changed: number;
      maxLineNumber: number;
      hasFolds: boolean;
    };

export type TextDiffOptions = {
  /** Force a clean `before -> after` replacement for atomic single-line values such as enums, versions, or schedules. */
  atomic?: boolean;
  /** Number of unchanged lines kept around each changed line in multiline diffs. */
  contextLines?: number;
  /** Minimum total length of a single-line diff before long unchanged runs are excerpted by default. */
  inlineExcerptThreshold?: number;
  /** Characters kept around each change when excerpting a long single-line diff. */
  inlineContextChars?: number;
};

const DEFAULT_CONTEXT_LINES = 1;
const MIN_FOLD_LINES = 2;
const DEFAULT_INLINE_EXCERPT_THRESHOLD = 240;
const DEFAULT_INLINE_CONTEXT_CHARS = 60;
const MARKDOWN_HEADING = /^#{1,6}\s+(.+)$/;

const normalizeNewlines = (text: string) => text.replace(/\r\n?/g, "\n");
const withTrailingNewline = (text: string) => (text.endsWith("\n") ? text : `${text}\n`);

function splitChunkLines(value: string): string[] {
  const lines = value.split("\n");
  if (value.endsWith("\n")) lines.pop();
  return lines;
}

function splitWholeLines(text: string): string[] {
  const normalized = normalizeNewlines(text);
  const lines = normalized.split("\n");
  if (normalized.endsWith("\n") && lines.length > 1) lines.pop();
  return lines;
}

function extractHeading(line: string): string | null {
  const match = MARKDOWN_HEADING.exec(line.trim());
  return match ? match[1]!.trim() : null;
}

function hasSharedWords(pieces: readonly WordPiece[]): boolean {
  return pieces.some((piece) => piece.kind === "same" && piece.text.trim().length > 0);
}

type RawRow =
  | { kind: "ctx"; oldLine: number; newLine: number; text: string }
  | { kind: "del"; oldLine: number; newLine: null; text: string }
  | { kind: "add"; oldLine: null; newLine: number; text: string };

/**
 * Computes a structured text diff using the shared line-pairing (`pairChanges`) and Japanese-aware word-diff
 * (`wordChanges`, `similar`, `excerpt`) logic from the reader diff module.
 */
export function buildTextDiff(
  before: string | null,
  after: string | null,
  options: TextDiffOptions = {},
): TextDiffModel {
  const hasBefore = before !== null && before !== "";
  const hasAfter = after !== null && after !== "";
  if (!hasBefore && !hasAfter) return { kind: "empty" };
  if (!hasBefore || !hasAfter) {
    const side = hasBefore ? "del" : "add";
    const text = normalizeNewlines(side === "add" ? after! : before!);
    return { kind: "whole", side, text, lines: splitWholeLines(text) };
  }

  const a = normalizeNewlines(before);
  const b = normalizeNewlines(after);
  const multiline = a.includes("\n") || b.includes("\n");

  if (!multiline) {
    if (a === b) {
      const pieces: WordPiece[] = [{ kind: "same", text: a }];
      return { kind: "inline", pieces, excerptPieces: pieces, truncated: false };
    }
    if (options.atomic || !similar(a, b)) {
      return { kind: "replace", before: a, after: b };
    }
    const pieces = wordChanges(a, b);
    if (!hasSharedWords(pieces)) {
      return { kind: "replace", before: a, after: b };
    }
    const threshold = options.inlineExcerptThreshold ?? DEFAULT_INLINE_EXCERPT_THRESHOLD;
    const contextChars = options.inlineContextChars ?? DEFAULT_INLINE_CONTEXT_CHARS;
    const candidate = excerpt(pieces, contextChars);
    const truncated = Math.max(a.length, b.length) > threshold && candidate.some((piece) => piece.kind === "gap");
    return { kind: "inline", pieces, excerptPieces: truncated ? candidate : pieces, truncated };
  }

  const chunks = diffLines(withTrailingNewline(a), withTrailingNewline(b));
  const rawRows: RawRow[] = [];
  let oldLine = 1;
  let newLine = 1;
  for (const chunk of chunks) {
    const lines = splitChunkLines(chunk.value);
    for (const text of lines) {
      if (chunk.removed) {
        rawRows.push({ kind: "del", oldLine: oldLine++, newLine: null, text });
      } else if (chunk.added) {
        rawRows.push({ kind: "add", oldLine: null, newLine: newLine++, text });
      } else {
        rawRows.push({ kind: "ctx", oldLine: oldLine++, newLine: newLine++, text });
      }
    }
  }

  const merged: TextDiffLine[] = [];
  let added = 0;
  let removed = 0;
  let changed = 0;

  for (let at = 0; at < rawRows.length;) {
    const row = rawRows[at]!;
    if (row.kind === "ctx") {
      merged.push(row);
      at += 1;
      continue;
    }
    let end = at;
    while (end < rawRows.length && rawRows[end]!.kind !== "ctx") end += 1;
    const slice = rawRows.slice(at, end);
    for (const step of pairChanges(slice)) {
      if (step.kind === "pair") {
        const delRow = slice[step.del] as Extract<RawRow, { kind: "del" }>;
        const addRow = slice[step.add] as Extract<RawRow, { kind: "add" }>;
        const pieces = wordChanges(delRow.text, addRow.text);
        if (hasSharedWords(pieces)) {
          merged.push({ kind: "change", oldLine: delRow.oldLine, newLine: addRow.newLine, pieces });
          changed += 1;
        } else {
          merged.push(delRow, addRow);
          removed += 1;
          added += 1;
        }
      } else if (step.kind === "del") {
        merged.push(slice[step.row] as Extract<RawRow, { kind: "del" }>);
        removed += 1;
      } else {
        merged.push(slice[step.row] as Extract<RawRow, { kind: "add" }>);
        added += 1;
      }
    }
    at = end;
  }

  const maxLineNumber = Math.max(1, oldLine - 1, newLine - 1);
  const contextLines = options.contextLines ?? DEFAULT_CONTEXT_LINES;
  const changedIndices: number[] = [];
  merged.forEach((row, index) => {
    if (row.kind !== "ctx") changedIndices.push(index);
  });

  if (changedIndices.length === 0) {
    return {
      kind: "lines",
      blocks: [{ kind: "lines", rows: merged }],
      added,
      removed,
      changed,
      maxLineNumber,
      hasFolds: false,
    };
  }

  const visible = new Array<boolean>(merged.length).fill(false);
  for (const index of changedIndices) {
    const start = Math.max(0, index - contextLines);
    const stop = Math.min(merged.length - 1, index + contextLines);
    for (let i = start; i <= stop; i++) visible[i] = true;
  }

  // Promote single-line gaps to visible so we never render a fold band just to hide one line.
  for (let i = 0; i < merged.length;) {
    if (visible[i]) { i += 1; continue; }
    let end = i;
    while (end < merged.length && !visible[end]) end += 1;
    if (end - i < MIN_FOLD_LINES) {
      for (let j = i; j < end; j++) visible[j] = true;
    }
    i = end;
  }

  // Track the nearest Markdown heading up through each row to label folds preceding a change.
  const headingsAt = new Array<string | null>(merged.length).fill(null);
  let lastHeading: string | null = null;
  for (let i = 0; i < merged.length; i++) {
    const row = merged[i]!;
    if (row.kind === "ctx" || row.kind === "add") {
      const found = extractHeading(row.text);
      if (found) lastHeading = found;
    } else if (row.kind === "change") {
      const afterText = row.pieces.map((p) => (p.kind === "del" ? "" : p.text)).join("");
      const found = extractHeading(afterText);
      if (found) lastHeading = found;
    }
    headingsAt[i] = lastHeading;
  }

  const blocks: TextDiffBlock[] = [];
  let hasFolds = false;
  for (let i = 0; i < merged.length;) {
    if (visible[i]) {
      const rows: TextDiffLine[] = [];
      while (i < merged.length && visible[i]) {
        rows.push(merged[i]!);
        i += 1;
      }
      blocks.push({ kind: "lines", rows });
    } else {
      const start = i;
      const rows: Extract<TextDiffLine, { kind: "ctx" }>[] = [];
      while (i < merged.length && !visible[i]) {
        rows.push(merged[i] as Extract<TextDiffLine, { kind: "ctx" }>);
        i += 1;
      }
      const followedByChange = i < merged.length;
      const heading = followedByChange ? headingsAt[i - 1] ?? null : null;
      blocks.push({
        kind: "fold",
        id: `fold-${rows[0]!.newLine}-${start}`,
        heading,
        rows,
      });
      hasFolds = true;
    }
  }

  return { kind: "lines", blocks, added, removed, changed, maxLineNumber, hasFolds };
}
