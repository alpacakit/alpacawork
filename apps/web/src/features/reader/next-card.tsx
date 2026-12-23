/**
 * The next card behind the answered one: a blank sheet, smaller and lower, on a darker ground. It shows from the first
 * pixel a finger carries the card aside, and stays blank until the stamp has been read, so there is nothing new to
 * read meanwhile; then it rises into place and its blank cover fades (departure.ts). The reader is one element that
 * already shows the next card once the answer is admitted, so before that the sheet stands behind it (`CardBehind`), and after
 * it the reader itself takes the sheet's place under the same blank sheet as a cover (`CardCover`).
 */
const SHEET = "absolute inset-0 shadow-float [background:var(--card-paper)]";
export const CardBehind = () => <div aria-hidden="true" data-card-behind hidden className="pointer-events-none absolute overflow-hidden bg-behind-card">
  <div data-next-sheet className={SHEET} /></div>;
export const CardCover = () => <div aria-hidden="true" data-card-cover hidden className="pointer-events-none absolute overflow-hidden">
  <div data-next-sheet className={SHEET} /></div>;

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

/** The blank sheet over the reader, which goes where the reader goes: an answered card's departure shows and hides it. */
export const cardCover = (card: HTMLElement) => beside(card, "data-card-cover");
export function coverCard(card: HTMLElement) {
  const cover = cardCover(card);
  if (cover) fit(cover, card);
  return cover;
}
