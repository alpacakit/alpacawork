import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/** The size steps named in styles.css that tailwind-merge does not know by
 *  itself: without them a caller's `min-h-control-lg` would not replace a
 *  part's `min-h-control-sm`, and both would stay on the element. */
const controlHeights = ["control-xs", "control-sm", "control-lg"];
const isNumber = (value: string) => /^\d+(\.\d+)?$/.test(value);
/** Every side of a padding and of a margin, for the names that set them. */
const PADDING = ["p", "px", "py", "ps", "pe", "pt", "pr", "pb", "pl"] as const;
const SIDE_MARGIN = ["mx", "ms", "me", "ml", "mr"] as const;
const SIDE_PADDING = ["px", "ps", "pe", "pl", "pr"] as const;
const twMerge = extendTailwindMerge<"pane" | "hang" | "hang-start" | "lead" | "scroll-body" | "frame" | "reach">({
  extend: {
    // The head line's spacings (styles.css, Head line), so a caller's `right-3` replaces a part's `right-window`; the corner
    // steps (tokens.css), so a caller's `rounded-none` replaces `rounded-surface`.
    theme: { container: ["dialog", "dialog-wide"], spacing: ["window", "head", "head-room", "pane", "card"], radius: ["mark", "control", "box", "surface", "inner"] },
    classGroups: {
      h: [{ h: controlHeights }],
      // The app bar's and a head row's heights (styles.css, Head line) are min-height steps too.
      "min-h": [{ "min-h": [...controlHeights, "head"] }],
      "max-h": [{ "max-h": controlHeights }],
      // The steps tailwind-merge does not have (tokens.css: micro, read, md, a stamp's seal, the analysis's figures): sizes,
      // not colours, so `text-ink` or `text-done` beside them stays and a caller's `text-sm` replaces them.
      "font-size": [{ text: ["micro", "read", "md", "seal", "figure", "figure-compact"] }],
      // A surface (surfaces.css) paints its ground, so a caller's `bg-*` replaces it and the other way round.
      "bg-color": ["surface-page", "surface-list", "surface-sheet", "surface-raised"],
      // A surface's edge and shadow (styles.css), so a caller's `shadow-none` or `border-0` replaces them.
      "border-w": [{ border: ["hairline"] }, "frame-lined"],
      "border-w-t": [{ "border-t": ["hairline"] }],
      shadow: [{ shadow: ["float"] }],
      // The skeleton (layout.css): a pane's lines, a hanging row, the mark's column, a scrolling part and a frame's corner
      // and room.
      pane: ["pane-read", "pane-list", "pane-side", "pane-menu", "pane-dialog", "pane-sheet"],
      hang: ["hang"],
      "hang-start": ["hang-start"],
      lead: ["lead"],
      "scroll-body": ["scroll-body"],
      frame: [{ "frame-box": [isNumber] }, { "frame-control": [isNumber] }],
      // A finger's reach past a face: a part's own reach replaces the one its base gave it. (Not named "touch": that is
      // tailwind-merge's group for touch-action, and a reach must stand beside `touch-manipulation`.)
      reach: ["touch-target", "touch-target-y"],
    },
    // Whichever comes later stands, so each pair is said both ways: a hanging row sets its sides and width, the mark's
    // column its display and width, and a frame its corner and padding. A scrolling part takes the padding before it, but
    // a later padding leaves it standing: dropping it would drop the scrolling with it.
    conflictingClassGroups: {
      hang: [...SIDE_PADDING, ...SIDE_MARGIN, "w", "hang-start"],
      // Only the start side (and both at once): a padding or margin at the end stands beside it.
      "hang-start": ["px", "ps", "pl", "mx", "ms", "ml", "hang"],
      lead: ["display", "w"],
      "scroll-body": ["px"],
      frame: ["rounded", ...PADDING],
      ...Object.fromEntries(PADDING.map(side => [side, ["frame"]])),
      px: ["hang", "hang-start", "frame"],
      ps: ["hang", "hang-start", "frame"],
      pl: ["hang", "hang-start", "frame"],
      pe: ["hang", "frame"],
      pr: ["hang", "frame"],
      mx: ["hang", "hang-start"],
      ms: ["hang", "hang-start"],
      ml: ["hang", "hang-start"],
      me: ["hang"],
      mr: ["hang"],
      w: ["hang", "lead"],
      display: ["lead"],
      rounded: ["frame"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
