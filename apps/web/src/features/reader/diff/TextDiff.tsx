import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { LineRows, type Band, type Line } from "../viewer/LineRows";
import { DIFF_DEL_CLASS, DIFF_INS_CLASS, DiffPieces } from "./DiffPieces";
import type { TextDiffLine, TextDiffModel } from "./text-diff";

const WHOLE_COLLAPSE_THRESHOLD = 8;
const WHOLE_PREVIEW_LINES = 6;

type TextDiffProps = {
  model: TextDiffModel;
  /** Expand all folded unchanged lines and excerpts. */
  showAll?: boolean;
  /** Controlled set of individually expanded fold block IDs (when omitted, managed internally). */
  openedFolds?: ReadonlySet<string>;
  /** Called when the user activates a fold band to reveal its unchanged lines. */
  onOpenFold?: (id: string) => void;
  /** Narrow layout (omits line-number gutter to maximize reading width, e.g. in drawers). */
  compact?: boolean;
  /** Fallback text when both sides are empty. */
  emptyLabel?: string;
  className?: string;
};

function lineId(blockIndex: number, rowIndex: number): string {
  return `b${blockIndex}-r${rowIndex}`;
}

function toLineRow(row: TextDiffLine, id: string, compact: boolean): Line {
  const lineNumber = row.kind === "del" ? row.oldLine : row.newLine;
  const content =
    row.kind === "change" ? (
      <DiffPieces pieces={row.pieces} />
    ) : row.kind === "add" ? (
      <ins className="no-underline">{row.text || <br />}</ins>
    ) : row.kind === "del" ? (
      <del className="no-underline">{row.text || <br />}</del>
    ) : (
      <span className="text-muted">{row.text || <br />}</span>
    );

  return {
    kind: "line",
    id,
    numbers: compact ? [] : [lineNumber],
    tone: row.kind === "ctx" ? undefined : row.kind,
    focusable: true,
    text: <span className="block ps-1.5">{content}</span>,
  };
}

/**
 * Shared diff renderer for plain text and Markdown values (policies, checks, model rules, restore previews).
 * Reuses the reader diff visual vocabulary (`--diff-*` tokens, `DiffPieces`, and `LineRows`).
 */
export function TextDiff({
  model,
  showAll = false,
  openedFolds,
  onOpenFold,
  compact = false,
  emptyLabel = "—",
  className,
}: TextDiffProps) {
  const { t } = useTranslation("reader");
  const [localOpenedFolds, setLocalOpenedFolds] = useState<ReadonlySet<string>>(() => new Set());
  const [wholeExpanded, setWholeExpanded] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const pendingFocusLineId = useRef<string | null>(null);

  const effectiveOpenedFolds = openedFolds ?? localOpenedFolds;

  useLayoutEffect(() => {
    const targetId = pendingFocusLineId.current;
    if (!targetId) return;
    const target = frameRef.current?.querySelector<HTMLElement>(`[data-line-id="${targetId}"]`);
    if (target) {
      target.focus({ preventScroll: true });
      pendingFocusLineId.current = null;
    }
  });

  if (model.kind === "empty") {
    return <span className={cn("text-soft", className)}>{emptyLabel}</span>;
  }

  if (model.kind === "whole") {
    const canFold = model.lines.length > WHOLE_COLLAPSE_THRESHOLD;
    const folded = canFold && !showAll && !wholeExpanded;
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
        <div className="px-2.5 py-2 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">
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
            onClick={() => setWholeExpanded((current) => !current)}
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
        className={cn("min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink", className)}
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
        className={cn("min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink", className)}
      >
        <DiffPieces pieces={showAll ? model.pieces : model.excerptPieces} />
      </div>
    );
  }

  const openFold = (foldId: string, firstRevealedLineId: string) => {
    pendingFocusLineId.current = firstRevealedLineId;
    if (onOpenFold) {
      onOpenFold(foldId);
    } else {
      setLocalOpenedFolds((current) => {
        const next = new Set(current);
        next.add(foldId);
        return next;
      });
    }
  };

  const rows: (Line | Band)[] = [];
  model.blocks.forEach((block, blockIndex) => {
    if (block.kind === "fold" && !showAll && !effectiveOpenedFolds.has(block.id)) {
      const firstId = lineId(blockIndex, 0);
      rows.push({
        kind: "band",
        id: block.id,
        onClick: () => openFold(block.id, firstId),
        content: (
          <>
            <span aria-hidden="true" className="shrink-0 select-none">⋯</span>
            <span className="min-w-0 truncate">
              {t("diff.showUnchangedLines", { count: block.rows.length })}
            </span>
          </>
        ),
      });
      return;
    }
    block.rows.forEach((row, rowIndex) => {
      rows.push(toLineRow(row, lineId(blockIndex, rowIndex), compact));
    });
  });

  return (
    <div data-text-diff="lines" className={cn("min-w-0", className)}>
      <LineRows
        frame={frameRef}
        rows={rows}
        signs="gutter"
        maxNumber={model.maxLineNumber}
        hideNumbersOnNarrow={!compact}
        className="font-sans text-xs text-ink [--pad:--spacing(2.5)] narrow:[--pad:--spacing(2.5)]"
      />
    </div>
  );
}
