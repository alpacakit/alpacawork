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
import { openInboxDeliverable } from "../inbox/state";
import { useDeliverableFrameState } from "./deliverable-data";
import { DeliverablePartCompare, DeliverablePartView } from "./DeliverablePartView";
import { DeliverableRestartAction } from "./DeliverableRestartAction";
import { ProductionMeta } from "./ProductionMeta";

type Props = {
  deliverable: string;
  version?: number;
  part?: string;
  against?: number;
  show?: DeliverableMode;
  size: "inline" | "card" | "full";
  onRestart?: () => void;
};

/** Reference to a deliverable version embedded inside report text or cards; opens inline without modals. */
export function DeliverableLink({
  children,
  ...props
}: Omit<Props, "size" | "onRestart"> & { children: ReactNode }) {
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
  const [version, setVersion] = useState(props.version);
  const [comparing, setComparing] = useState<boolean>(
    props.show === "compare" || props.show === "change" || !!props.against,
  );
  const [metadata, setMetadata] = useState(false);

  const {
    read,
    data,
    current,
    run,
    base,
    changeParts,
    canCompare,
    isComparing,
    part,
    pair,
    taskId,
    tokens,
  } = useDeliverableFrameState({
    id,
    version,
    against: props.against,
    comparing,
    label: props.part,
  });

  if (read.isPending && !data) return <RegionSkeleton shape="text" />;
  if (!data) return <ReadFailure error={read.error} what={read.error ? undefined : id} retry={() => read.refetch()} />;

  return (
    <section
      aria-label={data.deliverable.name}
      className={cn(
        "flex min-w-0 flex-col gap-(--inbox-sp-3)",
        props.size !== "full" && "rounded-(--inbox-r-md) border border-line bg-lit p-(--inbox-sp-3)",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-(--inbox-sp-2) gap-y-(--inbox-sp-1) text-xs">
        <strong className="text-sm font-semibold text-ink">{data.deliverable.name}</strong>
        {current && <span className="font-semibold tabular-nums text-ink">{t("deliverable.version", { n: current.number })}</span>}
        {current && <time className="tabular-nums text-muted" dateTime={current.created_at}>{formatLogTime(current.created_at, i18n.language)}</time>}
        {current && data.latest && current.number !== data.latest && (
          <Button variant="ref" className="min-h-(--inbox-ctrl-h) px-1 text-xs" onClick={() => setVersion(undefined)}>
            {t("deliverable.latest", { n: data.latest })}
          </Button>
        )}
        <span className="ml-auto flex items-center gap-(--inbox-sp-1)">
          {taskId && current && data.latest !== null && current.number !== data.latest && (
            <DeliverableRestartAction
              taskId={taskId}
              deliverableId={id}
              deliverableName={data.deliverable.name}
              version={current.number}
              latest={data.latest}
              parts={data.parts}
              onRestart={props.onRestart}
            />
          )}
          {canCompare && (
            <Button
              variant="quiet"
              aria-pressed={isComparing}
              className={cn(
                "min-h-(--inbox-ctrl-h) border px-2 text-xs",
                isComparing ? "border-lit-line bg-hover text-ink" : "border-line text-soft hover:border-lit-line hover:text-ink",
              )}
              onClick={() => setComparing(v => !v)}
            >
              <Icon name="columns" className="size-3.5" />
              <span>{t("deliverable.compare")}</span>
            </Button>
          )}
          {current && (
            <Button
              variant="quiet"
              size="icon"
              aria-pressed={metadata}
              aria-expanded={metadata}
              aria-label={t("deliverable.production")}
              title={t("deliverable.production")}
              onClick={() => setMetadata(v => !v)}
              className={cn(metadata && "bg-hover text-ink")}
            >
              <Icon name="info" className="size-3.5" />
            </Button>
          )}
          <Button
            variant="quiet"
            className="min-h-(--inbox-ctrl-h) border border-line px-2 text-xs text-soft hover:border-lit-line hover:text-ink"
            onClick={() => openInboxDeliverable(taskId || undefined, id, { version: current?.number, mode: isComparing ? "compare" : "whole" })}
          >
            <Icon name="expand" className="size-3.5" />
            <span>{t("deliverable.open")}</span>
          </Button>
        </span>
      </div>

      {metadata && current && (
        <ProductionMeta run={run} source={current.source} tokens={tokens} />
      )}

      {current?.change && <p className="m-0 text-sm text-ink">{current.change}</p>}

      {isComparing && current && base && pair ? (
        <DeliverablePartCompare
          id={id}
          title={data.deliverable.name}
          fromVersion={base}
          toVersion={current.number}
          fromPart={pair.from}
          toPart={pair.to}
          diff={pair.diff}
          changeParts={changeParts}
        />
      ) : current && part ? (
        <DeliverablePartView
          id={id}
          version={current.number}
          part={part}
          full={props.size === "full"}
          title={data.deliverable.name}
        />
      ) : !current ? (
        <Message tone="empty" size="line" title={data.deliverable.note || t("deliverable.noVersion")} />
      ) : null}
    </section>
  );
}
