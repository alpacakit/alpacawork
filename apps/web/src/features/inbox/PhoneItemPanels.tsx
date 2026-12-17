import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { TaskChecklistView } from "@alpacawork/contract";
import type { Task } from "@/data/types";
import { BackButton } from "@/components/ui/back-button";
import { Button } from "@/components/ui/button";
import { DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { PhoneViewerSheet } from "@/features/reader/viewer/Viewer";
import { backPhonePanel, closePhonePanels, phonePanelStack, subscribeStep, viewerEntryId, type PhonePanel } from "@/state/history-step";
import { OpenTaskTabBody, usePresentedTab, useTabPresentation } from "./TaskTabs";
import type { useSideTaskData } from "./side-shared";
import type { InboxTab } from "./tab-kinds";

type PanelData = Pick<ReturnType<typeof useSideTaskData>, "detail" | "deliverables" | "deliverableEntities"> & { task: Task };
const noStack = () => undefined;
const empty: PhonePanel[] = [];

export function PhoneItemPanels({ data, tab, checklist, overview }: {
  data: PanelData; tab: InboxTab | null; checklist: TaskChecklistView | undefined; overview: boolean;
}) {
  const { t } = useTranslation("ui");
  const stack = useSyncExternalStore(subscribeStep, phonePanelStack, noStack);
  const frames = !tab ? empty : stack?.task === data.task.id
    ? stack.frames : [{ key: tab.id, tab, viewer: viewerEntryId() }];
  const front = frames.at(-1);
  const [drawn, setDrawn] = useState<{ frames: PhonePanel[]; outgoing?: PhonePanel }>({ frames });
  const swipe = useRef(false);
  if (drawn.frames.at(-1)?.key !== front?.key) {
    const prior = drawn.frames.at(-1);
    const goingBack = drawn.frames.length > frames.length;
    setDrawn({ frames, outgoing: goingBack && !swipe.current ? prior : undefined });
  }
  useLayoutEffect(() => {
    if (front) swipe.current = false;
    if (!drawn.outgoing) return;
    const timer = setTimeout(() => setDrawn({ frames }), 260);
    return () => clearTimeout(timer);
  }, [front?.key, drawn.outgoing]);
  const rootTitle = t(overview ? "inbox.side" : "inbox.history");
  const describe = useTabPresentation(checklist, data.deliverables, data.deliverableEntities);
  const visible = drawn.outgoing && drawn.outgoing.key !== front?.key ? [...frames, drawn.outgoing] : frames;
  if (visible.length === 0) return null;

  return (
    <PhoneViewerSheet data-inbox="sheet" data-phone-panel-stack="" active={!!front}
      className="isolate bg-transparent" onDismiss={closePhonePanels} onBack={backPhonePanel}
      onSwipe={() => { swipe.current = true; closePhonePanels(); }}>
      <div data-phone-panel-viewport>
        {visible.map((frame, index) => (
          <ItemPanel key={frame.key} data={data} frame={frame} describe={describe}
            state={frame.key === drawn.outgoing?.key ? "leaving" : frame.key === front?.key ? "front" : "behind"}
            below={frames[index - 1]?.tab} rootTitle={rootTitle} />
        ))}
      </div>
    </PhoneViewerSheet>
  );
}

function ItemPanel({ data, frame, state, below, rootTitle, describe }: {
  data: PanelData; frame: PhonePanel; state: "front" | "behind" | "leaving"; below?: InboxTab; rootTitle: string;
  describe: ReturnType<typeof useTabPresentation>;
}) {
  const { t } = useTranslation(["translation", "reader"]);
  const { name } = usePresentedTab(frame.tab, describe);
  const previous = usePresentedTab(below ?? { kind: "history" }, describe);
  const behind = below ? previous.name : rootTitle;
  const title = useRef<HTMLHeadingElement>(null);
  const [sources, setSources] = useState<Record<string, boolean>>({});
  const active = state === "front";
  useLayoutEffect(() => {
    if (active) title.current?.focus({ preventScroll: true });
  }, [active]);

  return <section data-phone-panel={frame.tab.kind} data-phone-panel-state={state} inert={!active}
    aria-hidden={!active || undefined}>
    <header data-phone-panel-header>
      <BackButton data-phone-panel-back="" label={behind} labelClassName="truncate"
        aria-label={`${t("reader:readerHeader.back")} · ${behind}`} className="min-w-0 max-w-full justify-start text-xs text-muted"
        onClick={backPhonePanel} />
      {active ? (
        <DialogTitle ref={title} className="m-0 truncate text-center text-sm font-semibold text-ink">{name}</DialogTitle>
      ) : <h2 className="m-0 min-w-0 truncate text-center text-sm font-semibold">{name}</h2>}
      <Button variant="ghost" size="bar" data-phone-panel-close="" aria-label={t("dialog.close")}
        className="min-h-11 w-11" onClick={closePhonePanels}><Icon name="close" /></Button>
    </header>
    <OpenTaskTabBody {...data} activeTab={frame.tab} panelViewer={frame.viewer} sourceByPath={sources}
      onShowSource={(path, next) => setSources((current) => ({ ...current, [path]: next }))} />
  </section>;
}
