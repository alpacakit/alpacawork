import { useState } from "react";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useReaderTask } from "@/data/queries";
import type { Task } from "@/data/types";
import { Reader } from "@/features/reader/Reader";
import { OpenTaskTabBody } from "./TaskTabs";
import { TaskOverviewView, useTaskOverview } from "./TaskOverview";
import { useOpenTaskCore } from "./side-shared";
import { isItemTab, tabOwner, type ItemKind, type TabRef } from "./tab-kinds";

export function DeskReaderTab({ tab }: { tab: TabRef }) {
  if (tab.kind === "task") return <Reader mode="embedded" chrome="history" taskTab={tab} />;
  if (tab.kind === "task-overview") return <OverviewBody taskId={tab.owner} />;
  const owner = tabOwner("", tab);
  return isItemTab(tab) && owner ? <ItemBody owner={owner} tab={tab} /> : null;
}

function OverviewBody({ taskId }: { taskId: string }) {
  const task = useReaderTask(taskId);
  return task ? <OverviewTask task={task} /> : (
    <div data-widget-right className="pane-side" aria-busy="true">
      <div data-inbox-widget-skeleton="primary"><RegionSkeleton shape="overviewPrimary" /></div>
      <div data-inbox-widget-skeleton="secondary"><RegionSkeleton shape="overviewSecondary" /></div>
    </div>
  );
}

function OverviewTask({ task }: { task: Task }) {
  const { data, read } = useTaskOverview(task);
  return <TaskOverviewView data={data} read={read} />;
}

function ItemBody({ owner, tab }: { owner: string; tab: TabRef<ItemKind> }) {
  const task = useReaderTask(owner);
  const { detail, deliverables } = useOpenTaskCore(owner);
  const [source, setSource] = useState(false);
  return <OpenTaskTabBody task={owner} project={task?.projectId ?? ""} files={detail} context={detail}
    deliverables={deliverables} activeTab={tab} showSource={source} onShowSource={setSource} />;
}
