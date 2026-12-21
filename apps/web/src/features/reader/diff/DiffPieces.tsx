import { cn } from "@/lib/utils";
import type { ExcerptPiece } from "./word-changes";

export const DIFF_INS_CLASS =
  "rounded-sm bg-diff-add-word px-1 py-px text-ink box-decoration-clone underline decoration-diff-add-line decoration-1 underline-offset-2 [text-decoration-skip-ink:none]";

export const DIFF_DEL_CLASS =
  "rounded-sm bg-diff-del-word px-1 py-px text-muted box-decoration-clone line-through decoration-diff-del-line decoration-1";

/** One piece of an inline word diff: shared text as written, additions underlined on green, removals struck through on red. */
export function DiffPiece({ piece, adjacent = false }: { piece: ExcerptPiece; adjacent?: boolean }) {
  if (piece.kind === "gap") return <span className="text-soft">…</span>;
  if (piece.kind === "same") return <>{piece.text}</>;
  return piece.kind === "add"
    ? <ins data-diff-piece="add" className={cn(DIFF_INS_CLASS, adjacent && "ms-0.5")}>{piece.text}</ins>
    : <del data-diff-piece="del" className={cn(DIFF_DEL_CLASS, adjacent && "ms-0.5")}>{piece.text}</del>;
}

/** Inline word diff pieces rendered with the shared PR / prose diff visual vocabulary. */
export function DiffPieces({ pieces }: { pieces: readonly ExcerptPiece[] }) {
  return (
    <>
      {pieces.map((piece, index) => {
        const previous = index > 0 ? pieces[index - 1]?.kind : undefined;
        const adjacent =
          (previous === "del" && piece.kind === "add") ||
          (previous === "add" && piece.kind === "del");
        return <DiffPiece key={index} piece={piece} adjacent={adjacent} />;
      })}
    </>
  );
}
