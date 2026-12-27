import { memo, useCallback, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { TextMark } from "@/components/ui/text-mark";
import { useRowsMove } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { followTask, makeRoomForTarget } from "./follow-task";
import { changeLink } from "./open-change";
import { ChangeSummary } from "./ChangeSummary";
import { changeSlip } from "./change-slip";
import { hasSnapshot, slipKey, toldSlip, type Handoff, type HandoffSlip } from "./handoff";

/*
 * Hallmark · component: where a message's words went, from the first it sends while at work until long after its answer
 * (folded: under its first line) · states: at work (the plane in the working colour, gliding until the answer comes) ·
 * handed (filled, opens when there is a receipt to read) · refused (to be sent again, in the turn's colour;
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
    "grid grid-cols-[minmax(0,1fr)_auto] [overflow-wrap:anywhere] gap-x-2 gap-y-1.5 narrow:gap-y-3 narrow:gap-x-1")}>
    {handoff.slips.length
      ? handoff.slips.map(slip => slip.handed ? <HandedSlip key={slipKey(slip)} slip={slip} live={live} />
        : <span key={slip.task} data-moving-row={slip.task} data-handoff="refused" className={cn(OUTLINED, WHOLE, slip.resent ? "border-lit-line text-muted" : "border-turn-edge font-medium text-turn")}>
          <Outlined mark={<Icon name="caution" className={MARK} />}>
            {t("coordinatorCard.handoff.refused", { task: slip.task })}{!slip.resent && <> · {t("coordinatorCard.handoff.resend")}</>}</Outlined></span>)
      : <span data-handoff="none" className={cn(OUTLINED, WHOLE, "border-lit-line text-ink")}>
        <Outlined mark={<Icon name="planeOff" className={cn(MARK, "text-muted")} />}>{t("coordinatorCard.handoff.none")}</Outlined></span>}
  </div>;
}

// Glide the box while a message is being delivered. Chromium restyles every frame on an SVG.
function Plane({ live = false }: { live?: boolean }) {
  return <span className={cn("flex-none transition-colors", live && "text-working motion-safe:animate-plane-glide")}>
    <Icon name="plane" className={cn(MARK, "block")} />
  </span>;
}

/** A History row names its own task by role. */
const SlipWords = ({ task, answer, own = false }: { task: string; answer?: boolean; own?: boolean }) => {
  const { t } = useTranslation("reader");
  const key = own ? answer ? "turns.slip.ownAnswer" : "turns.slip.ownTo" : answer ? "turns.slip.answer" : "turns.slip.to";
  return <><Plane /><span className="min-w-0 cap-box">{t(key, { task })}</span></>;
};
/**
 * A task receipt in History keeps its short label and its own layout.
 * `bare`: in a History row, its words and mark alone, with no ground of its own: the row's ground is its ground, so
 * pointing at the row neither hides it nor lights a box in the box.
 */
export const TaskSlip = ({ task, answer, own, bare = false }: { task: string; answer?: boolean; own?: boolean; bare?: boolean }) =>
  <span data-task-slip className={cn(bare ? BARE_SLIP : SLIP, "text-muted")}><SlipWords task={task} answer={answer} own={own} /></span>;

// Both versions need to respond to changes in the font, translation and available space.
// offsetWidth measures the original text even after a transform.
function measureLabel(label: HTMLSpanElement, apply: (available: number, intrinsic: number) => void) {
  const box = label.parentElement!;
  const fit = () => apply(box.getBoundingClientRect().width, label.offsetWidth);
  fit();
  const observer = new ResizeObserver(fit);
  observer.observe(box);
  observer.observe(label);
  return () => observer.disconnect();
}

// Keep the complete action and ID visible even when the concise translation is too wide.
function fitShortLabel(label: HTMLSpanElement) {
  return measureLabel(label, (available, intrinsic) => {
    const ratio = available / (intrinsic + 0.5);
    label.style.transform = ratio < 1 ? `scaleX(${ratio})` : "";
  });
}

/** One disclosure and one link per destination, even when several messages changed it. */
const HandedSlip = memo(function HandedSlip({ slip, live }: { slip: Extract<HandoffSlip, { handed: true }>; live: boolean }) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation("ui");
  const { t: history } = useTranslation("changes");
  const [compact, setCompact] = useState(false);
  const measure = useCallback((full: HTMLSpanElement) =>
    measureLabel(full, (available) => setCompact(full.getBoundingClientRect().width > available)), []);
  let mark: ReactNode, text: string, short: string, link: ReactNode, body: ReactNode, warning: string | undefined;
  const label = <span className="cap-box">{t("coordinatorCard.handoff.open")}</span>;
  if ("changes" in slip) {
    const lines = slip.changes.map(change => changeSlip(change, t, history));
    const last = lines.at(-1)!;
    const destination = changeLink(last.change);
    warning = [...new Set(lines.map(line => line.warning).filter(Boolean))].join(" ");
    mark = <Icon name={warning ? "caution" : last.icon} className={cn(MARK, warning && "text-warn")} />;
    const more = lines.length - 1;
    text = more ? `${last.text} · ${history("card.more", { count: more })}` : last.text;
    short = more ? `${last.short} +${more}` : last.short;
    const names = new Set(lines.flatMap(line => [line.text, line.subject]).filter(Boolean));
    const name = [history(destination.label), ...names].join(" · ");
    link = <OpenTarget label={label} name={name} onOpen={() => { makeRoomForTarget(); destination.open(); }} />;
    if (compact || lines.length > 1 || last.subject || hasSnapshot(last.change)) body = <ChangeSummary lines={lines} compact={compact} />;
  } else {
    mark = toldSlip(slip) ? <Plane live={live} /> : <Icon name={slip.did === "created" ? "plus" : "edit"} className={MARK} />;
    text = t(`coordinatorCard.handoff.${slip.did}`, { task: slip.task });
    short = text;
    link = <OpenTask task={slip.task} label={label} onOpen={() => followTask(slip.task)} />;
    if (compact || slip.words) body = <div className="grid gap-1.5">
      {compact && <div className="font-medium">{text}</div>}
      {slip.words && <MarkdownBody text={slip.words} task={null} variant="note" onFollow={followTask} />}
    </div>;
  }
  const say = <>{mark}<span className="relative min-w-0 flex-1 overflow-x-clip">
    <span ref={measure} className={cn("block w-max cap-box", compact && "invisible absolute")}>{text}</span>
    {compact && <span className="flex justify-end">
      <span ref={fitShortLabel} className="me-auto flex-none origin-right cap-box whitespace-nowrap tracking-tight">{short}</span>
    </span>}
  </span></>;
  return <div data-moving-row={slipKey(slip)} data-handoff="handed"
    className="col-span-full grid grid-cols-subgrid items-center [--touch-room-y:--spacing(1.5)]">
    {body
      ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className={cn(SLIP, "min-w-0 text-muted narrow:gap-1 narrow:px-1", REACH, "group/row hover:text-ink")}>
        {say}<span className="ms-auto flex-none"><DisclosureChevron open={open} /></span></button>
      : <span className={cn(SLIP, "min-w-0 text-muted narrow:gap-1 narrow:px-1")}>{say}</span>}
    {link}
    {warning && <span className="col-span-full mt-1 text-xs text-warn">{warning}</span>}
    {body && <DisclosureBody open={open} className="col-span-full min-w-0">
      <div className="mt-1 rounded-control bg-well px-3 py-2 text-sm text-ink">{body}</div>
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
function OpenTask({ task, label, onOpen }: { task: string; label?: ReactNode; onOpen: () => void }) {
  const { t } = useTranslation("ui");
  return <OpenTarget task label={label ?? t("coordinatorCard.handoff.openTask")} name={t("coordinatorCard.handoff.openTaskNamed", { task })}
    onOpen={onOpen} />;
}

function OpenTarget({ label, name, onOpen, task }: { label: ReactNode; name: string; onOpen: () => void; task?: boolean }) {
  return <button type="button" data-handoff-open-task={task} onClick={onOpen} aria-label={name} title={name}
    className={cn(REACH, "whitespace-nowrap inline-flex min-h-7 items-center gap-0.5 text-balance justify-self-start text-start rounded-control ps-2 pe-1.5 narrow:px-1 text-xs hover:bg-hover hover:text-ink active:bg-press text-ink")}>
    {label}<Icon name="right" className="size-3 flex-none" /></button>;
}
