import { useTranslation } from "react-i18next";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useViewStore } from "@/state/view-store";
import { useNear, useScopeFindings } from "./data";
import { duration, format } from "./format";
import { ReadPart, Section, useReadSet } from "./parts";
import { sceneOf } from "./Timeline";
import type { ScopeFindingsView } from "./contract";
import type { Span } from "./place";

type Found = ScopeFindingsView["findings"][number];

/**
 * The places worth a look over the span in every Run of the scope (`analysis findings` without a task): large tool
 * output, a Run whose calls carried a heavy context, a Run mostly reading. Each opens its task's timeline at that place,
 * as a finding of one task does. Read when it comes near the screen, since it reads each Run's records.
 */
export function ScopeFindings({ span, root }: { span: Span; root: HTMLElement | null }) {
  const { t } = useTranslation("analysis");
  const project = useViewStore(state => state.project);
  const [near, wanted] = useNear(root);
  const read = useScopeFindings(project, span, wanted);
  const set = useReadSet("scope-findings", [read]);
  return <div ref={near} data-scope-findings=""><Section title={t("task.findings")}>
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisRows" />}>{([view]) => <Body view={view as ScopeFindingsView} />}</ReadPart>
  </Section></div>;
}

function Body({ view }: { view: ScopeFindingsView }) {
  const { t } = useTranslation("analysis");
  // A rule that could not be applied (no Run kept its step times) is said, so its silence does not read as none found.
  const skipped = view.rules.skipped.map(each => <p key={each.rule} className="mt-2 text-xs text-muted">
    {t("scopeFindings.skipped", { rule: t(`rule.${each.rule}`) })}</p>);
  if (!view.findings.length) return <><p className="text-soft">{t("scopeFindings.none")}</p>{skipped}</>;
  return <>
    <p className="mb-3 text-xs text-soft">{t("scopeFindings.note")}</p>
    <ul className="divide-y divide-rule border-y border-rule">{view.findings.map(found => <Row key={`${found.task} ${found.id}`} found={found} />)}</ul>
    {view.total > view.findings.length && <p className="mt-2 text-xs text-muted">{t("scopeFindings.more", { count: view.total - view.findings.length })}</p>}
    {skipped}
  </>;
}

function Row({ found }: { found: Found }) {
  const { t } = useTranslation("analysis");
  const size = found.count === null ? null : found.rule === "large-output" ? t("rule.outputChars", { count: found.count })
    : found.rule === "context-heavy" ? t("scopeFindings.calls", { count: found.count }) : format("times", found.count);
  const open = (event: React.MouseEvent<HTMLButtonElement>) => {
    const store = useViewStore.getState();
    store.openTask(found.task, { reader: true, pane: "analysis", returnTo: event.currentTarget });
    store.setScene(sceneOf(found));
  };
  return <li data-scope-finding={found.id}>
    <button type="button" onClick={open} className="grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-2.5 text-start hover:bg-hover">
      <span className="min-w-0">
        <span className="font-semibold">{t(`rule.${found.rule}`)}</span>
        <span className="ms-2 text-xs text-soft">{found.task}</span>
        {found.line && <span dir="auto" className="block text-xs text-muted line-clamp-2">「{found.line}」</span>}
      </span>
      <span className="text-xs text-muted tabular-nums">{[size, found.durationMs > 0 ? duration(found.durationMs) : null].filter(Boolean).join(t("sep"))}</span>
    </button>
  </li>;
}
