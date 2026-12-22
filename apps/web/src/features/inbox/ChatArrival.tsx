import { useLayoutEffect, useRef } from "react";
import { AgentMark } from "@/components/ui/agent-mark";
import type { Task } from "@/data/types";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { useConversation } from "@/features/coordinator/coordinator";
import { listedTask, type Listed } from "@/features/tree/listed-tasks";
import { useRowStatus } from "@/features/tree/RowStatus";
import { flyInto, tint } from "@/lib/motion";
import { announceArrival, clearArrival, landArrival, trackedArrival, useTrackedArrival } from "@/state/chat-arrival";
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
    const fresh = ({ task }: Listed) => task.createdInChat && !before.tasks.has(task.id);
    const current = trackedArrival();
    const added = doing.find(fresh) ?? todo.find(fresh);
    const id = added?.task.id ?? current?.id;
    if (!id) return;
    const task = tasks.get(id);
    const placed = doing.some(row => row.task.id === id);
    const phase = task?.rowFacts.runningRuns ? "running" : "created";
    // A snapshot after a disconnect can reintroduce old work. Allow time for assignment after creation.
    const old = !task?.createdAt || (added || current?.phase !== "running") && Math.abs(Date.now() - Date.parse(task.createdAt)) > RECENT;
    const back = !added && (current?.phase === "running" && phase !== "running" || current?.placed && !placed);
    if (old || back || !placed && !todo.some(row => row.task.id === id)) return clearArrival();
    announceArrival(id, phase, placed);
  }, [project, tasks, doing, todo]);

  const arrival = useTrackedArrival();
  const listed = arrival?.placed && doing.find(row => row.task.id === arrival.id);
  const pending = listed && arrival.stage === "pending" ? listed.task : null;
  const expanded = useConversation(state => !!pending && state.expanded);
  useLayoutEffect(() => {
    if (!pending) return;
    const place = card.current?.querySelector<HTMLElement>(open ? `[data-motion-key="${pending.id}"]` : "[data-inbox-doing-toggle]");
    // The whole truncating line, so its ellipsis comes in with the words.
    const title = place?.querySelector<HTMLElement>(open ? "[data-inbox-line-open]" : "[data-arrival-title]");
    if (!place || !title || !pending.createdAt) return landArrival();
    return deliver(place, title, Date.parse(pending.createdAt) + RECENT);
  }, [pending?.id, open, expanded]);
  // The heading keeps the title until the work has started; only then does it leave with the notice.
  const stage = arrival?.phase === "created" && arrival.stage !== "pending" ? "shown" : arrival?.stage;
  return { card, arrival: listed ? { task: listedTask(listed), phase: arrival.phase, stage } : null };
}

/** Where the conversation says the title: its folded line, or the open conversation's foot. */
function spokenTitle() {
  // A closing sheet can outlive its voice while the pill is already back.
  const voice = document.querySelector("[data-coordinator-fold-area]:not([inert]) [data-coordinator-pill]")
    ?? document.querySelector("[data-coordinator-panel]:not([inert])");
  return { title: voice?.querySelector<HTMLElement>("[data-arrival-voice] bdi"), panel: voice?.closest("[data-coordinator-panel]") };
}

/** Carries the title to its place once, as soon as both ends are in sight: after a sheet resize or a list scroll too. */
function deliver(place: HTMLElement, title: HTMLElement, expires: number) {
  const { title: spoken, panel } = spokenTitle();
  if (!spoken) return landArrival();
  const scroll = place.closest("[data-inbox-list-scroll]");
  const ended = new AbortController(), { signal } = ended;
  const check = () => {
    if (signal.aborted) return;
    const from = spoken.getBoundingClientRect(), to = place.getBoundingClientRect(), view = scroll?.getBoundingClientRect();
    // The phone list scrolls behind its header.
    const inset = scroll ? parseFloat(getComputedStyle(scroll).scrollPaddingTop) || 0 : 0;
    const top = Math.max(0, (view?.top ?? 0) + inset);
    const bottom = Math.min(innerHeight, view?.bottom ?? innerHeight, panel?.getBoundingClientRect().top ?? from.top);
    const seen = from.width && to.width && from.top >= 0 && from.bottom <= innerHeight &&
      Math.min(to.bottom, bottom) - Math.max(to.top, top) >= to.height / 2;
    if (!seen) return;
    ended.abort();
    flyInto(spoken, title, () => tint(place, "changed"));
    landArrival();
  };
  const resize = new ResizeObserver(check);
  const sight = new IntersectionObserver(check, { threshold: 0.5 });
  const timer = setTimeout(clearArrival, Math.max(0, expires - Date.now()));
  signal.addEventListener("abort", () => {
    clearTimeout(timer);
    resize.disconnect();
    sight.disconnect();
  });
  for (const node of [spoken, panel, place, scroll]) if (node) resize.observe(node);
  sight.observe(place);
  panel?.addEventListener("transitionend", check, { signal });
  document.addEventListener("scroll", check, { capture: true, signal });
  window.addEventListener("resize", check, { signal });
  check();
  return () => ended.abort();
}

/** The folded heading's line for the task that has just come in: its agent, its title and the word its row says. */
export function HeadingArrival({ arrival: { task, phase, stage } }: {
  arrival: NonNullable<ReturnType<typeof useListArrival>["arrival"]>;
}) {
  const agent = useWorkspaceSelector(data => phase === "running"
    ? data.people.runsByTask.get(task.id)?.find(run => run.state === "running")?.agent : undefined);
  const status = useRowStatus(task);
  return (
    <span data-heading-arrival={stage} className="pointer-events-none flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-xs font-normal">
      {agent && <AgentMark name={agent} className="size-3.5 flex-none" />}
      <bdi data-arrival-title className="truncate text-ink">{task.title}</bdi>
      <span className="shrink-0 whitespace-nowrap text-muted">{status?.word}</span>
    </span>
  );
}
