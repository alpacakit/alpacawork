import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { userTurn, type Ball, type HOME_SECTIONS } from "@alpacawork/contract";
import type { Task, TaskState } from "@/data/types";
import { taskSetup } from "@/domain/lead";
import type { IconName } from "./icon";

/**
 * The one place that says what a colour means. Each meaning the screen says by colour is one token in styles.css,
 * named for the meaning, in light and dark. This file gives a task's state and ball their meaning, icon and word, and
 * the class for each meaning; a screen takes its colour from here, or by a token's own class where the meaning is fixed
 * (`text-warn` on a read that failed), never by a value.
 *
 *   turn     Your turn: the task's ball is yours (the server's ball, read by userTurn)
 *   working  Working: someone is at work on it right now (and the time worked while they are)
 *   done     Done
 *   stopped  Stop (a task stopped by hand)
 *   error    Error: a run that ended in one, a stretch that is stuck
 *   todo     Not started
 *   quiet    held, a review that is not yet your turn, and what is said in passing
 *   aside    what a line says under its title (a list row's id, words and time), a step under the title in either theme
 *   plain    ink
 *
 * The accent is not a state (styles/tokens.css says what it stands for): the app's own sending, requesting, loading and
 * updating are in it, not in `working`. A link inside a sentence is `inline-link`.
 *
 * Tokens with a fixed meaning, used by class: `new` not yet read or newly arrived, `warn` Warning (a read, a save or a
 * setting that failed), `scrim` under a dialog.
 */
export type Tone = "turn" | "working" | "done" | "stopped" | "error" | "todo" | "quiet" | "aside" | "plain";

/** Text classes; SVG lines and marks take the same colour through `currentColor`. */
export const TONE: Record<Tone, string> = {
  turn: "text-turn", working: "text-working", done: "text-done", stopped: "text-stopped", error: "text-error",
  todo: "text-todo", quiet: "text-muted", aside: "text-aside", plain: "text-ink",
};

/** What became of a thing: it was added, removed or changed. Said by colour the same way wherever it is, as words or as a mark. */
export const CHANGE_INK = { added: "text-done", removed: "text-error", changed: "text-accent" } as const;
export const CHANGE_FILL = { added: "bg-done", removed: "bg-error", changed: "bg-accent" } as const;

const STATE_TONE = { todo: "todo", doing: "working", error: "error", waiting: "quiet", held: "quiet", done: "done", stopped: "stopped" } as const satisfies Record<TaskState, Tone>;

/** The turn a task's look says: a hold or a failure keeps its own state, whoever's turn it is. */
const visibleTurn = (state: TaskState, ball: Ball | null) => state === "held" || state === "error" ? null : userTurn(ball);

/** Whether the task asks the user a question, shown over working/review states. */
const asksUser = (turn: ReturnType<typeof visibleTurn>) => turn?.reason === "question";

/**
 * A state's meaning and icon: what a choice of state or a time band's end says, and what a Task's look builds on
 * (taskLook; a Task is drawn by that, never by its state alone). A failure keeps its error colour and icon; other user
 * turns take the turn colour. A wait is for a review, said by its icon, and a question asked of you by its own. A held
 * turn is still yours but set aside, so it is said in grey (and under `data-held`, its turn colour is grey too).
 */
export function stateLook(state: TaskState, ball: Ball | null = null): { tone: Tone; icon: IconName } {
  const turn = visibleTurn(state, ball);
  return { tone: turn !== null ? "turn" : STATE_TONE[state], icon: asksUser(turn) ? "question" : state === "waiting" ? "review" : state };
}

/** A state's meaning, icon and word together; `turn` marks what waits on the reader. */
export function useStateLook(state: TaskState, ball: Ball | null = null) {
  const { t } = useTranslation("ui");
  const look = stateLook(state, ball);
  return { ...look, word: asksUser(visibleTurn(state, ball)) ? t("turn.question") : stateWord(state, t), turn: look.tone === "turn" };
}

export function stateWord(state: TaskState, t: TFunction<"ui">): string {
  switch (state) {
    case "todo": return t("ui:state.todo");
    case "doing": return t("ui:state.doing");
    case "error": return t("ui:state.error");
    case "waiting": return t("ui:state.waitingReview");
    case "held": return t("ui:state.held");
    case "done": return t("ui:state.done");
    case "stopped": return t("ui:state.stopped");
  }
}

/**
 * What a Task's position (the server's taskPosition, the home list's section for it as a top row) says over its state:
 * Waiting is a pause, and Error says the error even on a Task whose state is still Working. Working says working even on a
 * Task that has reported, while the Run that reported still runs. The other positions keep the Task's state look.
 */
const POSITION_LOOK: Record<(typeof HOME_SECTIONS)[number], "state" | "error" | "pause" | "doing"> =
  { doing: "doing", error: "error", review: "state", awaited: "pause", held: "state", todo: "state", done: "state" };

/** What a Task's look reads: its state, its ball and its row facts (null where the screen holds no row for it). */
export type LookTask = Pick<Task, "state" | "ball" | "userQuestionId"> & { rowFacts: Pick<Task["rowFacts"], "position" | "kind"> | null };

/**
 * What a Task is said as, the one rule every screen that draws a Task follows (list, tree, search, labels, start order):
 * a pause, or a state with the ball it shows. A question asked of the user is said as one over the state it came in.
 */
function saidAs(task: LookTask): { pause: true } | { pause: false; state: TaskState; ball: Ball | null } {
  const look = task.rowFacts?.position ? POSITION_LOOK[task.rowFacts.position] : "state";
  if (look === "pause") return { pause: true };
  if (look === "error") return { pause: false, state: "error", ball: null };
  const own = look === "doing" ? "doing" : task.state;
  const state = own !== "held" && task.rowFacts?.kind?.kind === "question" ? "waiting" : own;
  return { pause: false, state, ball: task.ball };
}

const PAUSE = { tone: "quiet", icon: "pause" } as const;

/** A Task's meaning and icon (saidAs). */
export function taskLook(task: LookTask): { tone: Tone; icon: IconName } {
  const setup = taskSetup(task);
  if (setup === "aside") return { tone: "turn", icon: "question" };
  if (setup === "blocking" && task.state !== "error") return { tone: "turn", icon: "caution" };
  const said = saidAs(task);
  return said.pause ? PAUSE : stateLook(said.state, said.ball);
}

/**
 * A Task's meaning, icon and word (saidAs); `turn` marks what waits on the reader, and `stated` that its word is its own
 * state's (not a pause, an error over its state, or a question), so words made from that state agree with it.
 */
export function useTaskLook(task: LookTask) {
  const said = saidAs(task);
  const own = useStateLook(said.pause ? "doing" : said.state, said.pause ? null : said.ball);
  const { t } = useTranslation("tree");
  const setup = taskSetup(task);
  if (setup && task.state !== "error") return { ...taskLook(task), word: t(setup === "aside" ? "ui:turn.question" : "status.turn.noProfile"), turn: true, stated: false };
  const stated = !said.pause && said.state === task.state && !asksUser(visibleTurn(said.state, said.ball));
  return said.pause ? { ...own, ...PAUSE, word: t("home.awaited"), turn: false, stated } : { ...own, stated };
}
