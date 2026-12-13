import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  deliverableChecks,
  deliverableComparison,
  deliverableFrame,
  deliverablePartPath,
  fileFormat,
  totalTokenCounters,
} from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { formatLogTime } from "@/domain/time";
import type { DeliverableMode, DeliverableViewerTarget } from "@/domain/viewer-target";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import { duration } from "../analysis/format";
import type { MediaAnnotation } from "./AnnotatedMedia";
import { useDeliverableRead } from "./deliverable-data";
import { VerdictSquare } from "./DeliverableChecks";
import { DeliverablePartCompare, DeliverablePartView, type StoredPart, type TextHighlight } from "./DeliverablePartView";
import { DeliverableRestartAction } from "./DeliverableRestartAction";
import { useImageViewer, type SliderImage } from "./ImageSlider";
import { openCheckView } from "./stage-navigation";
import { VersionJournal } from "./VersionJournal";

/**
 * Center-tab deliverable stage: displays the latest or selected version wide,
 * with inline version history rail/drawer, comparison, restart action, and
 * version-level NG annotations sourced from readDeliverableChecks (single Owner).
 */
export function DeliverableStage({
  target,
  onFollow,
}: {
  target: DeliverableViewerTarget;
  onFollow?: (taskId: string) => void;
}) {
  const { t, i18n } = useTranslation("reader");
  const images = useImageViewer();
  const narrow = useNarrow();
  const id = target.id;

  const [version, setVersion] = useState<number | undefined>(target.version);
  const [show, setShow] = useState<DeliverableMode>(target.mode ?? "whole");
  const [label, setLabel] = useState<string | undefined>(undefined);
  const [journal, setJournal] = useState<boolean>(!!target.history);
  const [metadata, setMetadata] = useState(false);

  useEffect(() => {
    setVersion(target.version);
    setShow(target.mode ?? "whole");
    setJournal(!!target.history);
    setLabel(undefined);
  }, [target.id, target.version, target.mode, target.history]);

  const read = useDeliverableRead(deliverableFrame, version ? { id, version: String(version) } : { id });
  const checksRead = useDeliverableRead(deliverableChecks, { id, checks: "true" });
  const data = read.data;
  const current = data?.version ?? null;
  const run = data?.run ?? null;
  const base = current?.based_on ?? (current && current.number > 1 ? current.number - 1 : null);

  const comparison = useDeliverableRead(
    deliverableComparison,
    { id, from: String(base), to: String(current?.number) },
    (show === "compare" || show === "change") && !!base && !!current,
  );

  const versionVerdicts = useMemo(() => {
    if (!current || !checksRead.data) return [];
    const list: {
      task: string;
      item: string;
      text: string;
      seq: number;
      kind: "ok" | "ng";
      note: string | null;
      evidence: (typeof checksRead.data.items)[number]["verdicts"][number]["evidence"];
    }[] = [];
    for (const group of checksRead.data.items) {
      for (const v of group.verdicts) {
        if (v.version === current.number) {
          list.push({
            task: group.task,
            item: group.item,
            text: group.text,
            seq: v.seq,
            kind: v.kind,
            note: v.note,
            evidence: v.evidence,
          });
        }
      }
    }
    return list;
  }, [checksRead.data, current]);

  const ngVerdicts = useMemo(
    () => versionVerdicts.filter(v => v.kind === "ng"),
    [versionVerdicts],
  );

  const versionImageAnnotations = useMemo<MediaAnnotation[]>(() => {
    if (!current || ngVerdicts.length === 0) return [];
    const out: MediaAnnotation[] = [];
    const versionKey = `${id}@${current.number}`;
    for (const verdict of ngVerdicts) {
      for (const ev of verdict.evidence) {
        for (const evPart of ev.parts) {
          if (
            evPart.area_x != null &&
            evPart.area_y != null &&
            evPart.area_w != null &&
            evPart.area_h != null
          ) {
            if (!evPart.source_version || evPart.source_version === versionKey || evPart.source_version.startsWith(`${id}@`)) {
              out.push({
                id: `${verdict.item}:${ev.deliverable}@${ev.version}:${evPart.label}`,
                x: evPart.area_x,
                y: evPart.area_y,
                w: evPart.area_w,
                h: evPart.area_h,
                label: evPart.label,
                tone: "ng",
              });
            }
          }
        }
      }
    }
    return out;
  }, [current, id, ngVerdicts]);

  const versionTextHighlight = useMemo<TextHighlight | null>(() => {
    if (!current || ngVerdicts.length === 0) return null;
    for (const verdict of ngVerdicts) {
      for (const ev of verdict.evidence) {
        for (const evPart of ev.parts) {
          if (evPart.kind !== "file" || !evPart.path) continue;
          const fmt = fileFormat(evPart.path);
          if (fmt?.kind === "image" || fmt?.kind === "video" || fmt?.kind === "audio") continue;
          return {
            excerptUrl: deliverablePartPath(ev.deliverable, ev.version, evPart.label),
            label: `${verdict.item} NG · ${evPart.label}`,
            tone: "ng",
          };
        }
      }
    }
    return null;
  }, [current, ngVerdicts]);

  if (read.isPending && !data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-lit p-4">
        <RegionSkeleton shape="text" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-lit p-4">
        <p className="m-0 text-sm text-error">{read.error?.message ?? id}</p>
      </div>
    );
  }

  const changeParts = data.parts.filter(p => p.role === "change");
  const wholeParts = data.parts.filter(p => p.role === "whole");
  const pairs = comparison.data?.parts.filter(p => p.from?.role === "whole" || p.to?.role === "whole") ?? [];
  const activeParts = show === "change" ? changeParts : wholeParts;
  const options = (show === "compare" ? pairs : activeParts).map(p => p.label);
  const selected = label && options.includes(label) ? label : options[0];
  const part = activeParts.find(p => p.label === selected) ?? null;
  const pair = pairs.find(p => p.label === selected) ?? pairs[0] ?? null;

  const slides: SliderImage[] = [];
  const includeImage = (p: StoredPart | null, n: number) => {
    if (p?.kind !== "file" || !p.path || fileFormat(p.path)?.kind !== "image") return;
    const src = deliverablePartPath(id, n, p.label);
    slides.push({ id: src, path: p.path, alt: `${p.label} · ${t("deliverable.version", { n })}`, src });
  };
  if (current && show === "compare" && base && pair) {
    includeImage(pair.from, base);
    includeImage(pair.to, current.number);
  } else if (current) {
    for (const p of activeParts) includeImage(p, current.number);
  }

  const openImage = (from: HTMLElement, url: string) =>
    images.open(from, slides, Math.max(0, slides.findIndex(slide => slide.src === url)));

  const canChange = !!current?.change || changeParts.length > 0 || !!base;
  const canCompare = !!base && !!current;
  const taskId = typeof data.deliverable.task_id === "string" ? data.deliverable.task_id : "";

  const { input, cacheRead, cacheWrite, output } = run?.usage ?? {};
  const tokens =
    input?.run != null && cacheRead?.run != null && cacheWrite?.run != null && output?.run != null
      ? totalTokenCounters({ input: input.run, cacheRead: cacheRead.run, cacheWrite: cacheWrite.run, output: output.run })
      : null;

  const isPast = !!current && data.latest !== null && current.number !== data.latest;
  const hasMultipleVersions = (data.latest ?? 0) > 1;
  const useDesktopSplit = !narrow;

  return (
    <div data-deliverable-stage={id} className="flex min-h-0 flex-1 flex-col bg-lit text-ink">
      {/* Header */}
      <header className="flex-none border-b border-rule bg-lit px-4 pt-2.5 pb-0 narrow:px-3">
        <div className="flex min-h-9 items-center gap-2">
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="shrink-0 font-mono text-xs text-muted">{id}</span>
            <h2 className="m-0 min-w-0 truncate text-base font-semibold text-ink">{data.deliverable.name}</h2>
          </div>
          {hasMultipleVersions && (
            <Button
              variant="quiet"
              data-history-toggle=""
              aria-expanded={journal}
              onClick={() => setJournal(prev => !prev)}
              className={cn(
                "min-h-8 shrink-0 gap-1.5 border px-2.5 text-xs font-medium whitespace-nowrap narrow:min-h-11",
                journal ? "border-ink bg-hover text-ink" : "border-rule text-soft hover:border-ink hover:text-ink",
              )}
            >
              <Icon name="history" className="size-3.5" />
              <span>{t("deliverable.history")}</span>
              <span className="tabular-nums text-muted">{data.latest}</span>
            </Button>
          )}
        </div>

        {/* Version & action strip */}
        {current && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 pb-2 text-xs">
            <span className="inline-flex items-center gap-2">
              <strong className="text-sm font-semibold tabular-nums text-ink">
                {t("deliverable.version", { n: current.number })}
              </strong>
              <time className="tabular-nums text-muted" dateTime={current.created_at}>
                {formatLogTime(current.created_at, i18n.language)}
              </time>
            </span>

            {isPast && (
              <Button
                variant="ref"
                className="min-h-8 px-1.5 text-xs narrow:min-h-11"
                onClick={() => setVersion(undefined)}
              >
                {t("deliverable.latest", { n: data.latest })}
              </Button>
            )}

            {versionVerdicts.length > 0 && (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                {versionVerdicts.map(v => (
                  <button
                    key={`${v.item}-${v.seq}`}
                    type="button"
                    data-version-verdict={`${v.item}:${v.kind}`}
                    onClick={() => openCheckView(v.task, v.item, v.seq)}
                    className={cn(
                      "inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-sm border px-1.5 py-0.5 text-xs font-medium transition-colors narrow:min-h-11",
                      v.kind === "ng"
                        ? "border-(--sent-back)/40 bg-(--sent-back)/8 text-(--sent-back) hover:border-(--sent-back)"
                        : "border-done/40 bg-done/8 text-done hover:border-done",
                    )}
                    title={v.text}
                  >
                    <VerdictSquare kind={v.kind} />
                    <span className="font-mono">{v.item}</span>
                    <span>{v.kind === "ok" ? t("deliverable.verdictOk") : t("deliverable.verdictNg")}</span>
                  </button>
                ))}
              </span>
            )}

            {taskId && isPast && (
              <span className="ml-auto">
                <DeliverableRestartAction
                  taskId={taskId}
                  deliverableId={id}
                  deliverableName={data.deliverable.name}
                  version={current.number}
                  latest={data.latest}
                  parts={data.parts}
                />
              </span>
            )}
          </div>
        )}

        {/* Mode bar */}
        {current && (
          <nav aria-label={data.deliverable.name} className="flex items-center gap-x-4">
            {(["whole", "change", "compare"] as const).map(mode => (
              <button
                key={mode}
                type="button"
                data-deliverable-mode={mode}
                aria-pressed={show === mode}
                disabled={(mode === "change" && !canChange) || (mode === "compare" && !canCompare)}
                onClick={() => setShow(mode)}
                className={cn(
                  "min-h-9 cursor-pointer whitespace-nowrap border-b-2 px-1 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 narrow:min-h-11",
                  show === mode ? "border-ink font-semibold text-ink" : "border-transparent text-muted hover:text-ink",
                )}
              >
                {t(`deliverable.${mode}`)}
              </button>
            ))}
            <button
              type="button"
              aria-expanded={metadata}
              onClick={() => setMetadata(prev => !prev)}
              className={cn(
                "ml-auto inline-flex min-h-9 cursor-pointer items-center gap-1 whitespace-nowrap px-1.5 text-xs transition-colors narrow:min-h-11",
                metadata ? "font-semibold text-ink" : "text-muted hover:text-ink",
              )}
            >
              <span>{t("deliverable.production")}</span>
              <Icon name={metadata ? "up" : "down"} className="size-3.5" />
            </button>
          </nav>
        )}
      </header>

      {/* Content area: desktop split rail + stage, mobile single scroll */}
      <div
        className={cn(
          "min-h-0 flex-1",
          useDesktopSplit
            ? cn("grid overflow-hidden", journal ? "grid-cols-[minmax(12.5rem,14.5rem)_minmax(0,1fr)]" : "grid-cols-1")
            : "overflow-y-auto",
        )}
      >
        {journal && current && (
          <VersionJournal
            id={id}
            selected={current.number}
            layout={useDesktopSplit ? "rail" : "inline"}
            onSelect={n => {
              setVersion(n);
              setLabel(undefined);
            }}
          />
        )}

        <div className={cn("min-w-0 p-4 narrow:p-3 narrow:pb-24", useDesktopSplit && "h-full overflow-y-auto")}>
          {metadata && current && (
            <div className="mb-3 rounded-md border border-rule bg-bg/60 px-3 py-2 text-xs text-soft">
              {run ? (
                <dl className="m-0 flex flex-wrap gap-x-5 gap-y-1">
                  <div className="flex gap-1.5">
                    <dt className="text-muted">{t("deliverable.model")}</dt>
                    <dd className="m-0 font-mono text-ink">{run.observedModel ?? run.launch.modelId ?? "—"}</dd>
                  </div>
                  <div className="flex gap-1.5">
                    <dt className="text-muted">{t("deliverable.effort")}</dt>
                    <dd className="m-0 font-mono text-ink">{run.launch.effort ?? "—"}</dd>
                  </div>
                  <div className="flex gap-1.5">
                    <dt className="text-muted">{t("deliverable.elapsed")}</dt>
                    <dd className="m-0 tabular-nums text-ink">
                      {run.started_at && run.ended_at ? duration(Date.parse(run.ended_at) - Date.parse(run.started_at)) : "—"}
                    </dd>
                  </div>
                  <div className="flex gap-1.5">
                    <dt className="text-muted">{t("deliverable.tokens")}</dt>
                    <dd className="m-0 tabular-nums text-ink">{tokens?.toLocaleString(i18n.language) ?? "—"}</dd>
                  </div>
                </dl>
              ) : (
                <span>{t(`deliverable.${current.source}`)}</span>
              )}
            </div>
          )}

          {current?.change && (
            <p className="mt-0 mb-3 text-sm font-medium text-ink">{current.change}</p>
          )}

          {/* Version-level NG reason callouts (also reflected as red frames / line highlights below) */}
          {ngVerdicts.length > 0 && (
            <div data-version-ng-callout="" className="mb-3 flex flex-col gap-2">
              {ngVerdicts.map(v => (
                <div
                  key={`${v.item}-${v.seq}`}
                  className="flex flex-col gap-1 rounded-r-md border-l-2 border-(--sent-back) bg-(--sent-back)/8 px-3 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 font-semibold text-(--sent-back)">
                      <VerdictSquare kind="ng" />
                      <span className="shrink-0 whitespace-nowrap font-mono">{v.item}</span>
                      <span className="shrink-0 whitespace-nowrap">{t("deliverable.verdictNg")}</span>
                      <span className="truncate font-normal text-soft">· {v.text}</span>
                    </span>
                    <Button
                      variant="quiet"
                      className="min-h-8 shrink-0 gap-1 whitespace-nowrap border border-(--sent-back)/30 px-2 text-xs text-(--sent-back) hover:border-(--sent-back) narrow:min-h-9"
                      onClick={() => openCheckView(v.task, v.item, v.seq)}
                    >
                      <span>{t("deliverable.openCheck")}</span>
                      <Icon name="right" className="size-3.5" />
                    </Button>
                  </div>
                  {v.note && <p className="m-0 text-sm leading-relaxed text-ink">{v.note}</p>}
                </div>
              ))}
            </div>
          )}

          {options.length > 1 && (
            <div className="mb-3 flex flex-wrap gap-1.5">
              {options.map(option => (
                <Button
                  key={option}
                  variant="quiet"
                  aria-pressed={option === selected}
                  onClick={() => setLabel(option)}
                  className={cn(
                    "min-h-9 rounded-sm border px-2.5 text-xs narrow:min-h-11",
                    option === selected ? "border-ink bg-hover font-semibold text-ink" : "border-rule text-soft",
                  )}
                >
                  {option}
                </Button>
              ))}
            </div>
          )}

          {show === "compare" && current && base && pair ? (
            <DeliverablePartCompare
              id={id}
              fromVersion={base}
              toVersion={current.number}
              fromPart={pair.from}
              toPart={pair.to}
              diff={pair.diff}
              openImage={openImage}
              onFollow={onFollow}
              toImageAnnotations={versionImageAnnotations}
              toTextHighlight={versionTextHighlight}
            />
          ) : show === "compare" ? (
            <p className="text-sm text-muted">{comparison.error?.message ?? "…"}</p>
          ) : show === "change" && !part && current && base && pair?.diff ? (
            <DeliverablePartCompare
              id={id}
              fromVersion={base}
              toVersion={current.number}
              fromPart={pair.from}
              toPart={pair.to}
              diff={pair.diff}
              openImage={openImage}
              onFollow={onFollow}
              toImageAnnotations={versionImageAnnotations}
              toTextHighlight={versionTextHighlight}
            />
          ) : current && part ? (
            <DeliverablePartView
              id={id}
              version={current.number}
              part={part}
              full
              openImage={openImage}
              onFollow={onFollow}
              imageAnnotations={versionImageAnnotations}
              textHighlight={versionTextHighlight}
            />
          ) : !current ? (
            <p className="text-sm text-muted">{data.deliverable.note || t("deliverable.noVersion")}</p>
          ) : null}
        </div>
      </div>

      {images.viewer}
    </div>
  );
}
