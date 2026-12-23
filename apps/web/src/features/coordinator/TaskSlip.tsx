import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { cn } from "@/lib/utils";

/** A slip: History's filled box, its mark inset from the words' edge. */
const SLIP = "inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-control bg-well px-2 text-xs";
const BARE_SLIP = "inline-flex max-w-full items-center gap-1.5 text-xs";
const MARK = "size-3.5 flex-none";
/** A finger's press reaches past a slip's face, as far as halfway to the next slip (--touch-room-y). */
const REACH = "touch-target-y";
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
export const TaskSlip = ({ task, answer, own, bare = false }: { task: string; answer?: boolean; own?: boolean; bare?: boolean }) =>
  <span data-task-slip className={cn(bare ? BARE_SLIP : SLIP, "text-muted")}><SlipWords task={task} answer={answer} own={own} /></span>;

/**
 * History's slip under the Coordinator's reply: what it passed on of your words to one Task, pressed to read under itself
 * what the Task was told (`children`), as a row of the conversation's list is (HandoffList). With nothing told kept, it is a slip that does not
 * open. History keeps whether it is `open`, as it does a row's. `own`: it went to the Task being read, which it names
 * by its owner and has no way to; else `onOpen` is the way to the Task it went to.
 */
export function ReplySlip({ task, answer, own, open, onToggle, onOpen, children }: { task: string; answer?: boolean; open: boolean; onToggle: () => void; children?: ReactNode }
  & ({ own: true; onOpen?: undefined } | { own: false; onOpen: () => void })) {
  return <div data-handoff="handed" className="flex w-full flex-col items-start">
    <div className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1.5 [--touch-room-y:--spacing(1.5)] narrow:gap-y-3">
      {children
        ? <button type="button" aria-expanded={open} onClick={onToggle}
          className={cn(SLIP, "text-muted", REACH, "hover:text-ink")}>
          <SlipWords task={task} answer={answer} own={own} /><DisclosureChevron open={open} /></button>
        : <TaskSlip task={task} answer={answer} own={own} />}
      {onOpen && <OpenTask task={task} onOpen={onOpen} />}
    </div>
    {children && <DisclosureBody open={open} className="w-full">
      <div className="mt-1 rounded-control bg-well px-3 py-2 text-sm text-ink">{children}</div>
    </DisclosureBody>}
  </div>;
}

/** The way to the Task a slip went to: a plain word in ink, apart from the slip, so it never reads as part of what was told. */
function OpenTask({ task, onOpen }: { task: string; onOpen: () => void }) {
  const { t } = useTranslation("ui");
  const name = t("coordinatorCard.handoff.openTaskNamed", { task });
  return <button type="button" data-handoff-open-task onClick={onOpen} aria-label={name} title={name}
    className={cn(REACH, "inline-flex min-h-7 items-center gap-0.5 rounded-control ps-2 pe-1.5 text-xs hover:bg-hover hover:text-ink active:bg-press text-ink")}>
    {t("coordinatorCard.handoff.openTask")}<Icon name="right" className="size-3" /></button>;
}
