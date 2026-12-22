import { parseTaskId } from "@alpacawork/contract";
import { taskTokens } from "@alpacawork/contract/coordinator";
import type { HomeList } from "@/data/queries";
import type { Task } from "@/data/types";
import { stateSince } from "./tasks";

/** A message as it was sent: its words, the questions it answers and the press it stands for. */
type Words = { ask: string; answers?: readonly { task: string }[]; intent?: { task?: unknown } };

/** The tasks a message is for. */
export type MessageTasks = {
  /** Those whose questions it answers. */
  answered: readonly string[];
  /** Those it answers or acts on: what it hands over. */
  acts: readonly string[];
  /** Those it names at all: the above, its task labels and the numbers in its words. */
  names: readonly string[];
};

/** The one reading of which tasks a message is for, at the press and in the conversation alike. */
export function messageTasks({ ask, answers, intent }: Words): MessageTasks {
  const answered = [...new Set(answers?.map(answer => answer.task))];
  const acts = [...new Set([...answered, ...typeof intent?.task === "string" ? [intent.task] : []])];
  const written = taskTokens(ask, id => ({ id, title: "" })).map(token => token.id);
  return { answered, acts, names: [...new Set([...acts, ...written])].filter(id => parseTaskId(id)) };
}

/** A message the coordinator has not finished with: when it came, and the tasks it is for. */
export type OpenMessage = { id: string; at: string } & MessageTasks;

/** Whether the task has taken what was sent at `at`: its state has moved since, or a question of it was answered. */
const takenSince = (at: string, task: Task) => Date.parse(stateSince(task) ?? "") > Date.parse(at)
  || task.stateLog.some(entry => entry.kind === "answered" && Date.parse(entry.at) > Date.parse(at));

/**
 * What a message on its way says it passes on, and to which tasks yet to take it; nothing when there are none. The task
 * open on screen (`open`) needs no number when it is the only one: an answer to it names no task, and another message to
 * it passes on nothing worth saying beside the work itself.
 */
export function passedOn(message: Words & { at: string }, tasks: ReadonlyMap<string, Task>, open: string | null): { kind: "answer" | "message"; tasks: readonly string[] } | null {
  const { answered, names } = messageTasks(message);
  const pending = (answered.length ? answered : names).filter(id => {
    const task = tasks.get(id);
    return parseTaskId(id)?.kind === "task" && !(task && takenSince(message.at, task));
  });
  if (!pending.length) return null;
  const here = pending.length === 1 && pending[0] === open;
  if (answered.length) return { kind: "answer", tasks: here ? [] : pending };
  return here ? null : { kind: "message", tasks: pending };
}

/** Whether the conversation made the task after the message came. */
const madeSince = (at: string, task: Task) => !!task.createdInChat && !!task.createdAt && Date.parse(task.createdAt) >= Date.parse(at);

/** Whether an open message is for this task: it names it, or the task was made for it. */
export const isSentTo = (task: Task, messages: readonly OpenMessage[]) =>
  messages.some(message => message.names.includes(task.id) || madeSince(message.at, task));

/** One message reaching one task; `made`, the task was made for it. `key` stays the same however often it is read. */
export type Reach = { key: string; message: string; task: string; made: boolean };

/** Which of these tasks the open messages have reached: each message and task once, and a new task only as made. */
export function reachedTasks(messages: readonly OpenMessage[], tasks: Iterable<Task>): Reach[] {
  const latestFirst = [...messages].reverse();
  return [...tasks].flatMap(task => {
    // The latest message that could have asked for it.
    const maker = latestFirst.find(message => madeSince(message.at, task));
    return messages.flatMap((message): Reach[] => {
      const made = message === maker;
      return made || message.names.includes(task.id) ? [{ key: `${made ? "made" : message.id} ${task.id}`, message: message.id, task: task.id, made }] : [];
    });
  });
}

/**
 * The home list while the coordinator still has messages to finish. What a message hands over (a task it creates, or a
 * question or a stop it answers) moves in the server's list only once an agent is asked, seconds later. To the person
 * who sent it the work is already handed over, so it stands first among the work in progress from the start, where it
 * stays once its agent begins. When the messages end without that, or the task has moved on since (it asks something
 * new), it is listed where the server lists it.
 */
export function withHandedOver(home: HomeList, tasks: ReadonlyMap<string, Task>, messages: readonly OpenMessage[]): HomeList {
  if (!messages.length) return home;
  const counts = { ...home.counts };
  const handed: HomeList["rows"][number][] = [], rest: typeof handed = [];
  for (const row of home.rows) {
    const task = tasks.get(row.taskId);
    if (row.section === "done" || !isHandedOver(row, task, messages)) { rest.push(row); continue; }
    handed.push({ ...row, section: "doing" });
    counts[row.section]--;
    counts.doing++;
  }
  return handed.length ? { rows: [...handed, ...rest], counts } : home;
}

/** Whether an open message hands this row's task over, so it no longer waits where the server lists it. */
export function isHandedOver({ section }: Pick<HomeList["rows"][number], "section">, task: Task | undefined, messages: readonly OpenMessage[]): boolean {
  return !!task && messages.some(message => handsOver(message, section, task));
}

// Unlike `takenSince`, an answered question does not end this: the server's list moves the row only once an agent is
// asked, so it stays handed over until the task's state moves.
function handsOver({ at, acts }: OpenMessage, section: HomeList["rows"][number]["section"], task: Task): boolean {
  if (section === "todo") return madeSince(at, task);
  if (section !== "review" && section !== "error") return false;
  return acts.includes(task.id) && Date.parse(stateSince(task) ?? "") <= Date.parse(at);
}
