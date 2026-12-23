/**
 * What lies under a stamp, however the card is answered: a card out of focus. Its colors and shapes stay, so the place is
 * never one empty color, and its words are not read. One look for the card answered (under a finger and once it leaves)
 * and for the next one before it has come. `--card-paper` is the card's own ground. Only its opacity changes, never the blur.
 */
const BLUR = "backdrop-blur-[4px]", TINT = "[background:color-mix(in_oklab,var(--card-paper)_45%,transparent)]";
export const OUT_OF_FOCUS = `${BLUR} ${TINT}`;

/**
 * The next card behind the answered one: smaller and lower, on a darker ground. It shows from the first pixel a finger
 * carries the card aside. The reader is one element that shows the next card only once the answer is admitted, so before
 * that a blank sheet stands behind it (`CardBehind`), and after it the reader itself takes the sheet's place under a cover
 * (`CardCover`): the same blank sheet, which goes at once, over the look above, so there is nothing new to read until the
 * stamp has been read; then it comes into focus as it rises into place (departure.ts).
 */
const SHEET = "absolute inset-0 shadow-float";
const PAPER = "[background:var(--card-paper)]";
export const CardBehind = () => <div aria-hidden="true" data-card-behind hidden className="pointer-events-none absolute overflow-hidden bg-behind-card">
  <div data-next-sheet className={`${SHEET} ${PAPER}`} /></div>;
// Only the sheet is made smaller, not the blur under it: Chromium repeats what is at the edge of a blur drawn below its size.
export const CardCover = () => <div aria-hidden="true" data-card-cover hidden className="pointer-events-none absolute overflow-hidden">
  <div className={`absolute inset-0 ${BLUR}`} />
  <div data-next-sheet className={`${SHEET} ${TINT}`}><div data-next-paper className={`absolute inset-0 ${PAPER}`} /></div></div>;

/** Where the next card stands while the one before it has gone `way` (0..1) of the width: a little nearer as it goes. */
export const behindPose = (way: number) => ({ translate: `0px ${20 - 6 * way}px`, scale: String(0.91 + 0.02 * way) });

/** The color drawn behind `element`: its own, or of what holds it (a docked reader is drawn on its pane). */
export function paperOf(element: HTMLElement) {
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    const color = getComputedStyle(at).backgroundColor;
    if (color && !/^transparent$|[,/] ?0\)$/.test(color)) return color;
  }
  return "transparent";
}

const beside = (card: HTMLElement, name: string) => card.parentElement?.querySelector<HTMLElement>(`:scope > [${name}]`) ?? null;
/** `each`, one of the two, fitted to `card` and shown. */
function fit(each: HTMLElement, card: HTMLElement) {
  Object.assign(each.style, { left: `${card.offsetLeft}px`, top: `${card.offsetTop}px`, width: `${card.offsetWidth}px`, height: `${card.offsetHeight}px` });
  each.style.setProperty("--card-paper", paperOf(card));
  each.hidden = false;
}

/** The ground behind the card, and the blank sheet on it, which the reader itself takes the place of once answered. */
export type NextCard = { behind: HTMLElement; sheet: HTMLElement };
/** Who shows the next card now: a finger, or an answered card's departure. Only it puts the card away. */
let holder: object | null = null;

/** `by` takes the place behind `card`; null where the reader draws none. */
export function takeNextCard(card: HTMLElement, by: object): NextCard | null {
  const behind = beside(card, "data-card-behind");
  if (!behind) return null;
  holder = by;
  // The one before may still be fading it out.
  for (const each of behind.getAnimations?.() ?? []) each.cancel();
  fit(behind, card);
  const sheet = behind.firstElementChild as HTMLElement;
  sheet.hidden = false;
  return { behind, sheet };
}
export function putAway(next: NextCard | null, by: object) {
  if (!next || holder !== by) return;
  holder = null;
  next.behind.hidden = true;
}

/** The cover over the reader, which goes where the reader goes: an answered card's departure shows and hides it. */
export const cardCover = (card: HTMLElement) => beside(card, "data-card-cover");
export function coverCard(card: HTMLElement) {
  const cover = cardCover(card);
  if (cover) fit(cover, card);
  return cover;
}
