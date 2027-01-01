import { useTranslation } from "react-i18next";
import { COORDINATOR_MIDDLE } from "@/components/ui/coordinator-frame";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { conversationReadFailure, useConversation, type ReadStanding } from "./coordinator";

/**
 * The open conversation before it is read, in the thread's place: its shape while it is waited for, or, once nothing
 * more is tried, what failed and asking again. Folded, the toast says the failure instead (coordinator.ts).
 */
export function ConversationUnread({ standing }: { standing: NonNullable<ReadStanding> }) {
  const { t } = useTranslation("ui");
  if (standing === "waiting") return <PendingRegion pending shape="conversation" />;
  return <div className={COORDINATOR_MIDDLE}>
    <ReadFailure size="region" what={t("coordinatorCard.loadFailed")} error={conversationReadFailure()} busy={standing === "asked"}
      retry={() => useConversation.getState().retry(true)} />
  </div>;
}
