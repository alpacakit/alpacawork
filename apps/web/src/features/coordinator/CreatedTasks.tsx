import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { TONE, useTaskLook } from "@/components/ui/tone";
import type { CoordinatorTurn } from "@/data/coordinator";
import type { Task } from "@/data/types";
import { sameItems, useWorkspaceSelector } from "@/data/workspace-store";
import { saysRuns } from "@/domain/row-status";
import { listedTask } from "@/features/tree/listed-tasks";
import { useRowStatus } from "@/features/tree/RowStatus";
import { followTask } from "./follow-task";

/*
 * Hallmark · component: the Tasks a message has created so far, under its work line, until its answer's slips
 * (HandoffLines) take their place · states of a row: just created · the list's note (queued, after another, unclear) ·
 * the Task's state, "In progress" in the working colour · hover · focus ring. A row is one line: the plane, the title
 * (cut first), the Task's ID and, at the line's end, how it stands. Pressing it opens the Task. Hover and focus are the
 * work line's: no ground, the quiet marks come up to ink, so the plane stays on that line's edge.
 */
/** `turn`: the message being answered; what was sent into it while it worked (`joined`) is its too. */
export function CreatedTasks({ turn, joined }: { turn: CoordinatorTurn; joined: readonly CoordinatorTurn[] }) {
  const tasks = useWorkspaceSelector(data => {
    const messages = new Set([turn.id, ...joined.map(item => item.id)]);
    return data.tasks.filter(task => task.kind === "task" && task.createdByMessage && messages.has(task.createdByMessage))
      .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
  }, sameItems);
  if (!tasks.length) return null;
  return <div data-created-tasks className="mt-type-close flex flex-col">{tasks.map(task => <CreatedTask key={task.id} task={task} />)}</div>;
}

function CreatedTask({ task: held }: { task: Task }) {
  const { t } = useTranslation("ui");
  // Said as its row in the home list says it, which goes by the section the server lists it in.
  const row = useWorkspaceSelector(data => data.info.home.find(row => row.taskId === held.id));
  const task = listedTask({ task: held, row: row ?? null });
  const status = useRowStatus(task);
  const look = useTaskLook(task);
  // What the list notes of a Task that is not simply at work (queued, after another, unclear) comes first. Else a Task
  // the list would call not started has just been created, and any other says its state.
  const note = saysRuns(task) && !(status?.kind === "work" && status.empty === "running") ? status?.word : null;
  const [word, tone] = note ? [note, TONE.plain]
    : look.tone === "todo" ? [t("coordinatorCard.created"), TONE.quiet] : [look.word, TONE[look.tone]];
  return <button type="button" data-created-task={task.id} title={t("coordinatorCard.handoff.openTaskNamed", { task: task.id })}
    onClick={() => followTask(task.id)}
    className="group/created flex min-h-7 w-full min-w-0 animate-rise cursor-pointer items-center gap-1.5 rounded-sm text-start text-xs outline-none focus-visible:outline-2 focus-visible:outline-ring narrow:min-h-10">
    <Icon name="plane" className="size-3.5 flex-none text-muted group-hover/created:text-ink" />
    <bdi className="min-w-0 cap-truncate text-ink">{task.title}</bdi>
    <span className="flex-none cap-box text-muted group-hover/created:text-ink">{task.id}</span>
    <span className={`ms-auto flex-none cap-box ${tone}`}>{word}</span>
  </button>;
}
