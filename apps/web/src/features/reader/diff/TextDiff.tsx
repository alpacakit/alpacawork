import { useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { DIFF_DEL_CLASS, DIFF_INS_CLASS, DiffPieces } from "./DiffPieces";
import type { TextDiffLine, TextDiffModel } from "./text-diff";

const WHOLE_COLLAPSE_THRESHOLD = 8;
const WHOLE_PREVIEW_LINES = 6;

type TextDiffProps = {
  model: TextDiffModel;
  /** Expand all folded unchanged lines and excerpts. */
  showAll?: boolean;
  /** Narrow layout (omits line-number gutter to maximize reading width, e.g. in drawers). */
  compact?: boolean;
  /** Fallback text when both sides are empty. */
  emptyLabel?: string;
  className?: string;
};

/**
 * Shared diff renderer for plain text and Markdown values (policies, checks, model rules, restore previews).
 * Reuses the reader diff visual vocabulary (`--diff-*` tokens, `DiffPieces`, and subgrid line alignment).
 */
export function TextDiff({
  model,
  showAll = false,
  compact = false,
  emptyLabel = "—",
  className,
}: TextDiffProps) {
  const { t } = useTranslation("reader");
  const [foldState, setFoldState] = useState<{ model: TextDiffModel; opened: Set<string>; wholeExpanded: boolean }>(() => ({
    model,
    opened: new Set(),
    wholeExpanded: false,
  }));
  if (foldState.model !== model) {
    setFoldState({ model, opened: new Set(), wholeExpanded: false });
  }

  if (model.kind === "empty") {
    return <span className={cn("text-soft", className)}>{emptyLabel}</span>;
  }

  if (model.kind === "whole") {
    const canFold = model.lines.length > WHOLE_COLLAPSE_THRESHOLD;
    const folded = canFold && !showAll && !foldState.wholeExpanded;
    const visibleText = folded ? model.lines.slice(0, WHOLE_PREVIEW_LINES).join("\n") : model.text;
    const remaining = model.lines.length - WHOLE_PREVIEW_LINES;
    const added = model.side === "add";

    return (
      <div
        data-text-diff="whole"
        data-text-diff-side={model.side}
        className={cn(
          "min-w-0 border-s-3",
          added ? "border-done bg-diff-add/50" : "border-error bg-diff-del/50",
          className,
        )}
      >
        <div className="px-2.5 py-2 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">
          {added ? (
            <ins className="no-underline">{visibleText}</ins>
          ) : (
            <del className="no-underline">{visibleText}</del>
          )}
        </div>
        {canFold && !showAll && (
          <button
            type="button"
            data-text-diff-whole-toggle=""
            aria-expanded={!folded}
            onClick={() =>
              setFoldState((current) => ({ ...current, wholeExpanded: !current.wholeExpanded }))
            }
            className="flex w-full cursor-pointer items-center gap-1.5 border-t border-rule/80 bg-well/60 px-2.5 py-1 text-left text-xs text-muted hover:bg-hover active:bg-press narrow:min-h-10"
          >
            <span>
              {folded
                ? t("diff.showMoreLines", { count: remaining })
                : t("diff.collapseLines")}
            </span>
          </button>
        )}
      </div>
    );
  }

  if (model.kind === "replace") {
    return (
      <div
        data-text-diff="replace"
        className={cn("min-w-0 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-ink", className)}
      >
        <del data-diff-piece="del" className={DIFF_DEL_CLASS}>{model.before}</del>
        <span aria-hidden="true" className="mx-1.5 select-none text-muted">→</span>
        <ins data-diff-piece="add" className={DIFF_INS_CLASS}>{model.after}</ins>
      </div>
    );
  }

  if (model.kind === "inline") {
    return (
      <div
        data-text-diff="inline"
        className={cn("min-w-0 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-ink", className)}
      >
        <DiffPieces pieces={showAll ? model.pieces : model.excerptPieces} />
      </div>
    );
  }

  const digits = Math.max(2, String(model.maxLineNumber).length);
  const gridStyle = {
    "--digits": `${digits}ch`,
    "--wide": "calc(var(--digits) + 0.875rem) 2ch minmax(0, 1fr)",
    "--narrow": "2ch minmax(0, 1fr)",
  } as CSSProperties;

  const openFold = (id: string) => {
    setFoldState((current) => {
      const opened = new Set(current.opened);
      opened.add(id);
      return { ...current, opened };
    });
  };

  return (
    <div
      data-text-diff="lines"
      style={gridStyle}
      className={cn(
        "grid min-w-0 leading-relaxed",
        compact ? "grid-cols-(--narrow)" : "grid-cols-(--wide) narrow:grid-cols-(--narrow)",
        className,
      )}
    >
      {model.blocks.map((block, blockIndex) => {
        if (block.kind === "fold" && !showAll && !foldState.opened.has(block.id)) {
          const label = block.heading
            ? t("diff.omittedLinesInSection", { count: block.rows.length, section: block.heading })
            : t("diff.omittedLines", { count: block.rows.length });
          return (
            <button
              key={block.id}
              type="button"
              data-text-diff-fold={block.id}
              aria-label={t("diff.expandOmitted")}
              onClick={() => openFold(block.id)}
              className="col-span-full flex w-full min-w-0 cursor-pointer items-center gap-1.5 border-y border-rule bg-well/70 px-2.5 py-1 text-left text-xs text-muted hover:bg-hover active:bg-press first:border-t-0 last:border-b-0 narrow:min-h-10"
            >
              <span aria-hidden="true" className="shrink-0 select-none">⋯</span>
              <span className="min-w-0 truncate">{label}</span>
            </button>
          );
        }

        const rows = block.rows;
        return rows.map((row, rowIndex) => (
          <TextDiffRow
            key={`${blockIndex}-${rowIndex}-${row.kind}-${row.oldLine ?? "n"}-${row.newLine ?? "n"}`}
            row={row}
            compact={compact}
          />
        ));
      })}
    </div>
  );
}

function TextDiffRow({ row, compact }: { row: TextDiffLine; compact: boolean }) {
  const numberHidden = compact ? "hidden" : "narrow:hidden";
  const lineNumber = row.kind === "del" ? row.oldLine : row.newLine;
  const rowGround =
    row.kind === "add" ? "bg-diff-add" : row.kind === "del" ? "bg-diff-del" : undefined;
  const gutterGround =
    row.kind === "add"
      ? "bg-diff-add-number text-done"
      : row.kind === "del"
        ? "bg-diff-del-number text-error"
        : "text-soft";
  const sign =
    row.kind === "add" ? "+" : row.kind === "del" ? "−" : row.kind === "change" ? "·" : "";
  const signTone =
    row.kind === "add"
      ? "text-done"
      : row.kind === "del"
        ? "text-error"
        : row.kind === "change"
          ? "text-muted"
          : "text-soft";

  return (
    <div
      data-text-diff-line={row.kind}
      className={cn("col-span-full grid min-h-[1lh] grid-cols-subgrid", rowGround)}
    >
      <span
        aria-hidden="true"
        className={cn(
          "select-none py-0.5 pe-2 text-end font-mono tabular-nums",
          gutterGround,
          numberHidden,
        )}
      >
        {lineNumber}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "select-none py-0.5 text-center font-mono font-medium",
          row.kind === "add" && "bg-diff-add-number",
          row.kind === "del" && "bg-diff-del-number",
          signTone,
        )}
      >
        {sign}
      </span>
      <span
        className={cn(
          "min-w-0 py-0.5 ps-1.5 pe-2.5 whitespace-pre-wrap [overflow-wrap:anywhere]",
          row.kind === "ctx" ? "text-muted" : "text-ink",
        )}
      >
        {row.kind === "change" ? (
          <DiffPieces pieces={row.pieces} />
        ) : row.kind === "add" ? (
          <ins className="no-underline">{row.text || <br />}</ins>
        ) : row.kind === "del" ? (
          <del className="no-underline">{row.text || <br />}</del>
        ) : (
          row.text || <br />
        )}
      </span>
    </div>
  );
}
