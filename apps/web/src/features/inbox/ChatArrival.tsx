import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { AgentMark } from "@/components/ui/agent-mark";
import { useServerSettings, useTaskIndex } from "@/data/queries";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { agentKind, agentLetters, agentTheme } from "@/domain/agent-mark";
import { reachedTasks, type Reach } from "@/domain/handed-over";
import { sameValue } from "@/domain/history-rows";
import { pathTo, stateSince } from "@/domain/tasks";
import { useConversation } from "@/features/coordinator/coordinator";
import { useOpenMessages } from "@/features/coordinator/handed-home";
import { listedTask, type useListedTasks } from "@/features/tree/listed-tasks";
import { useRowStatus } from "@/features/tree/RowStatus";
import { flash } from "@/lib/motion";
import { announceArrival, clearArrival, trackedArrival, useTrackedArrival } from "@/state/chat-arrival";
import { useViewStore } from "@/state/view-store";
import { inSight, sendSignal, signalPlace, spokenFrom } from "./send-signal";
import { startLight } from "./start-light";

/** How long after its message has ended a start is still taken as what that message asked for. */
const RECENT = 60_000;

/** A message that reached a task, followed until that task's agent is at work. */
type Followed = { task: string; message: string; unsaid: boolean; arrived: boolean; until: number; signal?: Signal };
type Signal = ReturnType<typeof sendSignal>;

/** What this screen has seen since it opened on a conversation and a project. */
type Screen = {
  key: string;
  /** Messages it does not follow, and reaches it has begun to. */
  old: Set<string>;
  seen: Set<string>;
  followed: Map<string, Followed>;
  /** The agent seen at work on each task, until its words have been brought back. */
  ran: Map<string, string>;
  /** Each wait for the person it has seen, with the agent's words still on their way to it. */
  waits: Map<string, Signal | null>;
};

/**
 * Follows words both ways. Each message of the conversation, to the tasks it reaches: a dot to the task's place and the
 * frame lit there, then the start of the task's agent, which lights the frame in its colour. And each task an agent was
 * seen working on, back as it comes to wait for the person: a dot in the agent's colour from where it was at work, and
 * the frame lit there. What was already there as the screen opened, or came while it was hidden, is not followed.
 * Returns the line the closed In progress heading says.
 */
export function useChatArrivals(list: RefObject<HTMLElement | null>, sections: ReturnType<typeof useListedTasks>["bySection"],
  open: boolean) {
  const { doing, review: waiting } = sections;
  const conversation = useConversation(state => state.conversation?.id);
  const project = useViewStore(state => state.project);
  const messages = useOpenMessages();
  // The agent at work on each task that has one, listed or not: a subtask's work can show on its parent's row.
  const running = useWorkspaceSelector(data => Object.fromEntries([...data.people.runsByTask].flatMap(([task, runs]) => {
    const agent = runs.find(run => run.state === "running")?.agent;
    return agent ? [[task, agent]] : [];
  })), sameValue);
  // At work: listed in progress with an agent running. A row still on its way there is not lit where it is leaving.
  const working = useMemo(() => Object.fromEntries(doing.flatMap(({ task }) => running[task.id] ? [[task.id, running[task.id]!]] : [])),
    [doing, running]);
  const { data: settings } = useServerSettings();
  const index = useTaskIndex();
  // Every row a message can reach: all but the finished ones.
  const tasks = useMemo(() => [...doing, ...waiting, ...sections.awaited, ...sections.held, ...sections.todo].map(row => row.task),
    [sections]);

  const screen = useRef<Screen | null>(null);
  const latest = useRef({ working, settings, doing, waiting, open, index, messages, tasks });
  const forget = () => {
    screen.current?.followed.forEach(each => each.signal?.cancel());
    screen.current?.followed.clear();
    screen.current?.waits.forEach(signal => signal?.cancel());
    clearArrival();
  };

  const placeOf = (task: string) => {
    const { doing, waiting, open } = latest.current;
    return signalPlace(list.current, task, doing.some(row => row.task.id === task) ? open ? "doing" : "folded"
      : waiting.some(row => row.task.id === task) ? "waiting" : "other");
  };
  const adapterOf = (agent: string) => latest.current.settings?.agents?.[agent]?.adapter;
  const themeOf = (agent: string) => agentTheme(agent, adapterOf(agent));
  /** Where a task was at work as it left: its row, or the nearest above that listed its work, or the folded heading or rest. */
  const stoodAt = (task: string) => {
    const root = list.current;
    const at = !latest.current.open ? root?.querySelector("[data-inbox-doing-head]")
      : pathTo(task, latest.current.index).reverse()
        .map(({ id }) => root?.querySelector(`[data-inbox-doing-body] [data-row="${id}"]`)).find(Boolean)
        ?? root?.querySelector("[data-inbox-doing-rest]");
    // A row that has left is a picture no pointer meets: in view when the list is what is drawn there.
    return root && at && inSight(at, root) ? at.getBoundingClientRect() : null;
  };
  /** Sends the agent's words from where a task was at work to where it now waits. */
  const bringBack = (task: string, agent: string) => {
    const colour = themeOf(agent);
    // The list stands the picture of a row that left where the row was in a microtask, once the boxes around it have
    // started to move: it is measured right after that, before anything is drawn.
    let from: DOMRect | null = null;
    queueMicrotask(() => { from = stoodAt(task); });
    return sendSignal(() => placeOf(task), () => from, colour, false, at => { if (at) flash(at, colour, true); });
  };
  /** Says and lights what has happened to a followed message, and lets it go once there is nothing left to show. */
  const advance = (key: string, each: Followed) => {
    if (screen.current?.followed.get(key) !== each) return;
    const { working, messages, tasks } = latest.current, agent = working[each.task];
    if (agent) {
      if (each.unsaid) announceArrival(each.task, "running");
      each.unsaid = false;
      if (!each.arrived) return;
      const at = placeOf(each.task);
      if (at) startLight(at, themeOf(agent), agentKind(agent, adapterOf(agent)) ?? agentLetters(agent));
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
    each.signal = sendSignal(() => placeOf(task), () => spokenFrom(task), "var(--working)", made, at => {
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
    latest.current = { working, settings, doing, waiting, open, index, messages, tasks };
    const key = `${conversation ?? ""} ${project ?? ""}`;
    if (screen.current?.key !== key) {
      forget();
      screen.current = { key, old: new Set(messages.map(message => message.id)), seen: new Set(), followed: new Map(),
        ran: new Map(), waits: new Map() };
    }
    const { old, seen, followed, ran, waits } = screen.current;
    if (document.hidden) for (const message of messages) old.add(message.id);
    for (const reach of reachedTasks(messages, tasks)) {
      if (old.has(reach.message) || seen.has(reach.key)) continue;
      seen.add(reach.key);
      follow(reach);
    }
    for (const [key, each] of followed) advance(key, each);
    const current = new Set<string>();
    for (const { task } of waiting) {
      const wait = `${task.id} ${stateSince(task)}`, agent = ran.get(task.id);
      current.add(wait);
      if (waits.has(wait)) continue;
      waits.set(wait, agent && !document.hidden ? bringBack(task.id, agent) : null);
      ran.delete(task.id);
    }
    // Set to work again before its words arrived.
    for (const [wait, signal] of waits) if (!current.has(wait)) signal?.cancel();
    // An agent still ending its reply has already said what its task waits for.
    for (const [task, agent] of Object.entries(running)) if (!waiting.some(row => row.task.id === task)) ran.set(task, agent);
    const said = trackedArrival();
    if (said && (!tasks.some(task => task.id === said.id) || said.phase === "running" && !working[said.id])) clearArrival();
  }, [conversation, project, messages, tasks, running, working, settings, doing, waiting, open, index]);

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
