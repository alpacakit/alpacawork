import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { onArrival, registerFoldAnchor, syncFoldsToPinnedRow } from "@/components/ui/disclosure";
import { isFolding, isTurnClosing, settleFolds } from "@/components/ui/fold-motion";
import { glideReading, reducedMotion, type Held, type Put } from "@/lib/motion";
import { layoutTop } from "@/lib/reading-scroll";
import { flushScroll, hasPendingScroll, keepScroll, scheduleFrame, subscribeScroll } from "@/lib/scroll-hub";
import { observeSubtree } from "./observe-subtree";

/** Each reading column's way to hold the row a person pressed (keepPressedRow), while its position is owned here. */
const pressedIn = new WeakMap<HTMLElement, (row: HTMLElement) => void>();
/**
 * Canonical per-column scroll and transition state owned by `reading-position.ts`.
 * Retained across same-commit place switches and retired via microtask once inactive with no pending reset or resume.
 */
type ColumnState = {
  /** Last known scrollTop for this column. */
  top: number;
  /** True while `useReaderReportPosition`'s layout effect owns this column. */
  active: boolean;
  /** Place whose live anchored position was just resumed on reveal from a hidden `<Activity>` period. */
  resumedPlace: string | null;
  /** Pending shared-frame scroll-to-top reset, canceled if a human move, explicit scroll, or reveal supersedes it. */
  cancelReset: (() => void) | null;
  /** Pending wait for folds triggered by a pressed row to arrive before releasing the press anchor. */
  cancelPressArrival: (() => void) | null;
  /** Unsubscribe handle for this column's fold-anchor or fold-settled subscription while active. */
  stopFoldAnchor: (() => void) | null;
  /** Active column hook to clear anchors and scroll floor when switching places resets scroll to top. */
  clearState: (() => void) | null;
};
/** Minimum height of actual row content kept visible below any sticky day divider when lending scroll range. */
const MIN_VISIBLE_CONTENT_PX = 48;

const columnsIn = new WeakMap<HTMLElement, ColumnState>();
const READING_SCOPE = "[data-reader-content]";

function columnOf(area: HTMLElement): ColumnState {
  let col = columnsIn.get(area);
  if (!col) {
    col = { top: 0, active: false, resumedPlace: null, cancelReset: null, cancelPressArrival: null, stopFoldAnchor: null, clearState: null };
    columnsIn.set(area, col);
  }
  return col;
}

function clearPressArrival(col: ColumnState): void {
  const cancel = col.cancelPressArrival;
  col.cancelPressArrival = null;
  cancel?.();
}

function retireColumn(area: HTMLElement, col: ColumnState): void {
  if (!col.active && !col.cancelReset && !col.cancelPressArrival && !col.stopFoldAnchor
      && col.resumedPlace === null && columnsIn.get(area) === col) {
    columnsIn.delete(area);
  }
}

/** Cancels any pending shared-frame top reset on `area`. */
export function cancelResetReadingScroll(area: HTMLElement): void {
  columnsIn.get(area)?.cancelReset?.();
}

/** Writes an explicit scrollTop through the reading-position owner, canceling any pending top reset. */
export function writeReadingScroll(area: HTMLElement, top: number): void {
  cancelResetReadingScroll(area);
  area.scrollTop = top;
  const col = columnsIn.get(area);
  if (col) col.top = area.scrollTop;
}

/** Each reading column's question whether what is drawn now brings a new record to be read from its start (askArrival). */
const arrivalIn = new WeakMap<HTMLElement, () => void>();

/**
 * Has `ask` asked before `area` picks a row to hold or moves for one. Layout effects of what a change draws, a disclosure's
 * among them, run before the effects of what knows a new record came with it, so the column asks at each of them: `ask`
 * answers once for a record, from where the column stands before it moves, and where the record is to be read from its
 * start puts the column there (readFrom). Returns the way to stop.
 */
export function askArrival(area: HTMLElement, ask: () => void): () => void {
  arrivalIn.set(area, ask);
  return () => { if (arrivalIn.get(area) === ask) arrivalIn.delete(area); };
}

/** How far each reading column was put on (readFrom) in this frame, until what draws its rows has taken it. */
const putIn = new WeakMap<HTMLElement, Put>();

/**
 * Puts the column at `top` as a change is drawn, holding none of the rows it held: what arrived is read from there, as
 * from the column's top. It is no step of reading (keepScroll): a phone's header the reader has read past stays away
 * rather than come back over what arrived. How far that scrolled it is kept for this frame (takePut).
 */
export function readFrom(area: HTMLElement, top: number): void {
  const was = area.scrollTop;
  columnsIn.get(area)?.clearState?.();
  writeReadingScroll(area, top);
  keepScroll(area, area.scrollTop, was);
  const put = { scrolled: area.scrollTop - was };
  putIn.set(area, put);
  requestAnimationFrame(() => { if (putIn.get(area) === put) putIn.delete(area); });
}

/**
 * How far the column was just put on, for what draws its rows to move them from where they were seen before that; once.
 * The rows may learn of the change after the column was put: from what is drawn, when no row came or went.
 */
export function takePut(area: HTMLElement): Put | null {
  const put = putIn.get(area) ?? null;
  putIn.delete(area);
  return put;
}

/**
 * Resets a reading column back to the top in the shared animation frame's write phase.
 * When this owner already tracks `area` at `scrollTop === 0` with no queued scroll event, skips the write completely
 * so task switches never force a synchronous layout. Returns a cancel callback for effect teardown.
 */
export function resetReadingScroll(area: HTMLElement): () => void {
  cancelResetReadingScroll(area);
  const existing = columnsIn.get(area);
  existing?.clearState?.();
  if (existing?.active && existing.top === 0 && !hasPendingScroll(area, area)) return () => {};
  const col = existing ?? columnOf(area);
  const writeKey = {};
  let active = true;
  const stop = () => {
    if (!active) return;
    active = false;
    if (col.cancelReset === stop) col.cancelReset = null;
    cancelWrite();
    retireColumn(area, col);
  };
  const cancelWrite = scheduleFrame(writeKey, "write", () => {
    if (!active) return;
    active = false;
    if (col.cancelReset === stop) col.cancelReset = null;
    area.scrollTo(0, 0);
    col.top = 0;
    retireColumn(area, col);
  });
  col.cancelReset = stop;
  return stop;
}

/**
 * A row a person pressed opens where it was pressed, in any pane of the reader: in History only one report card stands
 * open, so the press can close one above it, and the row itself changes its head; elsewhere what it opens or shows above
 * it can change its length. The reading position holds that row, not the first one in view.
 */
export function keepPressedRow(row: HTMLElement): void {
  const area = row.closest<HTMLElement>(READING_SCOPE);
  if (area) {
    cancelResetReadingScroll(area);
    pressedIn.get(area)?.(row);
  }
}

/** A row or opened reading target a column holds where it stands, how far down the column's screen it stood, and the keys it moves by, if any. */
type Anchor = {
  row: HTMLElement;
  offset: number;
  keys: readonly string[];
  readingKey?: string;
  /** Index of the visible block inside `[data-reading-anchor]` when reading mid-body without inner scroll. */
  readingBlock?: number;
  /** Captured at scrollTop === 0 for an opened live report: activates only when relocated to a replacement element. */
  handoffOnly?: boolean;
  /** How far down it will stand once the closes under way are done: settled as one starts, moved on by hand alone. */
  landing?: number;
  /** True once a reading/motion anchor has relocated to a replacement element and is awaiting settle() to apply scroll. */
  relocated?: boolean;
};
/** How many rows in view a column remembers to hold, the first first: enough that one going leaves another. */
const HELD_ROWS = 3;
/** Each reading column's report it keeps still on the screen as the column changes (heldReport). */
const heldIn = new WeakMap<HTMLElement, () => Held | null>();
/** Each reading column's way to restore a scrollTop clamped during a transient shrink whose height was just restored. */
const restoredIn = new WeakMap<HTMLElement, { apply: (restored: number) => void; active: () => boolean }>();
/** Each reading column's explicit-scroll owner: tracks active programmatic jumps and records intentional scroll writes. */
const explicitIn = new WeakMap<HTMLElement, { begin: () => () => void; note: () => void }>();
/** The scroll range lent under the end to a held report or an explicit jump, and whether a position stands at its limit. */
const scrollRangeIn = new WeakMap<HTMLElement, { keep: (top: number) => void; covers: (top: number) => boolean }>();

/**
 * Consumes whether `area` just resumed its live anchored position for `place` after being hidden,
 * returning the owner's restored scrollTop (or `null` when this place was not resumed).
 */
export function takeResumedPlace(area: HTMLElement | null, place: string | null): number | null {
  const col = area ? columnsIn.get(area) : undefined;
  if (!col || place === null || col.resumedPlace !== place) return null;
  col.resumedPlace = null;
  const top = col.top;
  retireColumn(area!, col);
  return top;
}

export function atHeldScrollLimit(area: HTMLElement, top: number): boolean {
  return scrollRangeIn.get(area)?.covers(top) ?? false;
}

/** Gives an explicit jump enough room to reach its requested position before the glide starts moving. */
export function reserveReadingScroll(area: HTMLElement, top: number) {
  scrollRangeIn.get(area)?.keep(top);
}

/** Display surface carrying an opened report body (`data-reading-surface`), distinct from report identity (`data-reading-anchor`). */
export type ReadingSurface = "live-flow" | "history";
const DEFAULT_SURFACE: ReadingSurface = "history";

type InnerScrollState = {
  /** Per-surface inner scrollTop inside `area` for one report identity (`readingAnchor`). */
  bySurface: Map<string, number>;
  /** Surface currently representing the user's active reading copy for handoff when it unmounts. */
  activeSurface: string;
  /** Most recently inner-scrolled surface for disambiguating dual-opened views that are both visible. */
  lastScrolledSurface?: string;
};

/** Each reading column's inner scroll states for opened report bodies (`data-turn-whole`), keyed by `readingAnchor`. */
const innerScrollsIn = new WeakMap<HTMLElement, Map<string, InnerScrollState>>();
/** Each reading column's hook invoked when an inner report body scrolls, keeping the active outer anchor aligned. */
const innerScrolledIn = new WeakMap<HTMLElement, () => void>();

function isLiveIn(area: HTMLElement, row: HTMLElement): boolean {
  const gone = row.closest("[inert]");
  return area.contains(row) && !(gone && area.contains(gone));
}

function isSurfaceLive(area: HTMLElement, readingAnchor: string, surface: string): boolean {
  for (const node of area.querySelectorAll<HTMLElement>("[data-reading-anchor]")) {
    if (node.dataset.readingAnchor !== readingAnchor) continue;
    if ((node.dataset.readingSurface ?? DEFAULT_SURFACE) === surface && isLiveIn(area, node)) return true;
  }
  return false;
}

/**
 * Remembers the scrollTop inside an opened report body (`data-turn-whole`) scoped to its reading column, report
 * identity (`readingAnchor`), and display surface (`surface`), so handing off from the working card's exchange flow
 * (`live-flow`) to History (`history`) restores the exact surface the user was reading.
 */
export function rememberInnerScroll(area: HTMLElement, readingAnchor: string, top: number, surface: string = DEFAULT_SURFACE): void {
  let map = innerScrollsIn.get(area);
  if (!map) innerScrollsIn.set(area, map = new Map());
  let state = map.get(readingAnchor);
  if (!state) map.set(readingAnchor, state = { bySurface: new Map(), activeSurface: surface });
  if (top > 0) state.bySurface.set(surface, top);
  else state.bySurface.delete(surface);
  state.activeSurface = surface;
  state.lastScrolledSurface = surface;
  innerScrolledIn.get(area)?.();
}

/**
 * Reads the remembered inner scrollTop for an opened report body inside `area`.
 * Returns the surface's own scrollTop if present; on handoff after the active reading surface unmounts, inherits that
 * surface's scrollTop into the newly mounted surface without copying between two live surfaces shown simultaneously.
 */
export function readInnerScroll(area: HTMLElement, readingAnchor: string, surface: string = DEFAULT_SURFACE): number | undefined {
  const state = innerScrollsIn.get(area)?.get(readingAnchor);
  if (!state) return undefined;
  if (state.bySurface.has(surface)) return state.bySurface.get(surface);
  if (state.activeSurface !== surface && !isSurfaceLive(area, readingAnchor, state.activeSurface)) {
    const handed = state.bySurface.get(state.activeSurface);
    state.activeSurface = surface;
    if (handed !== undefined && handed > 0) state.bySurface.set(surface, handed);
    return handed;
  }
  return undefined;
}

/** Clears the remembered inner scroll state for a report body (e.g. when the user explicitly closes it). */
export function forgetInnerScroll(area: HTMLElement, readingAnchor: string): void {
  innerScrollsIn.get(area)?.delete(readingAnchor);
}

/**
 * The History row the reading column keeps where it stands on the screen as rows arrive or go, if any, and by how much
 * it has still to scroll to keep it there (none once it has settled): read below its top, the first report in view or
 * the one a person pressed. At the top none is held, and rows reflow from there.
 */
export function heldReport(area: HTMLElement): Held | null {
  return heldIn.get(area)?.() ?? null;
}

/**
 * Restores a scroll position that the browser transiently clamped while a shrinking content box had not yet had its
 * starting height braced by motion. Only acts when the drop matches a bottom clamp within `restored` pixels and no
 * explicit scroll move owns the column.
 */
export function restoreClampedScroll(area: HTMLElement, restored: number): void {
  restoredIn.get(area)?.apply(restored);
}

/**
 * Runs a DOM write on a reading column whose layout is already current; if the column was scrolled away from the top
 * and the write increases its scrollHeight (e.g. expanding newly marked `data-near` rows from stand-in height),
 * passes the restored height to `restoreClampedScroll` so a browser bottom-clamp during the prior read is not mistaken
 * for user scrolling. At the top (`col.top <= 0` and no dropped scroll), runs `write` with no extra layout read.
 */
export function preserveClampedScroll(area: HTMLElement, write: () => void): void {
  const entry = restoredIn.get(area);
  if (!entry?.active()) { write(); return; }
  const before = area.scrollHeight;
  write();
  const restored = area.scrollHeight - before;
  if (restored > 0) entry.apply(restored);
}

/**
 * Marks an explicit programmatic scroll animation (such as a History link jump) as active in `area` until the returned
 * release function is called. While active, transient bottom-clamp restoration yields to the explicit move.
 */
export function holdExplicitScroll(area: HTMLElement): () => void {
  cancelResetReadingScroll(area);
  return explicitIn.get(area)?.begin() ?? (() => {});
}

/**
 * Records an explicit programmatic scroll move in `area`, discarding any pending clamp snapshot so a coinciding height
 * restoration never rewinds the explicit destination.
 */
export function noteExplicitScroll(area: HTMLElement): void {
  cancelResetReadingScroll(area);
  explicitIn.get(area)?.note();
}

/**
 * The reader's report position, scoped to its one scrollport and one task's pane (`place`). Browser anchoring is off on
 * the canvas; retain a report instead of an absolute scrollTop when records arrive above it or a disclosure moves it: the
 * row the person last pressed, until they move the column themselves, otherwise the first visible report (History's). Where the column's
 * end is too near to keep it (the oldest rows), room is lent under the end and taken back once it is out of view.
 * A close no one pressed lends no room: the column goes as far back as what is left under it needs. Where a row read
 * from inside gives its body up, it goes back to the start of that row, unless its heading, still seen, was pressed.
 * Explicit Back restoration remains the owner until it finishes. At the top a new report is allowed to appear normally.
 * An inline fold flow moves only where it is seen and glides into the available scroll range after a fold.
 */
export function useReaderReportPosition(content: RefObject<HTMLElement | null>, place: string | null,
  placing: RefObject<string | null>, rebaseDirection: () => void, foldFlow?: RefObject<HTMLElement | null>) {
  const rebaseRef = useRef(rebaseDirection);
  rebaseRef.current = rebaseDirection;
  // Snapshot of the live anchored position captured when `<Activity>` suspends this place, restored before paint on return.
  const suspended = useRef<{
    place: string;
    top: number;
    left: number;
    anchors: Anchor[];
    scrollFloor: number;
    /** The bodies open then: one closed by the time it is shown again closed while hidden. */
    open: HTMLElement[];
  } | null>(null);
  useLayoutEffect(() => {
    const node = content.current;
    const area = node?.matches(READING_SCOPE) ? node : node?.closest<HTMLElement>(READING_SCOPE) ?? node;
    const saved = suspended.current;
    suspended.current = null;
    if (!area || !place) {
      if (area) {
        const existing = columnsIn.get(area);
        if (existing) { existing.resumedPlace = null; retireColumn(area, existing); }
        innerScrollsIn.delete(area);
      }
      return;
    }
    if (saved && saved.place !== place) innerScrollsIn.delete(area);
    const hadColumn = columnsIn.get(area);
    const col = hadColumn ?? columnOf(area);
    col.active = true;
    col.resumedPlace = null;
    // The row held and, after it, the next ones in view, each with the key it moves by: one taken into another (a request
    // its reply takes in, the reply naming its key) is held as the row that took it; one that goes leaves the next to be
    // held, so the column still keeps what is read where it stands.
    let anchors: Anchor[] = [];
    let pressed: HTMLElement | null = null;
    // The view's layout boundary keeps its drawn glide out of the scroll range the anchor uses.
    const flow = foldFlow?.current;
    let foldGlide: Animation | undefined;
    // A sudden scrollTop drop seen in settle() before any scroll event: kept through the current frame in case a
    // sibling MutationObserver (useListMotion) runs right after and braces the shrunken content back to its prior height.
    let dropped: { top: number; to: number; anchors: Anchor[] } | null = null;
    // Count of active explicit programmatic scrolls (e.g. scrollReport glide) owning this column.
    let explicitMoves = 0;
    let scrollFloor = 0;
    // Cached DOM queries within the feed, invalidated on every childList mutation inside the column.
    let cachedFeed: HTMLElement | null | undefined = undefined;
    let cachedRows: HTMLElement[] | null = null;
    let cachedTopRows: Array<{ row: HTMLElement; index: number }> | null = null;
    let cachedReadingAnchors: HTMLElement[] | null = null;
    const invalidateDomCache = () => {
      cachedFeed = undefined;
      cachedRows = null;
      cachedTopRows = null;
      cachedReadingAnchors = null;
    };
    const getFeed = () => {
      if (cachedFeed === undefined) cachedFeed = area.querySelector<HTMLElement>("[data-report-feed]");
      return cachedFeed;
    };
    const getRows = (feedEl: HTMLElement) => {
      if (!cachedRows) {
        cachedRows = Array.from(feedEl.querySelectorAll<HTMLElement>("li[data-report-key], li[data-working-row], li[data-work-row]"));
        const topRows: Array<{ row: HTMLElement; index: number }> = [];
        let currentTop: HTMLElement | null = null;
        for (let i = 0; i < cachedRows.length; i++) {
          const row = cachedRows[i]!;
          if (currentTop && currentTop.contains(row)) continue;
          currentTop = row;
          topRows.push({ row, index: i });
        }
        cachedTopRows = topRows;
      }
      return { allRows: cachedRows, topRows: cachedTopRows! };
    };
    const getReadingAnchors = (feedEl: HTMLElement) => {
      if (!cachedReadingAnchors) cachedReadingAnchors = Array.from(feedEl.querySelectorAll<HTMLElement>("[data-reading-anchor]"));
      return cachedReadingAnchors;
    };
    // The furthest the column scrolls on lent room for a row of `height` at `top`: some of the row's own words stay in view
    // (not only trailing feed padding or sticky day headers), all of a row shorter than MIN_VISIBLE_CONTENT_PX.
    const floorFor = (top: number, height: number) => {
      const stickyHead = getFeed()?.querySelector<HTMLElement>(".day-head");
      return Math.max(0, Math.floor(top + height - Math.min(height, MIN_VISIBLE_CONTENT_PX) - (stickyHead?.offsetHeight ?? 0)));
    };
    const maxSafeScrollFloor = (anchorRow?: HTMLElement): number | null => {
      const feedEl = getFeed();
      let targetRow: HTMLElement | null = anchorRow && live(anchorRow) ? anchorRow : null;
      if (!targetRow && feedEl) {
        const { allRows } = getRows(feedEl);
        for (let i = allRows.length - 1; i >= 0; i--) {
          const row = allRows[i]!;
          if (live(row) && row.offsetHeight > 0) { targetRow = row; break; }
        }
      }
      if (!targetRow) return null;
      const height = targetRow.offsetHeight;
      return height > 0 ? floorFor(topIn(targetRow), height) : null;
    };
    const keepScrollRange = (top: number, anchorRow?: HTMLElement) => {
      let next = foldFlow ? 0 : Math.ceil(Math.max(0, top));
      if (next > 0) {
        const limit = maxSafeScrollFloor(anchorRow);
        if (limit !== null) next = Math.min(next, limit);
      }
      if (next === scrollFloor) return;
      scrollFloor = next;
      if (next > 0) area.style.setProperty("--reader-scroll-floor", `${next}px`);
      else area.style.removeProperty("--reader-scroll-floor");
    };
    scrollRangeIn.set(area, { keep: keepScrollRange, covers: top =>
      scrollFloor > 0 && Math.abs(scrollFloor - top) <= 1 && Math.abs(area.scrollHeight - area.clientHeight - scrollFloor) <= 1,
    });
    const topIn = (row: HTMLElement) => layoutTop(row) - layoutTop(area);
    const above = (body: HTMLElement, row: HTMLElement) => !row.contains(body) && !body.contains(row)
      && !!(body.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING);
    const px = (length: string) => Number.parseFloat(length) || 0;
    // Settles where the column stands once `closed` are closed: where `anchor` was read, or at the start of a row that
    // was read from inside and gave its body up. A pressed heading is held, on lent room, for as long as any of it shows.
    // The row that gave up what was read is held from then on: one above it, seen past its start, may still grow.
    const land = (anchor: Anchor, closed: readonly HTMLElement[]) => {
      let place = topIn(anchor.row) - (anchor.landing ?? anchor.offset);
      let folded: HTMLElement | null = null;
      for (const body of closed) {
        const row = body.closest<HTMLElement>("li");
        // Opened, a body can end shorter too: its heading gave way to it.
        if (!row || body.dataset.open === "true" || !anchor.row.contains(body) && !row.contains(anchor.row) || above(body, anchor.row)) continue;
        const room = getComputedStyle(area), head = px(getComputedStyle(row).scrollMarginTop);
        const line = place + px(room.scrollPaddingTop) + head;
        if (body.contains(anchor.row)) folded = row;
        if (pressed ? topIn(body) > line : topIn(row) >= line) continue;
        // The phone's header, out of sight while reading down, comes back as the column goes back up.
        place = Math.min(place, topIn(row) - px(room.getPropertyValue("--reader-header-h")) - head);
        folded = row;
        pressed = null;
        clearPressArrival(col);
      }
      if (folded && folded !== anchor.row) anchors.unshift(anchorAt(folded, topIn(folded) - col.top));
      landAt(Math.max(0, place));
    };
    const landAt = (place: number) => { for (const each of anchors) each.landing = topIn(each.row) - place; };
    // Stands the column where `anchor` lands, or as near as it scrolls on no lent room, and reads it from there: still
    // by that row, as long as it is in view and until the column is moved by hand.
    const standBy = ({ row, landing }: Anchor) => {
      keepScrollRange(0);
      area.scrollTop = topIn(row) - landing!;
      remember(area.scrollTop);
      const offset = topIn(row) - col.top;
      if (col.top > 0 && offset < area.clientHeight && offset + row.offsetHeight > 0)
        anchors = [anchorAt(row, offset), ...anchors.filter(each => each.row !== row)];
      rebaseRef.current();
    };
    // A row still read in the column: not one gone and drawn only as it fades out (inert, out of the flow), or in one.
    // What covers the whole column for a while (inert around it) leaves its rows read.
    const live = (row: HTMLElement) => isLiveIn(area, row);
    const motionKeysOf = (row: HTMLElement): readonly string[] =>
      row.closest<HTMLElement>("[data-motion-key]")?.dataset.motionKey?.split(" ").filter(Boolean) ?? [];
    const anchorAt = (row: HTMLElement, offset: number, handoffOnly = false,
      reading?: { key: string; block?: number }): Anchor => ({
      row,
      offset,
      keys: motionKeysOf(row),
      readingKey: reading?.key ?? (row.dataset.readingAnchor || undefined),
      readingBlock: reading?.block,
      handoffOnly: handoffOnly || undefined,
    });
    const readingBlocks = (anchor: HTMLElement): HTMLElement[] => {
      const first = anchor.firstElementChild;
      const host = first instanceof HTMLElement && first.children.length > 1 ? first : anchor;
      const blocks: HTMLElement[] = [];
      for (const child of host.children) if (child instanceof HTMLElement) blocks.push(child);
      return blocks;
    };
    const resolveReadingBlock = (anchor: HTMLElement, block?: number): HTMLElement =>
      block !== undefined ? (readingBlocks(anchor)[block] ?? anchor) : anchor;
    // Sole owner of turning a `[data-reading-anchor]` into an `Anchor`: when reading mid-body in the outer scroller
    // (e.g. phone layout where the report expands inline), pin the first visible block below the viewport top so width
    // changes across surfaces (working card -> History timeline) do not accumulate reflow drift from above.
    const readingAnchorAt = (
      node: HTMLElement,
      nodeTop: number,
      scrollTop: number,
      viewBottom: number,
      columnTop: number,
      handoffOnly: boolean,
    ): Anchor => {
      const readingKey = node.dataset.readingAnchor;
      if (readingKey && nodeTop < scrollTop) {
        const scroller = node.closest<HTMLElement>("[data-turn-whole]");
        const innerScrolls = !!scroller && scroller.scrollHeight > scroller.clientHeight + 2;
        if (!innerScrolls) {
          const blocks = readingBlocks(node);
          if (blocks.length > 1) {
            let chosen = -1;
            let chosenTop = 0;
            for (let i = 0; i < blocks.length; i++) {
              const block = blocks[i]!;
              const blockTop = layoutTop(block) - columnTop;
              const blockBottom = blockTop + block.offsetHeight;
              if (blockBottom <= scrollTop) continue;
              if (blockTop > viewBottom) break;
              if (chosen < 0) {
                chosen = i;
                chosenTop = blockTop;
              }
              if (blockTop >= scrollTop) {
                chosen = i;
                chosenTop = blockTop;
                break;
              }
            }
            if (chosen >= 0) {
              return anchorAt(blocks[chosen]!, chosenTop - scrollTop, handoffOnly, { key: readingKey, block: chosen });
            }
          }
        }
      }
      return anchorAt(node, nodeTop - scrollTop, handoffOnly);
    };
    const findReadingAnchor = (readingKey: string) => {
      const matches = [...area.querySelectorAll<HTMLElement>("[data-report-feed] [data-reading-anchor]")]
        .filter(other => live(other) && other.dataset.readingAnchor === readingKey);
      return matches.find(other => (other.dataset.readingSurface ?? DEFAULT_SURFACE) === DEFAULT_SURFACE) ?? matches[0];
    };
    const collectReadingAnchors = (nodes: Iterable<HTMLElement>, scrollTop: number, handoffOnly: boolean,
      layout?: { columnTop: number; viewHeight: number }): Anchor[] => {
      const listNodes = Array.isArray(nodes) ? nodes : Array.from(nodes);
      if (!listNodes.length) return [];
      const columnTop = layout?.columnTop ?? layoutTop(area);
      const viewBottom = scrollTop + (layout?.viewHeight ?? area.clientHeight);
      const candidates = new Map<string, Array<{ node: HTMLElement; top: number; overlap: number; surface: string }>>();
      for (const node of listNodes) {
        if (!live(node) || !node.dataset.readingAnchor) continue;
        const top = layoutTop(node) - columnTop;
        const height = node.offsetHeight;
        if (top > viewBottom || top + height <= scrollTop) continue;
        const overlap = Math.min(top + height, viewBottom) - Math.max(top, scrollTop);
        const key = node.dataset.readingAnchor;
        const surface = node.dataset.readingSurface ?? DEFAULT_SURFACE;
        const list = candidates.get(key) ?? [];
        list.push({ node, top, overlap, surface });
        candidates.set(key, list);
      }
      const found: Anchor[] = [];
      for (const [readingKey, list] of candidates) {
        const inner = innerScrollsIn.get(area)?.get(readingKey);
        let best = list[0]!;
        for (const item of list) if (item.overlap > best.overlap) best = item;
        if (inner?.lastScrolledSurface) {
          const preferred = list.find(item => item.surface === inner.lastScrolledSurface);
          if (preferred && preferred.overlap >= best.overlap * 0.5) best = preferred;
        }
        if (inner) inner.activeSurface = best.surface;
        found.push(readingAnchorAt(best.node, best.top, scrollTop, viewBottom, columnTop, handoffOnly));
        if (found.length === HELD_ROWS) break;
      }
      return found;
    };
    // The anchor's row, or else the live element that took it in by its reading anchor or motion key, held from then on.
    const held = (each: Anchor) => {
      if (each.readingKey) {
        if (live(each.row)) return !each.handoffOnly;
        const next = findReadingAnchor(each.readingKey);
        if (next) {
          each.row = resolveReadingBlock(next, each.readingBlock);
          each.keys = motionKeysOf(next);
          each.handoffOnly = false;
          each.relocated = true;
          return true;
        }
        return false;
      }
      if (live(each.row)) return true;
      const row = each.keys.length > 0
        ? [...area.querySelectorAll<HTMLElement>("[data-report-feed] li[data-motion-key]")]
          .find(other => {
            if (!live(other)) return false;
            const otherKeys = other.dataset.motionKey!.split(" ");
            return each.keys.some(key => otherKeys.includes(key));
          })
        : undefined;
      if (row) {
        each.row = row;
        each.keys = motionKeysOf(row);
        each.relocated = true;
      }
      return !!row;
    };
    const handoffReadKey = {};
    let cancelHandoffRead: (() => void) | null = null;
    const cancelDeferredReads = () => {
      cancelHandoffRead?.(); cancelHandoffRead = null;
    };
    const syncHandoffAnchors = (scrollTop: number) => {
      const feedEl = getFeed();
      const next = feedEl ? collectReadingAnchors(feedEl.querySelectorAll<HTMLElement>("[data-working-row] [data-reading-anchor]"), scrollTop, true) : [];
      if (next.length) anchors = next;
      else if (anchors.every(each => each.handoffOnly)) anchors = [];
    };
    const scheduleHandoffSync = () => {
      const feedEl = getFeed();
      if (!feedEl?.querySelector("[data-working-row] [data-reading-anchor]")) {
        if (anchors.every(each => each.handoffOnly)) anchors = [];
        return;
      }
      cancelHandoffRead = scheduleFrame(handoffReadKey, "read", () => {
        cancelHandoffRead = null;
        if (placing.current || col.cancelReset || pressed || col.top > 0) return;
        syncHandoffAnchors(0);
      });
    };
    // A row drawn on a ground of its own (the card at work) changes part by part. Reaching over the top of the view, it
    // is held by the first part still in view, so what an earlier part takes or gives back does not move what is read.
    const partInView = (row: HTMLElement, over: number) =>
      [...row.querySelector(":scope > [data-motion-ground]")?.children ?? []].find((part): part is HTMLElement =>
        part instanceof HTMLElement && part.offsetHeight > 0 && layoutTop(part) - layoutTop(row) + part.offsetHeight > over) ?? null;
    const remember = (scrollTop: number) => {
      cancelDeferredReads();
      clearPressArrival(col);
      col.top = scrollTop;
      anchors = []; pressed = null;
      if (placing.current) { keepScrollRange(0); return; }
      if (explicitMoves > 0) return;
      if (scrollTop <= 0) {
        keepScrollRange(0);
        syncHandoffAnchors(0);
        return;
      }
      const feedEl = getFeed();
      if (!feedEl) {
        if (scrollFloor > 0) keepScrollRange(0);
        return;
      }
      const layout = { columnTop: layoutTop(area), viewHeight: area.clientHeight };
      const viewBottom = scrollTop + layout.viewHeight;
      const readingNodes = getReadingAnchors(feedEl);
      if (readingNodes.length) {
        anchors.push(...collectReadingAnchors(readingNodes, scrollTop, false, layout));
      }
      const { allRows, topRows } = getRows(feedEl);
      const parentTopCache = new Map<Element | null, number>();
      const rowTop = (row: HTMLElement) => {
        const parent = row.offsetParent as HTMLElement | null;
        let parentTop = parentTopCache.get(parent);
        if (parentTop === undefined) {
          parentTop = parent ? layoutTop(parent) + parent.clientTop : 0;
          parentTopCache.set(parent, parentTop);
        }
        return row.offsetTop + parentTop - layout.columnTop;
      };
      // Top-level rows are disjoint and monotonically ordered in both top and bottom, whereas nested rows end before
      // their enclosing work row. Binary-search top-level rows, then walk forward from that top-level row in allRows so
      // enclosing parent rows in view are never skipped.
      let start = 0;
      let lo = 0, hi = topRows.length;
      let monotonic = true;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const entry = topRows[mid]!;
        if (!live(entry.row)) { monotonic = false; break; }
        if (rowTop(entry.row) + entry.row.offsetHeight <= scrollTop) lo = mid + 1;
        else hi = mid;
      }
      start = monotonic ? (lo < topRows.length ? topRows[lo]!.index : allRows.length) : 0;
      let rows = 0;
      for (let i = start; i < allRows.length; i++) {
        const row = allRows[i]!;
        if (!live(row)) continue;
        const top = rowTop(row);
        if (top + row.offsetHeight <= scrollTop) continue;
        if (rows && top > viewBottom) break;
        const part = top < scrollTop ? partInView(row, scrollTop - top) : null;
        anchors.push(part ? anchorAt(part, rowTop(row) + layoutTop(part) - layoutTop(row) - scrollTop) : anchorAt(row, top - scrollTop));
        if (++rows === HELD_ROWS) break;
      }
      // Ordinary scrolling can only shrink an existing floor; a held row or an explicit jump can lend room.
      if (scrollFloor > 0) keepScrollRange(anchors.length ? Math.min(scrollFloor, scrollTop) : 0);
    };
    const hasClampHeldAnchor = () =>
      pressed !== null || anchors.some(each => !!(each.readingKey || each.relocated || !live(each.row)));
    // The column shrank past col.top so the browser clamped scrollTop to the new end.
    const bottomClamped = (top: number) => {
      if (top >= col.top) return false;
      const max = Math.max(0, area.scrollHeight - area.clientHeight);
      return max < col.top - 0.5 && top >= max - 1;
    };
    // The row or opened report the column holds where it stands as what is drawn now is settled, if any. An explicit jump
    // can set scrollTop before its scroll event arrives: it has priority over the rows held before it.
    const arrive = () => arrivalIn.get(area)?.();
    // Scrolled by hand while a close carries the column: on from where it will stand, not from what is about to go.
    const movedOn = (top: number) => {
      if (top <= 0 || !anchors.some(each => each.landing !== undefined)) return false;
      const by = top - col.top;
      pressed = null;
      clearPressArrival(col);
      col.top = top;
      for (const each of anchors) {
        each.offset -= by;
        if (each.landing !== undefined) each.landing -= by;
      }
      return true;
    };
    const holding = () => {
      arrive();
      const top = area.scrollTop;
      if (placing.current || explicitMoves > 0) return null;
      if (top !== col.top) {
        // Keep an open reading target anchored for the whole layout change, including shrink after its first relocation.
        if (hasClampHeldAnchor() && bottomClamped(top)) return anchors.find(each => (pressed || each.readingKey || each.relocated || !live(each.row)) && held(each)) ?? null;
        // The hand's scroll is drawn before its event tells of it.
        if (bottomClamped(top) || !movedOn(top)) return null;
      }
      if (top <= 0 && !pressed) return anchors.find(each => (each.relocated || (!!each.handoffOnly && !live(each.row))) && held(each)) ?? null;
      return anchors.find(held) ?? null;
    };
    const settle = () => {
      if (placing.current || col.cancelReset) { anchors = []; pressed = null; clearPressArrival(col); dropped = null; keepScrollRange(0); return; }
      // Where a close was to leave the column goes with it, also one taken off the page on its way.
      if (!isTurnClosing(area)) for (const each of anchors) each.landing = undefined;
      // At the top with no active press or queued scroll event, skip reading scrollTop synchronously during
      // MutationObserver commits; only a relocating live reading anchor triggers scroll compensation.
      if (col.top === 0 && !pressed && !hasPendingScroll(area, area)
          && !anchors.some(each => !each.handoffOnly || each.relocated)) {
        const relocated = anchors.some(each => each.handoffOnly && !live(each.row)) ? holding() : null;
        if (!relocated) { scheduleHandoffSync(); return; }
      }
      // Picked first: what arrived may put the column elsewhere as it is asked.
      const anchor = holding(), top = area.scrollTop;
      if (!anchor) {
        if (!explicitMoves && top < col.top) {
          const snapshot = { top: col.top, to: top, anchors: [...anchors] };
          dropped = snapshot;
          requestAnimationFrame(() => { if (dropped === snapshot) dropped = null; });
        }
        remember(top);
        return;
      }
      const shift = topIn(anchor.row) - top - anchor.offset;
      if (Math.abs(shift) >= 1 || top !== col.top) {
        const target = top + shift;
        keepScrollRange(target, anchor.row);
        area.scrollTop = Math.max(0, target);
        col.top = area.scrollTop;
        // Draw any shift the scroll range cannot absorb from the held position to its landing.
        const remaining = col.top - target;
        if (flow && pressed === anchor.row && Math.abs(remaining) >= 1) {
          // Settle the layout anchor now so observers do not add the same shift to the running glide.
          anchor.offset -= remaining;
          foldGlide = glideReading(flow, remaining, "out");
        }
        // This is layout compensation, not a person's reading movement that hides the phone's header.
        rebaseRef.current();
      }
      anchor.relocated = false;
      // While a press opens a live report, attach its newly mounted reading anchor behind the pressed row so an immediate
      // handoff before letGo() still preserves the reading position.
      const finalTop = area.scrollTop;
      const columnTop = layoutTop(area);
      if (pressed && live(pressed)) {
        const inner = pressed.querySelector<HTMLElement>("[data-reading-anchor]");
        if (inner?.dataset.readingAnchor && !anchors.some(each => each.readingKey === inner.dataset.readingAnchor)) {
          const innerTop = layoutTop(inner) - columnTop;
          anchors.push(readingAnchorAt(inner, innerTop, finalTop, finalTop + area.clientHeight, columnTop, finalTop <= 0));
        }
      }
      // The rows held after it are kept where they are now, not where they were when the column last moved: one that
      // moved under the row held (a row arriving between them) is held there once that row goes.
      anchors = anchors.filter(each => each.handoffOnly ? live(each.row) : held(each));
      for (const each of anchors) if (each !== anchor) each.offset = layoutTop(each.row) - columnTop - finalTop;
    };
    // A scroll that is its own compensation echoing back, or a clamp of a held target, is a layout change.
    const scrolled = (top: number) => {
      if (col.cancelReset) return;
      if (top === col.top) return;
      if (top < col.top && hasClampHeldAnchor()) {
        if (holding()) { settle(); return; }
        top = area.scrollTop;
      }
      if (dropped && dropped.to !== top) dropped = null;
      if (movedOn(top)) return;
      remember(top);
    };
    col.clearState = () => {
      cancelDeferredReads();
      clearPressArrival(col);
      anchors = [];
      pressed = null;
      dropped = null;
      keepScrollRange(0);
    };
    heldIn.set(area, () => {
      // No row is held while nothing is anchored, pressed or waiting to be scrolled: skip reading the column's scroll
      // position (which would lay out the freshly committed feed) on the way to that conclusion.
      if (!pressed && !anchors.length && !hasPendingScroll(area, area)) return null;
      flushScroll(area);
      const anchor = holding();
      if (!anchor) return null;
      const shift = topIn(anchor.row) - area.scrollTop - anchor.offset;
      // Where the column is to stand, not how far it still has to go: it may have been scrolled there already.
      return { row: anchor.row, shift, key: anchor.keys[0], scrollTop: Math.max(0, area.scrollTop + shift) };
    });
    restoredIn.set(area, {
      active: () => !placing.current && explicitMoves === 0 && (col.top > 0 || dropped !== null),
      apply: restored => {
        if (placing.current || explicitMoves > 0 || restored <= 0) return;
        arrive();
        const top = area.scrollTop;
        const prior = dropped && dropped.to === top ? dropped : null;
        const was = prior ? prior.top : col.top;
        const max = area.scrollHeight - area.clientHeight;
        if (top < was && top + restored >= max - 1) {
          const next = Math.min(was, max);
          area.scrollTop = next;
          if (prior) { anchors = prior.anchors; dropped = null; }
          if (next >= was - 0.5) {
            col.top = area.scrollTop;
            keepScrollRange(anchors.length ? col.top : 0);
          } else {
            col.top = was;
            keepScrollRange(anchors.length ? next : 0);
          }
          rebaseRef.current();
        }
      },
    });
    explicitIn.set(area, {
      begin() {
        explicitMoves++;
        dropped = null;
        pressed = null;
        clearPressArrival(col);
        let active = true;
        return () => {
          if (!active) return;
          active = false;
          explicitMoves = Math.max(0, explicitMoves - 1);
          dropped = null;
          remember(area.scrollTop);
        };
      },
      note() {
        dropped = null;
        pressed = null;
        clearPressArrival(col);
        remember(area.scrollTop);
      },
    });
    innerScrolledIn.set(area, () => {
      if (placing.current || pressed) return;
      const top = area.scrollTop;
      if (top <= 0) syncHandoffAnchors(0);
      else remember(top);
    });
    const pressArrivalKey = {};
    const letGo = () => { clearPressArrival(col); settle(); pressed = null; remember(area.scrollTop); };
    const press = (row: HTMLElement) => {
      if (placing.current || !area.contains(row)) return;
      cancelDeferredReads();
      const cancelledShift = syncFoldsToPinnedRow(area, row);
      pressed = row;
      col.top = area.scrollTop;
      anchors = [anchorAt(row, topIn(row) - col.top + cancelledShift)];
      keepScrollRange(col.top, row);
      if (Math.abs(cancelledShift) >= 1) settle();
      clearPressArrival(col);
      // Wait one frame for any disclosure toggled by this press to start, then release once all folds in `area` arrive.
      // Uses the shared scroll-hub frame so arrival checks share one read pass with scroll listeners.
      let cancelled = false;
      let cancelStart: (() => void) | null = null;
      let stopArrival: (() => void) | null = null;
      const cancel = () => {
        cancelled = true;
        cancelStart?.(); cancelStart = null;
        stopArrival?.(); stopArrival = null;
        if (col.cancelPressArrival === cancel) col.cancelPressArrival = null;
      };
      col.cancelPressArrival = cancel;
      cancelStart = scheduleFrame(pressArrivalKey, "read", () => {
        cancelStart = null;
        if (cancelled) return;
        stopArrival = onArrival(area, () => {
          stopArrival = null;
          if (!cancelled && pressed === row) letGo();
        });
      });
    };
    pressedIn.set(area, press);
    // A fold pressed during a glide starts with a fresh anchor, even after the previous disclosure has settled.
    const pressWhileGliding = (event: MouseEvent) => {
      if (foldGlide?.playState !== "running" || !(event.target instanceof Element)) return;
      const row = event.target.closest<HTMLElement>("button[aria-expanded]");
      if (row) press(row);
    };
    flow?.addEventListener("click", pressWhileGliding, true);
    // Title/reason changes above the feed and folding within it both move the report. Only this reader's
    // reading layout is observed; transform animations deliberately do not establish new layout positions.
    const sizes = new ResizeObserver(settle);
    const watched = new Set<Element>();
    const feed = "[data-report-feed]";
    const holdsFeed = (node: Node) => node instanceof Element && (node.matches(feed) || !!node.querySelector(feed));
    const watchLayout = () => {
      const next = new Set<Element>([...area.children, ...area.querySelectorAll(feed)]);
      for (const node of watched) if (!next.has(node)) { sizes.unobserve(node); watched.delete(node); }
      for (const node of next) if (!watched.has(node)) { sizes.observe(node); watched.add(node); }
    };
    // Sole owner of which row stays pinned in this column and synchronous scroll settlement whenever a disclosure
    // commits a layout height change (opening immediately or closing upon completion).
    col.stopFoldAnchor?.();
    const pinnedRow = () => {
      arrive();
      return pressed && live(pressed) ? pressed : holding()?.row ?? null;
    };
    const onHeightCommit = (closed: readonly HTMLElement[]) => {
      if (closed.length && !foldFlow && !placing.current && explicitMoves === 0) {
        flushScroll(area);
        // The scroller may already stand at its new end, short of where the row was held.
        const anchor = holding() ?? (bottomClamped(area.scrollTop) ? anchors.find(held) : undefined);
        // One that closed at once has settled nothing yet.
        if (anchor && anchor.landing === undefined) land(anchor, closed);
        if (!pressed && !isTurnClosing(area)) {
          if (anchor) standBy(anchors.find(held)!);
          else { keepScrollRange(0); remember(area.scrollTop); rebaseRef.current(); }
          return;
        }
      }
      settle();
    };
    // A close leaves less under the held row. The column goes to where it will stand (`landing`) along the fold's curve;
    // a pressed row stays where it is as far as the room lent under the end reaches (floorFor).
    const footScroll = {
      starts: (body: HTMLElement, shrink: number) => {
        flushScroll(area);
        const anchor = foldFlow ? null : holding();
        if (!anchor) return;
        land(anchor, [body]);
        if (pressed) return;
        const end = area.scrollHeight - area.clientHeight - (above(body, anchor.row) ? 0 : shrink);
        landAt(Math.max(0, Math.min(topIn(anchor.row) - anchor.landing!, end)));
      },
      lost: (body: HTMLElement, shrink: number) => {
        const row = pinnedRow();
        // The inline flow glides there itself once the height goes (settle).
        if (foldFlow && row) return 0;
        const top = area.scrollTop;
        const over = row && above(body, row) ? shrink : 0;
        const end = area.scrollHeight - shrink - area.clientHeight;
        const landing = pressed ? undefined : anchors.find(each => each.row === row)?.landing;
        const height = row ? row.offsetHeight - (row.contains(body) ? shrink : 0) : 0;
        const stays = landing !== undefined ? Math.min(topIn(row!) - landing - over, end)
          : Math.max(end, row && height > 0 ? floorFor(topIn(row) - over, height) : 0);
        return Math.max(0, top - over - Math.max(0, stays));
      },
      // The column's own move: each row is held where it is carried.
      moveTo: (top: number) => {
        area.scrollTop = top;
        col.top = area.scrollTop;
        for (const each of anchors) each.offset = topIn(each.row) - col.top;
      },
    };
    // One press can close a part out of sight and one in sight, both over what was pressed: the pressed row stays the one
    // held, as it stands below the row seen next to the part out of sight.
    const keepRow = (row: HTMLElement) => {
      const pressedBelow = pressed && live(pressed) && row.compareDocumentPosition(pressed) & Node.DOCUMENT_POSITION_FOLLOWING;
      if (!pressedBelow) press(row);
    };
    col.stopFoldAnchor = registerFoldAnchor(area, {
      pinnedRow, keepRow, onHeightCommit, footScroll,
      foldsWhereSeen: !!foldFlow,
    });
    const stopMutations = observeSubtree(area, records => {
      invalidateDomCache();
      // Updates within an existing feed still settle its anchor. Only changed layout targets need a new watch.
      if (records.some(({ target, addedNodes, removedNodes }) => target === area
          || Array.from(addedNodes).some(holdsFeed) || Array.from(removedNodes).some(holdsFeed))) watchLayout();
      settle();
    });
    watchLayout();
    const unwatchScroll = subscribeScroll(area, (_target, top) => scrolled(top), "read");
    if (!placing.current && saved && saved.place === place) {
      cancelResetReadingScroll(area);
      col.resumedPlace = place;
      if (saved.left !== 0) area.scrollLeft = saved.left;
      const closed = saved.open.filter(body => body.isConnected && body.dataset.open === "false");
      // What closed while the column was hidden is shown closed, rather than closing now.
      if (closed.length) settleFolds(area);
      const resumed = saved.top > 0 || saved.anchors.some(each => each.relocated || (!!each.handoffOnly && !live(each.row)))
        ? saved.anchors.find(held) : undefined;
      if (resumed && closed.length) {
        anchors = [resumed];
        if (resumed.landing === undefined) land(resumed, closed);
        standBy(anchors[0]!);
      } else if (resumed) {
        const want = Math.max(0, topIn(resumed.row) - resumed.offset);
        keepScrollRange(saved.scrollFloor, resumed.row);
        area.scrollTop = want;
        if (area.scrollTop < want - 1) {
          keepScrollRange(want, resumed.row);
          area.scrollTop = want;
        }
        col.top = area.scrollTop;
        resumed.relocated = false;
        anchors = saved.anchors.filter(each => each.handoffOnly ? live(each.row) : held(each));
        for (const each of anchors) if (each !== resumed) each.offset = topIn(each.row) - col.top;
        rebaseRef.current();
      } else if (saved.top > 0) {
        keepScrollRange(saved.scrollFloor);
        area.scrollTop = saved.top;
        remember(area.scrollTop);
        rebaseRef.current();
      } else if (hadColumn && col.top === 0 && !hasPendingScroll(area, area)) {
        col.top = 0;
        scheduleHandoffSync();
      } else {
        if (area.scrollTop !== 0) {
          area.scrollTop = 0;
          rebaseRef.current();
        }
        remember(0);
      }
    } else if (col.cancelReset) {
      // A top reset is still queued for the shared frame's write phase; keep canonical `col.top` until it runs.
    } else if (hadColumn && col.top === 0 && !hasPendingScroll(area, area)) {
      col.top = 0;
      scheduleHandoffSync();
    } else {
      remember(area.scrollTop);
    }
    return () => {
      cancelDeferredReads();
      if (placing.current || col.cancelReset) {
        // Initial restoration or a queued top reset had not finished before hiding: drop any live snapshot so reveal restarts cleanly.
        suspended.current = null;
      } else {
        flushScroll(area);
        if (col.top === 0 && anchors.length === 0 && scrollFloor === 0) {
          suspended.current = { place, top: 0, left: 0, anchors: [], scrollFloor: 0, open: [] };
        } else {
          const visible = area.getClientRects().length > 0;
          if (visible && area.scrollTop !== col.top) remember(area.scrollTop);
          suspended.current = {
            place,
            top: visible ? area.scrollTop : col.top,
            left: visible ? area.scrollLeft : 0,
            anchors: anchors.map(each => ({ ...each })),
            scrollFloor,
            open: [...area.querySelectorAll<HTMLElement>("[data-report-feed] li [data-disclosure-body]")]
              .filter(body => body.dataset.open === "true" || isFolding(body)),
          };
        }
      }
      clearPressArrival(col);
      col.stopFoldAnchor?.();
      col.stopFoldAnchor = null;
      stopMutations(); sizes.disconnect(); unwatchScroll();
      flow?.removeEventListener("click", pressWhileGliding, true);
      foldGlide?.cancel();
      if (flow) settleFolds(flow);
      col.active = false;
      col.resumedPlace = null;
      col.clearState = null;
      queueMicrotask(() => retireColumn(area, col));
      pressedIn.delete(area); heldIn.delete(area); restoredIn.delete(area); explicitIn.delete(area); innerScrolledIn.delete(area); scrollRangeIn.delete(area); keepScrollRange(0);
    };
  }, [content, place, placing, foldFlow]);
}

/**
 * What a press opens under `row` comes into view: the pressed thing goes up by as much as what it opened lies below the
 * column's end, and no further than half of what is seen of the column, whose foot the input stands over on a phone.
 * Called as it starts to unfold, what is whole by then (it is laid out at its full height) comes in one move with it.
 */
export function revealUnfolding(row: HTMLElement) {
  const area = row.closest<HTMLElement>("[data-reader-content]"), opened = row.nextElementSibling;
  if (!area || !opened) return;
  const { top, bottom } = area.getBoundingClientRect(), end = bottom - Math.max(24, Number.parseFloat(getComputedStyle(area).scrollPaddingBottom) || 0);
  const below = Math.min(opened.getBoundingClientRect().bottom - end, row.getBoundingClientRect().top - (top + end) / 2);
  if (below > 0) {
    noteExplicitScroll(area);
    area.scrollBy({ top: below, behavior: reducedMotion() ? "auto" : "smooth" });
  }
}

/** For a row that unfolds on a press (`ask`): what it opens comes into view in one move with its unfolding. */
export function useRevealUnfolding<T extends HTMLElement>(open: boolean) {
  const row = useRef<T>(null), asked = useRef(false);
  useEffect(() => {
    if (open && asked.current && row.current) revealUnfolding(row.current);
    asked.current = false;
  }, [open]);
  return { row, ask: () => { asked.current = true; } };
}

/** The same, once it has opened: for what still fills in as it unfolds. */
export const revealOpened = (row: HTMLElement) => onArrival(row.nextElementSibling, () => revealUnfolding(row));
