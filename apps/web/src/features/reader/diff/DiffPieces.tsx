import type { ExcerptPiece } from "./word-changes";

export const DIFF_INS_CLASS =
  "rounded-xs bg-diff-add-word px-0.5 underline decoration-done decoration-2 underline-offset-4 [text-decoration-skip-ink:none]";

export const DIFF_DEL_CLASS =
  "rounded-xs bg-diff-del-word px-0.5 line-through decoration-error";

/** One piece of an inline word diff: shared text as written, additions underlined on green, removals struck through on red. */
export function DiffPiece({ piece }: { piece: ExcerptPiece }) {
  if (piece.kind === "gap") return <span className="text-muted">…</span>;
  if (piece.kind === "same") return <>{piece.text}</>;
  return piece.kind === "add"
    ? <ins data-diff-piece="add" className={DIFF_INS_CLASS}>{piece.text}</ins>
    : <del data-diff-piece="del" className={DIFF_DEL_CLASS}>{piece.text}</del>;
}

/** Inline word diff pieces rendered with the shared PR / prose diff visual vocabulary. */
export function DiffPieces({ pieces }: { pieces: readonly ExcerptPiece[] }) {
  return <>{pieces.map((piece, index) => <DiffPiece key={index} piece={piece} />)}</>;
}
