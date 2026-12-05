import { Fragment, useState } from "react";
import { MODEL_SELECTION } from "@alpacawork/contract";
import type { AnalysisModelsView } from "@alpacawork/contract/analysis";
import { useTranslation } from "react-i18next";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useProjects } from "@/data/queries";
import { agentModelName, modelLabel } from "@/domain/agent-label";
import { AgentLabel } from "@/features/people/AgentLabel";
import { useNarrow, useViewStore } from "@/state/view-store";
import { holdsAll, TableColumnPicker } from "./BreakdownTable";
import { useModelsView } from "./data";
import { ReadPart, Section, useClientWidth, useReadSet } from "./parts";

type Project = AnalysisModelsView["projects"][number];
type Stage = Project["stages"][number];
type Model = NonNullable<Stage["current"]>;

export function belowThresholdTrial(rungs: Stage["rungs"], next: Model) {
  const evidence = rungs.find(rung => rung.inLadder && rung.model === next.model && rung.effort === next.effort)?.evidence;
  if (evidence?.rate != null && evidence.count > 0 && evidence.rate < MODEL_SELECTION.passRate) return evidence;
}

export function ModelsSection() {
  const { t } = useTranslation("analysis");
  const read = useModelsView();
  const set = useReadSet("models", [read]);
  return <Section title={t("models.title")} aside={read.data && <span className="text-xs text-soft">{t("models.window", { count: read.data.recentWindow })}</span>}>
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisRows" />}>
      {([data]) => <ModelsView view={data as AnalysisModelsView} />}
    </ReadPart>
  </Section>;
}

function ModelsView({ view }: { view: AnalysisModelsView }) {
  const { t } = useTranslation("analysis");
  const selected = useViewStore(state => state.project);
  const projects = useProjects();
  const [picked, setPicked] = useState<string>();
  const byId = new Map(projects.map(project => [project.id, project]));
  let top = selected;
  while (top && byId.get(top)?.parentId) top = byId.get(top)!.parentId;
  const current = view.projects.find(project => project.project === (top ?? picked)) ?? view.projects[0];
  return <>
    {!view.enabled && <p className="mb-4 text-soft">{t("models.disabled")}</p>}
    {!top && current && view.projects.length > 1 && <label className="mb-3 inline-flex items-center gap-2 text-sm text-soft">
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
  const one = narrow || width > 0 && !holdsAll(width, 4);
  const percent = new Intl.NumberFormat(i18n.resolvedLanguage, { style: "percent" });
  const displayName = (model: Model) =>
    view.ladder.find(rung => rung.model === model.model && rung.effort === model.effort)?.values.model ?? model.model;
  const labels = view.ladder.map(rung => agentModelName(displayName(rung), rung.effort, rung.agent));
  const label = (model: Model) => modelLabel(agentModelName(displayName(model), model.effort, model.model).full, labels);
  const start = view.ladder[0] ?? (!view.enabled ? stages[0]?.current : null);
  const columns = [t("models.current"), t("models.recent"), start
    ? t("models.startingPointModel", { model: label(start).short }) : t("models.startingPoint"), t("models.next")];
  const show = (at: number) => !one || selected === at;
  const rate = (evidence: Stage["recent"]) => evidence.rate === null ? "—" :
    t("models.rate", { rate: percent.format(evidence.rate), count: evidence.count });
  const nextTrial = (stage: Stage, index: number) => {
    if (!view.enabled) return "—";
    if (stage.stage === "review") return t("models.review");
    const pending = stage.pendingTrial ? (stage.pendingTrialModel
      ? t("models.pendingModel", { model: label(stage.pendingTrialModel).short }) : t("models.pending")) : undefined;
    const next = index < 0 ? undefined : view.ladder[index + 1];
    if (!next) return pending ?? (index < 0 ? "—" : t("models.lightest"));
    const model = label(next).short;
    const count = Math.max(0, view.passesBeforeTrial - stage.consecutivePasses);
    const previous = belowThresholdTrial(stage.rungs, next);
    if (!previous) return pending ?? (count ? t("models.after", { count, model }) : t("models.ready", { model }));
    return <>
      <span className="block text-balance">{t("models.returned", { model, evidence: rate(previous) })}</span>
      <span className="block text-soft">{pending ?? (count ? t("models.retryAfter", { count }) : t("models.retryReady"))}</span>
    </>;
  };
  return <div ref={box}>
    <table className="w-full table-fixed border-collapse">
      <colgroup><col style={{ width: one ? "32%" : "15%" }} />
        {!one && <><col style={{ width: "22%" }} /><col style={{ width: "15%" }} /><col style={{ width: "18%" }} /></>}
        <col />
      </colgroup>
      <thead><tr className="text-xs text-soft">
        <th scope="col" className="pb-1.5 text-start align-bottom font-normal">{t("models.stage")}</th>
        {columns.map((name, at) => show(at) && <th scope="col" key={at}
          className="px-2 pb-1.5 text-end align-bottom font-normal [overflow-wrap:anywhere]">
          {one ? <TableColumnPicker columns={columns} selected={selected} onChange={setSelected} /> : name}
        </th>)}
      </tr></thead>
      <tbody className="border-t border-rule">
        {stages.map(stage => {
          const current = stage.current, index = view.ladder.findIndex(rung => current?.model === rung.model && current.effort === rung.effort);
          const expanded = open === stage.stage;
          const areas = stage.areas.filter(({ evidence }) => evidence.rate !== null);
          const name = t(`models.stages.${stage.stage}`), detail = `model-stage-${stage.stage}`;
          const cells = [
            current ? <span className="inline-flex max-w-full flex-wrap items-baseline justify-end gap-x-2 gap-y-0.5">
              <AgentLabel label={label(current)} mark={false} />
              {index > 0 && <small className="text-soft">{t("models.lighter", { count: index })}</small>}
            </span> : "—",
            rate(stage.recent), rate(stage.startingPoint), nextTrial(stage, index),
          ];
          return <Fragment key={stage.stage}>
            <tr className="h-10 border-b border-rule">
              <th scope="row" className="py-1 pe-2 text-start font-normal">
                {areas.length ? <button type="button" aria-expanded={expanded} aria-controls={expanded ? detail : undefined}
                  onClick={() => setOpen(expanded ? null : stage.stage)}
                  className="-ms-1 inline-flex min-h-8 items-center gap-1 rounded-sm px-1 text-start hover:bg-hover focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-11">
                  {name}<DisclosureChevron open={expanded} />
                </button> : name}
              </th>
              {cells.map((cell, at) => show(at) && <td key={at} className="px-2 py-1.5 text-end tabular-nums [overflow-wrap:anywhere]">{cell}</td>)}
            </tr>
            {expanded && <tr id={detail} className="border-b border-rule">
              <td colSpan={one ? 2 : 5} className="py-2">
                <dl className="flex flex-wrap gap-x-6 gap-y-1 ps-4 text-sm">
                  {areas.map(({ area, evidence }) => <div key={area} className="flex gap-2">
                    <dt className="text-soft">{t(`models.areas.${area}`)}</dt><dd className="tabular-nums">{percent.format(evidence.rate!)}</dd>
                  </div>)}
                </dl>
              </td>
            </tr>}
          </Fragment>;
        })}
      </tbody>
    </table>
  </div>;
}
