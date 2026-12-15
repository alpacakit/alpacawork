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
 * Clearly labels known totals alongside unrecorded counts, and shows average attempts, duration, and tokens until
 * first OK for each initial actor when available.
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

  const formatMissingPair = (
    knownRunMs: number | null,
    knownTokens: number | null,
    missingRunMs: number,
    missingTokens: number,
  ): string | null => {
    if (missingRunMs <= 0 && missingTokens <= 0) return null;
    const anyKnown = knownRunMs !== null || knownTokens !== null;
    const missingKey = anyKnown ? "stats.missingPlus" : "stats.missingCount";
    if (missingRunMs === missingTokens) return t(missingKey, { count: missingRunMs });
    const parts: string[] = [];
    if (missingRunMs > 0) parts.push(t("stats.models.missingTime", { count: missingRunMs }));
    if (missingTokens > 0) parts.push(t("stats.models.missingTokens", { count: missingTokens }));
    return anyKnown ? `+ ${parts.join(" · ")}` : parts.join(" · ");
  };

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
              const totalMissing = formatMissingPair(item.runMs, item.tokens, item.missingRunMs, item.missingTokens);
              const firstOkMissing = item.firstOk
                ? formatMissingPair(item.firstOk.runMs, item.firstOk.tokens, item.firstOk.missingRunMs, item.firstOk.missingTokens)
                : null;
              return (
                <li
                  key={`${item.agent ?? ""}:${item.model ?? ""}:${item.effort ?? ""}:${index}`}
                  className="flex min-w-0 flex-col gap-1.5 border-t border-rule pt-3 first:border-t-0 first:pt-0"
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

                  <dl className="m-0 flex flex-col gap-1 text-xs tabular-nums">
                    <div className="flex flex-col gap-0.5">
                      <dt className="text-soft">{t("stats.models.totalLabel")}</dt>
                      <dd className="m-0 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-muted">
                        <span className="font-medium text-ink">{formatStatsDuration(item.runMs, units)}</span>
                        <span className="text-soft" aria-hidden="true">·</span>
                        <span className="font-medium text-ink">{formatStatsTokens(item.tokens)}</span>
                        {totalMissing && <span className="text-soft">{totalMissing}</span>}
                      </dd>
                    </div>

                    {item.firstOk && (
                      <div className="flex flex-col gap-0.5 pt-0.5">
                        <dt className="flex flex-wrap items-baseline justify-between gap-x-2 text-soft">
                          <span>{t("stats.firstOk.title")}</span>
                          {item.firstOk.reached > 0 && item.firstOk.reached < STATS_LOW_SAMPLE && (
                            <span>{t("stats.models.reachedShort", { count: item.firstOk.reached })}</span>
                          )}
                        </dt>
                        <dd className="m-0 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-muted">
                          {item.firstOk.reached > 0 ? (
                            <>
                              <span>{t("stats.models.firstOkAttempts", { value: formatStatsDecimal(item.firstOk.attempts) })}</span>
                              <span className="text-soft" aria-hidden="true">·</span>
                              <span>{formatStatsDuration(item.firstOk.runMs, units)}</span>
                              <span className="text-soft" aria-hidden="true">·</span>
                              <span>{formatStatsTokens(item.firstOk.tokens)}</span>
                              {firstOkMissing && <span className="text-soft">{firstOkMissing}</span>}
                            </>
                          ) : (
                            <span className="text-soft">{t("stats.unreached")}</span>
                          )}
                        </dd>
                      </div>
                    )}
                  </dl>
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
