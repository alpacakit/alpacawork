import { useQuery } from "@tanstack/react-query";
import type { TaskChecklistView } from "@alpacawork/contract";
import { useWorkspaceInfo } from "@/data/queries";
import { turnResources } from "@/data/turns";

type Item = TaskChecklistView["groups"][number]["items"][number];

/** How often the timeline is read again while the Run it is kept up for is at work. */
const runAtWorkReadMs = 30_000;

/**
 * On-demand read of recorded context (run starts, skill reads, compactions, instructions) for an opened check item.
 * It is read again when the checklist changes, and with `keptUpRun`, every half minute while that Run is at work, so
 * the Run's time and tokens appear soon after it ends.
 */
export function useChecklistTimeline(taskId: string | null, item: Item | null | undefined, open: boolean, keptUpRun: string | null = null) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({
    ...turnResources.checklistTimeline(root, taskId ?? "", item?.id ?? "", item?.events.at(-1)?.seq ?? 0),
    enabled: open && !!taskId && !!item,
    refetchInterval: query => keptUpRun && query.state.data?.runs[keptUpRun]?.endedAt === null ? runAtWorkReadMs : false,
  });
}
