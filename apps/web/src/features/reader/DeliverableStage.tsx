import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { deliverableChecks } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { formatLogTime } from "@/domain/time";
import type { DeliverableViewerTarget } from "@/domain/viewer-target";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import { openInboxCheck } from "../inbox/state";
import { useDeliverableFrameState, useDeliverableRead } from "./deliverable-data";
import { collectAreaAnnotations, findTextEvidence } from "./deliverable-evidence";
import { DeliverablePartCompare, DeliverablePartView } from "./DeliverablePartView";
import { DeliverableRestartAction } from "./DeliverableRestartAction";
import { ProductionMeta } from "./ProductionMeta";
import { VerdictSquare } from "./VerdictSquare";
import { VersionJournal, type HistoryFilter } from "./VersionJournal";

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
  const narrow = useNarrow();
  const id = target.id;

  const [version, setVersion] = useState<number | undefined>(target.version);
  const [comparing, setComparing] = useState<boolean>(target.mode === "compare" || target.mode === "change");
  const [label, setLabel] = useState<string | undefined>(undefined);
  const [journal, setJournal] = useState<boolean>(!!target.history);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("all");
  const [metadata, setMetadata] = useState(false);

  useEffect(() => {
    setHistoryFilter("all");
  }, [target.id]);

  useEffect(() => {
    setVersion(target.version);
    setComparing(target.mode === "compare" || target.mode === "change");
    setJournal(!!target.history);
    setLabel(undefined);
  }, [target.id, target.version, target.mode, target.history]);

  const frame = useDeliverableFrameState({
    id,
    version,
    comparing,
    label,
    retainPrevious: true,
  });
  const checksRead = useDeliverableRead(deliverableChecks, { id, checks: "true" });
  const {
    read,
    comparison,
    data,
    current,
    run,
    base,
    changeParts,
    canCompare,
    isComparing,
    options,
    selected,
    part,
    pair,
    taskId,
    tokens,
  } = frame;

  const ngVerdicts = useMemo(() => {
    if (!current || !checksRead.data) return [];
    const list: {
      task: string;
      item: string;
      text: string;
      seq: number;
      note: string | null;
      evidence: (typeof checksRead.data.items)[number]["verdicts"][number]["evidence"];
    }[] = [];
    for (const group of checksRead.data.items) {
      for (const v of group.verdicts) {
        if (v.version === current.number && v.kind === "ng") {
          list.push({
            task: group.task,
            item: group.item,
            text: group.text,
            seq: v.seq,
            note: v.note,
            evidence: v.evidence,
          });
        }
      }
    }
    return list;
  }, [checksRead.data, current]);

  const versionImageAnnotations = useMemo(
    () => (current && ngVerdicts.length > 0 ? collectAreaAnnotations(ngVerdicts, id, "ng", current.number) : []),
    [current, id, ngVerdicts],
  );

  const versionTextHighlight = useMemo(
    () => (current && ngVerdicts.length > 0 ? findTextEvidence(ngVerdicts, "ng") : null),
    [current, ngVerdicts],
  );

  if (read.isPending && !data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-lit p-(--inbox-sp-4)">
        <RegionSkeleton shape="text" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-lit p-(--inbox-sp-4)">
        <ReadFailure error={read.error} what={read.error ? undefined : id} retry={() => read.refetch()} size="region" />
      </div>
    );
  }

  const isPast = !!current && data.latest !== null && current.number !== data.latest;
  const hasMultipleVersions = (data.latest ?? 0) > 1;
  const useDesktopSplit = !narrow;

  return (
    <div data-deliverable-stage={id} className="flex min-h-0 flex-1 flex-col bg-lit text-ink">
      {/* Header: two clean rows, zero redundant mode tabs, zero internal IDs */}
      <header className="flex-none border-b border-line bg-lit px-(--inbox-pad-read) py-2.5 narrow:px-(--inbox-sp-3)">
        <div className="flex min-h-9 items-center gap-(--inbox-sp-2)">
          <h2 className="m-0 min-w-0 flex-1 truncate text-base font-semibold text-ink narrow:text-sm">
            {data.deliverable.name}
          </h2>
          {canCompare && (
            <Button
              variant="quiet"
              data-stage-toggle=""
              data-deliverable-compare=""
              aria-pressed={isComparing}
              onClick={() => setComparing(prev => !prev)}
              className="min-h-(--inbox-ctrl-h) shrink-0 gap-1.5 px-2.5 text-xs whitespace-nowrap narrow:min-h-11"
            >
              <Icon name="columns" className="size-3.5" />
              <span>{t("deliverable.compare")}</span>
            </Button>
          )}
          {hasMultipleVersions && (
            <Button
              variant="quiet"
              data-stage-toggle=""
              data-history-toggle=""
              aria-expanded={journal}
              onClick={() => setJournal(prev => !prev)}
              className="min-h-(--inbox-ctrl-h) shrink-0 gap-1.5 px-2.5 text-xs whitespace-nowrap narrow:min-h-11"
            >
              <Icon name="history" className="size-3.5" />
              <span>{t("deliverable.history")}</span>
              <span className="tabular-nums text-muted">{data.latest}</span>
            </Button>
          )}
          {current && (
            <button
              type="button"
              data-inbox-icon-button=""
              data-production-toggle=""
              aria-pressed={metadata}
              aria-expanded={metadata}
              aria-label={t("deliverable.production")}
              title={t("deliverable.production")}
              onClick={() => setMetadata(prev => !prev)}
              className="inline-flex size-(--inbox-ctrl-h) shrink-0 cursor-pointer items-center justify-center rounded-(--inbox-r-sm) text-muted transition-colors duration-(--inbox-dur) ease-(--inbox-ease-out) hover:bg-hover hover:text-ink narrow:size-11"
            >
              <Icon name="info" className="size-4" />
            </button>
          )}
        </div>

        {/* Version & restart strip */}
        {current && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs">
            <span className="inline-flex items-baseline gap-1.5">
              <strong className="text-sm font-semibold tabular-nums text-ink">
                {t("deliverable.version", { n: current.number })}
              </strong>
              {hasMultipleVersions && data.latest !== null && (
                <span className="tabular-nums text-muted">/ {data.latest}</span>
              )}
              <time className="ml-1 tabular-nums text-muted" dateTime={current.created_at}>
                {formatLogTime(current.created_at, i18n.language)}
              </time>
            </span>

            {isPast && (
              <Button
                variant="ref"
                className="min-h-(--inbox-ctrl-h) px-1.5 text-xs narrow:min-h-11"
                onClick={() => setVersion(undefined)}
              >
                {t("deliverable.latest", { n: data.latest })}
              </Button>
            )}

            {taskId && isPast && (
              <span className="ml-auto narrow:ml-0 narrow:w-full">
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
            task={taskId}
            selected={current.number}
            filter={historyFilter}
            onFilterChange={setHistoryFilter}
            layout={useDesktopSplit ? "rail" : "inline"}
            onSelect={n => {
              setVersion(n);
              setLabel(undefined);
              if (narrow) setJournal(false);
            }}
          />
        )}

        <div className={cn("min-w-0 px-(--inbox-pad-read) py-(--inbox-sp-4) narrow:p-(--inbox-sp-3)", useDesktopSplit && "h-full overflow-y-auto")}>
          {metadata && current && (
            <ProductionMeta run={run} source={current.source} tokens={tokens} className="mb-(--inbox-sp-3)" />
          )}

          {current?.change && (
            <p className="mt-0 mb-(--inbox-sp-3) text-sm font-medium text-ink">{current.change}</p>
          )}

          {/* Version-level NG reason callout: single clickable banner without internal check IDs */}
          {ngVerdicts.length > 0 && (
            <div data-version-ng-callout="" className="mb-(--inbox-sp-3) flex flex-col gap-(--inbox-sp-2)">
              {ngVerdicts.map(v => (
                <button
                  key={`${v.item}-${v.seq}`}
                  type="button"
                  data-version-verdict={`${v.item}:ng`}
                  onClick={() => openInboxCheck(v.task, v.item, v.seq)}
                  className="flex w-full cursor-pointer flex-col gap-(--inbox-sp-1) rounded-r-(--inbox-r-md) border border-transparent border-l-2 border-l-(--sent-back) bg-verdict-ng-wash px-(--inbox-sp-3) py-(--inbox-sp-2) text-left text-xs transition-colors duration-(--inbox-dur) ease-(--inbox-ease-out) hover:border-verdict-ng-line hover:bg-verdict-ng-wash-hover"
                >
                  <span className="flex w-full items-center gap-1.5 font-semibold text-(--sent-back)">
                    <VerdictSquare kind="ng" />
                    <span className="min-w-0 flex-1 truncate text-ink">{v.text}</span>
                    <Icon name="right" className="size-3.5 shrink-0 text-muted" />
                  </span>
                  {v.note && <span className="text-sm font-normal text-ink">{v.note}</span>}
                </button>
              ))}
            </div>
          )}

          {options.length > 1 && (
            <div className="mb-(--inbox-sp-3) flex flex-wrap gap-1.5">
              {options.map(option => (
                <Button
                  key={option}
                  variant="quiet"
                  data-stage-toggle=""
                  aria-pressed={option === selected}
                  onClick={() => setLabel(option)}
                  className="min-h-(--inbox-ctrl-h) px-2.5 text-xs narrow:min-h-11"
                >
                  {option}
                </Button>
              ))}
            </div>
          )}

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
              onFollow={onFollow}
              toImageAnnotations={versionImageAnnotations}
              toTextHighlight={versionTextHighlight}
            />
          ) : isComparing ? (
            comparison.error ? (
              <ReadFailure error={comparison.error} retry={() => comparison.refetch()} />
            ) : (
              <RegionSkeleton shape="text" />
            )
          ) : current && part ? (
            <DeliverablePartView
              id={id}
              version={current.number}
              part={part}
              full
              title={data.deliverable.name}
              onFollow={onFollow}
              imageAnnotations={versionImageAnnotations}
              textHighlight={versionTextHighlight}
            />
          ) : !current ? (
            <Message tone="empty" size="line" title={data.deliverable.note || t("deliverable.noVersion")} />
          ) : null}
        </div>
      </div>
    </div>
  );
}
