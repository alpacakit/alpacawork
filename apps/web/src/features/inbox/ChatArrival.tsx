import { useLayoutEffect, useRef } from "react";
import { useConversation } from "@/features/coordinator/coordinator";
import { useServerSettings } from "@/data/queries";
import { agentColor, agentKind } from "@/domain/agent-mark";
import { AGENT_LOGOS } from "@/components/ui/agent-logos";
import { announceArrival, clearArrival, landArrival, trackedArrival, useChatArrival } from "@/state/chat-arrival";
import { StatusTime, useRowStatus } from "@/features/tree/RowStatus";
import { AgentMark } from "@/components/ui/agent-mark";
import { TONE, useTaskLook } from "@/components/ui/tone";
import type { Task } from "@/data/types";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { listedTask, type Listed } from "@/features/tree/listed-tasks";
import { duration, easing, reducedMotion } from "@/lib/motion";
import { useViewStore } from "@/state/view-store";

type Rows = { todo: readonly Listed[]; doing: readonly Listed[] };

const RECENT = 60_000;

/** Only follow a creation observed in this list, through its first start. A later resume isn't a handoff. */
export function useListArrival({ todo, doing }: Rows, tasks: ReadonlyMap<string, Task>, open: boolean) {
  const card = useRef<HTMLDivElement>(null);
  const project = useViewStore(state => state.project);
  const previous = useRef({ project, tasks });
  useLayoutEffect(() => {
    document.addEventListener("visibilitychange", clearArrival);
    return () => {
      document.removeEventListener("visibilitychange", clearArrival);
      clearArrival();
    };
  }, []);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { project, tasks };
    if (before.project !== project || document.hidden) return clearArrival();
    if (before.tasks === tasks) return;
    const fresh = ({ task }: Listed) => !!task.createdByMessage && !before.tasks.has(task.id);
    const added = doing.find(fresh) ?? todo.find(fresh);
    const current = trackedArrival();
    const id = added?.task.id ?? current?.id;
    if (!id) return;
    const task = tasks.get(id);
    const joined = doing.some(row => row.task.id === id);
    // A snapshot after a disconnect can reintroduce old work. Allow time for assignment after creation.
    if (!task?.createdAt || ((added || current?.phase !== "running") && Math.abs(Date.now() - Date.parse(task.createdAt)) > RECENT) ||
        (!joined && !todo.some(row => row.task.id === id))) return clearArrival();
    const phase = !joined ? "created" : task.rowFacts.runningRuns > 0 ? "running" : "waiting";
    if (!added && (current?.phase === "running" && phase !== "running" ||
        current?.phase === "waiting" && !joined)) return clearArrival();
    announceArrival(id, phase);
  }, [project, tasks, doing, todo]);

  const arrival = useChatArrival();
  const listed = arrival && arrival.phase !== "created" && doing.find(row => row.task.id === arrival.id);
  const runningId = listed && arrival.phase === "running" ? listed.task.id : undefined;
  const agent = useWorkspaceSelector(data => runningId ? data.people.runsByTask.get(runningId)?.find(run => run.state === "running")?.agent : undefined);
  const joined = listed ? { task: listedTask(listed), phase: arrival.phase, stage: arrival.stage, agent } : null;
  const pending = joined?.stage === "pending" ? joined.task : null;
  const previousPending = useRef<string | undefined>(undefined);
  const expanded = useConversation(state => !!pending && state.expanded);
  useLayoutEffect(() => {
    const fresh = previousPending.current !== pending?.id;
    previousPending.current = pending?.id;
    if (!pending || !card.current) return;
    const target = card.current.querySelector<HTMLElement>(open ? `[data-motion-key="${pending.id}"]` : "[data-inbox-doing-head]");
    if (!target || !pending.createdAt) return landArrival();
    return deliver(pending.id, target, Date.parse(pending.createdAt) + RECENT, fresh);
  }, [pending?.id, open, expanded]);
  return { card, arrival: joined };
}

/** Where the light starts: the folded conversation's pill, else the Task's own row in the open conversation. */
function voice(task: string) {
  // A closing sheet can outlive its row while the pill is already back.
  const pill = document.querySelector("[data-coordinator-fold-area]:not([inert]) [data-coordinator-pill]");
  if (pill) return { panel: null, source: pill };
  const panel = document.querySelector("[data-coordinator-panel]:not([inert])");
  const source = panel?.querySelector(`[data-created-task="${task}"]`);
  return { panel, source };
}

/** Wait for both ends, including after a sheet resize or a list scroll. */
function deliver(task: string, target: HTMLElement, expires: number, fresh: boolean) {
  const { source, panel } = voice(task);
  if (!source) return landArrival();
  // A row in the conversation is seen only within what scrolls there.
  const thread = source.closest("[data-card-scroll]");
  const scroll = target.closest("[data-inbox-list-scroll]");
  let initial = fresh;
  let cancel: (() => void) | undefined;
  const check = () => {
    if (Date.now() >= expires) return clearArrival();
    // The answer's slips took the row's place: nothing is left to start from.
    if (!source.isConnected) return landArrival();
    const held = thread?.getBoundingClientRect();
    const from = source.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    const viewport = scroll?.getBoundingClientRect();
    // The phone list scrolls behind its header.
    const inset = scroll ? parseFloat(getComputedStyle(scroll).scrollPaddingTop) || 0 : 0;
    const floor = Math.max(0, (viewport?.top ?? 0) + inset);
    const ceiling = Math.min(innerHeight, panel?.getBoundingClientRect().top ?? from.top, viewport?.bottom ?? innerHeight);
    const visible = from.width && to.width && from.height &&
      from.top >= Math.max(0, held?.top ?? 0) && from.bottom <= Math.min(innerHeight, held?.bottom ?? innerHeight) &&
      to.height && Math.min(to.bottom, ceiling) - Math.max(to.top, floor) >= to.height / 2;
    if (!visible) {
      cancel?.();
      cancel = undefined;
    } else if (!cancel) {
      if (reducedMotion()) return landArrival();
      // Only reserve a brand-new, fully visible row. Never blank text the reader has already seen.
      const reserve = initial && to.top >= floor && to.bottom <= ceiling;
      cancel = sendLight(target, from, to, reserve, () => {
        check();
        if (cancel) landArrival();
      });
    }
  };
  const resize = new ResizeObserver(check);
  const sight = new IntersectionObserver(check, { threshold: 0.5 });
  for (const node of [source, panel, target, scroll]) if (node) resize.observe(node);
  sight.observe(target);
  panel?.addEventListener("transitionend", check);
  document.addEventListener("scroll", check, true);
  window.addEventListener("resize", check);
  const timer = setTimeout(clearArrival, Math.max(0, expires - Date.now()));
  check();
  initial = false;
  return () => {
    clearTimeout(timer);
    resize.disconnect();
    sight.disconnect();
    panel?.removeEventListener("transitionend", check);
    document.removeEventListener("scroll", check, true);
    window.removeEventListener("resize", check);
    cancel?.();
  };
}

function sendLight(head: HTMLElement, source: DOMRect, target: DOMRect, reserve: boolean, land: () => void) {
  const top = target.top + target.height / 2;
  const height = source.top + source.height / 2 - top;
  const rail = document.createElement("i");
  rail.dataset.arrivalRail = "";
  rail.ariaHidden = "true";
  const pane = head.closest("[data-inbox-left], main")?.getBoundingClientRect();
  const edge = head.closest("[data-inbox-doing-card]")?.getBoundingClientRect().left ?? target.left;
  const left = ((pane?.left ?? edge) + edge) / 2;
  Object.assign(rail.style, { left: left + "px", top: top + "px", height: height + "px" });
  const light = rail.appendChild(document.createElement("i"));
  const timing = { delay: duration("read"), duration: duration("arrival-flight"), easing: easing("move") };
  document.body.append(rail);
  rail.animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], { ...timing, fill: "both" });
  const travel = light.animate([
    { transform: `translateY(${height}px) scaleY(.3)` },
    { transform: `translateY(${height - 30}px)`, offset: 0.12 },
    { transform: "translateY(14px)", offset: 0.9 },
    { transform: "scaleY(.25)" },
  ], timing);
  const label = reserve ? head.querySelector<HTMLElement>(":scope > [data-row-label]") : null;
  if (label) label.style.visibility = "hidden";
  const release = () => {
    rail.remove();
    if (label) label.style.removeProperty("visibility");
  };
  travel.onfinish = () => {
    release();
    label?.animate([{ opacity: 0, transform: "translateX(calc(-1 * var(--motion-shift)))" }, { opacity: 1, transform: "none" }],
      { duration: duration("slow"), easing: easing("out") });
    land();
  };
  return () => { travel.cancel(); release(); };
}

export type Joined = NonNullable<ReturnType<typeof useListArrival>["arrival"]>;

export function ArrivalGlow({ arrival }: { arrival: Joined }) {
  const { agent, phase, stage } = arrival;
  const { data } = useServerSettings();
  const kind = agent && agentKind(agent, data?.agents?.[agent]?.adapter);
  const logo = kind && AGENT_LOGOS[kind];
  const ink = logo && "paths" in logo ? logo.paths[0]?.fill : undefined;
  return stage === "pending" ? null : <i key={phase} aria-hidden="true" data-arrival-glow
    style={{ color: agent ? ink ?? agentColor(kind || agent) : "var(--working)" }} />;
}

export function ArrivalStatus({ arrival, heading = false }: { arrival: Joined; heading?: boolean }) {
  const { task, agent, phase, stage } = arrival;
  const running = phase === "running";
  return (
    <span data-arrival={heading && stage === "pending" ? "pending" : phase} data-arrival-leaving={stage === "leaving" || undefined}
      className={`flex min-w-0 items-center gap-1.5 text-xs font-normal ${heading ? "pointer-events-none flex-1 overflow-hidden" : ""}`}>
      <span data-arrival-mark aria-hidden="true" className="grid size-3.5 flex-none place-items-center">
        {agent ? <AgentMark name={agent} className="size-3.5" /> : <i className="size-3 rounded-full border border-dashed border-muted" />}
      </span>
      {heading && <bdi className="truncate text-ink">{task.title}</bdi>}
      {running ? <StartedWord task={task} /> : heading ? <WaitingWord task={task} /> : <StatusTime task={task} />}
    </span>
  );
}

function StartedWord({ task }: { task: Task }) {
  const look = useTaskLook(task);
  return <span className={`shrink-0 whitespace-nowrap ${TONE[look.tone]}`}>{look.word}</span>;
}

function WaitingWord({ task }: { task: Task }) {
  const status = useRowStatus(task);
  return <span className="shrink-0 whitespace-nowrap text-muted">{status?.word}</span>;
}
