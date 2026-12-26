import { useTranslation } from "react-i18next";
import type { AnalysisCompareRow } from "@alpacawork/contract/analysis-compare";
import { ChangesOf } from "./ChangeParts";
import { isNarrowed, FilterBar, NoRecord } from "./CompareFilters";
import { CompareTable, CostGaps, CostTag, FEW, ModelKey, pagesOf, QualityTag, Section, usd, type Column } from "./CompareParts";
import type { CompareSide, CompareView } from "./contract";
import { useChangesOf, useCompare } from "./data";
import type { TabProps } from "./DetailFigures";
import { duration, format, partOf } from "./format";
import { Figure, Meanings, Rate, SectionSkeleton, Uncounted } from "./OverviewParts";
import { ReadPart, ReadTogether, useHeld, useSettled, Value } from "./parts";

/** Whether a skill helps: the work it was read for beside the work it was not, and what changed in it. */
export function SkillTab({ project, span, filters }: TabProps) {
  const { t } = useTranslation("analysis");
  const { size, since, folder, model, check } = filters;
  const same = { by: "skill" as const, size, since, folder, model, check };
  // With none chosen, the skill used most is shown.
  const first = useCompare(project, span, filters.skill ? null : { ...same, limit: "1" });
  const used = pagesOf(first.data ?? { pages: [] }, "skill")[0]?.rows[0]?.key;
  // Its detail is asked for once the one used most under these conditions is known, not for the one before.
  const skill = filters.skill ?? (first.isPlaceholderData ? undefined : used);
  const read = useCompare(project, span, skill ? { ...same, key: skill } : null), changes = useChangesOf(project, span, "skill", skill);
  const reads = skill ? [read, changes] : [first];
  // Where none was chosen, the chip names the one drawn below, so its name changes with it.
  const drawn = useHeld(skill ?? used, useSettled(reads));
  const names = ["size", "since", "folder", "model", "check"] as const, filtered = isNarrowed(names, filters);
  // With no skill on record and nothing held still, there is nothing to choose either.
  const none = !skill && !filtered && first.data && !first.isPlaceholderData;
  return <>
    {!none && <FilterBar names={["skill", ...names]} project={project} span={span} filters={{ ...filters, skill: filters.skill ?? drawn }} required="skill" />}
    <ReadTogether choice={[project, span, filters.skill, same]} reads={reads}>
      <ReadPart reads={[skill ? read : first]} skeleton={<SectionSkeleton shape="analysisList" />}>{([data]) => {
        const { rows: [row], detail, counted } = pagesOf(data, "skill")[0]!;
        return row ? <SkillUse row={row} models={detail?.by === "skill" ? detail.models : []} counted={counted} byItem={!!check} oneModel={!!model} />
          : <NoRecord filtered={filtered} span={span}>{counted.skillsUnknown > 0 ? t("skills.unknown", { count: counted.skillsUnknown }) : undefined}</NoRecord>;
      }}</ReadPart>
      {skill && <Section name="skillChanges"><ChangesOf project={project} span={span} kind="skill" target={skill} /></Section>}
    </ReadTogether>
  </>;
}

type ModelPair = { model: string; used: CompareSide; unused: CompareSide; quality: AnalysisCompareRow<"skill">["quality"] };

const goodShare = ({ good, count }: CompareSide) => count ? good / count : null;

function SkillUse({ row, models, counted, byItem, oneModel }: {
  row: AnalysisCompareRow<"skill">; models: ModelPair[]; counted: CompareView["counted"]; byItem: boolean; oneModel: boolean;
}) {
  const { t } = useTranslation("analysis");
  const good = t(byItem ? "overview.metric.firstOk" : "overview.metric.withoutCorrection");
  const columns: Column<ModelPair>[] = [
    { key: "used", label: t("skills.used"), cell: pair => <Rate part={pair.used.good} whole={pair.used.count} />, sort: pair => goodShare(pair.used) },
    { key: "unused", label: t("skills.unused"), cell: pair => <Rate part={pair.unused.good} whole={pair.unused.count} />, sort: pair => goodShare(pair.unused) },
  ];
  return <>
    <Section name="skillUse" info={<><Meanings of={[{ key: "used", name: t("skills.used") }, { key: byItem ? "firstOk" : "withoutCorrection", name: good }, { key: "costOne", name: t("compare.costOne") }]} /><CostGaps {...counted} /></>} note={counted.skillsUnknown > 0 ? t("skills.unknown", { count: counted.skillsUnknown }) : undefined}>
      <p className="mb-3 flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <span className="flex items-center gap-2">{good}<QualityTag value={row.quality} /></span>
        <span className="flex items-center gap-2">{t("compare.costOne")}<CostTag value={row.costDifference} /></span></p>
      <div className="grid grid-cols-2 gap-x-8 narrow:gap-x-4">
        {(["used", "unused"] as const).map(name => {
          const side = row[name];
          return <div key={name} className="border-s border-line ps-4 narrow:ps-3">
            <div className="text-base text-muted">{t(`skills.${name}`)}</div>
            <Value kind="percent" value={goodShare(side)} big />
            <p className="mb-2 text-xs text-soft">{side.count ? partOf(side.good, side.count) : format("tasks", 0)}</p>
            <Figure label={t("compare.costOne")} value={usd(side.cost)} />
            <Figure label={t("time.ai")} value={side.aiMs === null ? <Uncounted /> : duration(side.aiMs)} />
          </div>;
        })}
      </div>
    </Section>
    {!oneModel && <Section name="skillModels">
      {models.length ? <CompareTable label={t("overview.row.skillModels")} heading={t("compare.makers")} columns={columns} rows={models} rowKey={pair => pair.model} sort="used"
        name={pair => <><ModelKey name={pair.model} /><QualityTag value={pair.quality} /></>} faint={pair => pair.used.count < FEW || pair.unused.count < FEW} />
        : <p className="text-sm text-muted">{t("skills.noPairs")}</p>}
    </Section>}
  </>;
}
