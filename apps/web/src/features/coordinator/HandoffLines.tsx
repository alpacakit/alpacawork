import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { TextMark } from "@/components/ui/text-mark";
import { cn } from "@/lib/utils";
import { followTask } from "./follow-task";
import type { Handoff, HandoffSlip } from "./handoff";

/*
 * Hallmark · component: where an answered message's words went, under its answer (folded: under its first line) · states:
 * handed (History's box, filled, pressed to read what the Task was told) · refused (to be sent again, in the turn's colour;
 * quiet once a later message reached that Task) · none (said at full strength, so it stands out among the quiet handed
 * ones). Every state is a slip, so none of them reads as one more line of the answer: a handed one is filled, one that
 * reached no Task is only outlined, in a line of the screen's own (no see-through). Its words sit midway in it by their
 * capitals and baseline, and its mark stays level with their first line when they wrap. A pressed slip keeps its face on a
 * phone and only its reach grows to a finger's height. Beside a handed slip, apart from it, a plain "open the Task" in ink
 * (hover · focus ring · pressed); in a quiet row it steps back with the slip. Its spoken name holds its words and the Task.
 */
/** A slip: History's box, its mark inset from the words' edge. Filled when handed; outlined when nothing was handed. */
const SLIP = "inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-md bg-well px-2.5 text-xs";
const BARE_SLIP = "inline-flex max-w-full items-center gap-1.5 text-xs group-hover/row:text-ink group-data-lit/row:text-ink";
const OUTLINED = "grid min-h-7 max-w-full grid-cols-[auto_minmax(0,1fr)] content-center items-baseline gap-x-1.5 rounded-md border px-2.5 py-1.5 text-left text-xs";
const MARK = "size-3.5 flex-none";
/** On a phone a press keeps its face and reaches a finger's height (40px) past it; slips stand apart by those reaches. */
const REACH = "relative narrow:before:absolute narrow:before:inset-x-0 narrow:before:-inset-y-1.5 narrow:before:content-['']";
/** An outlined slip's words: boxed to their capitals, its mark centred on the first line's (TextMark), on one baseline. The
 * words reach as far under their last baseline as the mark stands over their first capitals, so wrapped words sit midway
 * too. */
const Outlined = ({ mark, children }: { mark: ReactNode; children: ReactNode }) =>
  <><TextMark>{mark}</TextMark><span className="min-w-0 cap-box pb-[calc((--spacing(3.5)-1cap)/2)]">{children}</span></>;

/** `apart`: under a whole answer, the slips are a block of it, as a paragraph is: they stand off its words by the room
 * between blocks, and the answer's signature stands off them by the same (ANSWER_FOOT), so a slip sits midway between
 * the two rather than on the signature. */
export function HandoffLines({ handoff, quiet, apart = false }: { handoff: Handoff; quiet: boolean; apart?: boolean }) {
  const { t } = useTranslation("ui");
  if (!handoff) return null;
  return <div data-coordinator-handoff className={cn(apart ? "mt-type-block" : "mt-type-close", "flex flex-col items-start gap-1.5 narrow:gap-3")}>
    {handoff.slips.length
      ? handoff.slips.map(slip => slip.handed ? <HandedSlip key={slip.task} slip={slip} quiet={quiet} />
        : <span key={slip.task} data-handoff="refused" className={cn(OUTLINED, slip.resent ? "border-lit-line text-muted" : "border-turn-edge font-medium text-turn")}>
          <Outlined mark={<Icon name="caution" className={MARK} />}>
            {t("coordinatorCard.handoff.refused", { task: slip.task })}{!slip.resent && <> · {t("coordinatorCard.handoff.resend")}</>}</Outlined></span>)
      : <span data-handoff="none" className={cn(OUTLINED, "border-lit-line text-ink")}>
        <Outlined mark={<Icon name="planeOff" className={cn(MARK, "text-muted")} />}>{t("coordinatorCard.handoff.none")}</Outlined></span>}
  </div>;
}

/**
 * The slip itself: that a request (or an answer) was passed on to a Task, which it names. The same slip under the
 * Coordinator's answer in the conversation and at the head of what it passed on in the Task's History, so the one act
 * reads the same in both; it says the word the History row says (a request, or an answer to a question).
 */
/**
 * What a slip says. `own`: it went to the Task being read, in whose History its owner is named by role, as the rows
 * name it, not by a number to be matched against the Task open; elsewhere it names the Task.
 */
const SlipWords = ({ task, answer, own = false }: { task: string; answer?: boolean; own?: boolean }) => {
  const { t } = useTranslation("reader");
  const key = own ? answer ? "turns.slip.ownAnswer" : "turns.slip.ownTo" : answer ? "turns.slip.answer" : "turns.slip.to";
  return <><Icon name="plane" className={MARK} /><span className="min-w-0 cap-box">{t(key, { task })}</span></>;
};
/** `bare`: in a History row, its words and mark alone, with no ground of its own: the row's ground is its ground, so
 * pointing at the row neither hides it nor lights a box in the box. */
export const TaskSlip = ({ task, answer, own, quiet = false, bare = false }: { task: string; answer?: boolean; own?: boolean; quiet?: boolean; bare?: boolean }) =>
  <span data-task-slip className={cn(bare ? BARE_SLIP : SLIP, quiet ? "text-soft" : "text-muted")}><SlipWords task={task} answer={answer} own={own} /></span>;

/** History's slip for one Task, and beside it the way to that Task: the slip opens what the Task was told under itself. */
function HandedSlip({ slip, quiet }: { slip: Extract<HandoffSlip, { handed: true }>; quiet: boolean }) {
  const [open, setOpen] = useState(false);
  const words = <SlipWords task={slip.task} answer={slip.answer} />;
  const tone = quiet ? "text-soft" : "text-muted";
  return <div data-handoff="handed" className="flex w-full flex-col items-start">
    <div className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1.5 narrow:gap-y-3">
      {slip.words
        ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className={cn(SLIP, tone, REACH, "group/row hover:text-ink focus-visible:outline-2 focus-visible:outline-ink")}>
          {words}<DisclosureChevron open={open} /></button>
        : <TaskSlip task={slip.task} answer={slip.answer} quiet={quiet} />}
      <OpenTask task={slip.task} quiet={quiet} />
    </div>
    {slip.words && <DisclosureBody open={open} className="w-full">
      <div className="mt-1 rounded-md bg-well px-3 py-2 text-sm text-ink">
        <MarkdownBody text={slip.words} task={null} variant="note" onFollow={followTask} />
      </div>
    </DisclosureBody>}
  </div>;
}

/**
 * History's slip under the Coordinator's reply: what it passed on of your words to one Task, pressed to read under itself
 * what the Task was told (`children`), as the conversation's slip is. With nothing told kept, it is a slip that does not
 * open. History keeps whether it is `open`, as it does a row's. `own`: it went to the Task being read, which it names
 * by its owner and has no way to; else `onOpen` is the way to the Task it went to.
 */
export function ReplySlip({ task, answer, own, open, onToggle, onOpen, children }: { task: string; answer?: boolean; open: boolean; onToggle: () => void; children?: ReactNode }
  & ({ own: true; onOpen?: undefined } | { own: false; onOpen: () => void })) {
  return <div data-handoff="handed" className="flex w-full flex-col items-start">
    <div className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1.5 narrow:gap-y-3">
      {children
        ? <button type="button" aria-expanded={open} onClick={onToggle}
          className={cn(SLIP, "text-muted", REACH, "hover:text-ink focus-visible:outline-2 focus-visible:outline-ink")}>
          <SlipWords task={task} answer={answer} own={own} /><DisclosureChevron open={open} /></button>
        : <TaskSlip task={task} answer={answer} own={own} />}
      {onOpen && <OpenTask task={task} quiet={false} onOpen={onOpen} />}
    </div>
    {children && <DisclosureBody open={open} className="w-full">
      <div className="mt-1 rounded-md bg-well px-3 py-2 text-sm text-ink">{children}</div>
    </DisclosureBody>}
  </div>;
}

/** The way to the Task a slip went to: a plain word in ink, apart from the slip, so it never reads as part of what was told. */
function OpenTask({ task, quiet, onOpen }: { task: string; quiet: boolean; onOpen?: () => void }) {
  const { t } = useTranslation("ui");
  const name = t("coordinatorCard.handoff.openTaskNamed", { task });
  return <button type="button" data-handoff-open-task onClick={onOpen ?? (() => followTask(task))} aria-label={name} title={name}
    className={cn(REACH, "inline-flex min-h-7 items-center gap-0.5 rounded-md ps-2.5 pe-1.5 text-xs hover:bg-hover hover:text-ink active:bg-press focus-visible:outline-2 focus-visible:outline-ink",
      quiet ? "text-soft" : "text-ink")}>
    {t("coordinatorCard.handoff.openTask")}<Icon name="right" className="size-3" /></button>;
}
