/** How a conversation's context fill is said beside its agent (contract: agent-context). */
import { contextPercent, type ContextView } from "@alpacawork/contract/agent-context";
import type { TaskProjectedViewDTO } from "@alpacawork/contract/control";
import { limitTone, type LimitTone } from "./limits";

export type ContextFigure = {
  /** Percent of the window, when both the fill and the window are known. */
  percent: number | null;
  tone: LimitTone;
  /** No window to measure against (an agent that names none): the ring is drawn open and the figure is the tokens. */
  open: boolean;
  /** The fill is unknown right now (just after a compaction). */
  waiting: boolean;
};

/** How a Task's agents' conversations went (the Task view's `conversations`): counts and the latest changes, oldest first. */
export type TaskConversations = TaskProjectedViewDTO["conversations"];
/** The ring's reading; the same 80% rule as the plan limits. */
export function contextFigure(context: ContextView): ContextFigure {
  const percent = contextPercent(context);
  return { percent, tone: limitTone(percent ?? 0), open: context.windowTokens === null, waiting: context.usedTokens === null };
}

/** The tokens the coordinator resets itself at: the nearer of its two settings (0 is off); null when neither applies. */
export function autoResetAt(auto: { tokens: number; percent: number }, windowTokens: number | null): number | null {
  const points = [auto.tokens, windowTokens === null ? 0 : windowTokens * auto.percent / 100].filter(point => point > 0);
  return points.length ? Math.min(...points) : null;
}
