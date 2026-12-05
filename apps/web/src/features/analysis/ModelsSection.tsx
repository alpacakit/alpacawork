import { Fragment, useState, type ReactNode } from "react";
import { MODEL_SELECTION } from "@alpacawork/contract";
import type { AnalysisModelsView } from "@alpacawork/contract/analysis";
import { useTranslation } from "react-i18next";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useProjects } from "@/data/queries";
import { agentModelName, modelLabel } from "@/domain/agent-label";
import { AgentLabel } from "@/features/people/AgentLabel";
import { useNarrow } from "@/state/view-store";
import { holdsAll, TableColumnPicker } from "./BreakdownTable";
import type { useModelsView } from "./data";
import { ReadPart, Rule, RuleCard, Section, useClientWidth, useReadSet } from "./parts";

type Project = AnalysisModelsView["projects"][number];
type Stage = Project["stages"][number];
type Model = NonNullable<Stage["current"]>;
const sameModel = (left: Model | null, right: Model) => left?.model === right.model && left.effort === right.effort;

export function trialResult(rungs: Stage["rungs"], next: Model) {
  const evidence = rungs.find(rung => rung.inLadder && sameModel(rung, next))?.evidence;
  if (evidence?.rate != null && evidence.results > 0) return { evidence, returned: evidence.rate < MODEL_SELECTION.passRate };
}

function modelName(view: AnalysisModelsView, model: Model) {
  const rung = view.ladder.find(rung => sameModel(rung, model));
  const name = rung?.values.model ?? (sameModel(view.startingModel, model) ? view.startingModel?.name : undefined) ?? model.model;
  const label = agentModelName(name, model.effort, rung?.agent ?? model.model);
  return modelLabel(label.full, [label]);
}

export function ModelsRules({ view }: { view: AnalysisModelsView | undefined }) {
  const { t } = useTranslation("analysis");
  return <RuleCard>
    <Rule name={t("models.definePass")}>{t("models.passRule")}</Rule>
    <Rule name={t("models.window", { count: MODEL_SELECTION.window })}>{t("models.windowRule", { count: MODEL_SELECTION.window })}</Rule>
    {view && view.ladder.length > 0 && <Rule name={t("models.order")}>
      {t("models.orderRule")}
      <ol className="list-decimal ps-5">{view.ladder.map(rung => <li key={`${rung.model}:${rung.effort}`}>{modelName(view, rung).short}</li>)}</ol>
    </Rule>}
  </RuleCard>;
}

export function ModelsSection({ project, read }: { project: string | null; read: ReturnType<typeof useModelsView> }) {
  const { t } = useTranslation("analysis");
  const set = useReadSet("models", [read]);
  return <Section title={t("models.title")}
    aside={<span className="text-xs text-soft">{t("models.window", { count: MODEL_SELECTION.window })}</span>}>
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisRows" />}>
      {([data]) => <ModelsView project={project} view={data as AnalysisModelsView} />}
    </ReadPart>
  </Section>;
}

function ModelsView({ project, view }: { project: string | null; view: AnalysisModelsView }) {
  const { t } = useTranslation("analysis");
  const projects = useProjects();
  const [picked, setPicked] = useState<string>();
  const byId = new Map(projects.map(project => [project.id, project]));
  const current = view.projects.find(row => row.project === (project ?? picked)) ?? view.projects[0];
  const baseline = view.startingModel && modelName(view, view.startingModel).short;
  return <>
    {!view.enabled && <p className="mb-4 text-soft">{baseline ? t("models.disabledModel", { model: baseline }) : t("models.disabled")}</p>}
    {!project && current && view.projects.length > 1 && <label className="mb-3 inline-flex items-center gap-2 text-sm text-soft">
      {t("models.project")}
      <select className="rounded-sm bg-transparent text-ink" value={current.project} onChange={event => setPicked(event.target.value)}>
        {view.projects.map(project => <option key={project.project} value={project.project}>{byId.get(project.project)?.title ?? project.project}</option>)}
      </select>
    </label>}
    {current ? <ModelsTable key={current.project} view={view} stages={current.stages} /> : <p className="text-soft">{t("usage.none")}</p>}
  </>;
}

function ModelsTable({ view, stages }: { view: AnalysisModelsView; stages: Project["stages"] }) {
  const { t, i18n } = useTranslation("analysis");
  const [open, setOpen] = useState<Stage["stage"] | null>(null);
  const [selected, setSelected] = useState(0);
  const narrow = useNarrow();
  const [box, width] = useClientWidth(true);
  const one = view.enabled && (narrow || width > 0 && !holdsAll(width, 4));
  const percent = new Intl.NumberFormat(i18n.resolvedLanguage, { style: "percent" });
  const start = view.startingModel;
  const columns = view.enabled ? [t("models.current"), t("models.recent"), start
    ? t("models.startingPointModel", { model: modelName(view, start).short }) : t("models.startingPoint"), t("models.next")]
    : [t("models.definePass")];
  const show = (at: number) => !one || selected === at;
  const passRule = t("models.passRule");
  const rate = (evidence: Stage["recent"]) => evidence.rate === null ? "—" :
    t("models.rate", { rate: percent.format(evidence.rate), count: evidence.results });
  const recent = (stage: Stage) => <span data-tip={passRule} data-tip-tap="">{rate(stage.recent)}</span>;

  const trialStatus = (stage: Stage) => {
    const next = stage.nextTrial;
    if (!next) return "—";
    if (next.kind === "review") return t("models.review");
    if (next.kind === "lightest") return t("models.lightest");
    const candidate = next.candidate;
    const model = candidate && modelName(view, candidate).short;
    const result = candidate && trialResult(stage.rungs, candidate);
    const returned = result?.returned;
    const progress = next.kind === "pending" ? t("models.pendingModel", { model: modelName(view, next.model).short })
      : returned ? (next.remaining ? t("models.retryAfter", { count: next.remaining }) : t("models.retryReady"))
      : next.remaining ? t("models.after", { count: next.remaining, model }) : t("models.ready", { model });
    if (!result) return progress;
    return <>
      <span className="block text-balance">{t(returned ? "models.returned" : "models.trialEvidence", { model, evidence: rate(result.evidence) })}</span>
      <span className="block text-soft">{progress}</span>
    </>;
  };
  const metrics = (stage: Stage): ReactNode[] => {
    if (!view.enabled) return [recent(stage)];
    const current = stage.current;
    const index = current ? view.ladder.findIndex(rung => sameModel(rung, current)) : -1;
    return [
      current ? <span className="inline-flex max-w-full flex-wrap items-baseline justify-end gap-x-2 gap-y-0.5">
        <AgentLabel label={modelName(view, current)} mark={false} />
        {index > 0 && <small className="text-soft">{t("models.lighter", { count: index })}</small>}
      </span> : "—",
      recent(stage),
      start && sameModel(current, start) ? <span className="text-soft">{t("models.sameAsCurrent")}</span> : rate(stage.startingPoint),
      trialStatus(stage),
    ];
  };

  return <div ref={box}>
    <table className="w-full table-fixed border-collapse">
      <colgroup><col style={{ width: one || !view.enabled ? "32%" : "15%" }} />
        {view.enabled && !one && <><col style={{ width: "22%" }} /><col style={{ width: "15%" }} /><col style={{ width: "18%" }} /></>}
        <col />
      </colgroup>
      <thead><tr className="text-xs text-soft">
        <th scope="col" className="pb-1.5 text-start align-bottom font-normal">{t("models.stage")}</th>
        {columns.map((name, at) => show(at) && <th scope="col" key={one ? "picker" : at}
          className="px-2 pb-1.5 text-end align-bottom font-normal hyphens-auto [overflow-wrap:break-word] [word-break:auto-phrase]">
          {one ? <TableColumnPicker label={t("models.chooseColumn")} columns={columns} selected={selected} onChange={setSelected} />
            : at === (view.enabled ? 1 : 0) ? <span data-tip={passRule}>{name}</span> : name}
        </th>)}
      </tr></thead>
      <tbody className="border-t border-rule">
        {stages.map(stage => {
          const expanded = open === stage.stage;
          const areas = stage.areas.filter(({ evidence }) => evidence.rate !== null);
          const name = t(`models.stages.${stage.stage}`), detail = `model-stage-${stage.stage}`;
          const cells = metrics(stage);
          return <Fragment key={stage.stage}>
            <tr className="h-10 border-b border-rule">
              <th scope="row" className="py-1 pe-2 text-start font-normal">
                {areas.length || one ? <button type="button" aria-expanded={expanded} aria-controls={expanded ? detail : undefined}
                  onClick={() => setOpen(expanded ? null : stage.stage)}
                  className="-ms-1 inline-flex min-h-8 items-center gap-1 rounded-sm px-1 text-start hover:bg-hover focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-11">
                  {name}<DisclosureChevron open={expanded} />
                </button> : name}
              </th>
              {cells.map((cell, at) => show(at) && <td key={at} className="px-2 py-1.5 text-end tabular-nums [overflow-wrap:anywhere] [word-break:auto-phrase]">{cell}</td>)}
            </tr>
            {expanded && <tr id={detail} className="border-b border-rule">
              <td colSpan={one ? 2 : columns.length + 1} className="py-2 ps-4 text-sm [word-break:auto-phrase]">
                {one && <dl className="mb-2 grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-x-3 gap-y-1.5 pe-2">
                  {cells.map((cell, at) => <Fragment key={at}><dt className="text-soft">{columns[at]}</dt>
                    <dd className="text-end tabular-nums [overflow-wrap:anywhere]">{cell ?? "—"}</dd></Fragment>)}
                </dl>}
                {areas.length > 0 && <>
                  <h3 className="mb-1 text-xs font-semibold text-soft">{t("models.areaPass")}</h3>
                  <dl className="flex flex-wrap gap-x-6 gap-y-1">
                    {areas.map(({ area, evidence }) => <div key={area} className="flex gap-2">
                      <dt className="text-soft">{t(`models.areas.${area}`)}</dt><dd className="tabular-nums">{percent.format(evidence.rate!)}</dd>
                    </div>)}
                  </dl>
                </>}
              </td>
            </tr>}
          </Fragment>;
        })}
      </tbody>
    </table>
  </div>;
}
