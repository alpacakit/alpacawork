import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { TAB, TAB_ROW, TabMarker } from "@/components/ui/tabs";
import type { Task } from "@/data/types";
import { useViewStore, type ReaderPane } from "@/state/view-store";
import { EntryFace } from "../reader/EntryFace";
import { panelEntry, toggleReaderPanel, useReaderPanel } from "../reader/reader-panel";
import { OpenItemTabs, OpenTaskTabBody } from "./TaskTabs";
import { useInboxStore, useTaskTabs, type InboxTab } from "./state";
import { TurnWordsScope } from "../reader/turns/task-facts";
import { StatsCard, stripButtonLabel, useWidgets, Widgets } from "./RightPanel";
import { useSideTaskData } from "./side-shared";
import "./phone-details.css";

type Page = Exclude<ReaderPane, "task">;

export function PhoneDetails({ task, pane, open, activeTab, onChange }: {
  task: Task; pane: ReaderPane; open: boolean; activeTab: InboxTab | null; onChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("ui");
  const { t: reader } = useTranslation("reader");
  const names = { files: reader("entries.files"), stats: t("inbox.widgets.card.stats"), about: reader("entries.context") };
  const data = { ...useSideTaskData(), task };
  const { widgets, checklist, loading } = useWidgets(data);
  const tabs = useTaskTabs(task.id);
  const [sourceByPath, setSourceByPath] = useState<Record<string, boolean>>({});
  // Keep expanded lists in place when the user returns from a tab.
  const [visited, setVisited] = useState(false);
  if (open && !visited) setVisited(true);
  useEffect(() => {
    if (activeTab) useInboxStore.getState().recordTab(task.id, activeTab, activeTab.id);
  }, [activeTab, task.id]);
  const panel = useReaderPanel(state => state.kind);
  const files = widgets.find(card => card.key === "artifacts");
  // The first two figures follow the desktop strip, even when the rest of its cards would not fit.
  const briefs = widgets.flatMap(card => card.brief ? [{ ...card, brief: card.brief }] : []).slice(0, 2);
  const history = !open && !activeTab && pane === "task";
  const summary = !open && pane !== "files" ? briefs.map(card => stripButtonLabel(card, t)).join(", ") : "";
  const pageLink = (page: Page, icon: IconName) =>
    <button type="button" data-phone-link data-reader-entry={page} onClick={() => useViewStore.getState().setReaderPane(page)}>
      <Icon name={icon} /><span>{names[page]}</span><Icon name="right" />
    </button>;
  const cards = widgets.filter(card => ["running", "checklist", "artifacts", "automations"].includes(card.key));

  return <div data-phone-details data-phone-reading={history ? undefined : pane === "task" ? "inline" : "page"}>
    <div data-phone-nav>
      <div data-reader-entries className={TAB_ROW}>
        <TabMarker current="button[aria-current=page]" />
        <button type="button" data-reader-entry="task" className={TAB} aria-current={history ? "page" : undefined}
          onClick={() => onChange(false)}>
          <EntryFace icon="history" label={t("inbox.history")} />
        </button>
        <button type="button" data-phone-switch className={TAB} aria-current={open ? "page" : undefined}
          aria-label={[t("inbox.side"), summary].filter(Boolean).join(", ")} onClick={() => { if (!open) onChange(true); }}>
          <EntryFace icon="sidebar" label={t("inbox.side")} />
          {!open && pane !== "files" && <span data-phone-figures aria-hidden>
            {briefs.map(({ key, icon, brief }) => <span key={key} data-figure={key} data-tone={brief.tone}>
              <Icon name={icon} />
              {key === "checklist" ? t("inbox.right.ok", { n: brief.value }) : brief.value}
              {brief.ng && <strong>{t("inbox.right.ng", { n: brief.ng })}</strong>}
            </span>)}
          </span>}
        </button>
        {pane === "files" && <span data-phone-page aria-current="page">{names.files}</span>}
      </div>
      {!open && (tabs.length > 0 || activeTab) && <div data-phone-tabs role="tablist" aria-label={t("inbox.tabs.label")}>
        <OpenItemTabs task={task} tabs={tabs} checklist={checklist} deliverables={data.deliverables} activeTab={activeTab} />
      </div>}
    </div>
    {activeTab && activeTab.kind !== "page" && <div data-phone-item data-inbox-center-pane>
      <OpenTaskTabBody {...data} activeTab={activeTab} sourceByPath={sourceByPath}
        onShowSource={(path, next) => setSourceByPath(prev => ({ ...prev, [path]: next }))} />
    </div>}
    {visited && <TurnWordsScope>
      <div data-widget-right hidden={!open} aria-busy={loading}>
        <Widgets {...data} widgets={cards} checklist={checklist} arrived={() => false} compact />
        {!files && !!data.detail?.files.length && pageLink("files", "folder")}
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
