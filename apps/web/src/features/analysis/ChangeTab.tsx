import { changeState, settingKindSchema, type ChangeState, type SettingKind } from "@alpacawork/contract/change-results";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ChangeLines } from "./ChangeParts";
import { FilterChip, NoRecord } from "./CompareFilters";
import { Note, Section } from "./CompareParts";
import { useChangeList, useChangeResult } from "./data";
import type { AnalysisDetailProps, TabProps } from "./DetailFigures";
import { PageTail } from "./DetailRows";
import { format } from "./format";
import { KeptDisclosure, useKept } from "./kept";
import { Meanings, SectionSkeleton } from "./OverviewParts";
import { ReadPart, useReadSet } from "./parts";

type Place = Pick<AnalysisDetailProps, "project" | "span">;
type ChangePages = NonNullable<ReturnType<typeof useChangeList>["data"]>;

/** What came of each change of the settings: the results before and after it. */
export function ChangeTab({ project, span, filters }: TabProps) {
  const { t } = useTranslation("analysis");
  const [kind, setKind] = useKept<SettingKind | undefined>("kind", undefined);
  // Both states in one read: each read counts every change of the days to tell their states.
  const read = useChangeList(project, span, { kind, state: ["waiting", "different"], limit: "10" });
  const set = useReadSet("changes", [read]);
  const kinds = read.data?.pages[0]!.counts?.kinds;
  return <>
    <div className="mb-5"><FilterChip label={t("compare.filter.kind")} value={kind} none={t("compare.any")} onChange={key => setKind(key as SettingKind | undefined)}
      choices={settingKindSchema.options.filter(key => !kinds || kinds[key]).map(key => ({ key, label: t(`changes.kind.${key}`), count: kinds?.[key] }))} /></div>
    {/* One come to from elsewhere can be on no page read, so it stands on top. */}
    {filters.change && <Arrived key={filters.change} project={project} change={filters.change} />}
    <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
      const { pages } = data as ChangePages, { counts, head: { timeZone } } = pages[0]!, { states } = counts!;
      const changes = pages.flatMap(page => page.changes), waiting = changes.filter(change => changeState(change) === "waiting");
      const different = changes.slice(waiting.length), more = <PageTail query={read} total={pages[0]!.total} shown={changes.length} />;
      if (!Object.values(states).some(Boolean)) return <NoRecord filtered={!!kind} span={span}>{t("changes.none")}</NoRecord>;
      return <>
        {states.waiting > 0 && <Section name="changesWaiting" aside={format("tasks", states.waiting)}>
          <ChangeLines changes={waiting} zone={timeZone} />{!different.length && more}</Section>}
        {(different.length > 0 || !states.different) && <Section name="changesCompared" info={<Meanings of={[{ key: "checkChange", name: t("changes.kind.check") }]} />} aside={format("tasks", states.different)}>
          {different.length ? <><ChangeLines changes={different} zone={timeZone} />{more}</> : <p className="text-sm text-muted">{t("changes.noneCompared")}</p>}
        </Section>}
        {(["unclear", "too-few", "not-comparable"] as const).map(state => states[state] > 0 && <Fold key={state} state={state} count={states[state]} kind={kind} project={project} span={span} />)}
      </>;
    }}</ReadPart>
  </>;
}

/** The change come to from a mark, another tab or another change, brought into sight. */
function Arrived({ project, change }: { project: string | null; change: string }) {
  const box = useRef<HTMLDivElement>(null);
  const read = useChangeResult(project, change);
  const set = useReadSet("arrived", [read]);
  // Braces: what scrollIntoView returns (a promise in newer browsers) is no clean-up.
  useEffect(() => { box.current?.scrollIntoView({ block: "nearest" }); }, []);
  return <div ref={box}><Section name="changeArrived"><ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
    const { change: found, head } = (data as NonNullable<typeof read.data>).pages[0]!;
    return <ChangeLines changes={[found]} zone={head.timeZone} open />;
  }}</ReadPart></Section></div>;
}

/** Changes folded under why they cannot be compared, read once they are unfolded. */
function Fold({ state, count, ...list }: Place & { state: ChangeState; count: number; kind: SettingKind | undefined }) {
  const { t } = useTranslation("analysis");
  return <KeptDisclosure name={state} summary={t(`changes.state.${state}`)} count={format("tasks", count)}>
    {state === "unclear" && <Note className="mb-2 text-xs">{t("overview.meaning.changeUnclear")}</Note>}
    <Folded state={state} {...list} /></KeptDisclosure>;
}
function Folded({ project, span, kind, state }: Place & { state: ChangeState; kind: SettingKind | undefined }) {
  const read = useChangeList(project, span, { kind, state: [state], limit: "10" });
  const set = useReadSet("folded", [read]);
  return <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => { const { pages } = data as ChangePages;
    const changes = pages.flatMap(page => page.changes);
    return <><ChangeLines changes={changes} zone={pages[0]!.head.timeZone} /><PageTail query={read} total={pages[0]!.total} shown={changes.length} /></>; }}</ReadPart>;
}
