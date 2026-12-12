import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { TAB, TAB_ROW, TabMarker } from "@/components/ui/tabs";
import type { Task } from "@/data/types";
import { useViewStore, type ReaderPane } from "@/state/view-store";
import { EntryFace } from "../reader/EntryFace";
import { panelEntry, toggleReaderPanel, useReaderPanel } from "../reader/reader-panel";
import { TaskChecklist } from "../reader/turns/Checklist";
import { TurnWordsScope } from "../reader/turns/task-facts";
import { StatsCard, stripButtonLabel, useWidgets, Widgets } from "./RightPanel";
import { useSideTaskData } from "./side-shared";
import "./phone-details.css";

type Page = Exclude<ReaderPane, "task">;

export function PhoneDetails({ task, pane, open, onChange }: {
  task: Task; pane: ReaderPane; open: boolean; onChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("ui");
  const { t: reader } = useTranslation("reader");
  const names = { files: reader("entries.files"), stats: t("inbox.widgets.card.stats"), about: reader("entries.context") };
  const data = { ...useSideTaskData(), task };
  const { widgets, lastCheck, checklist, loading } = useWidgets(data);
  const panel = useReaderPanel(state => state.kind);
  const files = widgets.find(card => card.key === "artifacts");
  // The first two figures follow the desktop strip, even when the rest of its cards would not fit.
  const briefs = widgets.flatMap(card => card.brief ? [{ ...card, brief: card.brief }] : []).slice(0, 2);
  const history = !open && pane === "task";
  const summary = history ? briefs.map(card => stripButtonLabel(card, t)).join(", ") : "";
  const pageLink = (page: Page, icon: IconName, count?: number) =>
    <button type="button" data-phone-link data-reader-entry={page} onClick={() => useViewStore.getState().setReaderPane(page)}>
      <Icon name={icon} /><span>{names[page]}</span>{count}<Icon name="right" />
    </button>;
  const cards = (kind: "running" | "automations") =>
    <Widgets {...data} widgets={widgets.filter(card => card.key === kind)} checklist={checklist} arrived={() => false} />;

  return <div data-phone-details>
    <div data-reader-entries className={TAB_ROW}>
      <TabMarker current="button[aria-current=page]" />
      <button type="button" data-reader-entry="task" className={TAB} aria-current={history ? "page" : undefined}
        onClick={() => onChange(false)}>
        <EntryFace icon="history" label={t("inbox.history")} />
      </button>
      <button type="button" data-phone-switch className={TAB} aria-current={open ? "page" : undefined}
        aria-label={[t("inbox.side"), summary].filter(Boolean).join(", ")} onClick={() => { if (!open) onChange(true); }}>
        <EntryFace icon={pane === "task" ? "sidebar" : "left"} label={t("inbox.side")} />
        {history && <span data-phone-figures aria-hidden>
          {briefs.map(({ key, icon, brief }) => <span key={key} data-figure={key} data-tone={brief.tone}>
            <Icon name={icon} />
            {key === "checklist" ? t("inbox.right.ok", { n: brief.value }) : brief.value}
            {brief.ng && <strong>{t("inbox.right.ng", { n: brief.ng })}</strong>}
          </span>)}
        </span>}
      </button>
      {pane !== "task" && <span data-phone-page aria-current="page">{names[pane]}</span>}
    </div>
    {open && <TurnWordsScope>
      <div data-widget-right aria-busy={loading}>
        {cards("running")}
        <TaskChecklist taskId={task.id} projectId={task.projectId} last={lastCheck} />
        {pageLink("files", "folder", files?.count)}
        {cards("automations")}
        {widgets.map(card => {
          const kind = card.key;
          if (kind !== "family" && kind !== "dependencies") return null;
          return <button key={kind} type="button" data-phone-link data-reader-panel-entry={kind}
            aria-haspopup="dialog" aria-expanded={panel === kind} ref={panelEntry[kind]} onClick={() => toggleReaderPanel(kind)}>
            <Icon name={card.icon} /><span>{reader(kind === "family" ? "family.entry" : "entries.dependencies")}</span>
            {card.progress ? t("inbox.widgets.children", { done: card.progress.done, n: card.progress.total }) : card.count}
            <Icon name="right" />
          </button>;
        })}
        {widgets.some(card => card.key === "stats")
          ? <StatsCard compact taskId={task.id} active={false} onOpen={() => useViewStore.getState().setReaderPane("stats")} />
          : pageLink("stats", "activity")}
        {pageLink("about", "file")}
      </div>
    </TurnWordsScope>}
  </div>;
}
