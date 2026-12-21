import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { LineRows, type Band, type Line } from "../viewer/LineRows";
import { DIFF_DEL_CLASS, DIFF_INS_CLASS, DiffPieces } from "./DiffPieces";
import type { TextDiffLine, TextDiffModel } from "./text-diff";

const WHOLE_COLLAPSE_THRESHOLD = 8;
const WHOLE_PREVIEW_LINES = 6;
const EMPTY_FOLDS: ReadonlySet<string> = new Set();

type TextDiffProps = {
  model: TextDiffModel;
  /** Expand an excerpted single-line inline diff to show all unchanged characters. */
  showFullInline?: boolean;
  /** Controlled set of expanded fold block IDs for multiline diffs. */
  openedFolds?: ReadonlySet<string>;
  /** Called when the user activates a fold band to reveal its unchanged lines. */
  onOpenFold?: (id: string) => void;
  /** Narrow layout (omits line-number gutter to maximize reading width, e.g. in drawers). */
  compact?: boolean;
  /** Fallback text when both sides are empty. */
  emptyLabel?: string;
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
  showFullInline = false,
  openedFolds = EMPTY_FOLDS,
  onOpenFold,
  compact = false,
  emptyLabel = "—",
}: TextDiffProps) {
  const { t } = useTranslation("reader");
  const [wholeExpanded, setWholeExpanded] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const pendingFocusLineId = useRef<string | null>(null);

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
    return <span className="text-sm text-soft">{emptyLabel}</span>;
  }

  if (model.kind === "whole") {
    const canFold = model.lines.length > WHOLE_COLLAPSE_THRESHOLD;
    const folded = canFold && !wholeExpanded;
    const visibleText = folded ? model.lines.slice(0, WHOLE_PREVIEW_LINES).join("\n") : model.text;
    const remaining = model.lines.length - WHOLE_PREVIEW_LINES;
    const added = model.side === "add";

    return (
      <div
        data-text-diff="whole"
        data-text-diff-side={model.side}
        className="min-w-0 text-sm text-ink"
      >
        <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">
          {added ? (
            <ins className="no-underline">{visibleText}</ins>
          ) : (
            <del className="no-underline">{visibleText}</del>
          )}
        </div>
        {canFold && (
          <button
            type="button"
            data-text-diff-whole-toggle=""
            aria-expanded={!folded}
            onClick={() => setWholeExpanded((current) => !current)}
            className="group mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-line bg-lit px-2.5 py-1 text-left text-xs font-medium text-muted transition-colors hover:bg-hover hover:text-ink active:bg-press narrow:min-h-10"
          >
            <Icon
              name={folded ? "unfold" : "fold"}
              className="size-3.5 text-soft transition-colors group-hover:text-ink"
            />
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
        className="min-w-0 text-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-ink"
      >
        <del data-diff-piece="del" className={DIFF_DEL_CLASS}>{model.before}</del>
        <span aria-hidden="true" className="mx-2 select-none text-soft">→</span>
        <ins data-diff-piece="add" className={DIFF_INS_CLASS}>{model.after}</ins>
      </div>
    );
  }

  if (model.kind === "inline") {
    return (
      <div
        data-text-diff="inline"
        className="min-w-0 text-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-ink"
      >
        <DiffPieces pieces={showFullInline ? model.pieces : model.excerptPieces} />
      </div>
    );
  }

  const openFold = (foldId: string, firstRevealedLineId: string) => {
    if (!onOpenFold) return;
    pendingFocusLineId.current = firstRevealedLineId;
    onOpenFold(foldId);
  };

  const rows: (Line | Band)[] = [];
  model.blocks.forEach((block, blockIndex) => {
    if (block.kind === "fold" && !openedFolds.has(block.id)) {
      const firstId = lineId(blockIndex, 0);
      rows.push({
        kind: "band",
        id: block.id,
        onClick: () => openFold(block.id, firstId),
        content: (
          <>
            <Icon
              name="unfold"
              className="size-3.5 text-soft transition-colors group-hover:text-ink"
            />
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
    <div data-text-diff="lines" className="min-w-0">
      <LineRows
        frame={frameRef}
        rows={rows}
        signs="gutter"
        maxNumber={model.maxLineNumber}
        hideNumbersOnNarrow={!compact}
        className="font-sans text-sm text-ink [--pad:--spacing(3)] narrow:[--pad:--spacing(2.5)] [&>[data-line]>*]:py-0.5"
      />
    </div>
  );
}
