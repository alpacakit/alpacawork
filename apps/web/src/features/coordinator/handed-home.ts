import { useStoreWithEqualityFn } from "zustand/traditional";
import { taskIndex, useHomeList, type HomeList } from "@/data/queries";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { withHandoff, type OpenMessage } from "@/domain/handoff";
import { sameValue } from "@/domain/history-rows";
import type { CoordinatorConversation } from "@/data/coordinator";
import { useConversation } from "./coordinator";
import { turnOpen } from "./sent-mark";

const openMessages = (conversation: CoordinatorConversation | null): OpenMessage[] =>
  conversation?.turns.filter(turn => turnOpen(conversation, turn)).map(({ at, answers, intent }) => ({
    at, tasks: [...answers?.map(answer => answer.task) ?? [], ...typeof intent?.task === "string" ? [intent.task] : []],
  })) ?? [];

export const useOpenMessages = () => useStoreWithEqualityFn(useConversation, state => openMessages(state.conversation), sameValue);

/** The home list as the person sees it: the server's, with what the conversation is handing over already in progress. */
export function useHandedHome(): HomeList {
  const home = useHomeList();
  const messages = useOpenMessages();
  return useWorkspaceSelector(data => withHandoff(home, taskIndex(data.tasks).byId, messages), sameValue);
}
