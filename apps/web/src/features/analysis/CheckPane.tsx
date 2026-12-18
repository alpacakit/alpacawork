import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useCheckDetail } from "./data";
import { format, duration, numberText, percent } from "./format";
import { DetailHeading, PageTail, SubjectRow, detailDrill } from "./DetailRows";
import { Figure, InfoCard } from "./OverviewParts";
import { ReadPart } from "./parts";
import type { AnalysisPlace } from "./place";

const convergence = ["firstOk", "oneNgThenOk", "multipleNgThenOk", "endedNg"] as const;

export function CheckPane({ place, project }: { place: AnalysisPlace; project: string | null }) {
  const { t } = useTranslation("analysis");
  const [modelView, setModelView] = useState<"initialModels" | "modelSequences">("initialModels");
  const query = useCheckDetail(project, place.span, place.check ?? null);
  const pages = query.data?.pages ?? [];
  const view = pages[0];
  if (!view || query.isPlaceholderData) return <ReadPart set={{ data: null, current: false, reads: [query] }}
    skeleton={<RegionSkeleton shape="analysisList" />}>{() => null}</ReadPart>;
  const { check, calls, followUp, head } = view;
  const count = (value: number) => format("plain", value);
  const metric = (name: string) => t(`overview.metric.${name}`);
  const rate = (value: number | null) => value === null ? "—" : numberText(value);
  const model = (row: typeof view.initialModels[number]["identity"]) =>
    row ? [row.model, row.effort].filter(Boolean).join(" · ") : metric("modelUnrecorded");
  const ng = (criteria: "firstNg" | "regressed" | "repeated") =>
    detailDrill({ source: "checkNg", check: check.key, metric: criteria, tab: "tasks" });
  return <div className="space-y-4 pb-5" data-analysis-detail="check">
    <DetailHeading title={`${check.key} · ${check.label}`} days={head.period} />
    <div className="grid gap-x-4 rounded-lg border border-rule p-3 sm:grid-cols-2">
      <Figure label={metric("firstNg")} value={count(check.firstNg)} open={check.firstNg ? () => ng("firstNg") : undefined} />
      <Figure label={metric("regressed")} value={count(check.regressed)} open={check.regressed ? () => ng("regressed") : undefined} />
      <Figure label={metric("callsPerTurn")} value={rate(calls.perTurn.value)} />
      <Figure label={metric("callsPerTask")} value={rate(calls.perTask.value)} />
      <Figure label={<span className="inline-flex items-center gap-1">{metric("followUp")}<InfoCard name={metric("followUp")}>
        <p>{t("overview.info.checkDetail")}</p>
        {(["measured", "tokensUnknown", "live", "overlappingRuns", "endedTimeUnknown"] as const).map(key =>
          <Figure key={key} label={metric(key)} value={count(followUp[key])} />)}
      </InfoCard></span>} value={[
        followUp.tokens.value === null ? "—" : format("tokens", followUp.tokens.value),
        followUp.runMs.value === null ? "—" : duration(followUp.runMs.value),
      ].join(" · ")} />
    </div>
    <div className="grid gap-x-4 sm:grid-cols-2">
      <Figure label={metric("repeated")} value={count(check.repeated)} open={check.repeated ? () => ng("repeated") : undefined} />
      {convergence.map(key => <Figure key={key} label={metric(key)} value={count(view.convergence[key])} />)}
    </div>
    <Seg label={metric("model")} value={modelView} onChange={setModelView}
      items={[["initialModels", metric("initialModels")], ["modelSequences", metric("modelSequences")]]} />
    <div>
      {modelView === "initialModels"
        ? view.initialModels.map((row, at) => <Figure key={at} label={model(row.identity)} value={`${percent(row.okRate)} · ${row.ok}/${row.judged}`} />)
        : view.topModelSequences.map((row, at) => <Figure key={at}
          label={row.sequence.map(part => `${model(part.identity)} ${part.verdict.toUpperCase()}`).join(" → ")} value={count(row.items)} />)}
    </div>
    <section>
      <h4 className="mb-1 font-semibold">{metric("skills")}</h4>
      <Figure label={metric("recorded")} value={`${view.skills.recordedRuns}/${view.skills.runs}`} />
      {view.skills.rows.map(row => <Figure key={row.name} label={row.name} value={count(row.runs)} />)}
    </section>
    <section>
      <h4 className="mb-1 font-semibold">{metric("comparisons")} · {count(view.comparisons.total)}</h4>
      <ul>{pages.flatMap(page => page.comparisons.rows.map(row => <SubjectRow key={row.event} row={row} zone={head.timeZone} />))}</ul>
      {!view.comparisons.total && <p className="text-muted">{t("overview.empty")}</p>}
      <PageTail query={query} />
    </section>
    {view.diagnostic && <section>
      <h4 className="font-semibold">{metric("diagnostic")}</h4>
      <ul>{view.diagnostic.findingIds.map(id => <li key={id}>{id}</li>)}</ul>
    </section>}
  </div>;
}
