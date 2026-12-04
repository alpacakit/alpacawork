import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useHeldHistoryMarks, useWorkspaceInfo } from "@/data/queries";
import { useToday } from "@/state/clock";
import { FeedWords, Today } from "../feed-context";

/** The version asked for while no History of the Task is held: read once, and again once History says its own. */
const UNSAID = "unsaid";
/**
 * The versions the Task's checklist and figures are read for on the Context and Stats pages: what the History held
 * says, these pages starting no read of History themselves. With none held they are read once as they are, and again
 * when History is read and says another version. Undefined: History says the Task has none.
 */
export function useTaskMarks(taskId: string) {
  const root = useWorkspaceInfo(info => info.root);
  const marks = useHeldHistoryMarks(root, taskId);
  const said = (version: string | undefined) => marks.held ? version : UNSAID;
  return { checklist: said(marks.checklist), self: said(marks.self), subtree: said(marks.subtree) };
}

/** The words and the day History's parts are drawn with, for those parts drawn on another of the reader's pages. */
export function TurnWordsScope({ children }: { children: ReactNode }) {
  const { t } = useTranslation("reader"), { t: ui } = useTranslation("ui"), { t: people, i18n } = useTranslation("people");
  const words = useMemo(() => ({ reader: t, ui, people, locale: i18n.language }), [t, ui, people, i18n.language]);
  const today = useToday();
  return <FeedWords.Provider value={words}><Today.Provider value={today}>{children}</Today.Provider></FeedWords.Provider>;
}
