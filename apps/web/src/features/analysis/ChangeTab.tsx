import { settingKindSchema, type ChangeResult, type SettingKind } from "@alpacawork/contract/change-results";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Disclosure, MoreLine } from "@/components/ui/disclosure";
import { ChangeLines, changeState, toldSides, type ChangeState } from "./ChangeParts";
import { FilterChip } from "./CompareFilters";
import { Section } from "./CompareParts";
import { useChanges, type AllChanges } from "./data";
import type { TabProps } from "./DetailFigures";
import { format } from "./format";
import { setFilters } from "./open";
import { SectionSkeleton } from "./OverviewParts";
import { ReadPart, useReadSet } from "./parts";

const SHOWN = 6;

const moved = ({ measures }: ChangeResult) => measures.some(({ comparison }) => comparison.state === "compared" && comparison.difference !== "unclear");
const hasShare = ({ measures }: ChangeResult) => measures.some(({ comparison }) => comparison.state === "too-few" && toldSides(comparison).length > 0);

/** What came of each change of the settings: the results before and after it. */
export function ChangeTab({ project, span, filters }: TabProps) {
  const { t } = useTranslation("analysis");
  const [kind, setKind] = useState<SettingKind>();
  const [all, setAll] = useState(false);
  const set = useReadSet("changes", [useChanges(project, span, null)]);
  return <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
    const { head, changes } = data as AllChanges;
    // The one opened stays in sight whatever kind is chosen.
    const shown = changes.filter(change => !kind || change.kind === kind || change.id === filters.change);
    const groups: Record<ChangeState, typeof changes> = { waiting: [], compared: [], few: [], alone: [] };
    for (const change of shown) groups[changeState(change)].push(change);
    // What moved comes before what cannot be told, and what has numbers on one side before what has none.
    groups.compared.sort((a, b) => Number(moved(b)) - Number(moved(a)));
    groups.few.sort((a, b) => Number(hasShare(b)) - Number(hasShare(a)));
    const lines = (of: typeof changes) => <ChangeLines changes={of} zone={head.timeZone} opened={filters.change} onOpen={change => setFilters({ change })} />;
    const compared = all ? groups.compared : groups.compared.filter((change, at) => at < SHOWN || change.id === filters.change);
    return <>
      <div className="mb-5"><FilterChip label={t("compare.filter.kind")} value={kind} none={t("compare.any")} onChange={key => setKind(key as SettingKind | undefined)}
        choices={settingKindSchema.options.flatMap(key => { const count = changes.filter(change => change.kind === key).length; return count ? [{ key, label: t(`changes.kind.${key}`), count }] : []; })} /></div>
      {groups.waiting.length > 0 && <Section name="changesWaiting" aside={format("tasks", groups.waiting.length)}>{lines(groups.waiting)}</Section>}
      <Section name="changesCompared" aside={format("tasks", groups.compared.length)}>
        {compared.length ? lines(compared) : <p className="text-sm text-muted">{t("changes.noneCompared")}</p>}
        {groups.compared.length > SHOWN && <MoreLine open={all} onClick={() => setAll(!all)} label={t(all ? "work.fewer" : "overview.more")}
          count={all ? undefined : format("tasks", groups.compared.length - compared.length)} />}
      </Section>
      {(["few", "alone"] as const).map(state => groups[state].length > 0 && <Fold key={state} summary={t(`changes.state.${state}`)} count={format("tasks", groups[state].length)}
        holds={groups[state].some(change => change.id === filters.change)}>{lines(groups[state])}</Fold>)}
    </>;
  }}</ReadPart>;
}

/** Changes folded under why they cannot be compared; it unfolds when one of them is opened from elsewhere. */
function Fold({ holds, ...props }: { holds: boolean; summary: string; count: string; children: ReactNode }) {
  const [open, setOpen] = useState(holds);
  const [held, setHeld] = useState(holds);
  if (held !== holds) { setHeld(holds); if (holds) setOpen(true); }
  return <Disclosure className="border-t border-line py-2" rowClassName="[--hang:0px] min-h-9 text-sm" bodyClassName="pt-1" open={open}
    onOpenChange={setOpen} {...props} />;
}
