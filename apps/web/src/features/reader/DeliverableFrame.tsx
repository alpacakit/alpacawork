import { useState, type ReactNode } from "react";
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
import { DeliverablePartCompare, DeliverablePartView } from "./DeliverablePartView";
import { hasActiveNg } from "./deliverable-evidence";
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

// The frame's own words sit a step under the text around it (the writer's caption in sm, the deliverable's name and
// its actions in xs and muted), so a bold line written above a frame and the frame's caption never read as two
// headings in a row.
const SHELL = "flex min-w-0 flex-col gap-(--inbox-sp-2) rounded-(--inbox-r-md) border border-line bg-lit px-(--inbox-sp-3) pt-(--inbox-sp-2) pb-(--inbox-sp-3)";
const CAPTION = "m-0 pt-(--inbox-sp-1) text-sm font-medium wrap-anywhere text-ink";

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
  const [comparing, setComparing] = useState<boolean>(
    props.show === "compare" || props.show === "change" || !!props.against,
  );
  const { read, comparison, data, current, base, changeParts, canCompare, isComparing, options, part, pair, taskId } =
    useDeliverableFrameState({ id, version: props.version, against: props.against, comparing, label: props.part });
  const { review, previous } = useDeliverableReviews(id, current?.number, {
    base: isComparing ? base : undefined,
    enabled: isComparing || hasActiveNg(data?.verdicts ?? []),
  });

  const caption = props.caption?.trim();
  if (!data) {
    return (
      <section data-deliverable-frame="" aria-label={caption || id} aria-busy={read.isPending || undefined} className={cn(SHELL, props.className)}>
        {caption && <p data-frame-caption="" className={CAPTION}>{caption}</p>}
        {read.isPending
          ? <RegionSkeleton shape="picture" />
          : <ReadFailure error={read.error} what={t("deliverable.readFailed")} retry={() => read.refetch()} />}
      </section>
    );
  }

  const name = data.deliverable.name;
  const named = caption || (props.part && options.length > 1 ? part?.label : undefined);
  const lead = named && named !== name ? named : undefined;
  const opened = { version: current?.number, part: part?.label };
  const versionLabel = current && t("deliverable.version", { n: current.number });
  const reasons = [...previous.ngVerdicts, ...review.ngVerdicts];

  // Row 1 uses --inbox-ctrl-h (32px desktop, 36px mobile sheet; expanded to 44px hit area via ::after on touch/narrow)
  // with internal vertical inset, so 8px top padding balances visually with 12px side/bottom padding.
  return (
    <section
      data-deliverable-frame=""
      aria-label={lead ?? name}
      className={cn(SHELL, props.className)}
    >
      {lead && <p data-frame-caption="" className={CAPTION}>{lead}</p>}
      {/* Every control in the row hangs its padding outside the row, so on one line or wrapped their words line up
          with the frame's other words and stand a padding apart from each other. */}
      <div className="-mx-(--inbox-sp-2) flex flex-wrap items-center">
        <Button
          type="button"
          variant="quiet"
          data-frame-title=""
          aria-label={[t("deliverable.open"), name, versionLabel].join(" ")}
          title={current ? formatLogTime(current.created_at, i18n.language) : name}
          className={cn("min-h-(--inbox-ctrl-h) min-w-0 max-w-full px-(--inbox-sp-2) hover:underline", lead ? "text-xs text-muted" : "text-sm font-medium text-ink")}
          onClick={() => openInboxDeliverable(taskId || undefined, id, opened)}
        >
          <span className="truncate">{name}</span>
          <span className="shrink-0 tabular-nums text-muted">{versionLabel}</span>
          <Icon name="right" className="size-3.5 shrink-0 text-soft" />
        </Button>
        {current && data.latest && current.number !== data.latest && (
          <Button
            type="button"
            variant="quiet"
            className="min-h-(--inbox-ctrl-h) px-(--inbox-sp-2) text-xs whitespace-nowrap text-muted underline hover:text-ink"
            onClick={() => openInboxDeliverable(taskId || undefined, id, { ...opened, version: data.latest ?? undefined })}
          >
            {t("deliverable.latest", { n: data.latest })}
          </Button>
        )}
        {current && (data.latest ?? 0) > 1 && (
        <div className="flex min-w-fit flex-1 flex-wrap items-center justify-between">
          {canCompare && (
            <Button
              type="button"
              variant="quiet"
              data-stage-toggle=""
              aria-expanded={isComparing}
              className="min-h-(--inbox-ctrl-h) px-(--inbox-sp-2)"
              onClick={() => {
                if (!isComparing) expandMobileSheetIfNarrow();
                setComparing(!isComparing);
              }}
            >
              <Icon name="columns" className="size-3.5" />
              {isComparing ? t("deliverable.onlyVersion", { n: current.number }) : t("deliverable.compareWith", { n: base })}
            </Button>
          )}
          <Button
            type="button"
            variant="quiet"
            data-stage-toggle=""
            className="ml-auto min-h-(--inbox-ctrl-h) px-(--inbox-sp-2) hover:bg-transparent hover:underline"
            onClick={() => openInboxDeliverable(taskId || undefined, id, { ...opened, history: true })}
          >
            <Icon name="history" className="size-3.5" />
            {t("deliverable.history")}
            <Icon name="right" className="size-3.5" />
          </Button>
        </div>
        )}
      </div>
      {!lead && current?.change && <p className="m-0 text-sm text-muted">{current.change}</p>}
      {reasons.map(v => (
        <Button
          key={`${v.task}:${v.item}:${v.seq}:${v.version}`}
          type="button"
          variant="quiet"
          onClick={() => openInboxCheck(v.task, v.item, v.seq)}
          className="min-h-(--inbox-ctrl-h) rounded-(--inbox-r-md) bg-verdict-ng-wash px-(--inbox-sp-2) py-(--inbox-sp-2) text-left whitespace-normal text-ink hover:bg-verdict-ng-wash-hover narrow:min-h-11 pointer-coarse:min-h-11"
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
          changeParts={changeParts}
          fromImageAnnotations={previous.imageAnnotations}
          fromTextHighlight={previous.textHighlight}
          toImageAnnotations={review.imageAnnotations}
          toTextHighlight={review.textHighlight}
        />
      ) : isComparing && comparison.isPending ? (
        <RegionSkeleton shape="text" />
      ) : current && part ? (
        <DeliverablePartView
          id={id}
          version={current.number}
          part={part}
          full={props.size === "full"}
          title={lead ?? name}
          imageAnnotations={review.imageAnnotations}
          textHighlight={review.textHighlight}
        />
      ) : !current ? (
        <Message tone="empty" size="line" title={data.deliverable.note || t("deliverable.noVersion")} />
      ) : null}
    </section>
  );
}
