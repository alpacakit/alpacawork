import * as React from "react";
import { cn } from "@/lib/utils";
import { duration, easing, reducedMotion } from "@/lib/motion";
import { scheduleFrame } from "@/lib/scroll-hub";
import { sizeObserver } from "@/lib/surface";
import { Tabs as TabsPrimitive } from "radix-ui";

/**
 * The one look of a row of tabs: quiet words, the tab shown in ink and bold on a rounded ground. That ground is one
 * mark for the row (TabMarker) which slides from the tab left to the tab chosen, so the eye follows the choice. It is
 * the tint where the tabs say where you are, and neutral where they only filter what is below.
 * A tab is drawn 28px high (36 on a phone) and a finger reaches 44, and as wide where the row's gap leaves room. The row never wraps: where it does not fit it
 * scrolls sideways. A box that scrolls sideways clips what stands past it up and down too, so the row keeps the 8px
 * that reach takes above and below its tabs. It never moves up or down, even where a caller gives it less room (the
 * reach is then cut to that room).
 */
export const TAB_ROW = "relative flex flex-none items-center gap-1 overflow-x-auto overflow-y-hidden px-1 py-2 [--touch-room-y:--spacing(2)] [scrollbar-width:none]";

/**
 * A tab, whose state is read from what it says to a screen reader: the tab shown (`aria-selected` in a tab list,
 * `aria-current` among the reader's panes) is bold ink, and a button whose panel is open (`aria-expanded`) is ink.
 */
const TAB_BUTTON = "inline-flex flex-none cursor-pointer items-center gap-1.5 rounded-control px-2 text-sm text-muted touch-target-y hover:text-ink aria-expanded:text-ink aria-selected:font-semibold aria-selected:text-ink aria-[current=page]:font-semibold aria-[current=page]:text-ink";
// A narrow tab (two letters) is reached into half the row's gap on each side, so none takes its neighbour's press.
export const TAB = cn(TAB_BUTTON, "h-7 whitespace-nowrap touch-target [--touch-room-x:--spacing(0.5)] narrow:h-9");

/**
 * A tab of an opened item: its words pick it and its × closes it, so the look is the frame's. A pointer over a tab
 * that is not shown gives it a ground, as these stand side by side with nothing between them; the press ends the
 * moment the tab is chosen, where the row's mark is its ground.
 */
export const ITEM_TAB = cn(
  "relative flex h-7 min-w-0 items-center rounded-control px-2 text-sm text-muted narrow:h-9",
  "transition-hover-reveal data-active:font-medium data-active:text-ink data-active:transition-colors",
  "not-data-active:hover:bg-hover not-data-active:hover:text-ink",
  "[&:not([data-active]):not(:has([data-inbox-tab-close]:active)):active]:bg-press [&:not([data-active]):active]:duration-0",
);
/** An item tab's ×. */
export const ITEM_TAB_CLOSE = "flex flex-none cursor-pointer items-center justify-center rounded-control text-muted transition-hover-reveal hover:bg-hover hover:text-ink active:bg-press";

/**
 * A folder or a kind to narrow what is below to: a tab that lays its own neutral ground (the tint is for where you
 * are), for rows that wrap, where one sliding mark would cross the lines.
 */
export const FILTER_TAB = cn(TAB, "gap-1 data-active:bg-tab-shown data-active:font-medium data-active:text-ink");

/** A count beside a tab's name, on a chip; on the tab shown it takes the surface's own ground, off the mark's grey. */
export const TAB_COUNT = "rounded-full bg-hover px-1.5 py-0.5 text-xs tabular-nums group-aria-[current=page]:bg-surface";

/**
 * A tab's name, as wide as its bold self whether it is shown or not, so marking one never moves the tabs beside it:
 * the bold self is drawn unseen in the same place, as generated content with no words of its own for a screen reader
 * or a copy. A text's line box is centred by its font's ascent and descent, which differ by device: trimmed to the
 * capitals and the baseline, it is what the eye reads as the text, on any font; Han characters and kana add their own
 * room over the capitals. `cut`: a name longer than its tab ends in "…".
 */
export const TabLabel = React.memo(function TabLabel({ children, cut }: { children: string; cut?: boolean }) {
  return <span data-text={children} className={cn("inline-grid han-room after:invisible after:font-semibold after:content-[attr(data-text)_/_''] after:[grid-area:1/1]",
    cut ? "min-w-0 grid-cols-[minmax(0,auto)] after:cap-truncate" : "after:cap-box")}>
    <span className={cn("[grid-area:1/1]", cut ? "cap-truncate" : "cap-box")}>{children}</span>
  </span>;
});

/**
 * The grey ground under the tab shown, the first thing in its row. It finds that tab with `current` and stands under
 * it; when another tab is chosen (a press, a key, or the screen choosing), it slides there from where it is drawn
 * (mid-way, if it was still sliding) and takes its width, over the motion step for a move within its place. Only its
 * transform moves. It is placed at once, not slid, the first time, when a tab's size changes, and under reduced motion.
 */
export const TabMarker = React.memo(function TabMarker({ current, scope, place }: {
  current: string; scope?: string;
  /** These tabs say where you are (a list, a view, a pane), not how what is below is filtered. */
  place?: boolean;
}) {
  const marker = React.useRef<HTMLSpanElement>(null);
  const requestPlacement = React.useRef<(() => void) | null>(null);
  const scopeRef = React.useRef(scope);
  React.useLayoutEffect(() => {
    const self = marker.current, row = self?.parentElement;
    if (!self || !row) return;
    let shown: HTMLElement | null = null, at = { x: 0, y: 0, width: 0, height: 0 }, sliding: Animation | null = null;
    let shownScope = scopeRef.current;
    let pendingSlide = false;
    let cancelRead: (() => void) | null = null;
    let cancelWrite: (() => void) | null = null;
    const readKey = {};
    const writeKey = {};
    const drawn = () => {
      if (sliding?.playState !== "running") return at;
      const matrix = new DOMMatrix(getComputedStyle(self).transform);
      return { x: matrix.e, width: matrix.a * at.width };
    };
    const apply = (
      next: HTMLElement | null,
      to?: { x: number; y: number; width: number; height: number },
      from?: { x: number; width: number } | null,
    ) => {
      if (!next || !to) {
        if (!self.hidden) self.hidden = true;
        shown = null;
        return;
      }
      sliding?.cancel();
      sliding = null;
      shownScope = scopeRef.current;
      shown = next; at = to;
      self.style.width = `${to.width}px`;
      self.style.height = `${to.height}px`;
      self.style.transform = `translate(${to.x}px, ${to.y}px)`;
      if (self.hidden) self.hidden = false;
      if (from && to.width) sliding = self.animate([
        { transform: `translate(${from.x}px, ${to.y}px) scaleX(${from.width / to.width})` },
        { transform: `translate(${to.x}px, ${to.y}px)` },
      ], { duration: duration("base"), easing: easing("out") });
    };
    // ResizeObserver runs after layout and after rAF, so deferring its write would delay initial paint and resize
    // updates by a frame; because the marker is position:absolute, writing immediately affects no sibling layout.
    // MutationObserver runs mid-commit where synchronous layout reads would force reflow, so selection changes
    // defer through the shared frame's read -> write phases.
    const place = (immediate: boolean) => {
      cancelRead?.();
      cancelRead = null;
      cancelWrite?.();
      cancelWrite = null;
      const shouldSlide = pendingSlide;
      pendingSlide = false;
      const next = row.querySelector<HTMLElement>(current);
      if (!next) {
        if (immediate) apply(null);
        else cancelWrite = scheduleFrame(writeKey, "write", () => { cancelWrite = null; apply(null); });
        return;
      }
      // The whole box: a tab that only grows taller (a row of larger tabs on a phone) or moves down a line is placed again.
      const to = { x: next.offsetLeft, y: next.offsetTop, width: next.offsetWidth, height: next.offsetHeight };
      const sameScope = shownScope === scopeRef.current;
      if (sameScope && shown === next && to.x === at.x && to.y === at.y && to.width === at.width && to.height === at.height) return;
      const from = sameScope && shouldSlide && shown && shown !== next && !reducedMotion() ? drawn() : null;
      if (immediate) apply(next, to, from);
      else cancelWrite = scheduleFrame(writeKey, "write", () => { cancelWrite = null; apply(next, to, from); });
    };
    const sized = sizeObserver(row, () => place(true));
    const watch = () => {
      sized.disconnect();
      sized.observe(row);
      for (const child of row.children) if (child !== self) sized.observe(child);
    };
    const changed = new MutationObserver((records) => {
      if (records.some(record => record.type === "childList")) watch();
      pendingSlide = true;
      cancelRead = scheduleFrame(readKey, "read", () => place(false));
    });
    changed.observe(row, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-current", "aria-selected"] });
    // The first resize observation already has a laid-out row, so initial measurement avoids a pre-layout rAF read.
    watch();
    requestPlacement.current = () => {
      cancelRead = scheduleFrame(readKey, "read", () => place(false));
    };
    return () => {
      requestPlacement.current = null;
      cancelRead?.();
      cancelWrite?.();
      changed.disconnect();
      sized.disconnect();
      sliding?.cancel();
    };
  }, [current]);
  React.useLayoutEffect(() => {
    if (scopeRef.current === scope) return;
    scopeRef.current = scope;
    requestPlacement.current?.();
  }, [scope]);
  return <span ref={marker} hidden aria-hidden data-tab-marker className={cn("pointer-events-none absolute top-0 left-0 origin-left rounded-control", place ? "bg-tint" : "bg-tab-shown")} />;
});

/** shadcn's Tabs (Radix), drawn as the row above. */
function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      orientation={orientation}
      className={cn("flex flex-col", className)}
      {...props}
    />
  );
}

/** Over a rule, the room under the tabs as the room above them. */
function TabsList({ className, children, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(TAB_ROW, "border-b border-line", className)}
      {...props}
    >
      <TabMarker place current='[role="tab"][aria-selected="true"]' />
      {children}
    </TabsPrimitive.List>
  );
}

/** Its name is a string, so it keeps its width when shown (TabLabel). */
function TabsTrigger({ className, children, ...props }: Omit<React.ComponentProps<typeof TabsPrimitive.Trigger>, "children"> & { children: string }) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(TAB, className)}
      {...props}
    >
      <TabLabel>{children}</TabLabel>
    </TabsPrimitive.Trigger>
  );
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("focus-inset", className)}
      {...props}
    />
  );
}

/**
 * Segmented switches share the tabs' look. A finger reaches 8px above and below a row of 28px choices; where the
 * choices wrap on a phone, the gap between lines is the room each one's reach has.
 */
function Seg<K extends string>({ label, items, value, onChange, onAgain, className, disabled, place, track, height, iconBand, hug }: {
  label: string; items: readonly (readonly [K, string] | readonly [K, string, React.ReactNode])[]; value: K; onChange: (next: K) => void;
  /** What pressing the chosen one does, when it does something. */
  onAgain?: () => void; className?: string;
  /** Those that cannot be chosen now (a number with no value): drawn faint, out of reach. */
  disabled?: readonly K[];
  /** The chosen one is where you are (a list), not a filter. */
  place?: boolean;
  /** A few ways to show one thing, in a sunk track, each on one line: a longer name is cut and told by its title. */
  track?: boolean;
  /** `control`: as tall as the buttons and menus it stands in a row with; otherwise as a small button. A phone has one height. */
  height?: "control";
  /** A single row of destinations with icons, in a `@container/band`. Keep the marker on one line even with long translations. */
  iconBand?: Record<K, React.ReactNode>;
  /** The icon band is as wide as its words. Otherwise it fills its row, in equal parts as far as every name stands whole. */
  hug?: boolean;
}) {
  const singleLine = !!track || !!iconBand;
  // It stays within the width it has: where its choices do not fit on one line (a narrow phone, a longer language) they
  // go on to the next, and the chosen one's ground follows (TabMarker places it by its line too). Nothing scrolls sideways.
  return <div role="group" aria-label={label} className={cn("relative flex max-w-full min-w-0 flex-none flex-wrap items-center",
    track ? "frame-control-0.5 gap-0.5 bg-well [--touch-room-x:1px]" : "gap-x-0.5 gap-y-1 [--touch-room-y:--spacing(1)] narrow:gap-y-2 pointer-coarse:gap-y-2 pointer-coarse:[--touch-room-y:--spacing(2)]",
    iconBand && "frame-box-0.5 flex-nowrap border border-line bg-well [&>[data-tab-marker]]:rounded-inner [&>[data-tab-marker]]:bg-press", iconBand && !hug && "w-full", className)}>
    {!track && <TabMarker place={place} current='[aria-current="true"]' />}
    {items.map(([key, name, count]) => <button key={key} type="button" data-seg={key} aria-current={key === value ? "true" : undefined}
      disabled={disabled?.includes(key)} title={singleLine ? name : undefined}
      onClick={() => key !== value ? onChange(key) : onAgain?.()}
      className={cn(TAB_BUTTON, "max-w-full min-w-0 py-0.5 text-left", !singleLine && "wrap-anywhere",
        "aria-[current=true]:font-semibold aria-[current=true]:text-ink disabled:cursor-default disabled:text-soft disabled:hover:text-soft",
        track ? cn(height === "control" ? "min-h-7" : "min-h-6", "rounded-inner narrow:min-h-8 pointer-coarse:min-h-8 aria-[current=true]:bg-tint aria-[current=true]:active:bg-tint-strong not-aria-[current=true]:hover:bg-hover not-aria-[current=true]:active:bg-press")
          : height === "control" ? "min-h-(--control)" : "min-h-7 narrow:min-h-9",
        place && "group px-3 not-aria-[current=true]:hover:bg-hover not-aria-[current=true]:active:bg-press not-aria-[current=true]:data-touch-press:bg-press",
        iconBand && [
          "justify-center rounded-inner narrow:min-h-8 pointer-coarse:min-h-8",
          hug ? "flex-none px-2.5" : [
            "flex-auto px-1.5 @min-[21.25rem]/band:min-w-max @min-[21.25rem]/band:basis-0",
            "@max-[21rem]/band:gap-1 @max-[21rem]/band:px-0",
            "@max-[18.5rem]/band:gap-0.5",
          ],
        ])}>
      {iconBand?.[key]}
      <TabLabel cut={singleLine}>{name}</TabLabel>
      {count !== undefined && <span className={cn("inline-flex shrink-0 items-center text-xs font-normal tabular-nums text-soft", place && "group-aria-[current=true]:text-muted")}>{count}</span>}
    </button>)}
  </div>;
}

export { Seg, Tabs, TabsList, TabsTrigger, TabsContent };
