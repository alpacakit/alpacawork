import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { formatLogTime } from "@/domain/time";
import type { DeliverableMode } from "@/domain/viewer-target";
import { expandMobileSheetIfNarrow, openInboxCheck, openInboxDeliverable } from "../inbox/state";
import { useDeliverableFrameState, useDeliverableReviews } from "./deliverable-data";
import { DeliverablePartCompare, DeliverablePartView } from "./DeliverablePartView";
import { VerdictSquare } from "./VerdictSquare";

type Props = {
  deliverable: string;
  version?: number;
  part?: string;
  against?: number;
  show?: DeliverableMode;
  size: "inline" | "card" | "full";
};

/** Reference to a deliverable version embedded inside report text or cards; opens inline without modals. */
export function DeliverableLink({
  children,
  ...props
}: Omit<Props, "size"> & { children: ReactNode }) {
  return (
    <button
      type="button"
      className="inline-link inline cursor-pointer p-0 text-left"
      onClick={() => openInboxDeliverable(undefined, props.deliverable, { version: props.version, mode: props.show })}
    >
      {children}
    </button>
  );
}

/**
 * Compact inline/card deliverable preview for Markdown embeds; expanding routes directly
 * to the center deliverable tab without opening a modal dialog.
 */
export function DeliverableFrame(props: Props) {
  const { t, i18n } = useTranslation("reader");
  const id = props.deliverable;
  const [comparing, setComparing] = useState<boolean>(
    props.show === "compare" || props.show === "change" || !!props.against,
  );
  const { read, comparison, data, current, base, changeParts, canCompare, isComparing, part, pair, taskId } =
    useDeliverableFrameState({ id, version: props.version, against: props.against, comparing, label: props.part });
  const { review, previous } = useDeliverableReviews(id, current?.number, {
    base: isComparing ? base : undefined,
    enabled: isComparing || !!data?.verdicts.some(v => v.kind === "ng"),
  });

  if (read.isPending && !data) return <RegionSkeleton shape="text" />;
  if (!data) return <ReadFailure error={read.error} what={read.error ? undefined : id} retry={() => read.refetch()} />;

  const name = data.deliverable.name;
  const versionLabel = current && t("deliverable.version", { n: current.number });
  const reasons = [...previous.ngVerdicts, ...review.ngVerdicts];

  // Row 1 uses --inbox-ctrl-h (32px desktop, 36px mobile sheet; expanded to 44px hit area via ::after on touch/narrow)
  // with internal vertical inset, so 8px top padding balances visually with 12px side/bottom padding.
  return (
    <section
      data-deliverable-frame=""
      aria-label={name}
      className="flex min-w-0 flex-col gap-(--inbox-sp-2) rounded-(--inbox-r-md) border border-line bg-lit px-(--inbox-sp-3) pt-(--inbox-sp-2) pb-(--inbox-sp-3)"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-(--inbox-sp-2)">
        <Button
          type="button"
          variant="quiet"
          data-frame-title=""
          aria-label={[t("deliverable.open"), name, versionLabel].join(" ")}
          title={current ? formatLogTime(current.created_at, i18n.language) : name}
          className="min-h-(--inbox-ctrl-h) min-w-0 max-w-full px-0 font-semibold text-ink hover:underline"
          onClick={() => openInboxDeliverable(taskId || undefined, id, { version: current?.number })}
        >
          <span className="truncate">{name}</span>
          <span className="shrink-0 tabular-nums">{versionLabel}</span>
          <Icon name="expand" className="size-3.5 shrink-0 text-soft" />
        </Button>
        {current && data.latest && current.number !== data.latest && (
          <span className="text-xs whitespace-nowrap text-muted">{t("deliverable.latest", { n: data.latest })}</span>
        )}
      </div>
      {current?.change && <p className="m-0 text-sm text-ink">{current.change}</p>}
      {current && (data.latest ?? 0) > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-(--inbox-sp-1)">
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
            className="ml-auto min-h-(--inbox-ctrl-h) px-(--inbox-sp-2) text-sm hover:bg-transparent hover:underline"
            onClick={() => openInboxDeliverable(taskId || undefined, id, { version: current.number, history: true })}
          >
            <Icon name="history" className="size-3.5" />
            {t("deliverable.history")}
            <Icon name="right" className="size-3.5" />
          </Button>
        </div>
      )}
      {reasons.map(v => (
        <Button
          key={`${v.task}:${v.item}:${v.seq}:${v.version}`}
          type="button"
          variant="quiet"
          onClick={() => openInboxCheck(v.task, v.item, v.seq)}
          className="min-h-(--inbox-ctrl-h) rounded-(--inbox-r-md) bg-verdict-ng-wash px-(--inbox-sp-2) py-(--inbox-sp-2) text-left whitespace-normal text-ink hover:bg-verdict-ng-wash-hover narrow:min-h-11 pointer-coarse:min-h-11"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">
            <span className="mr-1.5 inline-flex items-center gap-1 align-middle text-xs font-semibold text-(--sent-back)">
              <VerdictSquare kind="ng" />
              {isComparing && t("deliverable.version", { n: v.version })} {t("deliverable.verdictNg")}
            </span>
            {v.note || v.text}
          </span>
          <Icon name="right" className="size-3.5 shrink-0 text-soft" />
        </Button>
      ))}
      {isComparing && current && base && pair ? (
        <DeliverablePartCompare
          id={id}
          title={name}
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
      ) : isComparing && comparison.error ? (
        <ReadFailure error={comparison.error} retry={() => comparison.refetch()} />
      ) : current && part ? (
        <DeliverablePartView
          id={id}
          version={current.number}
          part={part}
          full={props.size === "full"}
          title={name}
          imageAnnotations={review.imageAnnotations}
          textHighlight={review.textHighlight}
        />
      ) : !current ? (
        <Message tone="empty" size="line" title={data.deliverable.note || t("deliverable.noVersion")} />
      ) : null}
    </section>
  );
}
