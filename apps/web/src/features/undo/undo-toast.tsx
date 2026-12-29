import { countUse } from '@/features/telemetry/count';
import { i18n } from "@alpacawork/i18n";
import { useUndoOffers, type UndoOffer } from "@/data/undo-offers";
import { notify, useToasts } from "@/lib/notify";

/**
 * The undo toast: one frame, drawn from the offers data/undo-offers holds. It shows the newest offer in one line, and how many more there are to take back when there are more; its line runs
 * out at the offer's own time, which nothing here extends. This module ends no offer and keeps no clock of the grace:
 * the delivery owner ends offers, and the frame goes when none is left. Closing it (×, Escape, a swipe) only puts away
 * the offers that were in it; they still go on time, and only a later offer opens it again.
 *
 * While the toasts are held (pointed at or focused, lib/notify), the frame keeps the offer it shows, so a press lands on
 * what was pointed at: only the count moves, and an offer whose time ends there loses its button. What a press came
 * to is said in its place, without a button, while they are held and for SAID_FOR at least (a finger or a key
 * lets go before its press is answered), so a second press never takes back a second offer.
 */
export type Said = { text: string; kind: "success" | "info"; until: number };
/** What the frame shows: an offer (with its button while it can still be pressed), or what a press came to. */
export type Frame = { offer: UndoOffer; open: boolean; others: number } | { said: Said; others: number } | null;
/** What the frame holds on to: the offer kept while held, a press under way, and what a press came to. */
type Kept = { shown?: UndoOffer; pressing?: string; said?: Said };

/** How long what a press came to stands in the frame's place at least, so a quick second press finds no button. */
export const SAID_FOR = 1000;

/** What a press came to stands while the toasts are held and until its time. */
const saidStands = (said: Said, held: boolean, now: number) => held || now < said.until;

/** The one rule for the frame, from the offers (oldest first), whether the toasts are held, and what it holds on to. */
export function frameOf(live: readonly UndoOffer[], held: boolean, kept: Kept, now: number): Frame {
  if (kept.said && saidStands(kept.said, held, now)) return { said: kept.said, others: live.length };
  const offer = held && kept.shown ? kept.shown : live.at(-1);
  if (!offer) return null;
  const others = live.filter(each => each.id !== offer.id).length;
  return { offer, open: others < live.length && !kept.pressing, others };
}

/**
 * The frame between changes. `id`: its slot in notify, a new one once it is closed. `closed`: the offers it
 * was closed on; `answered`: those pressed and answered. Neither is shown again, though their owner has not ended them.
 */
type View = Kept & { id: string; closed: Set<string>; answered: Set<string>; drawn?: string };
let view: View | undefined;
let slots = 0, wake: ReturnType<typeof setTimeout> | undefined;
const newSlot = () => `undo:${++slots}`;
/** The frame goes on in a slot of its own, holding on to nothing the old one showed. */
const toNewSlot = (view: View) => Object.assign(view, { id: newSlot(), shown: undefined, said: undefined, drawn: undefined });

/** The frame, again: on each change of the offers, of the toasts held or let go, and of the frame closed. */
function settle() {
  clearTimeout(wake);
  const { held: holding, hidden } = useToasts.getState(), { offers } = useUndoOffers.getState(), held = !!holding, now = Date.now();
  if (!view && !offers.length) return;
  const frame = view ??= { id: newSlot(), closed: new Set(), answered: new Set() };
  if (hidden.has(frame.id)) {
    for (const offer of offers) frame.closed.add(offer.id);
    notify.dismiss(frame.id);
    toNewSlot(frame);
  }
  for (const set of [frame.closed, frame.answered]) for (const id of set) if (!offers.some(offer => offer.id === id)) set.delete(id);
  const live = offers.filter(offer => !frame.closed.has(offer.id) && !frame.answered.has(offer.id));
  if (!held) frame.shown = undefined;
  if (frame.said && !saidStands(frame.said, held, now)) {
    if (!live.length) {
      // The last one taken back: what it came to stays where it is for its reading time, as a notice the frame
      // leaves behind; a later offer opens the frame in a new slot.
      notify[frame.said.kind](frame.said.text, { id: frame.id });
      toNewSlot(frame);
    }
    frame.said = undefined;
  } else if (frame.said && !held) wake = setTimeout(settleOnce, frame.said.until - now);
  const next = frameOf(live, held, frame, now);
  if (held && next && "offer" in next) frame.shown = next.offer;
  draw(frame, next);
  if (!offers.length && !frame.drawn && !frame.pressing) view = undefined;
}

function draw(view: View, frame: Frame) {
  if (!frame) {
    if (view.drawn) notify.dismiss(view.id);
    view.drawn = undefined;
    return;
  }
  const said = "said" in frame ? frame.said : undefined, offer = "offer" in frame ? frame.offer : undefined;
  const open = !!offer && "open" in frame && frame.open;
  const kind = said?.kind ?? offer!.mark, text = said?.text ?? offer!.text;
  const detail = said ? undefined : frame.others ? i18n.t("undo.toast.others", { count: frame.others }) : undefined;
  const drawn = JSON.stringify([kind, text, detail, open, offer?.id]);
  if (drawn === view.drawn) return;
  view.drawn = drawn;
  notify[kind](text, {
    id: view.id, ongoing: true, kept: true,
    detail: detail && <span className="line-clamp-2">{detail}</span>,
    action: open ? { label: i18n.t("undo.toast.undo"), run: () => { countUse('undo'); void press(view, offer!); } } : undefined,
    line: open ? { at: offer!.at, until: offer!.until } : undefined,
  });
}

/** Takes back the offer shown; the frame shows no button until it is known what that came to. */
async function press(pressed: View, offer: UndoOffer) {
  if (pressed.pressing) return;
  pressed.pressing = offer.id;
  settleOnce();
  try {
    const result = await offer.undo();
    const [text, kind] = result === "cancelled" ? [offer.undone ?? i18n.t("undo.toast.undone"), "success" as const]
      : result === "already_dispatched" ? [i18n.t("undo.toast.sent"), "info" as const] : [i18n.t("undo.toast.gone"), "info" as const];
    pressed.said = { text, kind, until: Date.now() + SAID_FOR };
    pressed.answered.add(offer.id);
  } catch (error) {
    notify.failure(error, { about: "undo", text: i18n.t("undo.toast.failed") });
  } finally {
    pressed.pressing = undefined;
    // Settled only while this is still the frame drawn (the frame may have been stopped meanwhile).
    if (watching && view === pressed) settleOnce();
  }
}

/** Settles one at a time: what changes while settling (a frame dismissed) settles again after. */
let settling = false, again = false;
function settleOnce() {
  if (settling) { again = true; return; }
  settling = true;
  try { do { again = false; settle(); } while (again); } finally { settling = false; }
}

/**
 * The frame is drawn for the page's life (main.tsx starts it); stopped, it goes and what it held on to with it.
 */
let watching = 0, unwatch: (() => void) | undefined;
export function watchUndoOffers() {
  if (!watching++) {
    const offers = useUndoOffers.subscribe(settleOnce);
    // A hold, the frame closed, or a toast changed: settled again, which draws nothing new when nothing changed.
    const toasts = useToasts.subscribe((state, was) => {
      if (state.held !== was.held || state.hidden !== was.hidden || state.toasts !== was.toasts) settleOnce();
    });
    unwatch = () => { offers(); toasts(); clearTimeout(wake); };
  }
  settleOnce();
  return () => {
    if (--watching) { settleOnce(); return; }
    unwatch?.(); unwatch = undefined;
    if (view?.drawn) notify.dismiss(view.id);
    view = undefined;
  };
}
