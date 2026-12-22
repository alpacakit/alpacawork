import type { HistoryValue } from "@alpacawork/contract";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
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
  "trigger",
  "ai",
  "destinations",
]);

/** Settings read from an automation's code. One can be rewritten there without changing what it means. */
const CODE_SETTINGS = new Set<HistoryValue["label"]>(["trigger", "limits", "ai"]);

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
      // The code diff below still shows such a rewrite.
      if (before === after && CODE_SETTINGS.has(change.label)) continue;
      const model = buildTextDiff(before, after, {
        atomic: ATOMIC_DIFF_FIELDS.has(change.label),
      });
      scalar.push({ change, model });
    }
    return { items: scalar, codeChanges: code };
  }, [changes, t, i18n.language]);

  // A change that only creates or only deletes has nothing to compare: its rows keep the side's line, without the
  // fill, the added/removed badge or the current -> restored legend.
  const sides = new Set([
    ...items.flatMap(({ model }) => (model.kind === "empty" ? [] : [model.kind === "whole" ? model.side : "both"])),
    ...codeChanges.map((change) => (change.before === null ? "add" : change.after === null ? "del" : "both")),
  ]);
  const comparable = sides.size > 1 || sides.has("both");

  return (
    <div data-change-diff-list={variant} className="space-y-2">
      {items.length > 0 && (
        <div className="space-y-1.5">
          {variant === "restore" && comparable && (
            <div
              data-change-diff-legend=""
              className="flex flex-wrap items-center gap-1.5 px-0.5 text-xs text-muted"
            >
              <del className={DIFF_DEL_CLASS}>{t("restore.current")}</del>
              <span aria-hidden="true" className="text-soft">→</span>
              <ins className={DIFF_INS_CLASS}>{t("restore.afterRestore")}</ins>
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
                  comparable={comparable}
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
  comparable,
}: {
  change: HistoryValue;
  model: ReturnType<typeof buildTextDiff>;
  variant: "detail" | "restore";
  compact: boolean;
  comparable: boolean;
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

  const fullToggle = canToggleFull ? (
    <Button
      type="button"
      variant="outline"
      data-text-diff-full-toggle=""
      aria-pressed={isShowingFull}
      onClick={toggleFull}
      className="min-h-7 shrink-0 gap-1 py-0.5 text-xs text-muted hover:text-ink active:bg-press narrow:min-h-8"
    >
      <Icon name={isShowingFull ? "fold" : "unfold"} className="size-3 text-soft" />
      <span>
        {isShowingFull ? t("reader:diff.showChangesOnly") : t("reader:diff.showFull")}
      </span>
    </Button>
  ) : null;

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
          {fullToggle}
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
        model.kind === "whole" && [
          "border-s-2",
          model.side === "add" ? "border-s-diff-add-line" : "border-s-diff-del-line",
          comparable && (model.side === "add" ? "bg-diff-add" : "bg-diff-del"),
        ],
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          <span className="font-medium text-muted [overflow-wrap:anywhere]">{label}</span>
          {model.kind === "whole" && comparable && (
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
        {fullToggle}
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
