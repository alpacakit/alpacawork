import { useQuery } from "@tanstack/react-query";
import { agentMayWork } from "@alpacawork/contract";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";

/**
 * Whether this PC has an agent whose past conversations can be looked through (Claude Code or Codex, installed and not
 * signed out), by the same detection as the agents' settings; undefined until detected.
 */
export function useConversationSources(): boolean | undefined {
  const root = useWorkspaceInfo(info => info.root);
  const read = useQuery({ ...resources.agentStatus(root), enabled: !!root });
  if (read.isPending) return undefined;
  const detected = read.data?.detected;
  return (["claude", "codex"] as const).some(id => {
    const seen = detected?.[id];
    return !!seen && agentMayWork(seen);
  });
}
