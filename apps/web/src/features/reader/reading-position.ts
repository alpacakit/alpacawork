import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Held } from "@/lib/motion";
import { layoutTop } from "@/lib/reading-scroll";
import { flushScroll, subscribeScroll } from "@/lib/scroll-hub";
import { observeSubtree } from "./observe-subtree";

/** Each reading column's way to hold the row a person pressed (keepPressedRow), while its position is owned here. */
const pressedIn = new WeakMap<HTMLElement, (row: HTMLElement) => void>();
const READING_SCOPE = "[data-reader-content]";

/**
 * A row a person pressed opens where it was pressed, in any pane of the reader: in History only one report card stands
 * open, so the press can close one above it, and the row itself changes its head; elsewhere what it opens or shows above
 * it can change its length. The reading position holds that row, not the first one in view.
 */
export function keepPressedRow(row: HTMLElement): void {
  const area = row.closest<HTMLElement>(READING_SCOPE);
  if (area) pressedIn.get(area)?.(row);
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
  /** True once a reading/motion anchor has relocated to a replacement element and is awaiting settle() to apply scroll. */
  relocated?: boolean;
};
/** How many rows in view a column remembers to hold, the first first: enough that one going leaves another. */
const HELD_ROWS = 3;
/** Each reading column's report it keeps still on the screen as the column changes (heldReport). */
const heldIn = new WeakMap<HTMLElement, () => Held | null>();
/** Each reading column's way to restore a scrollTop clamped during a transient shrink whose height was just braced back. */
const restoredIn = new WeakMap<HTMLElement, (restored: number) => void>();
/** Each reading column's explicit-scroll owner: tracks active programmatic jumps and records intentional scroll writes. */
const explicitIn = new WeakMap<HTMLElement, { begin: () => () => void; note: () => void }>();
/** The scrollport range used by both a held report and restoration of a previously held position. */
const scrollRangeIn = new WeakMap<HTMLElement, { keep: (top: number) => void; covers: (top: number) => boolean }>();
/** Place whose live anchored position was just resumed on reveal from a hidden `<Activity>` period. */
const resumedPlaceIn = new WeakMap<HTMLElement, string>();

/** Consumes whether `area` just resumed its live anchored position for `place` after being hidden. */
export function takeResumedPlace(area: HTMLElement | null, place: string | null): boolean {
  if (!area || place === null || resumedPlaceIn.get(area) !== place) return false;
  resumedPlaceIn.delete(area);
  return true;
}

export function atHeldScrollLimit(area: HTMLElement, top: number): boolean {
  return scrollRangeIn.get(area)?.covers(top) ?? false;
}

export function restoreHeldScrollLimit(area: HTMLElement, top: number) {
  scrollRangeIn.get(area)?.keep(top);
  area.scrollTop = top;
}

/** Display surface carrying an opened report body (`data-reading-surface`), distinct from report identity (`data-reading-anchor`). */
export type ReadingSurface = "live-done" | "live-flow" | "history";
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
 * identity (`readingAnchor`), and display surface (`surface`), so handing off from either the working card's person
 * row (`live-done`) or its flow (`live-flow`) to History (`history`) restores the exact surface the user was reading.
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
  restoredIn.get(area)?.(restored);
}

/**
 * Marks an explicit programmatic scroll animation (such as a History link jump) as active in `area` until the returned
 * release function is called. While active, transient bottom-clamp restoration yields to the explicit move.
 */
export function holdExplicitScroll(area: HTMLElement): () => void {
  return explicitIn.get(area)?.begin() ?? (() => {});
}

/**
 * Records an explicit programmatic scroll move in `area`, discarding any pending clamp snapshot so a coinciding height
 * restoration never rewinds the explicit destination.
 */
export function noteExplicitScroll(area: HTMLElement): void {
  explicitIn.get(area)?.note();
}

/**
 * The reader's report position, scoped to its one scrollport and one task's pane (`place`). Browser anchoring is off on
 * the canvas; retain a report instead of an absolute scrollTop when records arrive above it or a disclosure moves it: the
 * row the person last pressed, until they move the column themselves, otherwise the first visible report (History's). Where the column's
 * end is too near to keep it (the oldest rows), room is lent under the end and taken back once it is out of view.
 * Explicit Back restoration remains the owner until it finishes. At the top a new report is allowed to appear normally.
 */
export function useReaderReportPosition(content: RefObject<HTMLElement | null>, place: string | null,
  placing: RefObject<string | null>, rebaseDirection: () => void) {
  const rebaseRef = useRef(rebaseDirection);
  rebaseRef.current = rebaseDirection;
  // Snapshot of the live anchored position captured when `<Activity>` suspends this place, restored before paint on return.
  const suspended = useRef<{
    place: string;
    top: number;
    left: number;
    anchors: Anchor[];
    scrollFloor: number;
  } | null>(null);
  useLayoutEffect(() => {
    const node = content.current;
    const area = node?.matches(READING_SCOPE) ? node : node?.closest<HTMLElement>(READING_SCOPE) ?? node;
    const saved = suspended.current;
    suspended.current = null;
    if (area) resumedPlaceIn.delete(area);
    if (!area || !place) {
      if (area) innerScrollsIn.delete(area);
      return;
    }
    if (saved && saved.place !== place) innerScrollsIn.delete(area);
    // The row held and, after it, the next ones in view, each with the key it moves by: one taken into another (a request
    // its reply takes in, the reply naming its key) is held as the row that took it; one that goes leaves the next to be
    // held, so the column still keeps what is read where it stands.
    let anchors: Anchor[] = [];
    let pressed: HTMLElement | null = null;
    let rememberedTop = 0;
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
    const keepScrollRange = (top: number) => {
      const next = Math.ceil(Math.max(0, top));
      if (next === scrollFloor) return;
      scrollFloor = next;
      if (next > 0) area.style.setProperty("--reader-scroll-floor", `${next}px`);
      else area.style.removeProperty("--reader-scroll-floor");
    };
    scrollRangeIn.set(area, { keep: keepScrollRange, covers: top =>
      scrollFloor > 0 && Math.abs(scrollFloor - top) <= 1 && Math.abs(area.scrollHeight - area.clientHeight - scrollFloor) <= 1,
    });
    const topIn = (row: HTMLElement) => layoutTop(row) - layoutTop(area);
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
      const candidates = new Map<string, Array<{ node: HTMLElement; top: number; height: number; overlap: number; surface: string }>>();
      for (const node of listNodes) {
        if (!live(node) || !node.dataset.readingAnchor) continue;
        const top = layoutTop(node) - columnTop;
        const height = node.offsetHeight;
        if (top > viewBottom || top + height <= scrollTop) continue;
        const overlap = Math.min(top + height, viewBottom) - Math.max(top, scrollTop);
        const key = node.dataset.readingAnchor;
        const surface = node.dataset.readingSurface ?? DEFAULT_SURFACE;
        const list = candidates.get(key) ?? [];
        list.push({ node, top, height, overlap, surface });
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
        const scroller = best.node.closest<HTMLElement>("[data-turn-whole]");
        const innerScrolls = !!scroller && scroller.scrollHeight > scroller.clientHeight + 2;
        // When reading mid-body in the outer scroller (e.g. phone layout where the report body expands inline),
        // anchor to the first visible block rather than the off-screen top of the whole report so width changes
        // across surfaces (working card -> History timeline) do not accumulate reflow drift from above.
        let picked: Anchor | null = null;
        if (!innerScrolls && best.top < scrollTop) {
          const blocks = readingBlocks(best.node);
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
              picked = anchorAt(blocks[chosen]!, chosenTop - scrollTop, handoffOnly, { key: readingKey, block: chosen });
            }
          }
        }
        found.push(picked ?? anchorAt(best.node, best.top - scrollTop, handoffOnly));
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
    const syncHandoffAnchors = () => {
      const feedEl = getFeed();
      const next = feedEl ? collectReadingAnchors(feedEl.querySelectorAll<HTMLElement>("[data-working-row] [data-reading-anchor]"), area.scrollTop, true) : [];
      if (next.length) anchors = next;
      else if (anchors.every(each => each.handoffOnly)) anchors = [];
    };
    const remember = (scrollTop: number) => {
      rememberedTop = scrollTop;
      anchors = []; pressed = null;
      if (placing.current || explicitMoves > 0) { keepScrollRange(0); return; }
      if (scrollTop <= 0) {
        keepScrollRange(0);
        syncHandoffAnchors();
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
          parentTop = parent ? layoutTop(parent) : 0;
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
        anchors.push(anchorAt(row, top - scrollTop));
        if (++rows === HELD_ROWS) break;
      }
      // Only shrink or clear an already lent floor during ordinary scrolling; lending happens when holding a layout change.
      if (scrollFloor > 0) keepScrollRange(anchors.length ? Math.min(scrollFloor, scrollTop) : 0);
    };
    const hasClampHeldAnchor = () =>
      pressed !== null || anchors.some(each => !!(each.readingKey || each.relocated || !live(each.row)));
    // The column shrank past rememberedTop so the browser clamped scrollTop to the new end.
    const bottomClamped = (top: number) => {
      if (top >= rememberedTop) return false;
      const max = Math.max(0, area.scrollHeight - area.clientHeight);
      return max < rememberedTop - 0.5 && top >= max - 1;
    };
    // The row or opened report the column holds where it stands as what is drawn now is settled, if any. An explicit jump
    // can set scrollTop before its scroll event arrives: it has priority over the rows held before it.
    const holding = () => {
      const top = area.scrollTop;
      if (placing.current || explicitMoves > 0) return null;
      if (top !== rememberedTop) {
        // Keep an open reading target anchored for the whole layout change, including shrink after its first relocation.
        if (hasClampHeldAnchor() && bottomClamped(top)) return anchors.find(each => (pressed || each.readingKey || each.relocated || !live(each.row)) && held(each)) ?? null;
        return null;
      }
      if (top <= 0 && !pressed) return anchors.find(each => (each.relocated || (!!each.handoffOnly && !live(each.row))) && held(each)) ?? null;
      return anchors.find(held) ?? null;
    };
    const settle = () => {
      if (placing.current) { anchors = []; pressed = null; dropped = null; keepScrollRange(0); return; }
      // At the top with no active press, only a relocating live reading anchor triggers scroll compensation; normal
      // mutations merely keep the live anchor's current offset fresh until handoff.
      if (rememberedTop === 0 && area.scrollTop === 0 && !pressed && !anchors.some(each => !each.handoffOnly || each.relocated)) {
        const relocated = holding();
        if (!relocated) { syncHandoffAnchors(); return; }
      }
      const top = area.scrollTop, anchor = holding();
      if (!anchor) {
        if (!explicitMoves && top < rememberedTop) {
          const snapshot = { top: rememberedTop, to: top, anchors: [...anchors] };
          dropped = snapshot;
          requestAnimationFrame(() => { if (dropped === snapshot) dropped = null; });
        }
        remember(top);
        return;
      }
      const shift = topIn(anchor.row) - top - anchor.offset;
      if (Math.abs(shift) >= 1 || top !== rememberedTop) {
        const want = Math.max(0, top + shift);
        keepScrollRange(want);
        area.scrollTop = want;
        rememberedTop = area.scrollTop;
        // This is layout compensation, not a person's reading movement that hides the phone's header.
        rebaseRef.current();
      }
      anchor.relocated = false;
      // While a press opens a live report, attach its newly mounted reading anchor behind the pressed row so an immediate
      // handoff before letGo() still preserves the reading position.
      if (pressed && live(pressed)) {
        const inner = pressed.querySelector<HTMLElement>("[data-reading-anchor]");
        if (inner?.dataset.readingAnchor && !anchors.some(each => each.readingKey === inner.dataset.readingAnchor)) {
          anchors.push(anchorAt(inner, topIn(inner) - area.scrollTop, area.scrollTop <= 0));
        }
      }
      // The rows held after it are kept where they are now, not where they were when the column last moved: one that
      // moved under the row held (a row arriving between them) is held there once that row goes.
      anchors = anchors.filter(each => each.handoffOnly ? live(each.row) : held(each));
      for (const each of anchors) if (each !== anchor) each.offset = topIn(each.row) - area.scrollTop;
    };
    // A scroll that is its own compensation echoing back, or a clamp of a held target, is a layout change.
    const scrolled = (top: number) => {
      if (top === rememberedTop) return;
      if (top < rememberedTop && hasClampHeldAnchor() && holding()) { settle(); return; }
      if (dropped && dropped.to !== top) dropped = null;
      remember(top);
    };
    heldIn.set(area, () => {
      flushScroll(area);
      const anchor = holding();
      if (!anchor) return null;
      const shift = topIn(anchor.row) - area.scrollTop - anchor.offset;
      const want = Math.max(0, area.scrollTop + shift);
      return { row: anchor.row, shift, key: anchor.keys[0], scrollDelta: want - rememberedTop };
    });
    restoredIn.set(area, restored => {
      if (placing.current || explicitMoves > 0 || restored <= 0) return;
      const top = area.scrollTop;
      const prior = dropped && dropped.to === top ? dropped : null;
      const was = prior ? prior.top : rememberedTop;
      const max = area.scrollHeight - area.clientHeight;
      if (top < was && top + restored >= max - 1) {
        area.scrollTop = Math.min(was, max);
        rememberedTop = area.scrollTop;
        if (prior) { anchors = prior.anchors; dropped = null; }
        keepScrollRange(anchors.length ? rememberedTop : 0);
        rebaseRef.current();
      }
    });
    explicitIn.set(area, {
      begin() {
        explicitMoves++;
        dropped = null;
        pressed = null;
        keepScrollRange(0);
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
        remember(area.scrollTop);
      },
    });
    innerScrolledIn.set(area, () => {
      if (placing.current || pressed) return;
      if (area.scrollTop <= 0) syncHandoffAnchors();
      else remember(area.scrollTop);
    });
    pressedIn.set(area, row => {
      if (placing.current || !area.contains(row)) return;
      pressed = row;
      rememberedTop = area.scrollTop;
      anchors = [anchorAt(row, topIn(row) - rememberedTop)];
      keepScrollRange(rememberedTop);
      // Where nothing moves (reduced motion), no transition ends: the press has settled by its second frame.
      requestAnimationFrame(() => requestAnimationFrame(() => { if (pressed === row && !disclosing()) letGo(); }));
    });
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
    const ownsDisclosure = (node: EventTarget | null): node is Element =>
      node instanceof Element && node.matches("[data-disclosure-body]") && node.closest(READING_SCOPE) === area;
    const disclosing = () => (area.getAnimations?.({ subtree: true }) ?? []).some(each => each.playState === "running"
      && each.effect instanceof KeyframeEffect && each.effect.target instanceof Element
      && ownsDisclosure(each.effect.target.closest("[data-disclosure-body]")));
    const letGo = () => { settle(); pressed = null; remember(area.scrollTop); };
    // A card closing above while the pressed one opens below can leave the column's height as it was: each moving
    // disclosure is observed itself while it moves, so the report is held on every frame, after its layout.
    const unfolding = (event: Event) => {
      if (ownsDisclosure(event.target)) sizes.observe(event.target);
    };
    // Once the press's own disclosures have settled, the pressed row is held no longer than any other: what comes after
    // (a new report at the top) is placed as it was before the press.
    const unfolded = (event: Event) => {
      if (!ownsDisclosure(event.target)) return;
      if (!watched.has(event.target)) sizes.unobserve(event.target);
      if (pressed && !disclosing()) letGo();
    };
    area.addEventListener("transitionrun", unfolding);
    area.addEventListener("transitionend", unfolded);
    area.addEventListener("transitioncancel", unfolded);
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
      resumedPlaceIn.set(area, place);
      area.scrollLeft = saved.left;
      const resumed = saved.top > 0 || saved.anchors.some(each => each.relocated || (!!each.handoffOnly && !live(each.row)))
        ? saved.anchors.find(held) : undefined;
      if (resumed) {
        const want = Math.max(0, topIn(resumed.row) - resumed.offset);
        keepScrollRange(saved.scrollFloor);
        area.scrollTop = want;
        if (area.scrollTop < want - 1) {
          keepScrollRange(want);
          area.scrollTop = want;
        }
        rememberedTop = area.scrollTop;
        resumed.relocated = false;
        anchors = saved.anchors.filter(each => each.handoffOnly ? live(each.row) : held(each));
        for (const each of anchors) if (each !== resumed) each.offset = topIn(each.row) - area.scrollTop;
        rebaseRef.current();
      } else if (saved.top > 0) {
        keepScrollRange(saved.scrollFloor);
        area.scrollTop = saved.top;
        remember(area.scrollTop);
        rebaseRef.current();
      } else {
        remember(area.scrollTop);
      }
    } else {
      remember(area.scrollTop);
    }
    return () => {
      if (placing.current) {
        // Initial restoration had not finished before hiding: drop any live snapshot so reveal restarts restoration.
        suspended.current = null;
      } else {
        const visible = area.getClientRects().length > 0;
        if (visible) {
          flushScroll(area);
          if (area.scrollTop !== rememberedTop) remember(area.scrollTop);
        }
        suspended.current = {
          place,
          top: visible ? area.scrollTop : rememberedTop,
          left: visible ? area.scrollLeft : 0,
          anchors: anchors.map(each => ({ ...each })),
          scrollFloor,
        };
      }
      stopMutations(); sizes.disconnect(); unwatchScroll();
      for (const type of ["transitionrun", "transitionend", "transitioncancel"] as const) area.removeEventListener(type, type === "transitionrun" ? unfolding : unfolded);
      resumedPlaceIn.delete(area);
      pressedIn.delete(area); heldIn.delete(area); restoredIn.delete(area); explicitIn.delete(area); innerScrolledIn.delete(area); scrollRangeIn.delete(area); keepScrollRange(0);
    };
  }, [content, place, placing]);
}
