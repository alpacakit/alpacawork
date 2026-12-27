import { memo, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { TextMark } from "@/components/ui/text-mark";
import { useRowsMove } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { followTask, makeRoomForTarget } from "./follow-task";
import { changeLink } from "./open-change";
import { changeSlip } from "./change-slip";
import { slipKey, toldSlip, type Handoff, type HandoffSlip } from "./handoff";

/*
 * Hallmark · component: where a message's words went, from the first it sends while at work until long after its answer
 * (folded: under its first line) · states: at work (the plane in the working colour, gliding until the answer comes) ·
 * handed (History's box, filled, pressed to read what the Task was told) · created or changed and told nothing (the same box) · refused (to be sent again, in the turn's colour;
 * quiet once a later message reached that Task) · none. Every state is a slip, so none of them reads as one more line of
 * the answer: a handed one is filled, one that reached no Task is only outlined, in a line of the screen's own (no
 * see-through). Its words sit midway in it by their capitals and baseline, and its mark stays level with their first line
 * when they wrap. A pressed slip keeps its face on a phone and only its reach grows to a finger's height. Beside a handed
 * slip, apart from it, a plain link in ink (hover · focus ring · pressed). Slips and these stand in two
 * columns, so one slip's width moves no other's.
 */
/** A slip: History's box, its mark inset from the words' edge. Filled when handed; outlined when nothing was handed. */
const SLIP = "inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-control bg-well px-2 py-1.5 text-start text-xs";
const BARE_SLIP = "inline-flex max-w-full items-center gap-1.5 text-xs";
const OUTLINED = "grid min-h-7 max-w-full grid-cols-[auto_minmax(0,1fr)] content-center items-baseline gap-x-1.5 rounded-control border px-2 py-1.5 text-left text-xs";
const MARK = "size-3.5 flex-none";
/** A slip with no target to open beside it: across both columns, as wide as its words. */
const WHOLE = "col-span-full justify-self-start";
/** A finger's press reaches past a slip's face, as far as halfway to the next slip (--touch-room-y). */
const REACH = "touch-target-y";
/** An outlined slip's words: boxed to their capitals, its mark centred on the first line's (TextMark), on one baseline. The
 * words reach as far under their last baseline as the mark stands over their first capitals, so wrapped words sit midway
 * too. */
const Outlined = ({ mark, children }: { mark: ReactNode; children: ReactNode }) =>
  <><TextMark>{mark}</TextMark><span className="min-w-0 cap-box pb-[calc((--spacing(3.5)-1cap)/2)]">{children}</span></>;

/** `live`: the message is still at work. `apart`: under a whole answer, the slips are a block of it, as a paragraph is:
 * they stand off its words by the room between blocks, and the answer's signature stands off them by the same
 * (REPLY_FOOT), so a slip sits midway between the two rather than on the signature. */
export function HandoffLines({ handoff, live = false, apart = false, ref }: { handoff: NonNullable<Handoff>; live?: boolean; apart?: boolean; ref?: Ref<HTMLDivElement> }) {
  const { t } = useTranslation("ui");
  const list = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => list.current!, []);
  useRowsMove(list, handoff.slips.map(slipKey).join());
  return <div ref={list} data-coordinator-handoff className={cn(apart ? "mt-type-block" : "mt-type-close", live && "animate-rise",
    "grid grid-cols-[fit-content(60%)_1fr] narrow:grid-cols-[fit-content(55%)_1fr] [overflow-wrap:anywhere] gap-x-2 gap-y-1.5 narrow:gap-y-3")}>
    {handoff.slips.length
      ? handoff.slips.map(slip => slip.handed ? <HandedSlip key={slipKey(slip)} slip={slip} live={live} />
        : <span key={slip.task} data-moving-row={slip.task} data-handoff="refused" className={cn(OUTLINED, WHOLE, slip.resent ? "border-lit-line text-muted" : "border-turn-edge font-medium text-turn")}>
          <Outlined mark={<Icon name="caution" className={MARK} />}>
            {t("coordinatorCard.handoff.refused", { task: slip.task })}{!slip.resent && <> · {t("coordinatorCard.handoff.resend")}</>}</Outlined></span>)
      : <span data-handoff="none" className={cn(OUTLINED, WHOLE, "border-lit-line text-ink")}>
        <Outlined mark={<Icon name="planeOff" className={cn(MARK, "text-muted")} />}>{t("coordinatorCard.handoff.none")}</Outlined></span>}
  </div>;
}

/**
 * What a slip says. `own`: it went to the Task being read, in whose History its owner is named by role, as the rows
 * name it, not by a number to be matched against the Task open; elsewhere it names the Task.
 */
const SlipWords = ({ task, answer, own = false, live = false }: { task: string; answer?: boolean; own?: boolean; live?: boolean }) => {
  const { t } = useTranslation("reader");
  const key = own ? answer ? "turns.slip.ownAnswer" : "turns.slip.ownTo" : answer ? "turns.slip.answer" : "turns.slip.to";
  // The box glides, not the SVG: Chromium restyles an SVG's every frame.
  return <><span className={cn("flex-none transition-colors", live && "text-working motion-safe:animate-plane-glide")}><Icon name="plane" className={cn(MARK, "block")} /></span>
    <span className="min-w-0 cap-box">{t(key, { task })}</span></>;
};
/**
 * The slip itself: that a request (or an answer) was passed on to a Task, which it names. The same slip under the
 * Coordinator's answer in the conversation and at the head of what it passed on in the Task's History, so the one act
 * reads the same in both; it says the word the History row says (a request, or an answer to a question).
 * `bare`: in a History row, its words and mark alone, with no ground of its own: the row's ground is its ground, so
 * pointing at the row neither hides it nor lights a box in the box.
 */
export const TaskSlip = ({ task, answer, own, bare = false }: { task: string; answer?: boolean; own?: boolean; bare?: boolean }) =>
  <span data-task-slip className={cn(bare ? BARE_SLIP : SLIP, "text-muted")}><SlipWords task={task} answer={answer} own={own} /></span>;

/** One row for every destination. Only the words sent to a Task can unfold. */
const HandedSlip = memo(function HandedSlip({ slip, live }: { slip: Extract<HandoffSlip, { handed: true }>; live: boolean }) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation("ui");
  const { t: history } = useTranslation("changes");
  let say: ReactNode, link: ReactNode;
  if ("changes" in slip) {
    const destination = changeLink(slip.changes[0]);
    const label = history(destination.label);
    const lines = slip.changes.map(change => changeSlip(change, t, history));
    const icon = lines.some(line => line.warning) ? "caution" : lines[0]!.icon;
    say = <><Icon name={icon} className={cn(MARK, icon === "caution" && "text-warn")} />
      <span className="min-w-0 cap-box text-balance">{lines.map(({ text, warning }, index) =>
        <span key={index} className="block">{text}{warning && <span className="text-warn">{warning}</span>}</span>)}</span></>;
    const name = [label, ...lines.map(line => line.text)].join(" · ");
    link = <OpenTarget label={label} name={name} onOpen={() => { makeRoomForTarget(); destination.open(); }} />;
  } else {
    say = toldSlip(slip) ? <SlipWords task={slip.task} answer={slip.did === "answer"} live={live} />
      : <><Icon name={slip.did === "created" ? "plus" : "edit"} className={MARK} /><span className="min-w-0 cap-box">{t(slip.did === "created" ? "coordinatorCard.handoff.created" : "coordinatorCard.handoff.changed", { task: slip.task })}</span></>;
    link = <OpenTask task={slip.task} />;
  }
  const words = "words" in slip && slip.words;
  return <div data-moving-row={slipKey(slip)} data-handoff="handed"
    className="col-span-full grid grid-cols-subgrid items-center [--touch-room-y:--spacing(1.5)]">
    {words
      ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className={cn(SLIP, "text-muted", REACH, "group/row hover:text-ink")}>
        {say}<span className="ms-auto"><DisclosureChevron open={open} /></span></button>
      : <span className={cn(SLIP, "text-muted")}>{say}</span>}
    {link}
    {words && <DisclosureBody open={open} className="col-span-full">
      <div className="mt-1 rounded-control bg-well px-3 py-2 text-sm text-ink">
        <MarkdownBody text={words} task={null} variant="note" onFollow={followTask} />
      </div>
    </DisclosureBody>}
  </div>;
});

/**
 * History's slip under the Coordinator's reply: what it passed on of your words to one Task, pressed to read under itself
 * what the Task was told (`children`), as the conversation's slip is. With nothing told kept, it is a slip that does not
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
function OpenTask({ task, onOpen }: { task: string; onOpen?: () => void }) {
  const { t } = useTranslation("ui");
  return <OpenTarget task label={t("coordinatorCard.handoff.openTask")} name={t("coordinatorCard.handoff.openTaskNamed", { task })}
    onOpen={onOpen ?? (() => followTask(task))} />;
}

function OpenTarget({ label, name, onOpen, task }: { label: string; name: string; onOpen: () => void; task?: boolean }) {
  return <button type="button" data-handoff-open-task={task} onClick={onOpen} aria-label={name} title={name}
    className={cn(REACH, task && "whitespace-nowrap", "inline-flex min-h-7 items-center gap-0.5 text-balance justify-self-start text-start rounded-control ps-2 pe-1.5 text-xs hover:bg-hover hover:text-ink active:bg-press text-ink")}>
    {label}<Icon name="right" className="size-3 flex-none" /></button>;
}
