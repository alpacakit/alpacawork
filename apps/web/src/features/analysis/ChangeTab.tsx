import { settingKindSchema, type ChangeState, type SettingKind } from "@alpacawork/contract/change-results";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Disclosure } from "@/components/ui/disclosure";
import { ChangeLines } from "./ChangeParts";
import { FilterChip } from "./CompareFilters";
import { Section } from "./CompareParts";
import { useChangeList, useChangeResult } from "./data";
import type { AnalysisDetailProps, TabProps } from "./DetailFigures";
import { PageTail } from "./DetailRows";
import { format } from "./format";
import { setFilters } from "./open";
import { SectionSkeleton } from "./OverviewParts";
import { ReadPart, useReadSet } from "./parts";

type Place = Pick<AnalysisDetailProps, "project" | "span">;
type Opened = { opened: string | undefined; onOpen: (change: string | undefined) => void };
type ChangePages = NonNullable<ReturnType<typeof useChangeList>["data"]>;

/** What came of each change of the settings: the results before and after it. */
export function ChangeTab({ project, span, filters }: TabProps) {
  const { t } = useTranslation("analysis");
  const [kind, setKind] = useState<SettingKind>();
  // A change pressed here opens in its place; one come to from elsewhere can be on no page read, so it stands on top.
  const [pressed, setPressed] = useState<string>();
  const place = { project, span }, opened = filters.change === pressed ? pressed : undefined;
  const lines: Opened = { opened, onOpen: change => { setPressed(change); setFilters({ change }); } };
  const waiting = useChangeList(project, span, { kind, state: "waiting", limit: "10" });
  const compared = useChangeList(project, span, { kind, state: "compared", limit: "6" });
  const set = useReadSet("changes", [waiting, compared]);
  const kinds = compared.data?.pages[0]!.counts?.kinds;
  return <>
    <div className="mb-5"><FilterChip label={t("compare.filter.kind")} value={kind} none={t("compare.any")} onChange={key => setKind(key as SettingKind | undefined)}
      choices={settingKindSchema.options.filter(key => !kinds || kinds[key]).map(key => ({ key, label: t(`changes.kind.${key}`), count: kinds?.[key] }))} /></div>
    {filters.change && !opened && <Arrived key={filters.change} project={project} change={filters.change} />}
    <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{data => {
      const { states } = (data[1] as ChangePages).pages[0]!.counts!;
      return <>
        {states.waiting > 0 && <Section name="changesWaiting" aside={format("tasks", states.waiting)}><Pages data={data[0] as ChangePages} query={waiting} {...lines} /></Section>}
        <Section name="changesCompared" aside={format("tasks", states.compared)}>
          {states.compared ? <Pages data={data[1] as ChangePages} query={compared} {...lines} /> : <p className="text-sm text-muted">{t("changes.noneCompared")}</p>}
        </Section>
        {(["few", "alone"] as const).map(state => states[state] > 0 && <Fold key={state} state={state} count={states[state]} kind={kind} {...place} {...lines} />)}
      </>;
    }}</ReadPart>
  </>;
}

function Pages({ data, query, ...lines }: Opened & { data: ChangePages; query: ReturnType<typeof useChangeList> }) {
  return <><ChangeLines changes={data.pages.flatMap(page => page.changes)} zone={data.pages[0]!.head.timeZone} {...lines} /><PageTail query={query} /></>;
}

/** The change come to from a mark, another tab or another change, brought into sight. */
function Arrived({ project, change }: { project: string | null; change: string }) {
  const box = useRef<HTMLDivElement>(null);
  const read = useChangeResult(project, change);
  const set = useReadSet("arrived", [read]);
  useEffect(() => box.current?.scrollIntoView({ block: "nearest" }), []);
  return <div ref={box}><Section name="changeArrived"><ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
    const { change: found, head } = (data as NonNullable<typeof read.data>).pages[0]!;
    return <ChangeLines changes={[found]} zone={head.timeZone} opened={found.id} onOpen={() => setFilters({ change: undefined })} />;
  }}</ReadPart></Section></div>;
}

/** Changes folded under why they cannot be compared, read once they are unfolded. */
function Fold({ state, count, ...list }: Place & Opened & { state: ChangeState; count: number; kind: SettingKind | undefined }) {
  const { t } = useTranslation("analysis");
  return <Disclosure className="border-t border-line py-2" rowClassName="[--hang:0px] min-h-9 text-sm" bodyClassName="pt-1"
    summary={t(`changes.state.${state}`)} count={format("tasks", count)}><Folded state={state} {...list} /></Disclosure>;
}
function Folded({ project, span, kind, state, ...lines }: Place & Opened & { state: ChangeState; kind: SettingKind | undefined }) {
  const read = useChangeList(project, span, { kind, state, limit: "10" });
  const set = useReadSet("folded", [read]);
  return <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => <Pages data={data as ChangePages} query={read} {...lines} />}</ReadPart>;
}
