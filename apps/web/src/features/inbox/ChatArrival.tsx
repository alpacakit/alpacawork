import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { AgentMark } from "@/components/ui/agent-mark";
import { useServerSettings } from "@/data/queries";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { agentTheme } from "@/domain/agent-mark";
import { reachedTasks, type Reach } from "@/domain/handed-over";
import { sameValue } from "@/domain/history-rows";
import { useConversation } from "@/features/coordinator/coordinator";
import { useOpenMessages } from "@/features/coordinator/handed-home";
import { listedTask, type Listed } from "@/features/tree/listed-tasks";
import { useRowStatus } from "@/features/tree/RowStatus";
import { flash } from "@/lib/motion";
import { announceArrival, clearArrival, trackedArrival, useTrackedArrival } from "@/state/chat-arrival";
import { useViewStore } from "@/state/view-store";
import { sendSignal, signalPlace } from "./send-signal";

/** How long after its message has ended a start is still taken as what that message asked for. */
const RECENT = 60_000;

/** A message that reached a task, followed until that task's agent is at work. */
type Followed = { task: string; message: string; unsaid: boolean; arrived: boolean; until: number; signal?: ReturnType<typeof sendSignal> };

/**
 * Follows each message of the conversation to the tasks it reaches: a dot to the task's place and the frame lit there,
 * then the start of the task's agent, which lights the frame in its colour. Messages already there as the screen opened,
 * or that came while it was hidden, are not followed. Returns the line the closed In progress heading says.
 */
export function useChatArrivals(list: RefObject<HTMLElement | null>, rows: readonly Listed[], doing: readonly Listed[], open: boolean) {
  const conversation = useConversation(state => state.conversation?.id);
  const project = useViewStore(state => state.project);
  const messages = useOpenMessages();
  // At work: listed in progress with an agent running. A row still on its way there is not lit where it is leaving.
  const working = useWorkspaceSelector(data => Object.fromEntries(doing.flatMap(({ task }) => {
    const agent = data.people.runsByTask.get(task.id)?.find(run => run.state === "running")?.agent;
    return agent ? [[task.id, agent]] : [];
  })), sameValue);
  const { data: settings } = useServerSettings();
  const tasks = useMemo(() => rows.map(row => row.task), [rows]);

  const screen = useRef<{ key: string; old: Set<string>; seen: Set<string>; followed: Map<string, Followed> } | null>(null);
  const latest = useRef({ working, settings, doing, open, messages, tasks });
  const forget = () => {
    screen.current?.followed.forEach(each => each.signal?.cancel());
    screen.current?.followed.clear();
    clearArrival();
  };

  const placeOf = (task: string) => signalPlace(list.current, task, !latest.current.open && latest.current.doing.some(row => row.task.id === task));
  /** Says and lights what has happened to a followed message, and lets it go once there is nothing left to show. */
  const advance = (key: string, each: Followed) => {
    if (screen.current?.followed.get(key) !== each) return;
    const { working, settings, messages, tasks } = latest.current, agent = working[each.task];
    if (agent) {
      if (each.unsaid) announceArrival(each.task, "running");
      each.unsaid = false;
      if (!each.arrived) return;
      const at = placeOf(each.task);
      if (at) flash(at, agentTheme(agent, settings?.agents?.[agent]?.adapter), true);
    } else if (messages.some(message => message.id === each.message) || tasks.find(task => task.id === each.task)?.rowFacts.status?.kind === "queued") {
      each.until = Date.now() + RECENT;
      return;
    } else if (Date.now() <= each.until) return;
    each.signal?.cancel();
    screen.current.followed.delete(key);
  };
  const follow = ({ key, message, task, made }: Reach) => {
    const each: Followed = { task, message, unsaid: !latest.current.working[task], arrived: false, until: Date.now() + RECENT };
    screen.current!.followed.set(key, each);
    if (made) announceArrival(task, "created");
    each.signal = sendSignal(() => placeOf(task), made, at => {
      each.arrived = true;
      if (at && !latest.current.working[task]) flash(at, "var(--working)", false);
      advance(key, each);
    });
  };

  useLayoutEffect(() => {
    const hidden = () => { if (document.hidden) forget(); };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      forget();
      screen.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    latest.current = { working, settings, doing, open, messages, tasks };
    if (!conversation) return;
    const key = `${conversation} ${project ?? ""}`;
    if (screen.current?.key !== key) {
      forget();
      screen.current = { key, old: new Set(messages.map(message => message.id)), seen: new Set(), followed: new Map() };
    }
    const { old, seen, followed } = screen.current;
    if (document.hidden) for (const message of messages) old.add(message.id);
    for (const reach of reachedTasks(messages, tasks)) {
      if (old.has(reach.message) || seen.has(reach.key)) continue;
      seen.add(reach.key);
      follow(reach);
    }
    for (const [key, each] of followed) advance(key, each);
    const said = trackedArrival();
    if (said && (!tasks.some(task => task.id === said.id) || said.phase === "running" && !working[said.id])) clearArrival();
  }, [conversation, project, messages, tasks, working, settings, doing, open]);

  const arrival = useTrackedArrival();
  const listed = arrival && doing.find(row => row.task.id === arrival.id);
  if (!listed) return null;
  // The heading keeps the title until the work has started; only then does it leave with the notice.
  return { task: listedTask(listed), phase: arrival.phase, stage: arrival.phase === "created" ? "shown" as const : arrival.stage };
}

/** The folded heading's line for the task that has just come in: its agent, its title and the word its row says. */
export function HeadingArrival({ arrival: { task, phase, stage } }: {
  arrival: NonNullable<ReturnType<typeof useChatArrivals>>;
}) {
  const agent = useWorkspaceSelector(data => phase === "running"
    ? data.people.runsByTask.get(task.id)?.find(run => run.state === "running")?.agent : undefined);
  const status = useRowStatus(task);
  return (
    <span data-heading-arrival={stage} className="pointer-events-none flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-xs font-normal">
      {agent && <AgentMark name={agent} className="size-3.5 flex-none" />}
      <bdi className="truncate text-ink">{task.title}</bdi>
      <span className="shrink-0 whitespace-nowrap text-muted">{status?.word}</span>
    </span>
  );
}
