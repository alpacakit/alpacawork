import type { ChangeGroup, ChangeHistoryKind } from "@alpacawork/contract";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FilterMenu, type FilterChoice } from "@/components/ui/filter-menu";
import { GearButton } from "@/components/ui/gear-button";
import { useNow } from "@/state/clock";
import { ChangeGroupSettings } from "./ChangeGroupSettings";
import { formatDayHeading, groupName, kindLabel } from "./format";
import type { ChangeHistoryDayGroup } from "./grouping";
import { CHANGE_HISTORY_KINDS, isOneDay, localDayKey, type ChangeHistoryPlace } from "./place";

/** What of the changes is shown: all of them, one group's, or one kind. A tab that is a group's offers the other groups, where there are any. */
export function ChangeViewFilter({ place, update, groups, groupsOnly = false, settings: hasSettings }: {
  place: ChangeHistoryPlace;
  update: (patch: Partial<ChangeHistoryPlace>) => void;
  groups: readonly ChangeGroup[];
  groupsOnly?: boolean;
  /** Where the groups are made and changed too. */
  settings?: boolean;
}) {
  const { t } = useTranslation("changes");
  const [settings, setSettings] = useState(false);
  const ofGroups = groups.map((group, index): FilterChoice<string> => ({ value: `group:${group.id}`, name: groupName(t, group), part: index === 0 && !groupsOnly && t("filters.groups") }));
  const choices = groupsOnly ? ofGroups : [{ value: "", name: t("filters.kindAll") }, ...ofGroups,
    ...CHANGE_HISTORY_KINDS.map((kind, index): FilterChoice<string> => ({ value: `kind:${kind}`, name: kindLabel(t, kind), part: index === 0 && t("filters.kinds") }))];
  return <>
    {choices.length > 1 && <FilterMenu name="change-view" className="flex-initial" label={groupsOnly ? "" : t("filters.kindAll")} title={t("filters.kindLabel")} choices={choices}
      current={place.group ? `group:${place.group}` : place.kind ? `kind:${place.kind}` : ""} active={!groupsOnly && !!(place.group || place.kind)}
      onChange={(chosen) => {
        const [what, value] = chosen.split(":");
        update({
          group: what === "group" ? Number(value) : undefined,
          kind: what === "kind" ? value as ChangeHistoryKind : undefined,
          target: undefined, seq: undefined,
        });
      }} />}
    {hasSettings && <GearButton data-change-group-settings className="flex-none" label={t("group.settings")} onClick={() => setSettings(true)} />}
    {settings && <ChangeGroupSettings groups={groups} first={place.group}
      onClose={(made) => { setSettings(false); if (made !== undefined) update({ group: made, seq: undefined }); }} />}
  </>;
}

/** The days before today that are named one by one. */
const NAMED_DAYS = 6;

/** The days shown: one of the last week's, the last week or month, or an older day the list was read to. */
export function ChangeDayFilter({ day, days, onChange }: { day: string | undefined; days: readonly ChangeHistoryDayGroup[]; onChange: (day: string | undefined) => void }) {
  const { t, i18n } = useTranslation("changes");
  const now = useNow(), date = new Date(now);
  const named = Array.from({ length: NAMED_DAYS + 1 }, (_, back) => {
    const at = new Date(date.getFullYear(), date.getMonth(), date.getDate() - back, 12).getTime(), key = localDayKey(at);
    return { key, value: back === 0 ? "today" : back === 1 ? "yesterday" : key, name: formatDayHeading(key, at, i18n.language, t, now) };
  });
  // The same day can be asked for by its date, from elsewhere.
  const current = named.find(({ key }) => key === day)?.value ?? day ?? "";
  const older = days.filter(({ dayKey }) => dayKey < named.at(-1)!.key)
    .map(({ dayKey, sampleAt }) => ({ value: dayKey, name: formatDayHeading(dayKey, sampleAt, i18n.language, t, now) }));
  if (current && isOneDay(current) && ![...named, ...older].some(({ value }) => value === current)) older.unshift({ value: current, name: current });
  return <FilterMenu name="change-day" label={t("filters.dayAll")} title={t("filters.dayLabel")} current={current} active={!!current} onChange={(value) => onChange(value || undefined)}
    choices={[{ value: "", name: t("filters.dayAll") }, ...named.map(({ value, name }) => ({ value, name })),
      { value: "7d", name: t("filters.dayPreset.7d"), part: true }, { value: "30d", name: t("filters.dayPreset.30d") },
      ...older.map((each, index): FilterChoice<string> => ({ ...each, part: index === 0 }))]} />;
}
