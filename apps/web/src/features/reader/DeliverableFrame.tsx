import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { deliverableComparison, deliverableFrame, deliverablePartPath, fileFormat, totalTokenCounters } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { formatLogTime } from "@/domain/time";
import type { DeliverableMode } from "@/domain/viewer-target";
import { cn } from "@/lib/utils";
import { duration } from "../analysis/format";
import { useDeliverableRead } from "./deliverable-data";
import { DeliverablePartCompare, DeliverablePartView, type StoredPart } from "./DeliverablePartView";
import { DeliverableRestartAction } from "./DeliverableRestartAction";
import { useImageViewer, type SliderImage } from "./ImageSlider";
import { openDeliverableView } from "./stage-navigation";

export { useTaskDeliverables } from "./deliverable-data";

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
      onClick={() => openDeliverableView(props.deliverable, { version: props.version, mode: props.show })}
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
  const images = useImageViewer();
  const id = props.deliverable;
  const [version, setVersion] = useState(props.version);
  const [label, setLabel] = useState(props.part);
  const [comparing, setComparing] = useState<boolean>(
    props.show === "compare" || props.show === "change" || !!props.against,
  );
  const [metadata, setMetadata] = useState(false);

  const read = useDeliverableRead(deliverableFrame, version ? { id, version: String(version) } : { id });
  const data = read.data;
  const current = data?.version ?? null;
  const run = data?.run ?? null;
  const base = props.against ?? current?.based_on ?? (current && current.number > 1 ? current.number - 1 : null);
  const comparison = useDeliverableRead(
    deliverableComparison,
    { id, from: String(base), to: String(current?.number) },
    comparing && !!base && !!current,
  );

  if (read.isPending && !data) return <div className="py-3 text-sm text-muted">…</div>;
  if (!data) return <div className="py-3 text-sm text-error">{read.error?.message ?? id}</div>;

  const changeParts = data.parts.filter(p => p.role === "change");
  const wholeParts = data.parts.filter(p => p.role === "whole");
  const displayParts = wholeParts.length > 0 ? wholeParts : changeParts;
  const pairs = comparison.data?.parts.filter(p => p.from?.role === "whole" || p.to?.role === "whole") ?? [];
  const canCompare = !!base && !!current;
  const isComparing = comparing && canCompare;
  const options = (isComparing ? pairs : displayParts).map(p => p.label);
  const selected = label && options.includes(label) ? label : options[0];
  const part = displayParts.find(p => p.label === selected) ?? null;
  const pair = pairs.find(p => p.label === selected) ?? pairs[0] ?? null;

  const slides: SliderImage[] = [];
  const include = (p: StoredPart | null, n: number) => {
    if (p?.kind !== "file" || !p.path || fileFormat(p.path)?.kind !== "image") return;
    const src = deliverablePartPath(id, n, p.label);
    slides.push({ id: src, path: p.path, alt: `${p.label} · ${t("deliverable.version", { n })}`, src });
  };
  if (current && isComparing && base && pair) {
    include(pair.from, base);
    include(pair.to, current.number);
    for (const p of changeParts) include(p, current.number);
  } else if (current) {
    for (const p of displayParts) include(p, current.number);
  }
  const openImage = (from: HTMLElement, url: string) =>
    images.open(from, slides, Math.max(0, slides.findIndex(s => s.src === url)));

  const taskId = typeof data.deliverable.task_id === "string" ? data.deliverable.task_id : "";
  const { input, cacheRead, cacheWrite, output } = run?.usage ?? {};
  const tokens =
    input?.run != null && cacheRead?.run != null && cacheWrite?.run != null && output?.run != null
      ? totalTokenCounters({ input: input.run, cacheRead: cacheRead.run, cacheWrite: cacheWrite.run, output: output.run })
      : null;

  return (
    <section
      aria-label={data.deliverable.name}
      className={cn(
        "flex min-w-0 flex-col gap-2.5",
        props.size !== "full" && "rounded-md border border-rule bg-lit p-3",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <strong className="text-sm font-semibold text-ink">{data.deliverable.name}</strong>
        {current && <span className="font-semibold tabular-nums text-ink">{t("deliverable.version", { n: current.number })}</span>}
        {current && <time className="tabular-nums text-muted" dateTime={current.created_at}>{formatLogTime(current.created_at, i18n.language)}</time>}
        {current && data.latest && current.number !== data.latest && (
          <Button variant="ref" className="min-h-8 px-1 text-xs" onClick={() => setVersion(undefined)}>
            {t("deliverable.latest", { n: data.latest })}
          </Button>
        )}
        <span className="ml-auto flex items-center gap-1">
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
                "min-h-8 border px-2 text-xs",
                isComparing ? "border-ink bg-hover text-ink" : "border-rule text-soft hover:border-ink hover:text-ink",
              )}
              onClick={() => setComparing(v => !v)}
            >
              <Icon name="columns" className="size-3.5" />
              <span>{t("deliverable.compare")}</span>
            </Button>
          )}
          {current && (
            <button
              type="button"
              aria-expanded={metadata}
              aria-label={t("deliverable.production")}
              title={t("deliverable.production")}
              onClick={() => setMetadata(v => !v)}
              className={cn(
                "inline-flex size-8 cursor-pointer items-center justify-center rounded-sm border transition-colors",
                metadata ? "border-ink bg-hover text-ink" : "border-transparent text-muted hover:border-rule hover:text-ink",
              )}
            >
              <Icon name="info" className="size-3.5" />
            </button>
          )}
          <Button
            variant="quiet"
            className="min-h-8 border border-rule px-2 text-xs text-soft hover:border-ink hover:text-ink"
            onClick={() => openDeliverableView(id, { version: current?.number, mode: isComparing ? "compare" : "whole" })}
          >
            <Icon name="expand" className="size-3.5" />
            <span>{t("deliverable.open")}</span>
          </Button>
        </span>
      </div>

      {metadata && current && (
        <div className="rounded-sm border border-rule bg-bg/60 px-2.5 py-1.5 text-xs text-soft">
          {run ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span>{t("deliverable.model")}: {run.observedModel ?? run.launch.modelId ?? "—"}</span>
              <span>{t("deliverable.effort")}: {run.launch.effort ?? "—"}</span>
              <span>{t("deliverable.elapsed")}: {run.started_at && run.ended_at ? duration(Date.parse(run.ended_at) - Date.parse(run.started_at)) : "—"}</span>
              <span>{t("deliverable.tokens")}: {tokens?.toLocaleString(i18n.language) ?? "—"}</span>
            </div>
          ) : t(`deliverable.${current.source}`)}
        </div>
      )}

      {current?.change && <p className="m-0 text-sm text-ink">{current.change}</p>}

      {isComparing && current && base && pair ? (
        <DeliverablePartCompare
          id={id}
          fromVersion={base}
          toVersion={current.number}
          fromPart={pair.from}
          toPart={pair.to}
          diff={pair.diff}
          changeParts={changeParts}
          openImage={openImage}
        />
      ) : current && part ? (
        <DeliverablePartView id={id} version={current.number} part={part} full={props.size === "full"} openImage={openImage} />
      ) : !current ? (
        <p className="m-0 text-sm text-muted">{data.deliverable.note || t("deliverable.noVersion")}</p>
      ) : null}

      {images.viewer}
    </section>
  );
}
