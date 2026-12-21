import type { HistoryValue } from "@alpacawork/contract";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { DiffBlock } from "@/features/reader/diff/DiffBlock";
import { DIFF_DEL_CLASS, DIFF_INS_CLASS } from "@/features/reader/diff/DiffPieces";
import { DiffLineCounts } from "@/features/reader/diff/DiffParts";
import { TextDiff } from "@/features/reader/diff/TextDiff";
import { buildTextDiff } from "@/features/reader/diff/text-diff";
import { cn } from "@/lib/utils";
import { buildCodeDiff, fieldLabel, resolveDiffValue } from "./format";

/** Scalar settings whose values are discrete tokens rather than prose, so before -> after reads more clearly than inline word diff. */
const ATOMIC_DIFF_FIELDS = new Set<HistoryValue["label"]>([
  "how",
  "editApproval",
  "savedVersion",
  "liveVersion",
  "modelState",
  "modelExpiry",
  "modelReturnVersion",
  "schedule",
]);

export function FieldDiffList({
  changes,
  variant = "detail",
}: {
  changes: readonly HistoryValue[];
  variant?: "detail" | "restore";
}) {
  const { t, i18n } = useTranslation("changes");
  const compact = variant === "restore";

  const { items, codeChanges } = useMemo(() => {
    const scalar: { change: HistoryValue; model: ReturnType<typeof buildTextDiff> }[] = [];
    const code: HistoryValue[] = [];
    for (const change of changes) {
      if (change.label === "code") {
        code.push(change);
        continue;
      }
      const before = resolveDiffValue(change, "before", t, i18n.language);
      const after = resolveDiffValue(change, "after", t, i18n.language);
      const model = buildTextDiff(before, after, {
        atomic: ATOMIC_DIFF_FIELDS.has(change.label),
      });
      scalar.push({ change, model });
    }
    return { items: scalar, codeChanges: code };
  }, [changes, t, i18n.language]);

  const hasComparison =
    variant === "restore" ||
    items.some(
      ({ model }) => model.kind === "inline" || model.kind === "lines" || model.kind === "replace",
    );
  const beforeLabel = variant === "restore" ? t("restore.current") : t("diff.before");
  const afterLabel = variant === "restore" ? t("restore.afterRestore") : t("diff.after");

  return (
    <div data-change-diff-list={variant} className="space-y-2">
      {items.length > 0 && (
        <div className="overflow-hidden rounded-md border border-line bg-bg text-xs">
          {hasComparison && (
            <div
              data-change-diff-legend=""
              className="flex flex-wrap items-center gap-1.5 border-b border-rule bg-well/60 px-2.5 py-1 text-micro text-muted"
            >
              <del className={DIFF_DEL_CLASS}>{beforeLabel}</del>
              <span aria-hidden="true">→</span>
              <ins className={DIFF_INS_CLASS}>{afterLabel}</ins>
            </div>
          )}
          <div className="divide-y divide-rule">
            {items.map(({ change, model }, index) => (
              <FieldDiffRow
                key={`${change.label}-${index}`}
                change={change}
                model={model}
                variant={variant}
                compact={compact}
                showWholeBadge={hasComparison}
              />
            ))}
          </div>
        </div>
      )}

      {codeChanges.map((change, index) => (
        <CodeDiffDisclosure
          key={`code-${index}`}
          change={change}
          defaultOpen={variant === "detail" && items.length === 0}
        />
      ))}
    </div>
  );
}

function FieldDiffRow({
  change,
  model,
  variant,
  compact,
  showWholeBadge,
}: {
  change: HistoryValue;
  model: ReturnType<typeof buildTextDiff>;
  variant: "detail" | "restore";
  compact: boolean;
  showWholeBadge: boolean;
}) {
  const { t } = useTranslation("changes");
  const [openedFolds, setOpenedFolds] = useState<ReadonlySet<string>>(() => new Set());
  const [showAllInline, setShowAllInline] = useState(false);

  const foldIds = useMemo(
    () => (model.kind === "lines" ? model.blocks.flatMap((block) => (block.kind === "fold" ? [block.id] : [])) : []),
    [model],
  );
  const canToggleFull =
    (model.kind === "lines" && foldIds.length > 0) || (model.kind === "inline" && model.truncated);
  const isShowingFull =
    model.kind === "lines"
      ? foldIds.length > 0 && foldIds.every((id) => openedFolds.has(id))
      : showAllInline;
  const fullBleed = model.kind === "lines" || model.kind === "whole";

  const toggleFull = () => {
    if (model.kind === "lines") {
      setOpenedFolds(isShowingFull ? new Set() : new Set(foldIds));
    } else if (model.kind === "inline") {
      setShowAllInline((current) => !current);
    }
  };

  const openFold = (id: string) => {
    setOpenedFolds((current) => {
      if (current.has(id)) return current;
      const next = new Set(current);
      next.add(id);
      return next;
    });
  };

  const stats =
    model.kind === "lines" ? (
      <DiffLineCounts
        added={model.added + model.changed}
        deleted={model.removed + model.changed}
      />
    ) : model.kind === "whole" && showWholeBadge ? (
      <span className={cn("font-medium", model.side === "add" ? "text-done" : "text-error")}>
        {model.side === "add" ? t("reader:diff.added") : t("reader:diff.removed")}
      </span>
    ) : null;

  return (
    <div
      data-change-diff-row={variant === "detail" ? change.label : undefined}
      data-restore-diff-row={variant === "restore" ? change.label : undefined}
      className="min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 bg-well/40 px-2.5 py-1.5">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-medium text-muted [overflow-wrap:anywhere]">
            {fieldLabel(t, change.label)}
          </span>
          {stats && (
            <span data-change-diff-stats="" className="inline-flex shrink-0 items-center text-xs">
              {stats}
            </span>
          )}
        </span>
        {canToggleFull && (
          <button
            type="button"
            data-text-diff-full-toggle=""
            aria-pressed={isShowingFull}
            onClick={toggleFull}
            className="shrink-0 cursor-pointer rounded-xs px-1.5 py-0.5 text-xs text-muted hover:bg-hover hover:text-ink active:bg-press narrow:min-h-8"
          >
            {isShowingFull ? t("reader:diff.showChangesOnly") : t("reader:diff.showFull")}
          </button>
        )}
      </div>
      <div className={cn("border-t border-rule/70", !fullBleed && "px-2.5 py-2")}>
        <TextDiff
          model={model}
          showFullInline={model.kind === "inline" ? showAllInline : undefined}
          openedFolds={model.kind === "lines" ? openedFolds : undefined}
          onOpenFold={model.kind === "lines" ? openFold : undefined}
          compact={compact}
          emptyLabel={t("diff.empty")}
        />
      </div>
    </div>
  );
}

function CodeDiffDisclosure({
  change,
  defaultOpen = false,
}: {
  change: HistoryValue;
  defaultOpen?: boolean;
}) {
  const { t } = useTranslation("changes");
  const [open, setOpen] = useState(defaultOpen);
  const diff = useMemo(() => buildCodeDiff(change.before, change.after), [change.before, change.after]);
  const wholeOnly = change.before === null || change.after === null;
  const lineCount = wholeOnly ? Math.max(diff.added, diff.removed) : 0;
  const summary = wholeOnly
    ? t("diff.codeLines", { count: lineCount })
    : t("diff.codeChanges", { added: diff.added, removed: diff.removed });
  const toggleText = wholeOnly
    ? open ? t("diff.hideCode") : t("diff.showCode")
    : open ? t("diff.hideCodeDiff") : t("diff.showCodeDiff");

  return (
    <div data-change-diff-row="code" className="overflow-hidden rounded-md border border-line bg-bg text-xs">
      <button
        type="button"
        data-change-code-toggle
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 bg-well/50 px-2.5 py-1.5 text-left text-xs text-muted hover:bg-hover narrow:min-h-10"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="font-medium text-ink">{fieldLabel(t, "code")}</span>
          <span className="truncate text-muted tabular-nums">{summary}</span>
        </span>
        <span className="inline-flex flex-none items-center gap-1 text-muted">
          <span>{toggleText}</span>
          <DisclosureChevron open={open} />
        </span>
      </button>
      {open && (
        <div data-change-code-diff className="border-t border-rule p-2">
          {diff.patch ? <DiffBlock text={diff.patch} /> : <span className="text-soft">{t("diff.empty")}</span>}
        </div>
      )}
    </div>
  );
}
