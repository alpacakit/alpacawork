import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useHeldHistoryMarks, useWorkspaceInfo } from "@/data/queries";
import { useToday } from "@/state/clock";
import { FeedWords, Today } from "../feed-context";

/**
 * The versions the Task's checklist and figures are read for on the Context and Stats pages: what the History held
 * says while it is current, these pages starting no read of History themselves. Otherwise the version History must come from: they
 * are read again whenever any record of the Task moves. Undefined: History says the Task has none.
 */
export function useTaskMarks(taskId: string) {
  const root = useWorkspaceInfo(info => info.root);
  const marks = useHeldHistoryMarks(root, taskId);
  const said = (version: string | undefined) => marks.held ? version : marks.history && `history:${marks.history}`;
  return { checklist: said(marks.checklist), self: said(marks.self), subtree: said(marks.subtree) };
}

/** The words History's parts are drawn with (FeedWords): the reader's, the screen's and people's, in the reader's language. */
export function useFeedWordSet() {
  const { t } = useTranslation("reader"), { t: ui } = useTranslation("ui"), { t: people, i18n } = useTranslation("people");
  return useMemo(() => ({ reader: t, ui, people, locale: i18n.language }), [t, ui, people, i18n.language]);
}

/** The words and the day History's parts are drawn with, for those parts drawn on another of the reader's pages. */
export function TurnWordsScope({ children }: { children: ReactNode }) {
  const words = useFeedWordSet(), today = useToday();
  return <FeedWords.Provider value={words}><Today.Provider value={today}>{children}</Today.Provider></FeedWords.Provider>;
}
