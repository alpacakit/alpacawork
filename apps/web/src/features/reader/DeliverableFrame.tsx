import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { formatLogTime } from "@/domain/time";
import type { DeliverableMode } from "@/domain/viewer-target";
import { cn } from "@/lib/utils";
import { expandMobileSheetIfNarrow, openInboxCheck, openInboxDeliverable } from "../inbox/state";
import { useDeliverableFrameState, useDeliverableReviews } from "./deliverable-data";
import { hasActiveNg } from "./deliverable-evidence";
import { DeliverableModeToggle } from "./DeliverableModeToggle";
import { DeliverableChangeStack, DeliverablePartCompare, DeliverablePartView } from "./DeliverablePartView";
import { VerdictSquare } from "./VerdictSquare";

type Props = {
  deliverable: string;
  version?: number;
  part?: string;
  against?: number;
  show?: DeliverableMode;
  /** The writer's words for this embed (a Markdown image's alt text): what tells it apart from the frames beside it. */
  caption?: string;
  size: "inline" | "card" | "full";
  /** The space around the frame, the text it stands in decides (MarkdownBody's flow). */
  className?: string;
};

/** Reference to a deliverable version embedded inside report text or cards; opens inline without modals. */
export function DeliverableLink({
  children,
  ...props
}: Omit<Props, "size" | "caption"> & { children: ReactNode }) {
  return (
    <button
      type="button"
      className="inline-link inline cursor-pointer p-0 text-left"
      onClick={() => openInboxDeliverable(undefined, props.deliverable, { version: props.version, mode: props.show, part: props.part })}
    >
      {children}
    </button>
  );
}

// Structured two-band surface matching DeliverableStage and SourceCode: a hairline-delimited header for
// identity and mode switching, over a quiet content body so media and prose never compete with chrome.
const SHELL = "flex min-w-0 flex-col overflow-hidden rounded-(--inbox-r-md) border border-line bg-lit";
const CAPTION = "m-0 min-w-[min(14rem,100%)] flex-1 text-sm font-semibold wrap-anywhere text-ink";

/**
 * Compact inline/card deliverable preview for Markdown embeds; expanding routes directly
 * to the center deliverable tab without opening a modal dialog.
 *
 * Several frames of one deliverable share its name, version and change note, so the frame leads with what differs:
 * the writer's caption, or the part the embed names. The frame stands, caption included, while its read waits or
 * fails, so the reader knows which picture is coming and what follows it moves little.
 */
export function DeliverableFrame(props: Props) {
  const { t, i18n } = useTranslation("reader");
  const id = props.deliverable;
  const [modeOverride, setModeOverride] = useState<DeliverableMode | undefined>(undefined);

  useEffect(() => {
    setModeOverride(undefined);
  }, [props.deliverable, props.version, props.against, props.show, props.part]);

  const {
    read,
    comparison,
    data,
    current,
    base,
    mode,
    availableModes,
    visibleChangeParts,
    focusComparisons,
    preferWholeCompare,
    annotationsFor,
    isComparing,
    options,
    part,
    pair,
    taskId,
  } = useDeliverableFrameState({
    id,
    version: props.version,
    against: props.against,
    requestedMode: modeOverride ?? props.show,
    label: props.part,
  });

  const { review, previous } = useDeliverableReviews(id, current?.number, {
    base: isComparing ? base : undefined,
    enabled: isComparing || hasActiveNg(data?.verdicts ?? []),
  });

  const caption = props.caption?.trim();
  if (!data) {
    return (
      <section data-deliverable-frame="" aria-label={caption || id} aria-busy={read.isPending || undefined} className={cn(SHELL, props.className)}>
        {caption && (
          <div data-frame-header="" className="border-b border-line px-(--inbox-sp-3) py-(--inbox-sp-2)">
            <p data-frame-caption="" className={CAPTION}>{caption}</p>
          </div>
        )}
        <div data-frame-body="" className="p-(--inbox-sp-3)">
          {read.isPending
            ? <RegionSkeleton shape="picture" />
            : <ReadFailure error={read.error} what={t("deliverable.readFailed")} retry={() => read.refetch()} />}
        </div>
      </section>
    );
  }

  const name = data.deliverable.name;
  const named = caption || (props.part && options.length > 1 ? part?.label : undefined);
  const lead = named && named !== name ? named : undefined;
  const opened = {
    version: current?.number,
    mode: modeOverride ?? props.show ?? (props.against ? "compare" : undefined),
    part: props.part,
  };
  const versionLabel = current && t("deliverable.version", { n: current.number });
  const reasons = [...previous.ngVerdicts, ...review.ngVerdicts];
  const hasMultipleVersions = (data.latest ?? 0) > 1;
  const showActions = !!current && (availableModes.length >= 2 || hasMultipleVersions);
  const full = props.size === "full";

  return (
    <section
      data-deliverable-frame=""
      data-deliverable-view={mode}
      aria-label={lead ?? name}
      className={cn(SHELL, props.className)}
    >
      <header data-frame-header="" className="flex flex-col gap-(--inbox-sp-2) border-b border-line px-(--inbox-sp-3) py-(--inbox-sp-2)">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-(--inbox-sp-2) gap-y-(--inbox-sp-1)">
          {lead && <p data-frame-caption="" className={CAPTION}>{lead}</p>}
          <div className={cn("flex min-w-0 max-w-full items-center gap-(--inbox-sp-1)", lead ? "-ml-(--inbox-sp-1)" : "flex-1")}>
            <Button
              type="button"
              variant="quiet"
              data-frame-title=""
              aria-label={[t("deliverable.open"), name, versionLabel].join(" ")}
              title={current ? formatLogTime(current.created_at, i18n.language) : name}
              className={cn(
                "h-(--inbox-ctrl-sm-h) min-h-(--inbox-ctrl-sm-h) min-w-0 max-w-full gap-1 px-(--inbox-sp-1) whitespace-nowrap hover:underline",
                lead ? "text-xs text-muted hover:text-ink" : "-ml-(--inbox-sp-1) text-sm font-semibold text-ink",
              )}
              onClick={() => openInboxDeliverable(taskId || undefined, id, opened)}
            >
              <span className="truncate">{name}</span>
              {versionLabel && (
                <span className="shrink-0 text-xs font-normal tabular-nums text-muted">{versionLabel}</span>
              )}
              <Icon name="right" className="size-3.5 shrink-0 text-soft" />
            </Button>
            {current && data.latest && current.number !== data.latest && (
              <Button
                type="button"
                variant="quiet"
                className="h-(--inbox-ctrl-sm-h) min-h-(--inbox-ctrl-sm-h) shrink-0 px-(--inbox-sp-1) text-xs whitespace-nowrap text-muted underline hover:text-ink"
                onClick={() => openInboxDeliverable(taskId || undefined, id, { ...opened, version: data.latest ?? undefined })}
              >
                {t("deliverable.latest", { n: data.latest })}
              </Button>
            )}
          </div>
        </div>
        {showActions && (
          <div className="flex flex-wrap items-center justify-between gap-x-(--inbox-sp-2) gap-y-(--inbox-sp-1)">
            <DeliverableModeToggle
              availableModes={availableModes}
              mode={mode}
              onSelect={next => {
                if (next === "compare") expandMobileSheetIfNarrow();
                setModeOverride(next);
              }}
            />
            {hasMultipleVersions && (
              <Button
                type="button"
                variant="quiet"
                data-stage-toggle=""
                className="ml-auto h-(--inbox-ctrl-sm-h) min-h-(--inbox-ctrl-sm-h) shrink-0 gap-1 px-(--inbox-sp-2) whitespace-nowrap narrow:px-(--inbox-sp-1)"
                onClick={() => openInboxDeliverable(taskId || undefined, id, { ...opened, history: true })}
              >
                <Icon name="history" className="size-3.5 shrink-0" />
                <span>{t("deliverable.history")}</span>
                <Icon name="right" className="size-3.5 shrink-0 text-soft" />
              </Button>
            )}
          </div>
        )}
      </header>
      <div data-frame-body="" className="flex min-w-0 flex-col gap-(--inbox-sp-3) p-(--inbox-sp-3)">
        {!lead && current?.change && <p className="m-0 text-xs text-muted">{current.change}</p>}
        {reasons.map(v => (
          <Button
            key={`${v.task}:${v.item}:${v.seq}:${v.version}`}
            type="button"
            variant="quiet"
            onClick={() => openInboxCheck(v.task, v.item, v.seq)}
            className="min-h-(--inbox-ctrl-h) rounded-(--inbox-r-sm) bg-verdict-ng-wash px-(--inbox-sp-2) py-(--inbox-sp-2) text-left whitespace-normal text-ink hover:bg-verdict-ng-wash-hover narrow:min-h-11 pointer-coarse:min-h-11"
          >
            {/* Two lines tell why; the whole reason is one press away, so frames of one version do not repeat a long block. */}
            <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">
              <span className="mr-1.5 inline-flex items-center gap-1 align-middle text-xs font-semibold text-(--sent-back)">
                <VerdictSquare kind="ng" />
                {isComparing && t("deliverable.version", { n: v.version })} {t("deliverable.verdictNg")}
              </span>
              {v.note || v.text}
            </span>
            <Icon name="right" className="size-3.5 shrink-0 text-soft" />
          </Button>
        ))}
        {/* A comparison that cannot be read says so and leaves the version already shown in place. */}
        {isComparing && base && comparison.error && (
          <ReadFailure error={comparison.error} what={t("deliverable.compareFailed", { n: base })} retry={() => comparison.refetch()} />
        )}
        {isComparing && current && base && pair ? (
          <DeliverablePartCompare
            id={id}
            title={lead ?? name}
            fromVersion={base}
            toVersion={current.number}
            fromPart={pair.from}
            toPart={pair.to}
            diff={pair.diff}
            focusComparisons={focusComparisons}
            preferWholeCompare={preferWholeCompare}
            full={full}
            fromImageAnnotations={annotationsFor(pair.from, previous.annotationsForLabel, { includeChangeMarks: false })}
            fromTextHighlight={previous.textHighlight}
            toImageAnnotations={annotationsFor(pair.to, review.annotationsForLabel)}
            toTextHighlight={review.textHighlight}
          />
        ) : isComparing && comparison.isPending ? (
          <RegionSkeleton shape="text" />
        ) : mode === "change" && current && visibleChangeParts.length > 0 ? (
          <DeliverableChangeStack
            id={id}
            version={current.number}
            parts={visibleChangeParts}
            full={full}
            titlePrefix={lead ?? name}
            textHighlight={review.textHighlight}
          />
        ) : current && part ? (
          <DeliverablePartView
            id={id}
            version={current.number}
            part={part}
            full={full}
            title={lead ?? name}
            imageAnnotations={annotationsFor(part, review.annotationsForLabel)}
            textHighlight={review.textHighlight}
          />
        ) : !current ? (
          <Message tone="empty" size="line" title={data.deliverable.note || t("deliverable.noVersion")} />
        ) : null}
      </div>
    </section>
  );
}
