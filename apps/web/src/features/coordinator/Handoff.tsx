import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { cn } from "@/lib/utils";
import { followTask } from "./follow-task";
import type { Handoff, HandoffSlip } from "./handoff";

/*
 * Hallmark · component: where an answered message's words went, under its answer (folded: under its first line) · states:
 * handed (History's slip words, pressed to read what the Task was told) · refused (to be sent again, in the turn's colour;
 * quiet once a later message reached that Task) · none (said plainly, at full strength, so it stands out among the quiet
 * handed ones). Every line shares one height and one inset, so the marks stand in one column, centred on their words;
 * on a phone only what is pressed grows to a finger's height.
 */
const LINE = "inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-md px-2.5 text-xs";
const MARK = "size-3.5 flex-none";

export function HandoffLines({ handoff, quiet }: { handoff: Handoff; quiet: boolean }) {
  const { t } = useTranslation("ui");
  if (!handoff) return null;
  return <div data-coordinator-handoff className="mt-type-close flex flex-col items-start gap-1">
    {handoff.slips.length
      ? handoff.slips.map(slip => slip.handed ? <HandedSlip key={slip.task} slip={slip} quiet={quiet} />
        : <span key={slip.task} data-handoff="refused" className={cn(LINE, slip.resent ? "text-muted" : "font-medium text-turn")}>
          <Icon name="caution" className={MARK} /><span className="min-w-0 cap-box">
            {t("coordinatorCard.handoff.refused", { task: slip.task })}{!slip.resent && <> · {t("coordinatorCard.handoff.resend")}</>}</span></span>)
      : <span data-handoff="none" className={cn(LINE, "text-ink")}><Icon name="planeOff" className={cn(MARK, "text-muted")} /><span className="cap-box">{t("coordinatorCard.handoff.none")}</span></span>}
  </div>;
}

/** History's slip for one Task: pressed, what the Task was told opens under it, with the way to the Task. */
function HandedSlip({ slip, quiet }: { slip: Extract<HandoffSlip, { handed: true }>; quiet: boolean }) {
  const { t } = useTranslation("reader");
  const [open, setOpen] = useState(false);
  const words = <><Icon name="plane" className={MARK} /><span className="min-w-0 cap-box">{t("turns.slip.to", { task: slip.task })}</span></>;
  const tone = quiet ? "text-soft" : "text-muted";
  if (!slip.words) return <span data-handoff="handed" className={cn(LINE, tone)}>{words}</span>;
  return <div data-handoff="handed" className="flex w-full flex-col items-start">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
      className={cn(LINE, tone, "group/row bg-well hover:text-ink focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-10")}>
      {words}<DisclosureChevron open={open} /></button>
    <DisclosureBody open={open} className="w-full">
      <div className="mt-1 rounded-md bg-well px-3 py-2 text-sm text-ink">
        <MarkdownBody text={slip.words} task={null} variant="note" onFollow={followTask} />
        <button type="button" onClick={() => followTask(slip.task)}
          className="mt-type-close inline-flex min-h-7 items-center gap-1 text-xs text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-10">
          {t("reportFeed.row.openTask", { task: slip.task })}<Icon name="right" className="size-3" /></button>
      </div>
    </DisclosureBody>
  </div>;
}
