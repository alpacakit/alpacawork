import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { ModalSheet } from "@/components/ui/modal-sheet";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useChecklistHistory, useWorkspaceInfo } from "@/data/queries";
import { CheckCatalogLayer } from "@/features/checks/CheckCatalog";
import { useDeviceValue } from "@/lib/device-storage";
import { closeView } from "@/state/history-step";
import { checklistSheetShare, clampShare, setChecklistSheetShare, sheetShare } from "@/state/sheets";
import { useCheckCatalog } from "@/state/check-catalog";
import { ChecklistBody, Tally } from "../turns/Checklist";
import { useChecklistRead } from "../turns/turn-checks";
import { useTurnWords } from "../turns/turn-words";
import { COLUMN } from "../reading-column";
import { useReaderReportPosition } from "../reading-position";
import { useViewerReading, useViewerScroll } from "./reading";
import { ViewerDesktopBack, ViewerDesktopClose } from "./ViewerPanel";

export function ChecklistViewer({ task, phone, returnTo }: {
  task: { id: string; projectId: string; title: string }; phone: boolean; returnTo: RefObject<readonly Element[]>;
}) {
  const { t } = useTurnWords();
  const root = useWorkspaceInfo(info => info.root);
  const history = useChecklistHistory(root, task.id);
  const last = history.head?.checklist;
  const read = useChecklistRead(task.id, last);
  const tally = last !== undefined && read.data ? <Tally summary={read.data.checklist.summary} /> : undefined;
  const heading = t("turns.checklist.heading");
  const list = last !== undefined ? <ChecklistBody taskId={task.id} projectId={task.projectId} read={read} last={last} />
    : history.error ? <ReadFailure className="my-2" error={history.error} what={t("turns.checklist.unread")} retry={history.retry} />
    : history.head ? <p className="text-sm"><Tally summary={{ ok: 0, ng: 0, unchecked: 0, excluded: 0 }} /></p>
    : <RegionSkeleton shape="checklist" className="mt-2" />;
  const catalog = <CheckCatalogLayer task={task.id} over="checklist" raised={phone} />;
  const catalogOpen = useCheckCatalog(state => state.place?.task === task.id && state.place.over === "checklist");
  const scroll = useChecklistScroll(task.id, !phone);
  if (phone) return <ChecklistSheet heading={heading} title={task.title} tally={tally} returnTo={returnTo}
    scroll={scroll} catalog={catalog} covered={catalogOpen}>{list}</ChecklistSheet>;
  return <>
    <div data-viewer-head inert={catalogOpen} className="flex-none border-b border-rule bg-lit px-4 pt-head-room pb-2">
      <div className="flex min-h-head min-w-0 items-start gap-2">
        <ViewerDesktopBack />
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-xl font-semibold text-ink">{heading}</h2>
          <div className="truncate text-sm text-soft">{task.title}</div>
        </div>
        <ViewerDesktopClose />
      </div>
      {tally && <div className="mt-2 text-xs">{tally}</div>}
    </div>
    <div ref={scroll} tabIndex={-1} data-viewer-scroll data-checklist-scroll inert={catalogOpen}
      className="min-h-0 flex-1 overflow-auto overscroll-contain px-4 pb-6 outline-none wrap-anywhere">
      <div className={COLUMN.body}>{list}</div>
    </div>
    {catalog}
  </>;
}

function ChecklistSheet({ heading, title, tally, returnTo, scroll, catalog, covered, children }: {
  heading: string; title: string; tally: React.ReactNode; returnTo: RefObject<readonly Element[]>;
  scroll: React.Ref<HTMLDivElement>; catalog: React.ReactNode; covered: boolean; children: React.ReactNode;
}) {
  const kept = useDeviceValue(checklistSheetShare), readerShare = useDeviceValue(sheetShare);
  // The initial edge stands a little above the reader until the person chooses its own height.
  const startShare = clampShare(kept ?? readerShare + 0.02);
  return <ModalSheet open onOpenChange={open => { if (!open) closeView(); }} back="url" initialFocus="title"
    label={heading} heading={<span className="flex min-w-0 flex-col">
      <span className="truncate">{heading}</span>
      <span className="truncate text-xs font-normal text-soft">{title}</span>
    </span>}
    headingClassName={tally ? "border-b border-transparent pb-2" : "border-b border-rule pb-2"}
    height={{ startShare, onRest: setChecklistSheetShare }}
    subhead={tally} returnTo={returnTo} scrollRef={scroll} scrollClassName="wrap-anywhere"
    scrollProps={{ "data-checklist-scroll": "", "data-checklist-sheet": "", inert: covered }}
    overlay={catalog}>{children}</ModalSheet>;
}

/** Keep a pressed result in place while it unfolds, and the browser entry's scroll when the viewer comes back. */
function useChecklistScroll(task: string, desktop: boolean) {
  const area = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const attachReading = useViewerScroll(useViewerReading());
  const stay = useCallback(() => {}, []);
  useReaderReportPosition(area, mounted ? task : null, placing, stay);
  useEffect(() => { if (mounted && desktop) area.current?.focus({ preventScroll: true }); }, [mounted, desktop]);
  return useCallback((node: HTMLDivElement | null) => {
    area.current = node;
    setMounted(node !== null);
    attachReading(node);
  }, [attachReading]);
}
