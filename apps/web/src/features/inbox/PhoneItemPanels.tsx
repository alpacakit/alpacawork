import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TaskChecklistView } from "@alpacawork/contract";
import type { Task } from "@/data/types";
import { BackButton } from "@/components/ui/back-button";
import { DockedViewerSheet } from "@/features/reader/viewer/Viewer";
import { ViewerReadingScope } from "@/features/reader/viewer/reading";
import { closePhonePanel } from "@/state/history-step";
import { shownInReader, useViewStore } from "@/state/view-store";
import { Icon } from "@/components/ui/icon";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { OpenTaskTabBody, PresentedItemTab, useInboxTabEscape, usePresentedTab, useTabPresentation } from "./TaskTabs";
import { useOpenTaskCore, type useSideTaskData } from "./side-shared";
import type { InboxTab } from "./tab-kinds";
import { activatePhoneTab, closePhoneTab, usePhonePanel, usePhoneTabReading, usePhoneTabs } from "./phone-tabs";

type PanelData = Pick<ReturnType<typeof useSideTaskData>, "detail" | "deliverables" | "deliverableEntities"> & { task: Task };
const noTabs: InboxTab[] = [];

export function PhoneItemPanels({ data, tab, checklist, overview }: {
  data: PanelData; tab: InboxTab | null; checklist: TaskChecklistView | undefined; overview: boolean;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  const task = data.task.id;
  const tabs = usePhoneTabs(state => state.tasks[task]?.tabs ?? noTabs);
  const reading = usePhoneTabReading(task, tab?.id);
  const selected = tabs.findIndex((item) => item.id === tab?.id);
  const bar = useRef<HTMLDivElement>(null);
  const id = useId();
  const describe = useTabPresentation(task, checklist, data.deliverables, data.deliverableEntities);
  const [sources, setSources] = useState<Record<string, boolean>>({});
  const tabDomId = (index: number) => `${id}-tab-${index}`;

  useInboxTabEscape(!!tab, closePhonePanel);
  useLayoutEffect(() => {
    const strip = bar.current;
    if (!strip || !tab) return;
    strip.querySelector("[data-inbox-tab][data-active]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const edges = () => {
      const offset = Math.abs(strip.scrollLeft);
      strip.toggleAttribute("data-scroll-start", offset > 1);
      strip.toggleAttribute("data-scroll-end", offset + strip.clientWidth < strip.scrollWidth - 1);
    };
    edges();
    strip.addEventListener("scroll", edges, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(edges);
    observer?.observe(strip);
    for (const child of strip.children) observer?.observe(child);
    return () => {
      observer?.disconnect();
      strip.removeEventListener("scroll", edges);
    };
  }, [tab, selected, tabs]);

  function onKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "tab") return;
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const step = event.key === "ArrowRight" ? (rtl ? -1 : 1) : event.key === "ArrowLeft" ? (rtl ? 1 : -1) : 0;
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : step ? (selected + step + tabs.length) % tabs.length : -1;
    const item = tabs[next];
    if (!item) return;
    event.preventDefault();
    activatePhoneTab(task, item.id);
    document.getElementById(tabDomId(next))?.focus({ preventScroll: true });
  }

  function dismiss(id: string) {
    closePhoneTab(task, id);
    if (tabs.length > 1 && document.documentElement.dataset.input === "keyboard") requestAnimationFrame(() => {
      if (document.activeElement === document.body) bar.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
    });
  }

  const rootTitle = t(overview ? "inbox.side" : "inbox.history");
  return <DockedViewerSheet labelledBy={`${id}-title`} onDismiss={closePhonePanel}>
    {tab ? <>
      <header data-viewer-dock-grip>
        <span aria-hidden="true" />
        <PanelTitle id={`${id}-title`} tab={tab} describe={describe} />
      </header>
      <div data-phone-panel={tab.kind} id={`${id}-content`} role="tabpanel" aria-labelledby={tabDomId(selected)}>
        <ViewerReadingScope value={reading}>
          <OpenTaskTabBody key={tab.id} {...data} activeTab={tab} inPanel sourceByTab={sources}
            onShowSource={(id, next) => setSources((current) => ({ ...current, [id]: next }))} />
        </ViewerReadingScope>
      </div>
      <div data-phone-panel-footer>
        <BackButton data-phone-panel-back label={rootTitle} labelClassName="truncate"
          aria-label={`${t("reader:readerHeader.back")} · ${rootTitle}`} onClick={closePhonePanel} />
        <div data-phone-tab-rail>
          <div ref={bar} data-phone-panel-tabs role="tablist" aria-label={t("inbox.tabs.label")} onKeyDown={onKeys}>
            {tabs.map((item, index) => (
              <PresentedItemTab key={item.id} refOfTab={item} describe={describe} active={index === selected}
                tabProps={{ id: tabDomId(index), tabIndex: index === selected ? 0 : -1, "aria-controls": index === selected ? `${id}-content` : undefined }}
                onPick={() => activatePhoneTab(task, item.id)} onClose={() => dismiss(item.id)} />
            ))}
          </div>
          <Icon name="left" data-phone-tab-more="start" aria-hidden="true" />
          <Icon name="right" data-phone-tab-more="end" aria-hidden="true" />
        </div>
      </div>
    </> : null}
  </DockedViewerSheet>;
}

export function ReopenPhoneTabs() {
  const task = useViewStore(shownInReader);
  const shown = usePhonePanel();
  const open = usePhoneTabs(state => task ? state.tasks[task] : undefined);
  return !shown && task && open ? <KeptTabsButton task={task} tab={open.active} count={open.tabs.length} /> : null;
}

function KeptTabsButton({ task: taskId, tab, count }: { task: string; tab: InboxTab; count: number }) {
  const { t, i18n } = useTranslation("ui");
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  const root = useWorkspaceInfo(info => info.root);
  const history = useTaskHistory(root, tab.kind === "checklist" ? taskId : "");
  const checklist = useChecklistRead(taskId, history.data?.pages[0]?.checklist).data?.checklist;
  const describe = useTabPresentation(taskId, checklist, deliverables, deliverableEntities);
  const { name, icon } = usePresentedTab(tab, describe);
  const label = t("inbox.tabs.reopen", { name, count });
  return <button type="button" data-phone-tabs-reopen data-coordinator-pill aria-label={label} title={label}
    onClick={() => activatePhoneTab(taskId, tab.id)}>
    <Icon name={icon} aria-hidden="true" />
    <span data-phone-tabs-reopen-name>{name}</span>
    <span data-phone-tabs-count aria-hidden="true">{new Intl.NumberFormat(i18n.language).format(count)}</span>
  </button>;
}

function PanelTitle({ id, tab, describe }: {
  id: string; tab: InboxTab; describe: ReturnType<typeof useTabPresentation>;
}) {
  const { name } = usePresentedTab(tab, describe);
  return <h2 id={id} title={name}>{name}</h2>;
}
