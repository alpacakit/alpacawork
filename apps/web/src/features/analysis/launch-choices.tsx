import type { InfiniteData } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { MoreLine } from "@/components/ui/disclosure";
import { FilterChip } from "./CompareFilters";
import type { UsageChoice, UsageChoicesView } from "./contract";
import { EFFORT_NONE, type LaunchFilter } from "./series";

/** What launches are told apart by, whole-record and paged on demand: it names and colours their groups and fills their filters. */
export type SeriesBy = "model" | "effort";
export type ChoiceGroup = { key: string; value: string | null; label: string; total: number };
export type ChoicePage = { groups: readonly ChoiceGroup[]; remaining: number; hasMore: boolean; pending: boolean; more: () => void };

export const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"];

function choiceGroups(by: SeriesBy, choices: readonly UsageChoice[]): ChoiceGroup[] {
  const groups: ChoiceGroup[] = choices.map(choice => ({
    key: choice.key,
    value: choice.value,
    label: choice.label,
    total: choice.launches,
  })).filter(group => group.total > 0);
  const rank = (value: string | null) => value === null ? EFFORT_ORDER.length + 1
    : EFFORT_ORDER.includes(value) ? EFFORT_ORDER.indexOf(value) : EFFORT_ORDER.length;
  return by === "model"
    ? groups.sort((a, b) => b.total - a.total || a.label.localeCompare(b.label))
    : groups.sort((a, b) => rank(a.value) - rank(b.value) || a.label.localeCompare(b.label));
}

export function choicePage(by: SeriesBy, data: unknown, query: {
  hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown;
}): ChoicePage {
  const pages = (data as InfiniteData<UsageChoicesView>).pages;
  const choices = pages.flatMap(page => page.choices);
  const total = pages[0]?.total ?? choices.length;
  return {
    groups: choiceGroups(by, choices),
    remaining: Math.max(0, total - choices.length),
    hasMore: query.hasNextPage,
    pending: query.isFetchingNextPage,
    more: () => { void query.fetchNextPage(); },
  };
}

/** The model and effort launches are narrowed to: a chip each, in force as soon as one is chosen. `pages`: null until they are read. */
export function LaunchChips({ filter, pages, onChange }: {
  filter: LaunchFilter; pages: Record<SeriesBy, ChoicePage | null>; onChange: (by: SeriesBy, value: string | null) => void;
}) {
  const { t } = useTranslation("analysis");
  const wordOf = (by: SeriesBy, value: string) => by === "effort" && value === EFFORT_NONE ? t("usage.effortNone") : value;
  return <>{(["model", "effort"] as const).map(by => {
    const page = pages[by], value = filter[by];
    return <FilterChip key={by} label={t(`usage.by.${by}`)} value={value ?? undefined} words={value === null ? undefined : wordOf(by, value)}
      none={t(by === "model" ? "overview.allModels" : "overview.allEfforts")} onChange={next => onChange(by, next ?? null)}
      choices={page?.groups.map(group => {
        const key = group.value ?? (by === "effort" ? EFFORT_NONE : group.key);
        return { key, label: group.value === null ? wordOf(by, key) : group.label };
      })}
      more={page?.hasMore && page.remaining > 0 && <div data-usage-choices-more={by} className="px-2 [--hang:0px]"><MoreLine open={false} disabled={page.pending}
        label={t("work.more", { count: page.remaining })} onClick={page.more} /></div>} />;
  })}</>;
}
