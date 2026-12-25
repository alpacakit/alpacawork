import type { ChangeGroup, ChangeHistoryKind } from "@alpacawork/contract";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { toolbarField } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { ChangeGroupSettings } from "./ChangeGroupSettings";
import { groupName, kindLabel } from "./format";
import { CHANGE_HISTORY_KINDS, type ChangeHistoryPlace } from "./place";

/** What of the changes is shown: all of them, one group's, or one kind. A tab that is a group's offers the groups alone. */
export function ChangeViewSelect({ place, update, groups, groupsOnly, className }: {
  place: ChangeHistoryPlace;
  update: (patch: Partial<ChangeHistoryPlace>) => void;
  groups: readonly ChangeGroup[];
  groupsOnly?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("changes");
  const [settings, setSettings] = useState(false);
  const options = groups.map((group) => <option key={group.id} value={`group:${group.id}`}>{groupName(t, group)}</option>);
  return <>
    <NativeSelect
      data-change-view-select
      aria-label={t("filters.kindLabel")}
      value={place.group ? `group:${place.group}` : place.kind ? `kind:${place.kind}` : ""}
      onChange={(event) => {
        const [what, value] = event.target.value.split(":");
        update({
          group: what === "group" ? Number(value) : undefined,
          kind: what === "kind" ? value as ChangeHistoryKind : undefined,
          target: undefined, seq: undefined,
        });
      }}
      className={cn(toolbarField, className)}
    >
      {groupsOnly ? options : <>
        <option value="">{t("filters.kindAll")}</option>
        <optgroup label={t("filters.groups")}>{options}</optgroup>
        <optgroup label={t("filters.kinds")}>
          {CHANGE_HISTORY_KINDS.map((kind) => <option key={kind} value={`kind:${kind}`}>{kindLabel(t, kind)}</option>)}
        </optgroup>
      </>}
    </NativeSelect>
    <Button type="button" variant="quiet" size="icon" data-change-group-settings className="flex-none"
      aria-label={t("group.settings")} title={t("group.settings")} onClick={() => setSettings(true)}>
      <Icon name="settings" className="size-4" />
    </Button>
    {settings && <ChangeGroupSettings groups={groups} first={place.group}
      onClose={(made) => { setSettings(false); if (made !== undefined) update({ group: made, seq: undefined }); }} />}
  </>;
}
