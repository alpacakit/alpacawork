import * as React from "react";
import { cn } from "@/lib/utils";
import { Slot } from "radix-ui";

/**
 * shadcn's Button. Every button on the screen is this component, and its look is decided here: a place that uses it
 * adds where it stands (margins, width), not how it looks. The same on every screen and device; only the control's
 * height (--control) is taller on a phone.
 *
 * variant
 * - primary: filled with the accent; the one thing a place is for. Never two in sight of each other.
 * - outline: a hairline on the surface it stands on; the step that closes or sets aside. Switched on (aria-pressed), an
 *            accent line on the tint.
 * - quiet:   no fill, muted words or icon; everything else. Switched on (aria-pressed), it stands on the tint.
 * - ref:     an inline reference that opens content: no face, a link in the sentence (`inline-link`), so its words take
 *            the sentence's size and fold as the sentence's do
 * size
 * - default: a control's height (--control), words at text-sm; a finger's reach (44px) runs on past it, up and down
 * - small:   28px, its line included, for what stands inside a band; a finger's reach runs on past it, up and down
 * - note:    small with words at text-xs, for an action standing among notes: under a list, in a diff's head, beside a
 *            hint. On a `ref` it is the words alone, for a link whose line around it is larger
 * - icon:    a square of a control's height round an icon; a finger's reach (44px) runs on past its face
 * - touch:   44px each way; the single start button of a screen
 *
 * A small or note button's reach is 6px past each side (40px in all); where nothing that can be pressed stands above or
 * below, the place widens it to 44px with `[--touch-room-y:--spacing(2)]`.
 */
const BASE = "inline-flex cursor-pointer touch-manipulation items-center justify-center rounded-control border-0 bg-transparent transition-[background-color,border-color,color,translate] duration-(--motion-fast) ease-out disabled:cursor-default disabled:opacity-38";
const FACE = "gap-1.5 text-sm whitespace-nowrap";

const VARIANT = {
  primary: [FACE, "border [--frame-line:1px] border-solid border-accent bg-accent font-medium text-on-accent hover:border-accent-hover hover:bg-accent-hover active:translate-y-px disabled:translate-y-0 disabled:hover:border-accent disabled:hover:bg-accent aria-disabled:translate-y-0 aria-disabled:hover:border-accent aria-disabled:hover:bg-accent"],
  outline: [FACE, "border [--frame-line:1px] border-solid border-lit-line bg-(--surface) hover:bg-(--surface-hover) active:bg-[linear-gradient(var(--press),var(--press))] disabled:hover:bg-(--surface) disabled:active:bg-none aria-disabled:hover:bg-(--surface) aria-disabled:active:bg-none"],
  quiet: [FACE, "text-muted hover:bg-hover hover:text-ink active:bg-press disabled:hover:bg-transparent disabled:hover:text-muted aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted aria-disabled:active:bg-transparent aria-pressed:bg-tint aria-pressed:text-ink aria-pressed:hover:bg-tint aria-pressed:active:bg-tint-strong"],
  ref: ["inline-link text-left"],
} as const;

/* An outline button switched on. Plain classes, not `aria-pressed:` ones, so that a place which marks its picked choice
   its own way replaces them. */
const PRESSED_OUTLINE = "border-accent-line bg-tint hover:bg-tint disabled:hover:bg-tint";

const SIZE = {
  default: "touch-target-y min-h-(--control) px-3 py-1",
  small: "touch-target-y min-h-control-xs px-2 py-0.5",
  note: "touch-target-y min-h-control-xs px-2 py-0.5 text-xs",
  icon: "touch-target size-(--control) flex-none p-0",
  touch: "min-h-11 min-w-11 px-3 py-1",
} as const;

type ButtonVariant = keyof typeof VARIANT;
type ButtonSize = keyof typeof SIZE;

const buttonClassCache = new Map<string, string>();
function buttonBaseClass(variant: ButtonVariant, size: ButtonSize): string {
  const key = `${variant}:${size}`;
  let cached = buttonClassCache.get(key);
  if (!cached) {
    // A reference is words in a sentence: it takes no box.
    cached = cn(BASE, ...VARIANT[variant], variant !== "ref" ? SIZE[size] : size === "note" && "text-xs");
    buttonClassCache.set(key, cached);
  }
  return cached;
}

/**
 * The room between a head's icon buttons standing in a row: the reader head's (its copy, the list steps, Expand and ×)
 * and the marks over a table. A finger's 44px reaches past each face, so no face may take its neighbour's: 4px with a
 * mouse; 12px for a finger on a wide screen (32px faces, 6px each way); 8px on a phone (36px faces, 4px each way).
 */
export const HEAD_MARK_GAP = "gap-1 pointer-coarse:gap-3 narrow:gap-2";

const HAN_OR_KANA = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * A button's own words boxed to their letters (`cap-box`), so they share one centre line with the icon beside them and
 * the button in the next place. Only words with Han characters or kana take their room over the capitals: a task's ID
 * stands on its capitals in any language. Text that stands together stays one run; elements among it stay as they are.
 */
function boxedWords(children: React.ReactNode): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let words = "";
  const close = () => {
    if (words.trim()) parts.push(<span key={`words-${parts.length}`} className={HAN_OR_KANA.test(words) ? "cap-box han-room" : "cap-box"}>{words}</span>);
    words = "";
  };
  for (const child of React.Children.toArray(children)) {
    if (typeof child === "string" || typeof child === "number") words += child;
    else { close(); parts.push(child); }
  }
  close();
  return parts;
}

function Button({
  className,
  variant = "primary",
  size = "default",
  asChild = false,
  children,
  ...props
}: React.ComponentProps<"button"> & {
  variant?: ButtonVariant | null;
  size?: ButtonSize | null;
  asChild?: boolean;
}) {
  const Comp = asChild ? Slot.Root : "button";
  const base = buttonBaseClass(variant ?? "primary", size ?? "default");
  const pressed = variant === "outline" && String(props["aria-pressed"]) === "true";

  return (
    <Comp
      data-slot="button"
      className={className || pressed ? cn(base, pressed && PRESSED_OUTLINE, className) : base}
      {...props}
    >
      {/* A reference is words in a sentence, on the sentence's own line. */}
      {asChild || variant === "ref" ? children : boxedWords(children)}
    </Comp>
  );
}

export { Button };
