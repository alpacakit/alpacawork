import * as React from "react";
import { cn } from "@/lib/utils";
import { duration, easing, reducedMotion } from "@/lib/motion";
import { scheduleFrame } from "@/lib/scroll-hub";
import { sizeObserver } from "@/lib/surface";
import { Tabs as TabsPrimitive } from "radix-ui";

/**
 * The one look of a row of tabs, here and in a desk tab bar: quiet words, the tab shown in ink and
 * bold on a grey rounded ground. That ground is one mark for the row (TabMarker) which slides from the tab left to the
 * tab chosen, so the eye follows the choice; a pointer over a tab only inks it, so it is never taken for the one shown.
 * The row never wraps: where it does not fit it scrolls sideways.
 */
export const TAB_ROW = "relative flex flex-none items-center gap-1 overflow-x-auto px-1 [scrollbar-width:none]";

/**
 * A tab, whose state is read from what it says to a screen reader: the tab shown (`aria-selected` in a tab list,
 * `aria-current` among the reader's panes) is bold ink, and a button whose panel is open (`aria-expanded`) is ink.
 * The area a finger presses reaches past what is drawn, above and below.
 */
const TAB_BUTTON = "relative inline-flex flex-none cursor-pointer items-center gap-1.5 rounded-md px-2 text-sm text-muted hover:text-ink aria-expanded:text-ink aria-selected:font-semibold aria-selected:text-ink aria-[current=page]:font-semibold aria-[current=page]:text-ink";
export const TAB = cn(TAB_BUTTON, "h-7 whitespace-nowrap after:absolute after:-inset-x-0.5 after:-inset-y-1.5 after:content-[''] narrow:h-8 narrow:after:-inset-y-2");

/** A count beside a tab's name, on a chip; on the tab shown it takes the surface's own ground, off the mark's grey. */
export const TAB_COUNT = "rounded-full bg-hover px-1.5 py-0.5 text-xs tabular-nums group-aria-[current=page]:bg-lit";

/**
 * A tab's name, as wide as its bold self whether it is shown or not, so marking one never moves the tabs beside it:
 * the bold self is drawn unseen in the same place, as generated content with no words of its own for a screen reader
 * or a copy. A text's line box is centred by its font's ascent and descent, which differ by device: trimmed to the
 * capitals and the baseline, it is what the eye reads as the text, on any font.
 */
export const TabLabel = React.memo(function TabLabel({ children }: { children: string }) {
  return <span data-text={children} className="inline-grid after:invisible after:font-semibold after:content-[attr(data-text)_/_''] after:[grid-area:1/1] after:cap-box">
    <span className="[grid-area:1/1] cap-box">{children}</span>
  </span>;
});

/**
 * The grey ground under the tab shown, the first thing in its row. It finds that tab with `current` and stands under
 * it; when another tab is chosen (a press, a key, or the screen choosing), it slides there from where it is drawn
 * (mid-way, if it was still sliding) and takes its width, over the motion step for a move within its place. Only its
 * transform moves. It is placed at once, not slid, the first time, when a tab's size changes, and under reduced motion.
 */
export const TabMarker = React.memo(function TabMarker({ current, scope }: { current: string; scope?: string }) {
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
  return <span ref={marker} hidden aria-hidden data-tab-marker className="pointer-events-none absolute top-0 left-0 origin-left rounded-md bg-tab-shown" />;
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
      className={cn(TAB_ROW, "border-b border-line py-2", className)}
      {...props}
    >
      <TabMarker current='[role="tab"][aria-selected="true"]' />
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
      className={cn("outline-none", className)}
      {...props}
    />
  );
}

/**
 * Segmented switches share the tabs' appearance. Each button contains its own hit area so wrapped rows cannot steal
 * presses from one another, even on touch.
 */
function Seg<K extends string>({ label, items, value, onChange, onAgain, className, disabled, size = "base" }: {
  label: string; items: readonly (readonly [K, string] | readonly [K, string, number])[]; value: K; onChange: (next: K) => void;
  /** What pressing the chosen one does, when it does something. */
  onAgain?: () => void; className?: string;
  /** Those that cannot be chosen now (a number with no value): drawn faint, out of reach. */
  disabled?: readonly K[];
  /** Compact (`sm`) keeps the tab text size for secondary filters inside panes; `base` is for top-level view switches. */
  size?: "base" | "sm";
}) {
  // It stays within the width it has: where its choices do not fit on one line (a narrow phone, a longer language) they
  // go on to the next, and the chosen one's ground follows (TabMarker places it by its line too). Nothing scrolls sideways.
  return <div role="group" aria-label={label} className={cn("relative flex max-w-full min-w-0 flex-none flex-wrap items-center gap-x-0.5 gap-y-1", className)}>
    <TabMarker current='[aria-current="true"]' />
    {items.map(([key, name, count]) => <button key={key} type="button" data-seg={key} aria-current={key === value ? "true" : undefined}
      disabled={disabled?.includes(key)}
      onClick={() => key !== value ? onChange(key) : onAgain?.()}
      className={cn(TAB_BUTTON, "max-w-full min-w-0 py-1 text-left wrap-anywhere",
        "[--seg-height:--spacing(7)] narrow:[--seg-height:--spacing(8)] pointer-coarse:[--seg-touch-height:--spacing(11)] min-h-[max(var(--seg-height),var(--seg-touch-height,0px))]",
        size === "base" && "text-base",
        "aria-[current=true]:font-semibold aria-[current=true]:text-ink disabled:cursor-default disabled:text-soft disabled:hover:text-soft")}>
      <TabLabel>{name}</TabLabel>
      {count !== undefined && <span data-seg-count className="shrink-0 text-xs font-normal tabular-nums text-soft">{count}</span>}
    </button>)}
  </div>;
}

export { Seg, Tabs, TabsList, TabsTrigger, TabsContent };
