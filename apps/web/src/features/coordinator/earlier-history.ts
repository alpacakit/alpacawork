import { useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { coordinatorHistory, forgetHistory, historyFull, historyRoom, readOlderTurns } from "@/data/coordinator-history";
import type { CoordinatorConversation, CoordinatorReset, CoordinatorTurn } from "@/data/coordinator";

const NONE: readonly never[] = [];
type Snapshot = { turns: readonly CoordinatorTurn[]; resets: readonly CoordinatorReset[] };
const EMPTY: Snapshot = { turns: NONE, resets: NONE };

/**
 * The turns older than the snapshot's, read once the history is opened (`open`) and let go when it is folded: serve's
 * window that ends where the snapshot starts, read again when the snapshot has moved on. `reach`: how many of them it
 * can bring, the screen keeping only so many beside the snapshot's (`recent`); `beyond`: older ones are past that.
 * `full`: the window holds as many as it can, and older ones are not read.
 */
export function useEarlierHistory(root: string, id: string | null, earlier: CoordinatorConversation['earlier'], open: boolean,
  recent: readonly CoordinatorTurn[], recentResets: readonly CoordinatorReset[]) {
  const client = useQueryClient();
  const boundary = earlier?.before ?? null, room = historyRoom(recent.length);
  const query = useQuery({ ...coordinatorHistory(client, root, id ?? "", boundary ?? "", room), enabled: open && !!id && !!boundary });
  const held = query.data;
  // The snapshot moved on (turns pushed out of it): the window is read again to end where the snapshot starts now.
  useEffect(() => { if (open && held && boundary && held.until !== boundary) void query.refetch(); }, [open, held, boundary]);
  // Folded, what was read is not held: the screen and the memory are as before it was opened.
  useEffect(() => { if (!open && id) forgetHistory(client, root, id); }, [open, client, root, id]);
  // Held while it is read again: what serve returned last, until the new range replaces it.
  const range = open && held && id && boundary ? held : undefined;
  const full = !!range && historyFull(range, room);
  // Meanwhile what the snapshot let go of (`recent`, as it stood, before where it starts now: its turns and the reset
  // lines before them) ends the window, so a message coming in never takes the one it pushed out off the screen until
  // the window, read again, has it.
  const left = useRef<{ recent: Snapshot; gone: Snapshot }>({ recent: { turns: recent, resets: recentResets }, gone: EMPTY });
  const shown = useMemo(() => {
    const before = left.current, here = new Set(recent.map(turn => turn.id)), kept = before.recent.turns.findIndex(turn => here.has(turn.id));
    const pushed = before.recent.turns.slice(0, kept < 0 ? before.recent.turns.length : kept), ids = new Set(pushed.map(turn => turn.id));
    const gone: Snapshot = !range || range.until === boundary ? EMPTY : { turns: [...before.gone.turns, ...pushed],
      resets: [...before.gone.resets, ...before.recent.resets.filter(reset => reset.beforeRequestId !== null && ids.has(reset.beforeRequestId))] };
    left.current = { recent: { turns: recent, resets: recentResets }, gone };
    if (!range) return EMPTY;
    if (!gone.turns.length && !gone.resets.length) return range;
    const read = new Set(range.turns.map(turn => turn.id));
    return { turns: [...range.turns, ...gone.turns.filter(turn => !read.has(turn.id))], resets: [...range.resets, ...gone.resets] };
  }, [range, boundary, recent, recentResets]);
  return {
    turns: shown.turns, resets: shown.resets, reach: Math.min(earlier?.count ?? 0, room), beyond: (earlier?.count ?? 0) > room,
    more: range ? range.more !== null && !full : !!boundary, full, reading: query.isFetching, failed: query.isError && !query.isFetching,
    // The next page, or the first again after it could not be read: the Query decides which.
    readMore: () => id && boundary ? readOlderTurns(client, root, id) : Promise.resolve(),
  };
}
