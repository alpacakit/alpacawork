import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { AgentMark } from "@/components/ui/agent-mark";
import { TONE, useTaskLook } from "@/components/ui/tone";
import type { Task } from "@/data/types";
import { useWorkspaceSelector } from "@/data/workspace-store";
import type { Listed } from "@/features/tree/listed-tasks";
import { duration, easing, reducedMotion } from "@/lib/motion";
import { useViewStore } from "@/state/view-store";

type Rows = { todo: readonly Listed[]; doing: readonly Listed[] };

type Arrival = { id: string; phase: "created" | "waiting" | "running" };
const RECENT = 60_000;

/** Only follow a creation observed in this list, through its first start. A later resume isn't a handoff. */
export function useChatArrival({ todo, doing }: Rows, tasks: ReadonlyMap<string, Task>) {
  const project = useViewStore(state => state.project);
  const previous = useRef({ project, tasks });
  const pending = useRef<Arrival | null>(null);
  const [arrival, setArrival] = useState<Arrival | null>(null);
  useLayoutEffect(() => {
    const reset = () => { pending.current = null; setArrival(null); };
    document.addEventListener("visibilitychange", reset);
    return () => document.removeEventListener("visibilitychange", reset);
  }, []);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { project, tasks };
    if (before.project !== project || document.hidden) {
      pending.current = null;
      setArrival(null);
      return;
    }
    if (before.tasks === tasks) return;
    const fresh = ({ task }: Listed) => task.createdInChat && !before.tasks.has(task.id);
    const added = doing.find(fresh) ?? todo.find(fresh);
    const id = added?.task.id ?? pending.current?.id;
    if (!id) return;
    const task = tasks.get(id);
    const joined = doing.some(row => row.task.id === id);
    // A snapshot after a disconnect can reintroduce old work. Allow time for assignment after creation.
    if (!task?.createdAt || Math.abs(Date.now() - Date.parse(task.createdAt)) > RECENT ||
        (!joined && ((!added && pending.current?.phase === "waiting") || !todo.some(row => row.task.id === id)))) {
      pending.current = null;
      setArrival(null);
      return;
    }
    const phase = !joined ? "created" : task.rowFacts.runningRuns > 0 ? "running" : "waiting";
    if (pending.current?.id === id && pending.current.phase === phase) return;
    const next = { id, phase } satisfies Arrival;
    pending.current = phase === "running" ? null : next;
    setArrival(next);
  }, [project, tasks, doing, todo]);

  useLayoutEffect(() => {
    if (!arrival) return;
    const timer = setTimeout(() => setArrival(null), arrival.phase === "running" ? 3500 : 5500);
    return () => clearTimeout(timer);
  }, [arrival]);
  if (!arrival) return null;
  const { id, phase } = arrival;
  const task = tasks.get(id);
  const joined = phase !== "created";
  if (!task || !(joined ? doing : todo).some(row => row.task.id === id)) return null;
  if (phase === "running" && !task.rowFacts.runningRuns) return null;
  return { task, joined, running: phase === "running" };
}

/** The folded conversation owns its hit target and keeps any pending undo in place. */
export function CreationLine({ task, running }: { task: Task; running: boolean }) {
  const { t } = useTranslation("tree");
  const slot = document.querySelector("[data-chat-arrival-slot]");
  return slot && createPortal(<span role="status">
    {running ? t("home.started") : <>{t("home.created", { title: task.title })} <bdi>{task.id}</bdi></>}
  </span>, slot);
}

/** Draw outside the scroll clip. Read both endpoints once, then move only the light, never the list. */
function sendLight(head: HTMLElement, land: () => void) {
  const source = document.querySelector("[data-coordinator-pill]")?.getBoundingClientRect();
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
  const slow = duration("slow");
  // Allow a glance at the creation before travelling, with a bounded flight on tall screens.
  const timing = { delay: duration("read"), duration: Math.min(2.7 * slow, Math.max(1.75 * slow, height * 1.1)), easing: easing("move") };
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

export function ArrivalTitle({ task, running }: { task: Task; running: boolean }) {
  const { t } = useTranslation("tree");
  const look = useTaskLook(task);
  const agent = useWorkspaceSelector(data => data.people.runsByTask.get(task.id)?.find(run => run.state === "running")?.agent);
  const line = useRef<HTMLSpanElement>(null);
  const [landed, setLanded] = useState(false);
  useLayoutEffect(() => {
    const head = line.current?.closest<HTMLElement>("[data-inbox-doing-head]");
    const cancel = head && !reducedMotion() && sendLight(head, () => setLanded(true));
    if (cancel) return cancel;
    setLanded(true);
  }, []);
  return <span ref={line} data-arrival={landed ? running ? "running" : "waiting" : "flight"}
    className="pointer-events-none flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-xs font-normal">
    <span data-arrival-mark aria-hidden="true" className="grid size-3.5 flex-none place-items-center">
      {running && agent ? <AgentMark name={agent} className="size-3.5" /> : <i className="size-3 rounded-full border border-dashed border-muted" />}
    </span>
    <bdi className="truncate text-ink">{task.title}</bdi>
    <span className={`shrink-0 whitespace-nowrap ${running ? TONE[look.tone] : "text-muted"}`}>{running ? look.word : t("home.waitingToStart")}</span>
  </span>;
}
