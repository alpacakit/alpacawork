import { useQuery } from "@tanstack/react-query";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";

/**
 * Whether this PC has an agent whose past conversations can be looked through (Claude Code or Codex, installed and not
 * signed out), by the same detection as the agents' settings. Read only while `enabled`; undefined until detected.
 */
export function useConversationSources(enabled = true): boolean | undefined {
  const root = useWorkspaceInfo(info => info.root);
  const read = useQuery({ ...resources.agentStatus(root), enabled: !!root && enabled });
  if (read.isPending) return undefined;
  const detected = read.data?.detected;
  return ["claude", "codex"].some(id => {
    const status = detected?.[id as "claude" | "codex"]?.status;
    return !!status && status !== "not_found" && status !== "signed_out";
  });
}
