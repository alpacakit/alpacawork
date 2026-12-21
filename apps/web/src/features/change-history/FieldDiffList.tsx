import type { HistoryValue } from "@alpacawork/contract";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { DiffBlock } from "@/features/reader/diff/DiffBlock";
import { DIFF_DEL_CLASS, DIFF_INS_CLASS } from "@/features/reader/diff/DiffPieces";
import { DIFF_FILE_HEAD, DiffLineCounts } from "@/features/reader/diff/DiffParts";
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
        <div className="space-y-1.5">
          {hasComparison && (
            <div
              data-change-diff-legend=""
              className="flex flex-wrap items-center gap-1.5 px-0.5 text-xs text-muted"
            >
              <del className={DIFF_DEL_CLASS}>{beforeLabel}</del>
              <span aria-hidden="true" className="text-soft">→</span>
              <ins className={DIFF_INS_CLASS}>{afterLabel}</ins>
            </div>
          )}
          <div className="overflow-hidden rounded-md border border-line bg-lit">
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

  const label = fieldLabel(t, change.label);
  const rowAttr =
    variant === "detail"
      ? { "data-change-diff-row": change.label }
      : { "data-restore-diff-row": change.label };

  if (model.kind === "lines") {
    return (
      <div {...rowAttr} className="min-w-0">
        <div
          className={cn(
            DIFF_FILE_HEAD,
            "flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-1.5 narrow:px-2.5",
          )}
        >
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
            <span className="font-semibold text-ink [overflow-wrap:anywhere]">{label}</span>
            <span data-change-diff-stats="" className="inline-flex shrink-0 items-center font-medium">
              <DiffLineCounts
                added={model.added + model.changed}
                deleted={model.removed + model.changed}
              />
            </span>
          </span>
          {canToggleFull && (
            <button
              type="button"
              data-text-diff-full-toggle=""
              aria-pressed={isShowingFull}
              onClick={toggleFull}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-line bg-lit px-2 py-0.5 text-xs font-medium text-muted transition-colors hover:bg-hover hover:text-ink active:bg-press narrow:min-h-8"
            >
              <Icon name={isShowingFull ? "fold" : "unfold"} className="size-3 text-soft" />
              <span>
                {isShowingFull ? t("reader:diff.showChangesOnly") : t("reader:diff.showFull")}
              </span>
            </button>
          )}
        </div>
        <TextDiff
          model={model}
          openedFolds={openedFolds}
          onOpenFold={openFold}
          compact={compact}
          emptyLabel={t("diff.empty")}
        />
      </div>
    );
  }

  return (
    <div
      {...rowAttr}
      className={cn(
        "min-w-0 space-y-1 px-3 py-2.5 narrow:px-2.5",
        model.kind === "whole" &&
          (model.side === "add"
            ? "border-s-2 border-s-diff-add-line bg-diff-add"
            : "border-s-2 border-s-diff-del-line bg-diff-del"),
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          <span className="font-medium text-muted [overflow-wrap:anywhere]">{label}</span>
          {model.kind === "whole" && showWholeBadge && (
            <span
              data-change-diff-stats=""
              className={cn(
                "inline-flex shrink-0 items-center rounded-xs border bg-lit px-1.5 text-xs font-medium",
                model.side === "add" ? "border-diff-add-line text-done" : "border-diff-del-line text-error",
              )}
            >
              {model.side === "add" ? t("reader:diff.added") : t("reader:diff.removed")}
            </span>
          )}
        </span>
        {canToggleFull && (
          <button
            type="button"
            data-text-diff-full-toggle=""
            aria-pressed={isShowingFull}
            onClick={toggleFull}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-line bg-side px-2 py-0.5 text-xs font-medium text-muted transition-colors hover:bg-hover hover:text-ink active:bg-press narrow:min-h-8"
          >
            <Icon name={isShowingFull ? "fold" : "unfold"} className="size-3 text-soft" />
            <span>
              {isShowingFull ? t("reader:diff.showChangesOnly") : t("reader:diff.showFull")}
            </span>
          </button>
        )}
      </div>
      <TextDiff
        model={model}
        showFullInline={model.kind === "inline" ? showAllInline : undefined}
        compact={compact}
        emptyLabel={t("diff.empty")}
      />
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
  const toggleText = wholeOnly
    ? open ? t("diff.hideCode") : t("diff.showCode")
    : open ? t("diff.hideCodeDiff") : t("diff.showCodeDiff");

  return (
    <div data-change-diff-row="code" className="overflow-hidden rounded-md border border-line bg-lit text-xs">
      <button
        type="button"
        data-change-code-toggle
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 bg-well px-3 py-2 text-left text-xs text-muted transition-colors hover:bg-hover hover:text-ink active:bg-press narrow:min-h-10 narrow:px-2.5"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="font-semibold text-ink">{fieldLabel(t, "code")}</span>
          {wholeOnly ? (
            <span className="truncate text-muted tabular-nums">
              {t("diff.codeLines", { count: lineCount })}
            </span>
          ) : (
            <span className="shrink-0 font-medium">
              <DiffLineCounts added={diff.added} deleted={diff.removed} />
            </span>
          )}
        </span>
        <span className="inline-flex flex-none items-center gap-1 text-muted">
          <span>{toggleText}</span>
          <DisclosureChevron open={open} />
        </span>
      </button>
      {open && (
        <div data-change-code-diff className="border-t border-rule p-2.5 narrow:p-2">
          {diff.patch ? <DiffBlock text={diff.patch} /> : <span className="text-soft">{t("diff.empty")}</span>}
        </div>
      )}
    </div>
  );
}
