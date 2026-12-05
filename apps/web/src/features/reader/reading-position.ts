import { useEffect, type RefObject } from "react";
import type { Held } from "@/lib/motion";
import { layoutTop } from "@/lib/reading-scroll";

/** Each reading column's way to hold the row a person pressed (keepPressedRow), while its position is owned here. */
const pressedIn = new WeakMap<HTMLElement, (row: HTMLElement) => void>();

/**
 * A row a person pressed opens where it was pressed, in any pane of the reader: in History only one report card stands
 * open, so the press can close one above it, and the row itself changes its head; elsewhere what it opens or shows above
 * it can change its length. The reading position holds that row, not the first one in view.
 */
export function keepPressedRow(row: HTMLElement): void {
  const area = row.closest<HTMLElement>("[data-reader-content]");
  if (area) pressedIn.get(area)?.(row);
}

/** A row a column holds where it stands, how far down the column's screen it stood, and the key it moves by, if any. */
type Anchor = { row: HTMLElement; offset: number; key: string | undefined };
/** How many rows in view a column remembers to hold, the first first: enough that one going leaves another. */
const HELD_ROWS = 3;
/** Each reading column's report it keeps still on the screen as the column changes (heldReport). */
const heldIn = new WeakMap<HTMLElement, () => Held | null>();
/** Each reading column's way to restore a scrollTop clamped during a transient shrink whose height was just braced back. */
const restoredIn = new WeakMap<HTMLElement, (restored: number) => void>();
/** Each reading column's explicit-scroll owner: tracks active programmatic jumps and records intentional scroll writes. */
const explicitIn = new WeakMap<HTMLElement, { begin: () => () => void; note: () => void }>();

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
  useEffect(() => {
    const area = content.current;
    if (!area || !place) return;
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
    // Room lent under the column's end, over its own bottom padding.
    let lent = 0;
    let padding: string | undefined;
    const lend = (px: number) => {
      lent = Math.max(0, Math.ceil(px));
      if (lent > 0) {
        padding ??= getComputedStyle(area).paddingBottom;
        area.style.paddingBottom = `calc(${padding} + ${lent}px)`;
      } else area.style.removeProperty("padding-bottom");
    };
    const topIn = (row: HTMLElement) => layoutTop(row) - layoutTop(area);
    // A row still read in the column: not one gone and drawn only as it fades out (inert, out of the flow), or in one.
    // What covers the whole column for a while (inert around it) leaves its rows read.
    const live = (row: HTMLElement) => {
      const gone = row.closest("[inert]");
      return area.contains(row) && !(gone && area.contains(gone));
    };
    const anchorAt = (row: HTMLElement, offset: number): Anchor => ({ row, offset, key: row.dataset.motionKey?.split(" ")[0] });
    // The anchor's row, or else the live row that took it in by its key, held from then on.
    const held = (each: Anchor) => {
      if (live(each.row)) return true;
      const row = each.key && [...area.querySelectorAll<HTMLElement>("[data-report-feed] li[data-motion-key]")]
        .find(other => live(other) && other.dataset.motionKey!.split(" ").includes(each.key!));
      if (row) each.row = row;
      return !!row;
    };
    const remember = (scrollTop: number) => {
      rememberedTop = scrollTop;
      anchors = []; pressed = null;
      if (lent > 0) {
        // Room below the screen can be taken back without moving what is on it.
        lend(scrollTop + area.clientHeight - (area.scrollHeight - lent));
        scrollTop = area.scrollTop;
      }
      if (placing.current || scrollTop <= 0) return;
      const columnTop = layoutTop(area);
      for (const row of area.querySelectorAll<HTMLElement>("[data-report-feed] li[data-report-key], [data-report-feed] li[data-working-row], [data-report-feed] li[data-work-row]")) {
        if (!live(row)) continue;
        const top = layoutTop(row) - columnTop;
        if (anchors.length && top > scrollTop + area.clientHeight) break;
        if (top + row.offsetHeight > scrollTop) anchors.push(anchorAt(row, top - scrollTop));
        if (anchors.length === HELD_ROWS) break;
      }
    };
    // The column's end pulled up under a pressed row (the browser keeps scrollTop within the content): no one moved it.
    const clamped = (top: number) => !!pressed && top < rememberedTop && top >= area.scrollHeight - area.clientHeight - 1;
    // A scroll that is its own compensation echoing back, or that clamp, keeps the row it holds; any other is a move.
    const scrolled = () => {
      const top = area.scrollTop;
      if (top !== rememberedTop && !clamped(top)) {
        if (dropped && dropped.to !== top) dropped = null;
        remember(top);
      }
    };
    // The row the column holds where it stands as what is drawn now is settled, if any. An explicit jump can set
    // scrollTop before its scroll event arrives: it has priority over the rows held before it.
    const holding = () => {
      const top = area.scrollTop;
      if (placing.current || top !== rememberedTop && !clamped(top) || top <= 0 && !pressed) return null;
      return anchors.find(held) ?? null;
    };
    const settle = () => {
      if (placing.current) { anchors = []; pressed = null; dropped = null; return; }
      // At the top there is no report to hold. The scroll listener chooses one when the column moves.
      if (rememberedTop === 0 && !anchors.length && lent === 0) return;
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
        const short = want - (area.scrollHeight - area.clientHeight);
        if (short > 0) lend(lent + short);
        area.scrollTop = want;
        rememberedTop = area.scrollTop;
        // This is layout compensation, not a person's reading movement that hides the phone's header.
        rebaseDirection();
      }
      // The rows held after it are kept where they are now, not where they were when the column last moved: one that
      // moved under the row held (a row arriving between them) is held there once that row goes.
      anchors = anchors.filter(held);
      for (const each of anchors) if (each !== anchor) each.offset = topIn(each.row) - area.scrollTop;
    };
    heldIn.set(area, () => {
      const anchor = holding();
      return anchor && { row: anchor.row, shift: topIn(anchor.row) - area.scrollTop - anchor.offset, key: anchor.key };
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
        rebaseDirection();
      }
    });
    explicitIn.set(area, {
      begin() {
        explicitMoves++;
        dropped = null;
        pressed = null;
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
    pressedIn.set(area, row => {
      if (placing.current || !area.contains(row)) return;
      pressed = row;
      rememberedTop = area.scrollTop;
      anchors = [anchorAt(row, topIn(row) - rememberedTop)];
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
    const disclosing = () => (area.getAnimations?.({ subtree: true }) ?? []).some(each => each.playState === "running" && each.effect instanceof KeyframeEffect
      && each.effect.target instanceof Element && !!each.effect.target.closest("[data-disclosure-body]"));
    const letGo = () => { settle(); pressed = null; if (area.scrollTop <= 0) anchors = []; };
    // A card closing above while the pressed one opens below can leave the column's height as it was: each moving
    // disclosure is observed itself while it moves, so the report is held on every frame, after its layout.
    const unfolding = (event: Event) => { if (event.target instanceof Element && event.target.matches("[data-disclosure-body]")) sizes.observe(event.target); };
    // Once the press's own disclosures have settled, the pressed row is held no longer than any other: what comes after
    // (a new report at the top) is placed as it was before the press.
    const unfolded = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.matches("[data-disclosure-body]")) return;
      if (!watched.has(event.target)) sizes.unobserve(event.target);
      if (pressed && !disclosing()) letGo();
    };
    area.addEventListener("transitionrun", unfolding);
    area.addEventListener("transitionend", unfolded);
    area.addEventListener("transitioncancel", unfolded);
    const mutations = new MutationObserver(records => {
      // Updates within an existing feed still settle its anchor. Only changed layout targets need a new watch.
      if (records.some(({ target, addedNodes, removedNodes }) => target === area
          || Array.from(addedNodes).some(holdsFeed) || Array.from(removedNodes).some(holdsFeed))) watchLayout();
      settle();
    });
    mutations.observe(area, { childList: true, subtree: true });
    watchLayout();
    area.addEventListener("scroll", scrolled, { passive: true });
    remember(area.scrollTop);
    return () => {
      mutations.disconnect(); sizes.disconnect(); area.removeEventListener("scroll", scrolled);
      for (const type of ["transitionrun", "transitionend", "transitioncancel"] as const) area.removeEventListener(type, type === "transitionrun" ? unfolding : unfolded);
      pressedIn.delete(area); heldIn.delete(area); restoredIn.delete(area); explicitIn.delete(area); lend(0);
    };
  }, [content, place, placing, rebaseDirection]);
}
