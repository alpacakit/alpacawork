import type { CoordinatorChange } from "@alpacawork/contract/coordinator";
import { isUiLocale } from "@alpacawork/core/ui-language";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { agentModelName, modelLabel } from "@/domain/agent-label";
import { scheduleText } from "@/features/automations/words";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { AgentLabel } from "@/features/people/AgentLabel";
import type { ChangeLine } from "./change-slip";

type HistorySummary = NonNullable<Extract<CoordinatorChange, { kind: "history" }>["summary"]>;
type ModelChange = Extract<HistorySummary, { kind: "model" }>;

function modelValues(summary: ModelChange) {
  const named = ({ agent, model, effort }: ModelChange["before"][number]) =>
    effort ? agentModelName(model, effort, agent) : { model: model || agent, full: model || agent };
  const peers = [...summary.before, ...summary.after].map(named);
  const choices = (values: ModelChange["before"]) => values.length
    ? values.map((choice, index) => <AgentLabel key={index} agent={choice.agent} wrap
      className="[&_[data-agent-effort]]:whitespace-normal" label={modelLabel(named(choice).full, peers)} />)
    : "—";
  return { before: choices(summary.before), after: choices(summary.after) };
}

type Row = [label: string, value: ReactNode];

function Fields({ rows }: { rows: Row[] }) {
  return <SummaryGrid className="my-0 items-center gap-x-3 gap-y-1.5 grid-cols-[fit-content(40%)_minmax(0,1fr)] narrow:grid-cols-[fit-content(40%)_minmax(0,1fr)]">
    {rows.map(([label, value], index) => <Fragment key={index}>
      <dt className="min-w-15 [overflow-wrap:normal]">{label}</dt>
      <dd className="flex min-h-5 min-w-0 flex-col items-start justify-center gap-1.5 whitespace-pre-wrap">{value}</dd>
    </Fragment>)}
  </SummaryGrid>;
}

function Summary({ line: { change, subject } }: { line: ChangeLine }) {
  const { t, i18n } = useTranslation("ui");
  const { t: history } = useTranslation("changes");
  const { t: automation } = useTranslation("automations");
  const target = t("coordinatorCard.handoff.target");
  const rows: Row[] = [];
  const compare = (before: ReactNode, after: ReactNode) =>
    rows.push([automation("field.from"), before], [automation("field.to"), after]);
  if (change.kind === "automation") {
    const { name, schedule } = change;
    if (name) rows.push([history("field.name"), name]);
    if (schedule) rows.push([t("coordinatorCard.handoff.schedule"), scheduleText(automation, schedule.cron, schedule.timezone)]);
    return rows.length ? <Fields rows={rows} /> : null;
  }

  const { summary, project } = change;
  if (change.kind === "history" && change.target.kind === "check") {
    if (subject) rows.push([history("field.name"), subject]);
    const scope = [project ?? history("scope.global"), summary?.kind === "check" && summary.path].filter(Boolean);
    rows.push([history("field.scope"), scope.join(" › ")]);
    if (summary?.kind === "check" && summary.pass) rows.push([history("field.pass"), summary.pass]);
  } else if (subject) {
    rows.push([target, subject]);
  }

  if (summary?.kind === "general") {
    for (const { key, before, after } of summary.fields) {
      const format = (value: string) => {
        if (key === "language" && isUiLocale(value)) return new Intl.DisplayNames(i18n.language, { type: "language" }).of(value);
        if (key === "theme") return t(`panels:settings.personal.option.${value}`, { defaultValue: value });
        return value;
      };
      rows.push([target, t(`panels:settings.personal.${key}`)]);
      compare(format(before), format(after));
    }
  }
  if (summary?.kind === "exclusions") {
    rows.push([t("reader:diff.added"), t("coordinatorCard.handoff.count", { count: summary.added })],
      [t("reader:diff.deleted"), t("coordinatorCard.handoff.count", { count: summary.removed })]);
  }
  if (summary?.kind === "model") {
    const { before, after } = modelValues(summary);
    compare(before, after);
  }
  return rows.length ? <Fields rows={rows} /> : null;
}

/** Only mounted by DisclosureBody. Do not look up current values to fill gaps in a receipt. */
export function ChangeSummary({ lines }: { lines: ChangeLine[] }) {
  // The face already names the latest action. Read back from there, keeping each comparison with its action.
  return <div className="grid gap-3 text-sm">
    <Summary line={lines.at(-1)!} />
    {lines.slice(0, -1).reverse().map((line, index) =>
      <div key={index} className="grid min-w-0 gap-1.5">
        <div className="font-medium">{line.text}{line.warning}</div>
        <Summary line={line} />
      </div>)}
  </div>;
}
