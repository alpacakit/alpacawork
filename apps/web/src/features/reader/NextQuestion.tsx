import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { TONE } from "@/components/ui/tone";
import type { Task } from "@/data/types";
import { readerHasTask } from "@/data/queries";
import { useWorkspaceStore } from "@/data/workspace-store";
import { readScheduler } from "@/data/read-scheduler";
import { duration, easing, reducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { afterFirstFrame, untilShown } from "./departure";
import { useNarrow, useViewStore } from "@/state/view-store";
import { useGuideEnding } from "@/features/guide/learn";
import { closeReaderStep } from "@/state/history-step";
import { leaveAnsweredCard, moveOn, movingOn, submittedAnswers, takeCompletionAnimation, turnToCard, upNext, useSitting, type Answer, type Departure, type ReaderCard } from "./next-question";

/**
 * Kept once, by the reader: when an operation is admitted here, its card leaves under its stamp and the reader moves to the next
 * question (a step in the browser's history, so Back returns to the answered one and moves nothing again), or, with
 * none left, on the answered card saying so.
 */
export function useMoveOn(waiting: readonly Task[]) {
  const sent = useSitting(state => state.sent);
  const selected = useViewStore(state => state.selected);
  useLayoutEffect(() => {
    if (!sent) return;
    // A reader taken apart before then (turned to the desktop's width) goes on as it goes: the one in its place has
    // another card, and the answered one could not be told from what the person turned to.
    return afterFirstFrame(() => {
      const next = moveOn(waiting.map(task => task.id));
      if (next) { movingOn(next); turnToCard(next); }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sent]);
  useEffect(() => {
    if (useSitting.getState().emptied?.taskId !== selected) leaveAnsweredCard();
  }, [selected]);
}

/** While a card that waits on the user stands, the one an answer would move on to (useMoveOn's rule) is read ahead. */
export function useReadNext(card: ReaderCard | null, waiting: readonly Task[]) {
  const client = useQueryClient();
  const order = useSitting(state => state.order);
  const ids = waiting.map(task => task.id);
  const next = card && ids.includes(card.taskId) ? upNext(order, ids, card.taskId)[0] : undefined;
  useEffect(() => { if (next) readScheduler(client)?.next(next); }, [client, card, next]);
}

/** What a press here opens: a Task's row, or a control that names the Task it goes to. */
const OPENS_TASK = "li[data-row], [data-opens-task]";
/** A pointer passing over rows on its way elsewhere rests on none of them this long. */
const REST_MS = 100;

/** Start a Task's reads before the Reader draws it: when a mouse rests on what opens it, when a button to it is pressed, and when it is opened. */
export function useReaderReads() {
  const client = useQueryClient();
  const workspace = useWorkspaceStore();
  useEffect(() => {
    let rest: ReturnType<typeof setTimeout> | undefined, over: Element | null = null;
    const ahead = (target: Element) => {
      const { row, opensTask = row } = (target as HTMLElement).dataset, { reader, selected } = useViewStore.getState();
      if (!opensTask || reader.open && selected === opensTask || !readerHasTask(client, workspace.getState(), opensTask)) return;
      readScheduler(client)?.ahead(opensTask, !reader.open || reader.pane === "task");
    };
    const settle = () => {
      clearTimeout(rest);
      readScheduler(client)?.passed();
      if (over) rest = setTimeout(ahead, REST_MS, over);
    };
    // Under a pointer that stays, "next" comes to name another Task with each press: the pointer rests on it anew.
    const renamed = new MutationObserver(settle);
    // Nothing hovers before a finger. Its touch on a row may be the start of a scroll, so rows are left out; a control
    // that names the Task it goes to is read as the finger lands on it.
    const point = (event: PointerEvent) => {
      const touch = event.pointerType === "touch";
      const target = event.target instanceof Element ? event.target.closest(touch ? "[data-opens-task]" : OPENS_TASK) : null;
      if (touch) {
        if (target && event.type === "pointerdown") ahead(target);
        return;
      }
      if (target !== over) {
        over = target;
        renamed.disconnect();
        if (target) renamed.observe(target, { attributeFilter: ["data-row", "data-opens-task"] });
        settle();
      }
      if (target && event.type === "pointerdown") ahead(target);
    };
    const listeners = new AbortController(), options = { passive: true, signal: listeners.signal };
    document.addEventListener("pointerover", point, options);
    document.addEventListener("pointerdown", point, options);
    return () => { clearTimeout(rest); renamed.disconnect(); listeners.abort(); };
  }, [client, workspace]);
  useEffect(() => {
    const stop = useViewStore.subscribe((view, before) => {
      const id = view.reader.open ? view.selected : null;
      if (!id) {
        if (before.reader.open) readScheduler(client)?.closed();
        return;
      }
      if (id === before.selected && before.reader.open && view.reader.pane === before.reader.pane) return;
      if (!readerHasTask(client, workspace.getState(), id)) {
        readScheduler(client)?.closed();
        return;
      }
      readScheduler(client)?.opened(id, view.reader.pane === "task");
    });
    return () => { stop(); readScheduler(client)?.closed(); };
  }, [client, workspace]);
}

/**
 * After the last card has flown, the answered card says every question was answered: a ring cut into one
 * piece per answered task fills piece by piece, a tick draws itself inside and the ring settles with a small overshoot;
 * then how many tasks ended with each kind of answer (each task once, by the answer given to it last; together they
 * are the ring's pieces), and Close, which has the focus so Enter closes. It rises once the stamp has gone, as any next card does; the ring starts once this can be seen. With reduced motion nothing in it moves.
 */
/** The completion surface and the region it covers must share this one visibility decision. */
export function useEmptyDeck(taskId: string | undefined) {
  const sitting = useSitting();
  return sitting.emptied?.taskId === taskId ? submittedAnswers(sitting) : null;
}

/** Only whether the deck is empty on this task, for what the completed card covers. */
export const useDeckEmptied = (taskId: string | undefined) =>
  useSitting(state => state.emptied?.taskId === taskId && !!submittedAnswers(state));

export function EmptyDeck({ taskId }: { taskId: string }) {
  const answers = useEmptyDeck(taskId);
  return answers ? <AllAnswered taskId={taskId} answers={answers} /> : null;
}

/** Assistive progress only: pending AI processing never gates submission confirmation. */
export function ReaderOperationStatus() {
  const { t } = useTranslation("reader");
  const sitting = useSitting();
  const pending = Object.values(sitting.departures).filter(each => each.status() === "pending").length;
  return pending ? <span className="sr-only" role="status" aria-live="polite">{t("recovery.pending", { count: pending })}</span> : null;
}

/** Up to this many answers the ring has a piece for each; past it, the ring is whole. */
const PIECES = 24;
const RING = { r: 50, width: 8 };
const ROUND = 2 * Math.PI * RING.r;

function AllAnswered({ taskId, answers }: { taskId: string; answers: Departure[] }) {
  const { t } = useTranslation("reader");
  const ending = useGuideEnding(), narrow = useNarrow();
  const shelf = useSitting(state => state.shelf);
  const pieces = answers.length <= PIECES ? answers.length : 1;
  const gap = pieces > 1 ? 7 : 0, piece = ROUND / pieces - gap;
  const ring = useRef<SVGSVGElement>(null), tick = useRef<SVGPathElement>(null);
  useLayoutEffect(() => {
    if (!takeCompletionAnimation(taskId)) return;
    const start = untilShown();
    if (reducedMotion()) return;
    // The pieces fill one after another, fast apart at most, the last one done within two slow lengths: many answers do
    // not make it longer.
    const step = pieces > 1 ? Math.min(duration("fast"), (duration("slow") * 2 - duration("base")) / (pieces - 1)) : 0;
    ring.current?.querySelectorAll("[data-ring-piece]").forEach((each, at) => each.animate(
      [{ strokeDasharray: `0 ${ROUND}` }, { strokeDasharray: `${piece} ${ROUND - piece}` }],
      { duration: duration("base"), delay: start + at * step, easing: easing("out"), fill: "both" }));
    const full = start + (pieces - 1) * step + duration("base");
    tick.current?.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: duration("base"), delay: full, easing: easing("out"), fill: "both" });
    ring.current?.animate([{ scale: 1 }, { scale: 1.08 }, { scale: 1 }], { duration: duration("slow"), delay: full, easing: easing("pop") });
  }, [taskId, pieces, piece]);
  const said = { send: t("nextQuestion.kind.send"), done: t("nextQuestion.kind.done"), stop: t("nextQuestion.kind.stop"), hold: t("nextQuestion.kind.hold") };
  const totals: Record<Answer, number> = { send: 0, done: 0, stop: 0, hold: 0 };
  for (const answer of answers) totals[answer.answer]++;
  const counts = (Object.keys(said) as Answer[]).map(kind => [kind, totals[kind]] as const).filter(([, n]) => n > 0);
  // Stopped or put on hold, nothing was finished: no mark of success, and where it was only the one, that is what it says.
  const setAside = !totals.send && !totals.done;
  const only = !setAside || totals.stop && totals.hold ? null : t(totals.stop ? "nextQuestion.only.stop" : "nextQuestion.only.hold");
  return (
    <div data-empty-deck className="absolute inset-0 z-40 overflow-y-auto bg-surface px-6 text-center">
      {/* Centred while it fits, and scrolled where it does not. */}
      <div className="flex min-h-full flex-col items-center justify-center gap-6 py-6 pb-[10%]">
        {setAside ? <Icon name={totals.stop ? "stopped" : "held"} aria-hidden="true" className={cn("size-12 flex-none", totals.stop ? TONE.stopped : TONE.quiet)} />
          : <svg ref={ring} data-answered-ring={pieces} viewBox="0 0 120 120" className="size-28 flex-none" aria-hidden="true">
          <circle cx="60" cy="60" r={RING.r} fill="none" stroke="var(--line)" strokeWidth={RING.width} />
          <g transform="rotate(-90 60 60)">
            {Array.from({ length: pieces }, (_, at) => <circle key={at} data-ring-piece cx="60" cy="60" r={RING.r} fill="none" stroke="var(--done)"
              strokeWidth={RING.width} strokeDasharray={`${piece} ${ROUND - piece}`} strokeDashoffset={-(at * ROUND / pieces + gap / 2)} />)}
          </g>
          <path ref={tick} d="M42 61 l12 12 l25 -27" pathLength={1} fill="none" stroke="var(--done)" strokeWidth={RING.width}
            strokeLinecap="round" strokeLinejoin="round" strokeDasharray="1" />
        </svg>}
        <div>
          <p className="m-0 text-xl font-semibold text-balance text-ink">{only ?? t(shelf === "held" ? "nextQuestion.allAnsweredHeld" : "nextQuestion.allAnswered")}</p>
          {!(only && answers.length === 1) && <p data-answered-count className="mt-type-close mb-0 text-sm text-muted tabular-nums">
            {counts.map(([kind, n]) => t("nextQuestion.countPart", { word: said[kind], n })).join(" · ")}</p>}
        </div>
        {/* One button leads at a time: a walkthrough's own, at its last words. */}
        <Button autoFocus variant={ending && !narrow ? "outline" : "primary"} className="min-h-control-lg px-8 narrow:min-h-11" onClick={closeReaderStep}>{t("nextQuestion.close")}</Button>
      </div>
    </div>
  );
}
