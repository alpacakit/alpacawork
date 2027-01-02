import type { HistoryValue } from "@alpacawork/contract";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { ITEM_LABEL } from "@/components/ui/summary-grid";
import { HelpTip } from "@/components/ui/tip";
import { UnifiedFileDiff } from "@/features/reader/diff/DiffPages";
import { DiffLineCounts } from "@/features/reader/diff/DiffParts";
import { TextDiff } from "@/features/reader/diff/TextDiff";
import { readDiff } from "@/features/reader/diff/diff-files";
import { buildTextDiff } from "@/features/reader/diff/text-diff";
import { CHANGE_INK } from "@/components/ui/tone";
import { cn } from "@/lib/utils";
import { buildCodeDiff, fieldLabel, readsTheSame, resolveDiffValue } from "./format";
import { DIFF_FILE_HEAD } from "@/components/ui/diff-look";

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

/** The line that says a side, drawn over the edge so that words keep one start with it and without it. */
const SIDE_LINE = "relative before:absolute before:inset-y-0 before:start-0 before:w-0.5";
const SIDE_INK = { add: "before:bg-diff-add-line", del: "before:bg-diff-del-line" } as const;

/** What a setting is, beside its name, where the name alone does not say it. */
export function FieldHelp({ field }: { field: HistoryValue["label"] }) {
  const { t } = useTranslation("changes");
  if (field !== "savedVersion" && field !== "liveVersion" && field !== "instructions") return null;
  const name = fieldLabel(t, field);
  return <HelpTip label={t("fieldHelp.about", { name })} heading={name}>{t(`fieldHelp.${field}`)}</HelpTip>;
}

export function FieldDiffList({
  changes,
  variant = "detail",
  unnamed = false,
  stood = false,
}: {
  changes: readonly HistoryValue[];
  variant?: "detail" | "restore";
  /** The one setting it shows is named right over it. */
  unnamed?: boolean;
  /** The thing was there before and after, so that a value on one side alone came or went by itself. */
  stood?: boolean;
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
      // The code diff below still shows such a rewrite.
      if (readsTheSame(change, t, i18n.language)) continue;
      const atomic = ATOMIC_DIFF_FIELDS.has(change.label);
      const [before, after] = (["before", "after"] as const).map((side) =>
        resolveDiffValue(change, side, t, i18n.language) ?? (atomic && stood ? t("diff.empty") : null));
      const model = buildTextDiff(before!, after!, { atomic });
      scalar.push({ change, model });
    }
    return { items: scalar, codeChanges: code };
  }, [changes, stood, t, i18n.language]);

  // A thing that only came or only went has nothing to compare: its frame has the side's line, without
  // the fill, the added/removed badge or the current -> restored legend.
  const sides = new Set<"add" | "del" | "both">([
    ...items.flatMap(({ model }) => (model.kind === "empty" ? [] : [model.kind === "whole" ? model.side : "both" as const])),
    ...codeChanges.map((change) => (change.before === null ? "add" as const : change.after === null ? "del" as const : "both" as const)),
  ]);
  const comparable = stood || sides.size > 1 || sides.has("both");
  const only = sides.values().next().value, side = comparable || only === "both" ? undefined : only;

  return (
    <div data-change-diff-list={variant} className="flex flex-col gap-2">
      {items.length > 0 && (
        <div className="flex flex-col gap-2">
          {variant === "restore" && comparable && (
            <div
              data-change-diff-legend=""
              className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted"
            >
              {(["current", "afterRestore"] as const).map((each) => <span key={each} className="flex items-center gap-1.5">
                <span aria-hidden="true" className={cn("size-3 rounded-mark border", each === "current" ? "border-diff-del-line bg-diff-del-word" : "border-diff-add-line bg-diff-add-word")} />
                {t(`restore.${each}`)}
              </span>)}
            </div>
          )}
          <div className={cn("overflow-hidden rounded-control border border-line bg-surface", side && [SIDE_LINE, SIDE_INK[side]])}>
            <div className="divide-y divide-line">
              {items.map(({ change, model }, index) => (
                <FieldDiffRow
                  key={`${change.label}-${index}`}
                  change={change}
                  model={model}
                  variant={variant}
                  compact={compact}
                  comparable={comparable}
                  unnamed={unnamed}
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
  unnamed,
}: {
  change: HistoryValue;
  model: ReturnType<typeof buildTextDiff>;
  variant: "detail" | "restore";
  compact: boolean;
  comparable: boolean;
  unnamed: boolean;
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
      variant="quiet"
      size="small"
      data-text-diff-full-toggle=""
      aria-expanded={isShowingFull}
      onClick={toggleFull}
      className="-me-2 shrink-0 text-xs text-ink [--touch-room-y:--spacing(2)]"
    >
      <DisclosureChevron open={isShowingFull} />
      {isShowingFull ? t("reader:diff.showChangesOnly") : t("reader:diff.showFull")}
    </Button>
  ) : null;

  const name = !unnamed && <>
    <span className={cn(ITEM_LABEL, "[overflow-wrap:anywhere]")}>{label}</span>
    <FieldHelp field={change.label} />
  </>;

  if (model.kind === "lines") {
    return (
      <div {...rowAttr} className="min-w-0">
        <div
          className={cn(
            DIFF_FILE_HEAD,
            "flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-2",
          )}
        >
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
            {name}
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
        "flex min-w-0 flex-col gap-1 px-3 py-2",
        model.kind === "whole" && comparable && [SIDE_LINE, SIDE_INK[model.side], model.side === "add" ? "bg-diff-add" : "bg-diff-del"],
      )}
    >
      {(!unnamed || fullToggle || model.kind === "whole" && comparable) && <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          {name}
          {model.kind === "whole" && comparable && (
            <span
              data-change-diff-stats=""
              className={cn(
                "inline-flex shrink-0 items-center rounded-mark border bg-surface px-1.5 text-xs font-medium",
                model.side === "add" ? cn("border-diff-add-line", CHANGE_INK.added) : cn("border-diff-del-line", CHANGE_INK.removed),
              )}
            >
              {model.side === "add" ? t("reader:diff.added") : t("reader:diff.removed")}
            </span>
          )}
        </span>
        {fullToggle}
      </div>}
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
  const diff = useMemo(() => buildCodeDiff(change.before, change.after), [change.before, change.after]);
  const parsed = useMemo(() => (diff.patch ? readDiff(diff.patch) : null), [diff.patch]);

  if (!diff.patch || !parsed) {
    return (
      <div data-change-diff-row="code" className="rounded-box border border-line bg-surface px-3 py-2 text-xs text-soft">
        <span className="me-2 font-semibold text-ink">{fieldLabel(t, "code")}</span>
        {t("diff.empty")}
      </div>
    );
  }

  return (
    <div data-change-diff-row="code" className="min-w-0">
      <UnifiedFileDiff
        diff={diff.patch}
        parsedDiff={parsed}
        collapseLabel={<span className="font-semibold text-ink">{fieldLabel(t, "code")}</span>}
        defaultOpen={defaultOpen}
      />
    </div>
  );
}
