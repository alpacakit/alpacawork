import { useContext } from "react";
import { openInboxTurns } from "@/features/inbox/state";
import { FeedTurnKey } from "../feed-chosen";
import { useFeedWords } from "../feed-context";
import { TurnTag } from "./TurnTag";

export function HistoryTurnTrigger({ taskId, number }: { taskId: string; number: number }) {
  const { reader: t } = useFeedWords();
  const turnKey = useContext(FeedTurnKey);
  if (!turnKey) return null;
  return <button type="button" title={t("turns.navigation.openHint")} data-history-turn-trigger
    className="relative z-1 col-start-3 row-start-1 ml-2 inline-flex cursor-pointer justify-self-end rounded-full
      hover:[&>[data-turn-tag]]:border-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink
      narrow:before:absolute narrow:before:-inset-x-1 narrow:before:-inset-y-3.5 narrow:before:content-['']"
    onClick={() => openInboxTurns(taskId, turnKey)}>
    <TurnTag n={number} />
  </button>;
}
