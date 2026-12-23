import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { TONE, useTaskLook, type Tone } from "@/components/ui/tone";
import type { Task } from "@/data/types";
import { useReferenceTask, useTask } from "@/data/queries";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { saysRuns } from "@/domain/row-status";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { listedTask } from "@/features/tree/listed-tasks";
import { useRowStatus } from "@/features/tree/RowStatus";
import { cn } from "@/lib/utils";
import { useRowsMove } from "@/lib/motion";
import { useSeen } from "@/lib/use-seen";
import { followTask } from "./follow-task";
import type { Handoff, HandoffSlip } from "./handoff";

/*
 * Hallmark · component: the Tasks a message's words went to, one outlined list from the first Task it writes on until long
 * after its answer (folded: under its first line) · states of a row: created · at work (the plane glides until the
 * answer comes) · the list's note (queued, after another, unclear) · the Task's state · not accepted (to be sent again,
 * in the turn's colour; quiet once a later message reached that Task) · states of the list: rows · no Task · hover ·
 * focus ring · unfolded. Its columns are one grid's, so the IDs, titles and states of every row line up: the plane, the
 * Task's ID, its title (cut first), how it stands, and ⌄ for what it was told. The states' column is as wide as the
 * widest of USUAL from the start, so a title is not cut anew as its Task goes from one to the next. The plane takes the
 * state's colour. A press on a row opens the Task; one on its ⌄ unfolds the words under it, inside the outline.
 */
const LIST = "grid grid-cols-[auto_auto_minmax(0,1fr)_auto_--spacing(8.5)] overflow-clip rounded-control outline-1 -outline-offset-1 outline-lit-line text-xs narrow:grid-cols-[auto_auto_minmax(0,1fr)_auto_--spacing(11)]";
const ROW = "col-span-full grid grid-cols-subgrid border-line not-first:border-t";
const PRESS = "group/row min-h-8.5 cursor-pointer items-center focus-inset hover:bg-hover active:bg-press narrow:min-h-11";
const MARK = "size-3.5 flex-none";
/** What stands under a row starts where its ID does: past the row's edge, the plane and the room after it. */
const UNDER = "col-span-full ps-8 pe-3";
/** What a row says from the making of its Task until the Task is at work. */
const USUAL = ["ui:coordinatorCard.created", "tree:status.requesting", "tree:status.queued", "tree:status.running"] as const;

/** `live`: the message is still at work. `apart`: under a whole answer the list is a block of it, as a paragraph is, and
 * the answer's signature keeps the same room from it (ANSWER_FOOT). */
export function HandoffList({ handoff, live = false, apart = false, ref }: { handoff: NonNullable<Handoff>; live?: boolean; apart?: boolean; ref?: Ref<HTMLDivElement> }) {
  const { t } = useTranslation(["ui", "tree"]);
  const list = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => list.current!, []);
  useRowsMove(list, handoff.slips.map(slip => slip.task).join());
  return <div ref={list} data-coordinator-handoff data-fold-surface="" className={cn(LIST, apart ? "mt-type-block" : "mt-type-close", live && "animate-rise")}>
    {handoff.slips.length ? handoff.slips.map(slip => <HandoffRow key={slip.task} slip={slip} live={live} />)
      : <div data-handoff="none" className="col-span-full flex min-h-8.5 items-center gap-1.5 px-3 text-muted narrow:min-h-11">
        <Icon name="planeOff" className={MARK} /><span className="cap-box">{t("coordinatorCard.handoff.none")}</span></div>}
    {!!handoff.slips.length && <span aria-hidden className="invisible col-start-4 ms-3 h-0 whitespace-nowrap">{USUAL.map(key => <span key={key} className="block">{t(key)}</span>)}</span>}
  </div>;
}

function HandoffRow({ slip, live }: { slip: HandoffSlip; live: boolean }) {
  const { t } = useTranslation("ui");
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLDivElement>(null), seen = useSeen(row);
  // A Task the list no longer holds (done long ago) is read by its ID, once its row is looked at.
  const held = useTask(slip.task), { task: read } = useReferenceTask(slip.task, seen && !held);
  const task = held ?? read;
  const words = slip.handed ? slip.words : undefined;
  const kind = slip.handed && slip.answer ? "answer" : "request";
  const told = t(`coordinatorCard.handoff.${kind}Named`, { task: slip.task });
  return <div ref={row} data-moving-row={slip.task} data-handoff={slip.handed ? "handed" : "refused"} data-handoff-live={live ? slip.task : undefined}
    className={ROW}>
    <button type="button" data-handoff-open-task title={t("coordinatorCard.handoff.openTaskNamed", { task: slip.task })} onClick={() => followTask(slip.task)}
      className={cn(PRESS, "col-span-4 grid grid-cols-subgrid ps-3 text-start", !words && "col-span-full")}>
      {!slip.handed ? <Said id={slip.task} title={task?.title} icon="caution" tone={slip.resent ? "quiet" : "turn"} word={t("coordinatorCard.handoff.unsent")} />
        : task ? <TaskSaid task={task} live={live} />
        : <Said id={slip.task} icon="plane" tone="quiet" />}
    </button>
    {words && <button type="button" aria-expanded={open} aria-label={told} title={told} onClick={() => setOpen(!open)}
      className={cn(PRESS, "flex animate-fade justify-center")}><DisclosureChevron open={open} /></button>}
    {!slip.handed && <p className={cn(UNDER, "m-0 pb-3", slip.resent ? "text-muted" : "text-turn")}>
      {t(slip.resent ? "coordinatorCard.handoff.refused" : "coordinatorCard.handoff.refusedResend")}</p>}
    {words && <DisclosureBody open={open} className="col-span-full">
      <div className={cn(UNDER, "pt-0.5 pb-3")}>
        <p className="m-0 text-muted">{t(`coordinatorCard.handoff.${kind}`)}</p>
        <div className="text-sm text-ink"><MarkdownBody text={words} task={null} variant="note" onFollow={followTask} /></div>
      </div>
    </DisclosureBody>}
  </div>;
}

/** A Task as its row in the home list says it, which goes by the section the server lists it in. */
function TaskSaid({ task: held, live }: { task: Task; live: boolean }) {
  const { t } = useTranslation("ui");
  const listed = useWorkspaceSelector(data => data.info.home.find(row => row.taskId === held.id));
  const task = listedTask({ task: held, row: listed ?? null });
  const status = useRowStatus(task), look = useTaskLook(task);
  // What the list notes of a Task that is not simply at work (queued, after another, unclear) comes first. Else a Task
  // the list would call not started has just been created, or is at work already where its Run is (the Task's state
  // follows a moment later); any other says its state.
  const running = status?.kind === "work" && status.empty === "running", note = saysRuns(task) && !running ? status?.word : null;
  const [word, tone]: [string, Tone] = note ? [note, "plain"] : look.tone !== "todo" ? [look.word, look.tone]
    : running ? [status.word, "working"] : [t("coordinatorCard.created"), "quiet"];
  return <Said id={task.id} title={task.title} icon="plane" tone={tone} word={word} gliding={live && tone === "working"} />;
}

function Said({ id, title, icon, tone, word, gliding = false }: { id: string; title?: string; icon: "plane" | "caution"; tone: Tone; word?: string; gliding?: boolean }) {
  return <>
    {/* The box glides, not the SVG: Chromium restyles an SVG's every frame. */}
    <span className={cn("block", TONE[tone], gliding && "motion-safe:animate-plane-glide")}><Icon name={icon} className={cn(MARK, "block")} /></span>
    <span className="ms-1.5 cap-box tabular-nums text-muted">{id}</span>
    <bdi className="ms-2 min-w-0 cap-truncate text-ink">{title}</bdi>
    <span key={word} className={cn("ms-3 animate-fade cap-box text-end whitespace-nowrap", TONE[tone])}>{word}</span>
  </>;
}
