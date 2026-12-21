import { useLayoutEffect, useRef } from "react";
import { useServerSettings } from "@/data/queries";
import { agentColor, agentKind } from "@/domain/agent-mark";
import { AGENT_LOGOS } from "@/components/ui/agent-logos";
import { announceArrival, clearArrival, landArrival, trackedArrival, useChatArrival } from "@/state/chat-arrival";
import { useRowStatus } from "@/features/tree/RowStatus";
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
export function useListArrival({ todo, doing }: Rows, tasks: ReadonlyMap<string, Task>) {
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
    announceArrival(id, phase);
  }, [project, tasks, doing, todo]);

  const arrival = useChatArrival();
  if (!arrival || arrival.phase === "created") return null;
  const listed = doing.find(row => row.task.id === arrival.id);
  return listed ? { task: listedTask(listed), phase: arrival.phase, stage: arrival.stage } : null;
}

/** Draw outside the scroll clip. Read both endpoints once, then move only the light, never the list. */
function sendLight(head: HTMLElement, land: () => void) {
  const source = head.ownerDocument.querySelector("[data-coordinator-fold-area]:not([inert]) [data-coordinator-pill]")?.getBoundingClientRect();
  const target = head.getBoundingClientRect();
  if (!source?.height || source.top > window.innerHeight || target.top < 0 || !target.width || source.top <= target.bottom) return;
  const top = target.top + target.height / 2;
  const height = source.top + source.height / 2 - top;
  const rail = document.createElement("i");
  rail.dataset.arrivalRail = "";
  rail.ariaHidden = "true";
  const pane = head.closest("[data-inbox-left], main")?.getBoundingClientRect();
  const left = ((pane?.left ?? target.left) + target.left) / 2;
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

type Joined = NonNullable<ReturnType<typeof useListArrival>>;

export function ArrivalTitle({ task, phase, stage }: Joined) {
  const status = useRowStatus(task);
  const look = useTaskLook(task);
  const running = phase === "running";
  const agent = useWorkspaceSelector(data => running ? data.people.runsByTask.get(task.id)?.find(run => run.state === "running")?.agent : undefined);
  const { data } = useServerSettings();
  const kind = agent && agentKind(agent, data?.agents?.[agent]?.adapter);
  const logo = kind && AGENT_LOGOS[kind];
  const ink = logo && "paths" in logo ? logo.paths[0]?.fill : undefined;
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (stage !== "flight") return;
    const head = line.current?.closest<HTMLElement>("[data-inbox-doing-head]");
    const cancel = head && !reducedMotion() && sendLight(head, landArrival);
    if (cancel) return cancel;
    landArrival();
  }, [stage]);
  return <>
    {stage !== "flight" && <i key={phase} aria-hidden="true" data-arrival-glow
      style={{ color: agent ? ink ?? agentColor(kind || agent) : "var(--working)" }} />}
    <span ref={line} data-arrival={stage === "flight" ? "flight" : phase} data-arrival-leaving={stage === "leaving" || undefined}
      className="pointer-events-none flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-xs font-normal">
      <span data-arrival-mark aria-hidden="true" className="grid size-3.5 flex-none place-items-center">
        {agent ? <AgentMark name={agent} className="size-3.5" /> : <i className="size-3 rounded-full border border-dashed border-muted" />}
      </span>
      <bdi className="truncate text-ink">{task.title}</bdi>
      <span className={`shrink-0 whitespace-nowrap ${running ? TONE[look.tone] : "text-muted"}`}>{running ? look.word : status?.word}</span>
    </span>
  </>;
}
