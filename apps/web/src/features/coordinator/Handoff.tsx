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
 * handed (History's slip words, pressed to read what the Task was told) · refused (to be sent again, in the turn's colour;
 * quiet once a later message reached that Task) · none (said plainly, at full strength, so it stands out among the quiet
 * handed ones). A slip is History's box, its words centred in it, and only it grows to a finger's height on a phone; a
 * plain line starts on the words' edge, one line high, its mark level with its first line.
 */
/** A slip pressed: History's box, its mark inset from the words' edge. A line said plainly starts on the words' edge. */
const SLIP = "inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-md bg-well px-2.5 text-xs";
const PLAIN = "flex max-w-full items-start gap-1.5 text-left text-xs";
const MARK = "size-3.5 flex-none";
/** A plain line's mark stands on its first line when the words wrap (a phone). */
const FirstLine = ({ children }: { children: ReactNode }) => <span className="flex h-lh flex-none items-center">{children}</span>;

export function HandoffLines({ handoff, quiet }: { handoff: Handoff; quiet: boolean }) {
  const { t } = useTranslation("ui");
  if (!handoff) return null;
  return <div data-coordinator-handoff className="mt-type-close flex flex-col items-start gap-1">
    {handoff.slips.length
      ? handoff.slips.map(slip => slip.handed ? <HandedSlip key={slip.task} slip={slip} quiet={quiet} />
        : <span key={slip.task} data-handoff="refused" className={cn(PLAIN, slip.resent ? "text-muted" : "font-medium text-turn")}>
          <FirstLine><Icon name="caution" className={MARK} /></FirstLine><span className="min-w-0">
            {t("coordinatorCard.handoff.refused", { task: slip.task })}{!slip.resent && <> · {t("coordinatorCard.handoff.resend")}</>}</span></span>)
      : <span data-handoff="none" className={cn(PLAIN, "text-ink")}><FirstLine><Icon name="planeOff" className={cn(MARK, "text-muted")} /></FirstLine><span className="min-w-0">{t("coordinatorCard.handoff.none")}</span></span>}
  </div>;
}

/** History's slip for one Task: pressed, what the Task was told opens under it, with the way to the Task. */
function HandedSlip({ slip, quiet }: { slip: Extract<HandoffSlip, { handed: true }>; quiet: boolean }) {
  const { t } = useTranslation("reader");
  const [open, setOpen] = useState(false);
  const words = <><Icon name="plane" className={MARK} /><span className="min-w-0 cap-box">{t("turns.slip.to", { task: slip.task })}</span></>;
  const tone = quiet ? "text-soft" : "text-muted";
  if (!slip.words) return <span data-handoff="handed" className={cn(SLIP, tone)}>{words}</span>;
  return <div data-handoff="handed" className="flex w-full flex-col items-start">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
      className={cn(SLIP, tone, "group/row hover:text-ink focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-10")}>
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
