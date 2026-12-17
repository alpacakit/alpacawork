import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TaskChecklistView } from "@alpacawork/contract";
import type { Task } from "@/data/types";
import { BackButton } from "@/components/ui/back-button";
import { DockedViewerSheet } from "@/features/reader/viewer/Viewer";
import { activatePhoneTab, closePhonePanel, closePhoneTab, currentPhonePanel, subscribeStep } from "@/state/history-step";
import { OpenTaskTabBody, PresentedItemTab, useInboxTabEscape, usePresentedTab, useTabPresentation } from "./TaskTabs";
import type { useSideTaskData } from "./side-shared";
import type { InboxTab } from "./tab-kinds";

type PanelData = Pick<ReturnType<typeof useSideTaskData>, "detail" | "deliverables" | "deliverableEntities"> & { task: Task };
const noPanel = () => undefined;

export function PhoneItemPanels({ data, tab, checklist, overview }: {
  data: PanelData; tab: InboxTab | null; checklist: TaskChecklistView | undefined; overview: boolean;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  const panel = useSyncExternalStore(subscribeStep, currentPhonePanel, noPanel);
  const task = data.task.id;
  const tabs = tab ? panel?.task === task ? panel.tabs.map((item) => item.tab) : [tab] : [];
  const selected = tabs.findIndex((item) => item.id === tab?.id);
  const bar = useRef<HTMLDivElement>(null);
  const id = useId();
  const describe = useTabPresentation(checklist, data.deliverables, data.deliverableEntities);
  const [sources, setSources] = useState<Record<string, boolean>>({});
  const tabDomId = (index: number) => `${id}-tab-${index}`;

  useInboxTabEscape(!!tab, closePhonePanel);
  useLayoutEffect(() => {
    bar.current?.querySelector("[data-inbox-tab][data-active]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tab?.id, selected, tabs.length]);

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
        <OpenTaskTabBody key={tab.id} {...data} activeTab={tab} inPanel sourceByPath={sources}
          onShowSource={(path, next) => setSources((current) => ({ ...current, [path]: next }))} />
      </div>
      <div data-phone-panel-footer>
        <BackButton data-phone-panel-back label={rootTitle} labelClassName="truncate"
          aria-label={`${t("reader:readerHeader.back")} · ${rootTitle}`} onClick={closePhonePanel} />
        <div ref={bar} data-phone-panel-tabs role="tablist" aria-label={t("inbox.tabs.label")} onKeyDown={onKeys}>
          {tabs.map((item, index) => (
            <PresentedItemTab key={item.id} refOfTab={item} describe={describe} active={index === selected}
              tabProps={{ id: tabDomId(index), tabIndex: index === selected ? 0 : -1, "aria-controls": index === selected ? `${id}-content` : undefined }}
              onPick={() => activatePhoneTab(task, item.id)} onClose={() => dismiss(item.id)} />
          ))}
        </div>
      </div>
    </> : null}
  </DockedViewerSheet>;
}

function PanelTitle({ id, tab, describe }: {
  id: string; tab: InboxTab; describe: ReturnType<typeof useTabPresentation>;
}) {
  const { name } = usePresentedTab(tab, describe);
  return <h2 id={id} title={name}>{name}</h2>;
}
