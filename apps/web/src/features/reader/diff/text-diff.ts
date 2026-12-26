import { createTwoFilesPatch, diffLines } from "diff";
import { pairChanges } from "./diff-files";
import { excerpt, hasSharedWords, similar, wordChanges, type ExcerptPiece, type WordPiece } from "./word-changes";

/**
 * Unified git-style patch and line change counts for two file maps (used by automation version diffs and change history
 * code diffs). Files with identical presence and content are omitted.
 */
export type FilesPatchSummary = {
  patch: string;
  added: number;
  removed: number;
};

function quoteGitPath(side: "a" | "b", path: string): string {
  const full = `${side}/${path}`;
  if (!/["\\\u0000-\u001f\u007f]/.test(full) && !full.includes(" b/")) return full;
  const escaped = full
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\t", "\\t")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r");
  return `"${escaped}"`;
}

export function buildFilesPatch(
  oldFiles: ReadonlyMap<string, string>,
  newFiles: ReadonlyMap<string, string>,
): FilesPatchSummary {
  const paths = new Set([...oldFiles.keys(), ...newFiles.keys()]);
  const chunks: string[] = [];
  let added = 0;
  let removed = 0;

  for (const path of paths) {
    const hasOld = oldFiles.has(path);
    const hasNew = newFiles.has(path);
    const oldText = oldFiles.get(path) ?? "";
    const newText = newFiles.get(path) ?? "";
    if (hasOld === hasNew && oldText === newText) continue;
    const gitOld = quoteGitPath("a", path);
    const gitNew = quoteGitPath("b", path);
    const oldHeader = hasOld ? gitOld : "/dev/null";
    const newHeader = hasNew ? gitNew : "/dev/null";
    const raw = createTwoFilesPatch("a", "b", oldText, newText);
    const hunkIndex = raw.indexOf("\n@@ ");
    const hunks = hunkIndex >= 0 ? raw.slice(hunkIndex + 1) : "";
    const modeLine = !hasOld ? "new file mode 100644\n" : !hasNew ? "deleted file mode 100644\n" : "";
    const patchBody = hunks ? `--- ${oldHeader}\n+++ ${newHeader}\n${hunks}` : "";
    chunks.push(`diff --git ${gitOld} ${gitNew}\n${modeLine}${patchBody}`);
    for (const line of hunks.split("\n")) {
      if (line.startsWith("+")) added += 1;
      else if (line.startsWith("-")) removed += 1;
    }
  }

  return { patch: chunks.join("\n"), added, removed };
}

export type TextDiffLine =
  | { kind: "ctx"; oldLine: number; newLine: number; text: string }
  | { kind: "add"; oldLine: null; newLine: number; text: string }
  | { kind: "del"; oldLine: number; newLine: null; text: string }
  | { kind: "change"; oldLine: number; newLine: number; pieces: WordPiece[] };

type TextDiffFold = {
  kind: "fold";
  id: string;
  rows: Extract<TextDiffLine, { kind: "ctx" }>[];
};

type TextDiffBlock =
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
    };

type TextDiffOptions = {
  /** Force a clean `before -> after` replacement for atomic single-line values such as enums, versions, or schedules. */
  atomic?: boolean;
};

const CONTEXT_LINES = 1;
const MIN_FOLD_LINES = 2;
const INLINE_EXCERPT_THRESHOLD = 240;
const INLINE_CONTEXT_CHARS = 60;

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
    const candidate = excerpt(pieces, INLINE_CONTEXT_CHARS);
    const truncated = Math.max(a.length, b.length) > INLINE_EXCERPT_THRESHOLD && candidate.some((piece) => piece.kind === "gap");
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
    };
  }

  const visible = new Array<boolean>(merged.length).fill(false);
  for (const index of changedIndices) {
    const start = Math.max(0, index - CONTEXT_LINES);
    const stop = Math.min(merged.length - 1, index + CONTEXT_LINES);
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

  const blocks: TextDiffBlock[] = [];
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
      blocks.push({
        kind: "fold",
        id: `fold-${rows[0]!.newLine}-${start}`,
        rows,
      });
    }
  }

  return { kind: "lines", blocks, added, removed, changed, maxLineNumber };
}
