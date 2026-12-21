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
    const fresh = ({ task }: Listed) => task.createdInChat && !before.tasks.has(task.id);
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
    // Keep the review list anchored. The open tray gains its own scroll range until folded.
    if (open && joined && (added || current?.phase === "created")) {
      const body = card.current?.querySelector<HTMLElement>("[data-inbox-doing-body]");
      const row = body?.querySelector<HTMLElement>(`[data-motion-key="${id}"]`);
      if (body && row && doing.length > 1 && !body.style.maxHeight) {
        const room = body.getBoundingClientRect().height - row.getBoundingClientRect().height;
        body.style.maxHeight = `calc(${room}px - var(--inbox-sp-0))`;
      }
    }
    announceArrival(id, phase);
  }, [project, tasks, doing, todo, open]);

  const arrival = useChatArrival();
  const listed = arrival && arrival.phase !== "created" && doing.find(row => row.task.id === arrival.id);
  const joined = listed ? { task: listedTask(listed), phase: arrival.phase, stage: arrival.stage } : null;
  const flight = joined?.stage === "flight" ? joined.task : null;
  const expanded = useConversation(state => !!flight && state.expanded);
  useLayoutEffect(() => {
    if (!flight || !card.current) return;
    const target = card.current.querySelector<HTMLElement>(open ? `[data-motion-key="${flight.id}"]` : "[data-inbox-doing-head]");
    if (reducedMotion() || !target || !flight.createdAt) return landArrival();
    return deliver(target, Date.parse(flight.createdAt) + RECENT);
  }, [flight?.id, open, expanded]);
  return { card, arrival: joined };
}

function voice() {
  // A closing sheet can outlive its voice while the pill is already back.
  const pill = document.querySelector("[data-coordinator-fold-area]:not([inert]) [data-coordinator-pill]");
  if (pill) return { panel: null, source: pill };
  const panel = document.querySelector("[data-coordinator-panel]:not([inert])");
  const source = panel?.querySelector("[data-arrival-voice]");
  return { panel, source };
}

/** Wait for both ends, including after a sheet resize or a scroll within the tray. */
function deliver(target: HTMLElement, expires: number) {
  const { source, panel } = voice();
  if (!source) return landArrival();
  const clips = [target.closest("[data-inbox-list-scroll]"), target.closest("[data-inbox-doing-body]")];
  let cancel: (() => void) | undefined;
  const check = () => {
    if (Date.now() >= expires) return clearArrival();
    const from = source.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    const ceiling = panel?.getBoundingClientRect().top ?? from.top;
    const visible = from.width && to.width && from.height && from.top >= 0 && from.bottom <= innerHeight && to.height && to.top >= 0 &&
      to.bottom <= ceiling && clips.every(clip => {
        const rect = clip?.getBoundingClientRect();
        return !rect || (rect.top <= to.top && to.bottom <= rect.bottom);
      });
    if (!visible) {
      cancel?.();
      cancel = undefined;
    } else if (!cancel) {
      cancel = sendLight(target, from, to, () => {
        check();
        if (cancel) landArrival();
      });
    }
  };
  const resize = new ResizeObserver(check);
  const sight = new IntersectionObserver(check, { threshold: 1 });
  for (const node of [source, panel, target, ...clips]) if (node) resize.observe(node);
  sight.observe(target);
  panel?.addEventListener("transitionend", check);
  document.addEventListener("scroll", check, true);
  window.addEventListener("resize", check);
  const timer = setTimeout(clearArrival, Math.max(0, expires - Date.now()));
  check();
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

function sendLight(head: HTMLElement, source: DOMRect, target: DOMRect, land: () => void) {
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
  travel.onfinish = () => { rail.remove(); land(); };
  return () => { travel.cancel(); rail.remove(); };
}

export type Joined = NonNullable<ReturnType<typeof useListArrival>["arrival"]>;

export function ArrivalStatus({ arrival, heading = false }: { arrival: Joined; heading?: boolean }) {
  const { task, phase, stage } = arrival;
  const running = phase === "running";
  const agent = useWorkspaceSelector(data => running ? data.people.runsByTask.get(task.id)?.find(run => run.state === "running")?.agent : undefined);
  const { data } = useServerSettings();
  const kind = agent && agentKind(agent, data?.agents?.[agent]?.adapter);
  const logo = kind && AGENT_LOGOS[kind];
  const ink = logo && "paths" in logo ? logo.paths[0]?.fill : undefined;
  return <>
    {stage !== "flight" && <i key={phase} aria-hidden="true" data-arrival-glow
      style={{ color: agent ? ink ?? agentColor(kind || agent) : "var(--working)" }} />}
    <span data-arrival={stage === "flight" ? "flight" : phase} data-arrival-leaving={stage === "leaving" || undefined}
      className={`flex min-w-0 items-center gap-1.5 text-xs font-normal ${heading ? "pointer-events-none flex-1 overflow-hidden" : ""}`}>
      <span data-arrival-mark aria-hidden="true" className="grid size-3.5 flex-none place-items-center">
        {agent ? <AgentMark name={agent} className="size-3.5" /> : <i className="size-3 rounded-full border border-dashed border-muted" />}
      </span>
      {heading && <bdi className="truncate text-ink">{task.title}</bdi>}
      {running ? <StartedWord task={task} /> : heading ? <WaitingWord task={task} /> : <StatusTime task={task} />}
    </span>
  </>;
}

function StartedWord({ task }: { task: Task }) {
  const look = useTaskLook(task);
  return <span className={`shrink-0 whitespace-nowrap ${TONE[look.tone]}`}>{look.word}</span>;
}

function WaitingWord({ task }: { task: Task }) {
  const status = useRowStatus(task);
  return <span className="shrink-0 whitespace-nowrap text-muted">{status?.word}</span>;
}
