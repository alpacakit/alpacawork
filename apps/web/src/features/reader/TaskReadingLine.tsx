import { memo } from "react";
import { useTaskRefreshing, useWorkspaceInfo } from "@/data/queries";
import { ReadingLine } from "@/features/chrome/ProgressLine";
import type { ReaderPane } from "@/state/view-store";

/** The refresh line at the bottom of a positioned task or item heading. */
export const TaskReadingLine = memo(function TaskReadingLine({ taskId, pane }: { taskId: string; pane: ReaderPane }) {
  const root = useWorkspaceInfo(info => info.root);
  const refreshing = useTaskRefreshing(root, taskId, pane === "task");
  return <ReadingLine reading={refreshing} className="absolute inset-x-0 top-full z-1" />;
});
