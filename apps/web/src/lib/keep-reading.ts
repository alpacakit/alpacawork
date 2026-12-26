import { keepScroll, scrollLost, subscribeScroll } from "./scroll-hub";

/**
 * The one owner of the reading position of a column scrolled below its top: what is first in view stays where it stands
 * on the screen, whatever changes above it. It is told apart by where it is laid out, never by why it moved, so rows
 * coming or going, a picture loading, another width and a row on its way all read alike. The column is taken out of the
 * browser's scroll anchoring, which would be a second owner, and which stands down while a row is on its way anyway.
 */
export type ReadingKeeper = {
  column: HTMLElement;
  /** What is read first, to tell whether a change is above it. */
  first: () => HTMLElement | null;
  /** Scrolls by as much as what is read has moved down the column. For a change to call before it reads any places. */
  keep: () => void;
  /**
   * What is more than `from` px into `body` is on its way out: nothing is read in it until the returned call, made as the
   * body is laid out at its new height, or as it is not to shrink after all.
   */
  leaveOut: (body: Element, from: number) => () => void;
  /**
   * How far back the scroller is still to go once `body`, which is closing, is `shrink` px shorter: what is read below it
   * stays where it stands, and the column does not end above its foot.
   */
  lost: (body: Element, shrink: number) => number;
  /** Takes the scroller along a move to `top`, ahead of the layout: the `keep` after what left has gone counts it. */
  along: (top: number) => void;
  /** Takes the column as it next stands: what the hand rearranges goes where it was put. */
  forget: () => void;
  release: () => void;
};

/** How many lines' worth of what is first in view are remembered, so one still stands when others go or move. */
const REMEMBERED = 8;

/** With more children than this, a node is taken for rows laid one under another, and is not asked about each. */
const LONG = 16;

/** Where something is laid out down its column's content, and how tall. */
type Laid = { node: Element; top: number; height: number };
/** Something read, and what stood above and below it or what holds it. */
type Seen = Laid & { above: Element[]; below: Element[] };

/** One look at the column as it stands: an element is asked once, however much of what is read it holds. */
function look() {
  const boxes = new Map<Element, DOMRect>(), styles = new Map<Element, CSSStyleDeclaration>(), shifts = new Map<Element, number>();
  const kept = <T,>(from: Map<Element, T>, node: Element, ask: () => T): T => {
    let had = from.get(node);
    if (had === undefined) from.set(node, had = ask());
    return had;
  };
  const style = (node: Element) => kept(styles, node, () => getComputedStyle(node));
  return {
    box: (node: Element) => kept(boxes, node, () => node.getBoundingClientRect()),
    style,
    /** How far down an element is only drawn from where it is laid out (a row on its way). */
    shift: (node: Element) => kept(shifts, node, () => {
      const { transform, translate } = style(node);
      return (transform && transform !== "none" ? new DOMMatrixReadOnly(transform).m42 : 0)
        + (translate && translate !== "none" ? Number.parseFloat(translate.split(" ")[1] ?? "") || 0 : 0);
    }),
  };
}
type Look = ReturnType<typeof look>;

/** What only draws an element elsewhere for now is left out of where it is laid out. */
function laidAt(seeing: Look, column: HTMLElement, node: Element): Laid {
  const rect = seeing.box(node);
  let top = rect.top - seeing.box(column).top + column.scrollTop;
  for (let at: Element | null = node; at && at !== column; at = at.parentElement) top -= seeing.shift(at);
  return { node, top, height: rect.height };
}

/** Holds words of its own, so with nothing starting in view inside it, it is read itself. */
const worded = (node: Element) => !node.firstElementChild
  || [...node.childNodes].some(each => each.nodeType === Node.TEXT_NODE && each.textContent!.trim());

const outOfFlow = (position: string) => position === "fixed" || position === "absolute" || position === "sticky";

/**
 * Where in a long run of rows to go on from its second: the first to reach below `top`, found by asking a few of them,
 * as this is asked at every scroll. The first two are looked at whatever, since what is held at the top heads its rows.
 */
function reaching(seeing: Look, rows: HTMLCollection, top: number): number {
  let low = 2, high = rows.length;
  while (low < high) {
    let at = (low + high) >> 1;
    const middle = at;
    while (at < high && (!seeing.box(rows[at]!).height || outOfFlow(seeing.style(rows[at]!).position))) at++;
    if (at < high && seeing.box(rows[at]!).bottom - seeing.shift(rows[at]!) <= top) low = at + 1;
    else high = middle;
  }
  return low;
}

/**
 * What is read in `node` within `view`, as it comes: what starts in view, looked for inside what reaches over its top;
 * words reaching over it with nothing starting in view inside are read themselves (a long paragraph).
 */
function readIn(seeing: Look, node: Element, view: { top: number; bottom: number }, gone: (node: Element, top: number) => boolean, found: Element[]): void {
  // One to a line: what stands side by side moves as one, and would leave no room for what is below.
  const take = (each: Element, top: number) => {
    const last = found.at(-1);
    if (!last || top >= seeing.box(last).bottom - 0.5) found.push(each);
  };
  const rows = node.children, long = rows.length > LONG;
  for (let i = 0; i < rows.length; i++) {
    if (long && i === 2) i = reaching(seeing, rows, view.top);
    const child = rows[i];
    if (!child || found.length >= REMEMBERED) return;
    const { top, bottom, height } = seeing.box(child);
    if (height && (bottom <= view.top || top >= view.bottom)) {
      // The rows after one laid below the view are below it too.
      if (long && !outOfFlow(seeing.style(child).position) && top - seeing.shift(child) >= view.bottom) return;
      continue;
    }
    if (gone(child, top)) continue;
    const { position, display } = seeing.style(child);
    if (position === "fixed" || position === "absolute" || (!height && display !== "contents")) continue;
    // Held at the top, it stays whatever moves under it, and what it covers is not read.
    if (position === "sticky") {
      if (top <= view.top + 1) view.top = Math.max(view.top, bottom);
      continue;
    }
    if (height && top >= view.top - 0.5) { take(child, top); continue; }
    const before = found.length;
    readIn(seeing, child, view, gone, found);
    if (height && found.length === before && worded(child)) take(child, top);
  }
}

/** What stands next to `node`, and to each element holding it, on one side: what it can trade places with. */
function beside(seeing: Look, column: Element, node: Element, side: "above" | "below"): Element[] {
  const found: Element[] = [];
  const next = side === "above" ? "previousElementSibling" : "nextElementSibling";
  for (let at: Element | null = node; at && at !== column; at = at.parentElement) {
    const box = seeing.box(at);
    for (let each = at[next]; each; each = each[next]) {
      const other = seeing.box(each);
      if (!other.height || /absolute|fixed|sticky/.test(seeing.style(each).position)) continue;
      // One standing beside it, on the same line, is neither.
      if (side === "above" ? other.bottom <= box.top + 0.5 : other.top >= box.bottom - 0.5) found.push(each);
      break;
    }
  }
  return found;
}

/** How many of the things that stood above or below `was` are on its other side now. */
function traded(seeing: Look, column: HTMLElement, was: Seen, is: Laid): number {
  const now = (node: Element) => column.contains(node) && node.getClientRects().length ? laidAt(seeing, column, node) : null;
  return was.above.filter(node => { const other = now(node); return other && other.top >= is.top + is.height - 0.5; }).length
    + was.below.filter(node => { const other = now(node); return other && other.top + other.height <= is.top + 0.5; }).length;
}

function watch(column: HTMLElement): ReadingKeeper & { users: number } {
  // What was in view as the column was last seen, and where it was scrolled to then.
  let seen: Seen[] = [], scrolled = 0;
  // What is on its way out of the column (`leaveOut`), and how far back the scroller has been taken for it.
  const leaving = new Map<Element, number>();
  let ahead = 0;
  /** A line as it now stands, with what is around it. */
  const note = (seeing: Look, node: Element): Seen =>
    ({ ...laidAt(seeing, column, node), above: beside(seeing, column, node, "above"), below: beside(seeing, column, node, "below") });
  const read = () => {
    // Not drawn, it has no places: what was seen stands until it is.
    if (!column.getClientRects().length) return;
    scrolled = column.scrollTop;
    seen = [];
    // At the top nothing is read above: what comes in there pushes the rest down.
    if (scrolled <= 0) return;
    const seeing = look(), box = seeing.box(column);
    const covered = Number.parseFloat(getComputedStyle(column).scrollPaddingTop) || 0;
    const found: Element[] = [];
    const gone = (node: Element, top: number) => leaving.size > 0
      && [...leaving].some(([body, from]) => body.contains(node) && top >= seeing.box(body).top + from - 0.5);
    readIn(seeing, column, { top: box.top + column.clientTop + covered, bottom: box.bottom }, gone, found);
    seen = found.map(node => note(seeing, node));
  };
  const see = () => {
    if (!leaving.size || !seen.length) return read();
    // What is read is the same from when something set off until it has gone: the scroller taken along brings lines
    // into view that are not the ones being held.
    if (!column.getClientRects().length) return;
    scrolled = column.scrollTop;
    const seeing = look();
    seen = seen.filter(was => column.contains(was.node) && was.node.getClientRects().length).map(was => note(seeing, was.node));
  };
  const first = () => (seen.find(each => column.contains(each.node) && each.node.getClientRects().length)?.node as HTMLElement | undefined) ?? null;
  const keep = () => {
    const at = column.scrollTop;
    // What the scroller was taken back ahead of the layout is counted once what it was taken back for has gone.
    const taken = leaving.size ? 0 : ahead;
    if (!leaving.size) ahead = 0;
    if (at > 0 && column.getClientRects().length) {
      // The first of those that traded the fewest places: what moved by itself is not followed.
      let off = 0, fewest = Infinity;
      const seeing = look();
      for (const was of seen) {
        if (!column.contains(was.node)) continue;
        const is = laidAt(seeing, column, was.node);
        if (!is.height) continue;
        const trades = traded(seeing, column, was, is);
        if (trades < fewest) [off, fewest] = [is.top - was.top, trades];
        if (!fewest) break;
      }
      if (fewest < Infinity) off += taken;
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
    first,
    keep,
    leaveOut: (body: Element, from: number) => {
      leaving.set(body, from);
      read();
      return () => { leaving.delete(body); };
    },
    lost: (body: Element, shrink: number) => {
      const held = first();
      const below = !!held && !body.contains(held) && !!(body.compareDocumentPosition(held) & Node.DOCUMENT_POSITION_FOLLOWING);
      return Math.max(scrollLost(column, shrink), below ? Math.min(column.scrollTop, shrink - ahead) : 0);
    },
    along: (top: number) => {
      const was = column.scrollTop;
      keepScroll(column, top);
      ahead += Math.max(0, was - column.scrollTop);
      scrolled = column.scrollTop;
    },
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

/** The keeper of `column`, if its reading is kept. */
export function readingKeeper(column: HTMLElement): ReadingKeeper | undefined {
  return keepers.get(column);
}

/** For rows in `element` the hand is about to rearrange: the columns around it do not hold what was read in place. */
export function forgetReading(element: Element): void {
  for (let at = element.parentElement; at; at = at.parentElement) keepers.get(at)?.forget();
}
