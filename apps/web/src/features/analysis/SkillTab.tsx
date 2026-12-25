import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AnalysisCompareRow } from "@alpacawork/contract/analysis-compare";
import { ChangeLines } from "./ChangeParts";
import { FilterBar } from "./CompareFilters";
import { CompareTable, CostTag, FEW, ModelKey, pagesOf, QualityTag, Rate, Section, shareText, usd, type Column } from "./CompareParts";
import type { CompareSide } from "./contract";
import { useChanges, useCompare, type AllChanges } from "./data";
import type { TabProps } from "./DetailFigures";
import { duration } from "./format";
import { Figure, SectionSkeleton } from "./OverviewParts";
import { ReadPart, useReadSet } from "./parts";

/** Whether a skill helps: the work it was read for beside the work it was not, and what changed in it. */
export function SkillTab({ project, span, filters }: TabProps) {
  const { t } = useTranslation("analysis");
  const { size, since, folder, model, check } = filters;
  const same = { by: "skill" as const, size, since, folder, model, check };
  // With none chosen, the skill used most is shown.
  const first = useCompare(project, span, filters.skill ? null : { ...same, limit: "1" });
  const skill = filters.skill ?? pagesOf(first.data ?? { pages: [] }, "skill")[0]?.rows[0]?.key;
  const read = useCompare(project, span, skill ? { ...same, key: skill } : null);
  const set = useReadSet("skill", [skill ? read : first]);
  return <>
    <FilterBar names={["skill", "size", "since", "folder", "model", "check"]} filters={{ ...filters, skill }} view={(read.data ?? first.data)?.pages[0]} required="skill" />
    <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
      const { rows: [row], detail, counted } = pagesOf(data, "skill")[0]!;
      return row ? <SkillUse row={row} models={detail?.by === "skill" ? detail.models : []} unknown={counted.skillsUnknown} byItem={!!check} oneModel={!!model} />
        : <p className="text-sm text-muted">{counted.skillsUnknown > 0 ? t("skills.unknown", { count: counted.skillsUnknown }) : t("compare.none")}</p>;
    }}</ReadPart>
    {skill && <SkillChanges project={project} span={span} skill={skill} />}
  </>;
}

type ModelPair = { model: string; used: CompareSide; unused: CompareSide; quality: AnalysisCompareRow<"skill">["quality"] };

const shareOf = ({ good, count }: CompareSide) => count ? good / count : null;

function SkillUse({ row, models, unknown, byItem, oneModel }: {
  row: AnalysisCompareRow<"skill">; models: ModelPair[]; unknown: number; byItem: boolean; oneModel: boolean;
}) {
  const { t } = useTranslation("analysis");
  const good = t(byItem ? "compare.goodFirst" : "compare.good");
  const columns: Column<ModelPair>[] = [
    { key: "used", label: t("skills.used"), cell: pair => <Rate part={pair.used.good} whole={pair.used.count} />, sort: pair => shareOf(pair.used) },
    { key: "unused", label: t("skills.unused"), cell: pair => <Rate part={pair.unused.good} whole={pair.unused.count} />, sort: pair => shareOf(pair.unused) },
  ];
  return <>
    <Section name="skillUse" note={unknown > 0 ? t("skills.unknown", { count: unknown }) : undefined}>
      <p className="mb-3 flex flex-wrap items-center gap-2 text-sm"><span>{good}</span><QualityTag value={row.quality} /><span className="ms-2">{t("compare.costOne")}</span><CostTag value={row.costDifference} /></p>
      <div className="grid grid-cols-2 gap-x-8 narrow:gap-x-4">
        {(["used", "unused"] as const).map(name => {
          const side = row[name];
          return <div key={name} className="border-s border-line ps-4 narrow:ps-3">
            <h4 className="text-sm text-soft">{t(`skills.${name}`)}</h4>
            <b className="block text-figure font-semibold narrow:text-figure-compact">{shareText(side.good, side.count)}</b>
            <p className="mb-2 text-xs text-soft">{t("compare.outOf", { part: side.good, count: side.count })}</p>
            <Figure label={t("compare.costOne")} value={usd(side.cost)} />
            <Figure label={t("time.ai")} value={side.aiMs === null ? "—" : duration(side.aiMs)} />
          </div>;
        })}
      </div>
    </Section>
    {!oneModel && <Section name="skillModels">
      {models.length ? <CompareTable label={t("overview.row.skillModels")} heading={t("compare.makers")} columns={columns} rows={models} rowKey={pair => pair.model}
        name={pair => <><ModelKey name={pair.model} /><QualityTag value={pair.quality} /></>} faint={pair => pair.used.count < FEW || pair.unused.count < FEW} />
        : <p className="text-sm text-muted">{t("skills.noPairs")}</p>}
    </Section>}
  </>;
}

function SkillChanges({ project, span, skill }: Pick<TabProps, "project" | "span"> & { skill: string }) {
  const { t } = useTranslation("analysis");
  const [opened, setOpened] = useState<string>();
  const set = useReadSet("skillChanges", [useChanges(project, span, "skill")]);
  return <Section name="skillChanges"><ReadPart set={set} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
    const { head, changes } = data as AllChanges, own = changes.filter(change => change.target.title === skill);
    return own.length ? <ChangeLines changes={own} zone={head.timeZone} opened={opened} onOpen={setOpened} /> : <p className="text-sm text-muted">{t("changes.none")}</p>;
  }}</ReadPart></Section>;
}
