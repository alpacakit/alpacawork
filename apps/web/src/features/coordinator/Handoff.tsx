import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { cn } from "@/lib/utils";
import { followTask } from "./follow-task";
import type { Handoff, HandoffSlip } from "./handoff";

/*
 * Hallmark · component: where an answered message's words went, under its answer (folded: under its first line) · states:
 * handed (History's slip, filled, pressed to read what the Task was told) · refused (to be sent again, in the turn's colour;
 * quiet once a later message reached that Task) · none (said at full strength, so it stands out among the quiet handed
 * ones). Every state is a slip, so none of them reads as one more line of the answer: a handed one is filled, one that
 * reached no Task is only outlined. Only a pressed slip grows to a finger's height on a phone; an outlined one's mark
 * stays level with its first line when its words wrap. Beside a handed slip, apart from it, a plain "open the Task" in ink
 * (hover · focus ring · pressed); in a quiet row it steps back with the slip. Its spoken name holds its words and the Task.
 */
/** A slip: History's box, its mark inset from the words' edge. Filled when handed; outlined when nothing was handed. */
const SLIP = "inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-md bg-well px-2.5 text-xs";
const OUTLINED = "flex min-h-7 max-w-full items-start gap-1.5 rounded-md px-2.5 py-1 text-left text-xs outline -outline-offset-1";
const MARK = "size-3.5 flex-none";
/** An outlined slip's mark stands on its first line when the words wrap (a phone). */
const FirstLine = ({ children }: { children: ReactNode }) => <span className="flex h-lh flex-none items-center">{children}</span>;

/** `apart`: under a whole answer, it stands off the answer's words, nearer the answer's signature under it. */
export function HandoffLines({ handoff, quiet, apart = false }: { handoff: Handoff; quiet: boolean; apart?: boolean }) {
  const { t } = useTranslation("ui");
  if (!handoff) return null;
  return <div data-coordinator-handoff className={cn(apart ? "mt-type-section" : "mt-type-close", "flex flex-col items-start gap-1.5")}>
    {handoff.slips.length
      ? handoff.slips.map(slip => slip.handed ? <HandedSlip key={slip.task} slip={slip} quiet={quiet} />
        : <span key={slip.task} data-handoff="refused" className={cn(OUTLINED, slip.resent ? "text-muted outline-muted/55" : "font-medium text-turn outline-turn/45")}>
          <FirstLine><Icon name="caution" className={MARK} /></FirstLine><span className="min-w-0">
            {t("coordinatorCard.handoff.refused", { task: slip.task })}{!slip.resent && <> · {t("coordinatorCard.handoff.resend")}</>}</span></span>)
      : <span data-handoff="none" className={cn(OUTLINED, "text-ink outline-muted/55")}><FirstLine><Icon name="planeOff" className={cn(MARK, "text-muted")} /></FirstLine><span className="min-w-0">{t("coordinatorCard.handoff.none")}</span></span>}
  </div>;
}

/** History's slip for one Task, and beside it the way to that Task: the slip opens what the Task was told under itself. */
function HandedSlip({ slip, quiet }: { slip: Extract<HandoffSlip, { handed: true }>; quiet: boolean }) {
  const { t } = useTranslation("reader");
  const [open, setOpen] = useState(false);
  const words = <><Icon name="plane" className={MARK} /><span className="min-w-0 cap-box">{t("turns.slip.to", { task: slip.task })}</span></>;
  const tone = quiet ? "text-soft" : "text-muted";
  return <div data-handoff="handed" className="flex w-full flex-col items-start">
    <div className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5">
      {slip.words
        ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className={cn(SLIP, tone, "group/row hover:text-ink focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-10")}>
          {words}<DisclosureChevron open={open} /></button>
        : <span className={cn(SLIP, tone)}>{words}</span>}
      <OpenTask task={slip.task} quiet={quiet} />
    </div>
    {slip.words && <DisclosureBody open={open} className="w-full">
      <div className="mt-1 rounded-md bg-well px-3 py-2 text-sm text-ink">
        <MarkdownBody text={slip.words} task={null} variant="note" onFollow={followTask} />
      </div>
    </DisclosureBody>}
  </div>;
}

/** The way to the Task a slip went to: a plain word in ink, apart from the slip, so it never reads as part of what was told. */
function OpenTask({ task, quiet }: { task: string; quiet: boolean }) {
  const { t } = useTranslation("ui");
  const name = t("coordinatorCard.handoff.openTaskNamed", { task });
  return <button type="button" data-handoff-open-task onClick={() => followTask(task)} aria-label={name} title={name}
    className={cn("inline-flex min-h-7 items-center gap-0.5 rounded-md ps-2.5 pe-1.5 text-xs hover:bg-hover hover:text-ink active:bg-press focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-10",
      quiet ? "text-soft" : "text-ink")}>
    {t("coordinatorCard.handoff.openTask")}<Icon name="right" className="size-3" /></button>;
}
