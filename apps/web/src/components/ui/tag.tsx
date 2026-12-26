import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * A short word beside what it says something about.
 * - no tone: what kind of thing it is (beta, a skill, one an AI added on its own judgment): a small round outline in
 *   muted ink, since it asks nothing of the person.
 * - filled: the same, on a faint grey ground, for a mark that is looked for down a list or a history (what an automation
 *   made, a turn's number). It comes with an icon before its word.
 * - recommended: what is urged on the person who has yet to choose, in the colour of their turn.
 * - ok, ng: a check's verdict on the words it stands by, filled with the verdict's colour.
 * - ok-tint, ng-tint, error-tint, neutral-tint: a verdict or outcome told among other words, on a faint ground of its
 *   colour: taken or passed, sent back or NG, failed, and set aside or to be checked again.
 */
export function Tag({ tone, className, ...props }: ComponentProps<"span"> & { tone?: keyof typeof TONE }) {
  return <span {...props} className={cn("inline-flex flex-none items-center gap-1 px-1.5 text-xs whitespace-nowrap", TONE[tone ?? "kind"], className)} />;
}

const VERDICT = "rounded-control py-0.5 font-semibold text-on-status";
const TINT = "min-h-5 rounded-control font-semibold tabular-nums bg-[color-mix(in_oklab,var(--verdict)_var(--verdict-tag-strength),transparent)] text-[color:color-mix(in_oklab,var(--verdict)_72%,var(--ink))]";
const TONE = {
  kind: "rounded-full border border-line font-normal text-muted",
  filled: "rounded-full border border-tag-line bg-tag-fill font-medium text-muted",
  recommended: "rounded-full border border-turn bg-surface font-normal text-turn",
  ok: `${VERDICT} bg-done`,
  ng: `${VERDICT} bg-(--sent-back)`,
  "ok-tint": `${TINT} [--verdict:var(--done)]`,
  "ng-tint": `${TINT} [--verdict:var(--sent-back)]`,
  "error-tint": `${TINT} [--verdict:var(--error)]`,
  "neutral-tint": `${TINT} [--verdict:var(--soft)]`,
};
