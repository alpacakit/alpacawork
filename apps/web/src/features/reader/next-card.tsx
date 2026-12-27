/**
 * What lies under a stamp, however the card is answered: a card out of focus. Its colors and shapes stay, so the place is
 * never one empty color, and its words are not read. One look for the card answered (under a finger and once it leaves)
 * and for the next one before it has come. `--card-paper` is the card's own ground. Only its opacity changes, never the blur.
 */
const BLUR = "backdrop-blur-[4px]", TINT = "[background:color-mix(in_oklab,var(--card-paper)_45%,transparent)]";
export const OUT_OF_FOCUS = `${BLUR} ${TINT}`;

/**
 * The next card behind the answered one: smaller and lower, on a darker ground. It shows from the first pixel a finger
 * carries the card aside. The reader is one element that shows the next card only once the answer is admitted, so
 * a stand-in is behind it (`CardBehind`): the shapes every card has (a title, a report and its lines), out of focus.
 * It stays under the stamp until that has been read; then the reader itself rises from the same place over it, as the
 * next card (departure.ts). With no card left (`more`: next-question.ts, hasNext) the shapes are of what the reader says
 * then: that every question was answered (NextQuestion.tsx, AllAnswered).
 */
const LINES = ["w-3/5", "w-11/12", "w-4/5", "w-1/3", "w-3/4", "w-5/6", "w-1/3", "w-4/5", "w-2/3"];
/** Gaps as between words, elsewhere on each line, so that it blurs into words and not into a bar. */
const WORDS = "[mask-image:repeating-linear-gradient(90deg,#000_0_22px,transparent_22px_28px,#000_28px_70px,transparent_70px_77px,#000_77px_108px,transparent_108px_113px)]";
const SHAPES = "absolute inset-0 opacity-55 blur-[4px]";
// Blurred itself, not what is behind it, so it is drawn once however the sheet moves.
const StandIn = () => <div data-next-stand-in className="absolute inset-0 overflow-hidden rounded-surface [background:var(--card-paper)]">
  <div data-next-shapes="card" className={SHAPES}>
    <div className={`absolute top-11 left-5 h-4 w-2/3 bg-ink/55 narrow:top-14 narrow:left-4 ${WORDS}`} />
    <div className="absolute top-29 right-5 left-9 flex h-120 flex-col gap-4 border border-history-turn-wait-line bg-history-turn-wait px-3 pt-4 narrow:top-41 narrow:right-4 narrow:left-8">
      {LINES.map((width, at) => <div key={at} className={`h-2 shrink-0 bg-ink/45 ${WORDS} ${width}`} style={{ maskPosition: `${at * -41}px 0` }} />)}
    </div>
  </div>
  <div data-next-shapes="answered" className={SHAPES}>
    <div className="flex h-full flex-col items-center justify-center gap-6 py-6 pb-[10%]">
      <div className="size-28 flex-none rounded-full border-8 border-line" />
      <div className="flex flex-col items-center gap-3"><div className={`h-4 w-60 bg-ink/55 ${WORDS}`} /><div className="h-2 w-14 bg-ink/45" /></div>
      <div className="h-11 w-24 flex-none rounded-control bg-accent" />
    </div>
  </div>
</div>;
export const CardBehind = () => <div aria-hidden="true" data-card-behind hidden className="pointer-events-none absolute overflow-hidden bg-behind-card">
  <div data-next-sheet className="absolute inset-0 shadow-float will-change-transform"><StandIn /></div></div>;

/** Where the next card stands while the one before it has gone `way` (0..1) of the width: a little nearer as it goes. */
const behindAt = (way: number) => ({ y: 46 - 6 * way, scale: 0.86 + 0.02 * way });
export const behindPose = (way: number) => {
  const { y, scale } = behindAt(way);
  return { translate: `0px ${y}px`, scale: String(scale) };
};
/**
 * The same as one `transform`, for the sheet behind a carried card. That sheet has a layer of its own (`will-change`), and
 * a transform only moves what is drawn: `translate` and `scale` have the sheet, and the blur on it, drawn again.
 */
export const behindTransform = (way: number) => {
  const { y, scale } = behindAt(way);
  return `translateY(${y}px) scale(${scale})`;
};
/** Written on every move of the finger. */
export function carryBehind(sheet: HTMLElement, way: number) {
  sheet.style.transform = behindTransform(way);
}

/** The color drawn behind `element`: its own, or of what holds it (a docked reader is drawn on its pane). */
export function paperOf(element: HTMLElement) {
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    const color = getComputedStyle(at).backgroundColor;
    if (color && !/^transparent$|[,/] ?0\)$/.test(color)) return color;
  }
  return "transparent";
}

/** The ground behind the card, and the stand-in's sheet on it. */
export type NextCard = { card: HTMLElement; behind: HTMLElement; sheet: HTMLElement };
/** Who shows the next card now: a finger, or an answered card's departure. Only it puts the card away. */
let holder: object | null = null;

/**
 * `by` takes the place behind `card`; null where the reader draws none. Until it is put away the card has a ground of its
 * own: beside other panes the reader has none, and what is behind would show through its words.
 */
export function takeNextCard(card: HTMLElement, by: object, more: boolean): NextCard | null {
  const behind = card.parentElement?.querySelector<HTMLElement>(":scope > [data-card-behind]");
  if (!behind) return null;
  holder = by;
  // The one before may still be fading it out.
  for (const each of behind.getAnimations?.() ?? []) each.cancel();
  Object.assign(behind.style, { left: `${card.offsetLeft}px`, top: `${card.offsetTop}px`, width: `${card.offsetWidth}px`, height: `${card.offsetHeight}px` });
  behind.style.setProperty("--card-paper", paperOf(card));
  for (const each of behind.querySelectorAll<HTMLElement>("[data-next-shapes]")) each.hidden = each.dataset.nextShapes !== (more ? "card" : "answered");
  behind.hidden = false;
  card.style.backgroundColor = paperOf(card);
  return { card, behind, sheet: behind.firstElementChild as HTMLElement };
}
export function putAway(next: NextCard | null, by: object) {
  if (!next || holder !== by) return;
  holder = null;
  next.behind.hidden = true;
  next.card.style.removeProperty("background-color");
}
