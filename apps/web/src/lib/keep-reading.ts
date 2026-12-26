import { keepScroll, subscribeScroll } from "./scroll-hub";

/**
 * The one owner of the reading position of a column scrolled below its top: what is first in view stays where it stands
 * on the screen, whatever changes above it. It is told apart by where it is laid out, never by why it moved, so rows
 * coming or going, a picture loading, another width and a row on its way all read alike. The column is taken out of the
 * browser's scroll anchoring, which would be a second owner, and which stands down while a row is on its way anyway.
 */
export type ReadingKeeper = {
  column: HTMLElement;
  /** Scrolls by as much as what is read has moved down the column. For a change to call before it reads any places. */
  keep: () => void;
  /** Takes the column as it next stands: what the hand rearranges goes where it was put. */
  forget: () => void;
  release: () => void;
};

/** How many of the things first in view are remembered, so one still stands when others go or move. */
const REMEMBERED = 8;

/** Where something is laid out down its column's content, and how tall. */
type Laid = { node: Element; top: number; height: number };

/** What only draws an element elsewhere for now (a row on its way) is left out of where it is laid out. */
function laidAt(column: HTMLElement, node: Element): Laid {
  const rect = node.getBoundingClientRect();
  let top = rect.top - column.getBoundingClientRect().top + column.scrollTop;
  for (let at: Element | null = node; at && at !== column; at = at.parentElement) {
    const { transform, translate } = getComputedStyle(at);
    if (transform && transform !== "none") top -= new DOMMatrixReadOnly(transform).m42;
    if (translate && translate !== "none") top -= Number.parseFloat(translate.split(" ")[1] ?? "") || 0;
  }
  return { node, top, height: rect.height };
}

/**
 * What is read in `node` within `view`, as it comes: what starts in view, looked for inside what reaches over its top;
 * words reaching over it with nothing starting in view inside are read themselves (a long paragraph).
 */
function readIn(node: Element, view: { top: number; bottom: number }, found: Element[]): void {
  for (const child of node.children) {
    if (found.length >= REMEMBERED) return;
    const { top, bottom, height } = child.getBoundingClientRect();
    if (height && (bottom <= view.top || top >= view.bottom)) continue;
    const { position, display } = getComputedStyle(child);
    if (position === "fixed" || position === "absolute" || (!height && display !== "contents")) continue;
    // Held at the top, it stays whatever moves under it, and what it covers is not read.
    if (position === "sticky") {
      if (top <= view.top + 1) view.top = Math.max(view.top, bottom);
      continue;
    }
    if (height && top >= view.top - 0.5) { found.push(child); continue; }
    const before = found.length;
    readIn(child, view, found);
    const worded = !child.firstElementChild || [...child.childNodes].some(each => each.nodeType === Node.TEXT_NODE && each.textContent!.trim());
    if (height && worded && found.length === before) found.push(child);
  }
}

/** The element before `node` that takes room, by which `node` is told to have traded places with what was above it. */
function elementBefore(column: Element, node: Element): Element | null {
  for (let at: Element | null = node; at && at !== column; at = at.parentElement) {
    for (let each = at.previousElementSibling; each; each = each.previousElementSibling) {
      if (each.getBoundingClientRect().height) return each;
    }
  }
  return null;
}

function watch(column: HTMLElement): ReadingKeeper & { users: number } {
  // What was in view as the column was last seen, after the one element above it, and where it was scrolled to then.
  let seen: Laid[] = [], above = 0, scrolled = 0;
  const see = () => {
    // Not drawn, it has no places: what was seen stands until it is.
    if (!column.getClientRects().length) return;
    scrolled = column.scrollTop;
    seen = [];
    // At the top nothing is read above: what comes in there pushes the rest down.
    if (scrolled <= 0) return;
    const box = column.getBoundingClientRect();
    const covered = Number.parseFloat(getComputedStyle(column).scrollPaddingTop) || 0;
    const found: Element[] = [];
    readIn(column, { top: box.top + column.clientTop + covered, bottom: box.bottom }, found);
    const before = found[0] && elementBefore(column, found[0]);
    above = before ? 1 : 0;
    seen = (before ? [before, ...found] : found).map(node => laidAt(column, node));
  };
  const keep = () => {
    const at = column.scrollTop;
    if (at > 0 && column.getClientRects().length) {
      const now = seen.flatMap((was, index) => {
        if (!column.contains(was.node)) return [];
        const is = laidAt(column, was.node);
        return is.height ? [{ was, is, read: index >= above }] : [];
      });
      // The first still on the same side of its neighbours: one that traded places with them is not followed.
      const stayed = now.find(({ is, read }, index) => {
        const last = now[index - 1]?.is, next = now[index + 1]?.is;
        return read && !(last && last.top >= is.top + is.height - 0.5) && !(next && next.top + next.height <= is.top + 0.5);
      });
      const off = stayed ? stayed.is.top - stayed.was.top : 0;
      if (Math.abs(off) >= 0.5) {
        // Held at its end by its content having grown shorter, it is kept from where it was seen.
        const from = scrolled > at && at >= column.scrollHeight - column.clientHeight - 1 ? scrolled : at;
        keepScroll(column, from + off, from);
      }
    }
    see();
  };

  const anchoring = column.style.overflowAnchor;
  column.style.overflowAnchor = "none";
  const stopScroll = subscribeScroll(column, see);
  // A size that changes with no list saying so (another width, a picture loading) is kept before it is painted.
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(keep);
  const observe = () => {
    sizes?.disconnect();
    for (const each of [column, ...column.children]) sizes?.observe(each);
  };
  const children = typeof MutationObserver === "undefined" ? null : new MutationObserver(observe);
  children?.observe(column, { childList: true });
  observe();
  see();

  const keeper = {
    column,
    keep,
    forget: () => { seen = []; },
    users: 0,
    release: () => {
      if (--keeper.users) return;
      keepers.delete(column);
      stopScroll();
      sizes?.disconnect();
      children?.disconnect();
      column.style.overflowAnchor = anchoring;
    },
  };
  return keeper;
}

const keepers = new WeakMap<HTMLElement, ReturnType<typeof watch>>();

/** Keeps what is read in `column` until released. Lists in one column share its keeper. */
export function keepReading(column: HTMLElement): ReadingKeeper {
  const keeper = keepers.get(column) ?? watch(column);
  keepers.set(column, keeper);
  keeper.users++;
  return keeper;
}

/** For rows in `element` the hand is about to rearrange: the columns around it do not hold what was read in place. */
export function forgetReading(element: Element): void {
  for (let at = element.parentElement; at; at = at.parentElement) keepers.get(at)?.forget();
}
