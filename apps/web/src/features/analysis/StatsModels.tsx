import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { InlineAgentMark } from "@/components/ui/agent-mark";
import type { StatsModel, StatsRecord } from "./contract";
import type { StatsBy } from "./data";
import {
  actorDisplayName,
  formatStatsDecimal,
  formatStatsDuration,
  formatStatsTokens,
  STATS_LOW_SAMPLE,
} from "./stats-state";

/**
 * Right-column model & effort ranking for the selected check, category, or deliverable.
 * On deliverables, also groups creator sessions from the loaded version records so readers can jump straight to each
 * version they created.
 */
export function StatsModels({
  by,
  models,
  deliverableId,
  versionRecords,
  onOpenDeliverable,
}: {
  by: StatsBy;
  models: readonly StatsModel[];
  deliverableId: string | null;
  versionRecords: readonly Extract<StatsRecord, { kind: "version" }>[];
  onOpenDeliverable: (taskId: string, deliverableId: string, version: number) => void;
}) {
  const { t } = useTranslation("analysis");
  const units = useMemo(() => ({
    sec: t("stats.unit.sec"),
    min: t("stats.unit.min"),
    hr: t("stats.unit.hr"),
  }), [t]);

  const maxCount = useMemo(() => Math.max(1, ...models.map(item => item.count)), [models]);

  const creatorSessions = useMemo(() => {
    if (by !== "deliverable" || versionRecords.length === 0) return [];
    const grouped = new Map<string, {
      key: string;
      task: string;
      agent: string | null;
      model: string | null;
      effort: string | null;
      versions: number[];
    }>();
    for (const record of versionRecords) {
      const key = `${record.task}|${record.agent ?? ""}|${record.model ?? ""}|${record.effort ?? ""}`;
      const existing = grouped.get(key);
      if (existing) {
        if (!existing.versions.includes(record.version)) existing.versions.push(record.version);
      } else {
        grouped.set(key, {
          key,
          task: record.task,
          agent: record.agent,
          model: record.model,
          effort: record.effort,
          versions: [record.version],
        });
      }
    }
    return [...grouped.values()];
  }, [by, versionRecords]);

  return (
    <div className="flex min-w-0 flex-col gap-5" data-stats-models="">
      <section aria-labelledby="stats-models-heading" className="min-w-0">
        <div className="mb-2.5 flex items-baseline justify-between gap-2">
          <h3 id="stats-models-heading" className="m-0 text-sm font-semibold text-ink">
            {t("stats.models.title")}
          </h3>
          <span className="text-xs text-soft tabular-nums">
            {t("stats.models.count", { count: models.length })}
          </span>
        </div>

        {models.length === 0 ? (
          <p className="m-0 text-xs text-soft">{t("stats.models.empty")}</p>
        ) : (
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {models.map((item, index) => {
              const actor = actorDisplayName(item, t("stats.unrecorded"));
              const widthPct = Math.max(4, Math.round((item.count / maxCount) * 100));
              const missingCount = Math.max(item.missingRunMs, item.missingTokens);
              return (
                <li
                  key={`${item.agent ?? ""}:${item.model ?? ""}:${item.effort ?? ""}:${index}`}
                  className="flex min-w-0 flex-col gap-1 border-t border-rule pt-2.5 first:border-t-0 first:pt-0"
                >
                  <div className="flex min-w-0 items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate text-sm font-medium text-ink" title={actor.primary}>
                      {(item.model || item.agent) && (
                        <InlineAgentMark name={item.model ? undefined : item.agent ?? undefined} model={item.model ?? undefined} />
                      )}
                      {actor.primary}
                      {actor.effort && (
                        <span className="ms-1.5 text-xs font-normal text-soft">{actor.effort}</span>
                      )}
                    </span>
                    <span className="flex-none text-xs font-semibold text-ink tabular-nums">
                      {by === "deliverable"
                        ? t("stats.versionsShort", { count: item.count })
                        : t("stats.callsShort", { count: item.count })}
                    </span>
                  </div>

                  <div className="stats-dist-track" aria-hidden="true">
                    <div className="h-full rounded-[2px] bg-working" style={{ width: `${widthPct}%` }} />
                  </div>

                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted tabular-nums">
                    <span>{formatStatsDuration(item.runMs, units)}</span>
                    <span className="text-soft" aria-hidden="true">·</span>
                    <span>{formatStatsTokens(item.tokens)}</span>
                    {missingCount > 0 && (
                      <>
                        <span className="text-soft" aria-hidden="true">·</span>
                        <span className="text-soft">{t("stats.missingCount", { count: missingCount })}</span>
                      </>
                    )}
                  </div>

                  {item.firstOk && (
                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-soft tabular-nums">
                      {item.firstOk.reached > 0 ? (
                        <>
                          <span>
                            {t("stats.models.firstOkAttempts", {
                              value: formatStatsDecimal(item.firstOk.attempts),
                            })}
                          </span>
                          {item.firstOk.reached < STATS_LOW_SAMPLE && (
                            <span>{t("stats.fewOkOnly", { count: item.firstOk.reached })}</span>
                          )}
                        </>
                      ) : (
                        <span>{t("stats.unreached")}</span>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}

        <p className="mt-3 m-0 border-t border-rule pt-2 text-xs text-soft">
          {t("stats.cost.label")}: {t("stats.cost.unregistered")}
        </p>
      </section>

      {by === "deliverable" && deliverableId && creatorSessions.length > 0 && (
        <section aria-labelledby="stats-creators-heading" className="min-w-0 border-t border-rule pt-4">
          <h3 id="stats-creators-heading" className="m-0 mb-2 text-sm font-semibold text-ink">
            {t("stats.creators.title")}
          </h3>
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {creatorSessions.map((session) => {
              const actor = actorDisplayName(session, t("stats.unrecorded"));
              return (
                <li key={session.key} className="flex min-w-0 flex-col gap-1 text-xs">
                  <div className="flex min-w-0 items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate font-medium text-ink">
                      {(session.model || session.agent) && (
                        <InlineAgentMark name={session.model ? undefined : session.agent ?? undefined} model={session.model ?? undefined} />
                      )}
                      {actor.primary}
                      {actor.effort && <span className="ms-1 text-soft">{actor.effort}</span>}
                    </span>
                    <span className="flex-none text-soft tabular-nums">{session.task}</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {session.versions.map((ver) => (
                      <button
                        key={ver}
                        type="button"
                        onClick={() => onOpenDeliverable(session.task, deliverableId, ver)}
                        className="rounded-sm border border-lit-line bg-lit px-1.5 py-0.5 text-xs font-medium text-ink tabular-nums hover:bg-hover focus-visible:outline-2 focus-visible:outline-ink active:translate-y-px"
                      >
                        v{ver}
                      </button>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
