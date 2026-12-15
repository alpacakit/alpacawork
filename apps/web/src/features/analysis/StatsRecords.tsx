import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { InlineAgentMark } from "@/components/ui/agent-mark";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Seg } from "@/components/ui/tabs";
import { Tag } from "@/components/ui/tag";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { VerdictSquare } from "@/features/reader/VerdictSquare";
import type { StatsRecord } from "./contract";
import type { StatsBy, StatsRecordKind } from "./data";
import { instant } from "./format";
import {
  actorDisplayName,
  formatStatsDuration,
  formatStatsTokens,
  parseDeliverableRef,
} from "./stats-state";

/**
 * Source records behind the selected check, category, or deliverable.
 * Every verdict opens the real `CheckStage` at its exact `seq`, every deliverable ref or version opens the real
 * `DeliverableStage` at its exact version, and each AI session expands inline without a modal or jumps to task History.
 */
export function StatsRecords({
  by,
  deliverableId,
  tab,
  records,
  total,
  timeZone,
  loading,
  hasMore,
  loadingMore,
  expandedRunKey,
  onTabChange,
  onToggleRun,
  onOpenCheck,
  onOpenDeliverable,
  onOpenTask,
  onLoadMore,
}: {
  by: StatsBy;
  deliverableId: string | null;
  tab: StatsRecordKind;
  records: readonly StatsRecord[];
  total: number;
  timeZone: string;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  expandedRunKey: string | null;
  onTabChange: (tab: StatsRecordKind) => void;
  onToggleRun: (runKey: string) => void;
  onOpenCheck: (taskId: string, itemId: string, seq: number) => void;
  onOpenDeliverable: (taskId: string, deliverableId: string, version?: number) => void;
  onOpenTask: (taskId: string) => void;
  onLoadMore: () => void;
}) {
  const { t } = useTranslation("analysis");
  const units = useMemo(() => ({
    sec: t("stats.unit.sec"),
    min: t("stats.unit.min"),
    hr: t("stats.unit.hr"),
  }), [t]);

  const tabItems: readonly [StatsRecordKind, string][] = by === "deliverable"
    ? [
      ["versions", t("stats.records.versions")],
      ["verdicts", t("stats.records.verdicts")],
      ["linked", t("stats.records.linked")],
    ]
    : [
      ["verdicts", t("stats.records.verdicts")],
      ["linked", t("stats.records.linked")],
    ];

  return (
    <section aria-labelledby="stats-records-heading" className="min-w-0 border-t border-rule pt-4" data-stats-records="">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h3 id="stats-records-heading" className="m-0 text-sm font-semibold text-ink">
            {t("stats.records.title")}
          </h3>
          <span className="text-xs text-soft tabular-nums">
            {t("stats.records.total", { count: total })}
          </span>
        </div>
        <Seg
          label={t("stats.records.kindLabel")}
          value={tab}
          onChange={(value) => onTabChange(value as StatsRecordKind)}
          items={tabItems}
        />
      </div>

      {loading && records.length === 0 ? (
        <p className="m-0 py-4 text-xs text-soft">{t("stats.loading")}</p>
      ) : records.length === 0 ? (
        <p className="m-0 py-4 text-xs text-soft">{t("stats.records.empty")}</p>
      ) : (
        <ol className="m-0 list-none p-0">
          {records.map((record, index) => {
            const actor = actorDisplayName(record, t("stats.unrecorded"));
            const rowKey = record.kind === "version"
              ? `v:${record.task}:${record.version}:${record.at}:${index}`
              : `c:${record.task}:${record.item}:${record.seq}:${index}`;
            const runExpanded = !!record.run && expandedRunKey === rowKey;

            return (
              <li key={rowKey} className="stats-record-row">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {record.kind === "version" ? (
                      deliverableId ? (
                        <button
                          type="button"
                          data-stats-open-deliverable={`${deliverableId}@${record.version}`}
                          onClick={() => onOpenDeliverable(record.task, deliverableId, record.version)}
                          className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-semibold text-ink tabular-nums hover:bg-hover focus-visible:outline-2 focus-visible:outline-ink active:translate-y-px"
                        >
                          <span>v{record.version}</span>
                          <Icon name="right" className="size-3 text-soft" />
                        </button>
                      ) : (
                        <span className="text-xs font-semibold text-ink tabular-nums">v{record.version}</span>
                      )
                    ) : (
                      <button
                        type="button"
                        data-stats-open-verdict={`${record.task}/${record.item}@${record.seq}`}
                        onClick={() => onOpenCheck(record.task, record.item, record.seq)}
                        className="inline-flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-xs font-semibold text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-ink active:translate-y-px"
                      >
                        <VerdictSquare kind={record.kind} size="sm" />
                        <span>{record.kind === "ok" ? t("stats.ok") : t("stats.ng")}</span>
                        <span className="font-normal text-soft tabular-nums">{record.item} #{record.seq}</span>
                        <Icon name="right" className="size-3 text-soft" />
                      </button>
                    )}

                    {record.kind !== "version" && !record.valid && (
                      <Tag className="px-1.5 py-0 text-xs">{t("stats.records.invalid")}</Tag>
                    )}

                    <button
                      type="button"
                      data-stats-open-task={record.task}
                      onClick={() => onOpenTask(record.task)}
                      className="rounded-sm px-1 py-0.5 text-xs text-muted tabular-nums hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
                    >
                      {record.task}
                    </button>

                    <span className="text-xs text-soft tabular-nums">
                      {instant(record.at, timeZone)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted tabular-nums">
                    <span className="inline-flex items-center">
                      {(record.model || record.agent) && (
                        <InlineAgentMark name={record.model ? undefined : record.agent ?? undefined} model={record.model ?? undefined} />
                      )}
                      {actor.primary}
                      {actor.effort && <span className="ms-1 text-soft">{actor.effort}</span>}
                    </span>
                    <span>{formatStatsDuration(record.runMs, units)}</span>
                    <span>{formatStatsTokens(record.tokens)}</span>
                  </div>
                </div>

                {record.kind === "version" && (
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted">
                    {record.basedOn !== null && (
                      <span className="text-soft tabular-nums">
                        {t("stats.records.basedOn", { version: record.basedOn })}
                      </span>
                    )}
                    <span className="tabular-nums">
                      {record.changes === null
                        ? t("stats.noComparisonShort")
                        : t("stats.changesShort", { count: record.changes })}
                    </span>
                    {record.pathOnly > 0 && (
                      <span className="text-soft tabular-nums">
                        {t("stats.pathOnlyShort", { count: record.pathOnly })}
                      </span>
                    )}
                    {record.change && (
                      <span className="min-w-0 text-ink [overflow-wrap:anywhere]">{record.change}</span>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {record.kind !== "version" && record.subjects.map((ref) => {
                    const parsed = parseDeliverableRef(ref);
                    if (!parsed) return <span key={ref} className="text-soft tabular-nums">{ref}</span>;
                    return (
                      <button
                        key={ref}
                        type="button"
                        data-stats-open-subject={ref}
                        onClick={() => onOpenDeliverable(record.task, parsed.id, parsed.version ?? undefined)}
                        className="inline-flex items-center gap-1 rounded-sm border border-lit-line bg-lit px-1.5 py-0.5 text-xs text-ink tabular-nums hover:bg-hover focus-visible:outline-2 focus-visible:outline-ink active:translate-y-px"
                      >
                        <span>{ref}</span>
                        <Icon name="right" className="size-2.5 text-soft" />
                      </button>
                    );
                  })}

                  {record.divisor !== null && record.divisor > 1 && (
                    <span className="text-soft tabular-nums">
                      {t("stats.records.sharedWork", { count: record.divisor })}
                    </span>
                  )}

                  {record.run && (
                    <button
                      type="button"
                      aria-expanded={runExpanded}
                      onClick={() => onToggleRun(rowKey)}
                      className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs text-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
                    >
                      <Icon name={runExpanded ? "down" : "right"} className="size-3" />
                      <span>{t("stats.records.workDetail")}</span>
                    </button>
                  )}
                </div>

                {runExpanded && record.run && (
                  <InlineRunPreview
                    runId={record.run}
                    taskId={record.task}
                    onOpenTask={onOpenTask}
                  />
                )}
              </li>
            );
          })}
        </ol>
      )}

      {hasMore && (
        <div className="mt-3">
          <Button
            variant="quiet"
            className="h-7 text-xs"
            disabled={loadingMore}
            onClick={onLoadMore}
          >
            {loadingMore ? t("stats.loading") : t("stats.loadMore")}
          </Button>
        </div>
      )}
    </section>
  );
}

/** Loads the AI session result text inline without opening a modal, alongside a link to the task's full History. */
function InlineRunPreview({
  runId,
  taskId,
  onOpenTask,
}: {
  runId: string;
  taskId: string;
  onOpenTask: (taskId: string) => void;
}) {
  const { t } = useTranslation("analysis");
  const root = useWorkspaceInfo(info => info.root);
  const read = useQuery({ ...resources.runResult(root, runId), enabled: !!root });
  const text = read.data?.files.find(file => file.state === "present" && file.text)?.text ?? null;

  return (
    <div className="mt-1 rounded-md border border-rule bg-well px-3 py-2.5 text-xs">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-muted">{t("stats.records.workOutput")}</span>
        <button
          type="button"
          onClick={() => onOpenTask(taskId)}
          className="inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 text-xs font-medium text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-ink"
        >
          <span>{t("stats.records.openTaskHistory", { task: taskId })}</span>
          <Icon name="right" className="size-3 text-soft" />
        </button>
      </div>
      {read.isPending ? (
        <p className="m-0 text-soft">{t("stats.loading")}</p>
      ) : read.error ? (
        <p className="m-0 text-error">{t("stats.records.workReadFailed")}</p>
      ) : text ? (
        <pre className="m-0 max-h-48 overflow-auto whitespace-pre-wrap break-words font-sans text-xs text-ink">
          {text}
        </pre>
      ) : (
        <p className="m-0 text-soft">{t("stats.records.workNoOutput")}</p>
      )}
    </div>
  );
}
