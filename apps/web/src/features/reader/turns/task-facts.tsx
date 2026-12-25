import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { useHeldHistoryMarks, useWorkspaceInfo } from "@/data/queries";
import { turnResources, useKeptUp } from "@/data/turns";
import { useToday } from "@/state/clock";
import { FeedWords, Today } from "../feed-context";

/**
 * The versions the Task's figures are read for on the Stats page: what the History held
 * says while it is current or being kept current, with no read of History from the Stats page. Otherwise the version History
 * must come from: they are read again whenever any record of the Task moves. Undefined: History says the Task has none.
 */
export function useTaskMarks(taskId: string) {
  const root = useWorkspaceInfo(info => info.root);
  const marks = useHeldHistoryMarks(root, taskId);
  const said = (version: string | undefined) => marks.held ? version : marks.history && `history:${marks.history}`;
  return { self: said(marks.self), subtree: said(marks.subtree), hasChildren: marks.hasChildren };
}

/**
 * Single owner for reading and keeping `turnResources.stats` synchronized with History version marks.
 * Every surface showing task stats (Stats tab and right-panel/phone summary card) reads through this hook.
 */
export function useTaskRunStats(taskId: string, scope: "self" | "subtree", enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const marks = useTaskMarks(taskId);
  const version = scope === "self" ? marks.self : marks.subtree;
  const ready = version !== undefined;
  const active = enabled && ready;
  const query = useQuery({ ...turnResources.stats(root, taskId, scope, version ?? ""), enabled: active });
  useKeptUp(query, query.data?.of, version, active);
  return { query, ready, hasChildren: marks.hasChildren };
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
