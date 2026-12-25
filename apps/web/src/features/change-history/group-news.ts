import type { ChangeGroup } from "@alpacawork/contract";
import { useEffect, useState, useSyncExternalStore } from "react";
import { isAgentView } from "@/lib/agent-view";
import { useChangeGroupEdit } from "./data";
import { isChanging, type HistoryLine } from "./grouping";

const subscribe = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};

/** The lines of a group changed since it was last seen; one still changing says that instead. */
export const isUnseen = (line: HistoryLine, seenAt: number, now: number) => line.at > seenAt && !isChanging(line, now);

/**
 * Which lines were new when the reader came to the group. They stay marked while it is read, and what changes under
 * the reader's eyes is not marked. What is shown is noted as seen.
 */
export function useGroupNews(group: ChangeGroup | undefined, lines: readonly HistoryLine[] | undefined): (line: HistoryLine) => boolean {
  const [came, setCame] = useState<{ group: number; seenAt: number; newest: number; at: number } | null>(null);
  const newest = lines && Math.max(0, ...lines.map((line) => line.at));
  const arriving = group && newest !== undefined && came?.group !== group.id;
  if (arriving) setCame({ group: group.id, seenAt: group.seenAt, newest, at: Date.now() });
  const visible = useSyncExternalStore(subscribe, () => !document.hidden);
  const { mutate } = useChangeGroupEdit(true);
  const id = group?.id, unseen = group && visible && newest !== undefined && newest > group.seenAt ? newest : null;
  useEffect(() => {
    if (id !== undefined && unseen !== null && !isAgentView()) mutate({ seen: id, at: unseen });
  }, [id, unseen, mutate]);
  return (line) => came !== null && came.group === id && line.at <= came.newest && isUnseen(line, came.seenAt, came.at);
}
