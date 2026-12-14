import * as React from "react";
import { cn } from "@/lib/utils";
import { Slot } from "radix-ui";

/**
 * shadcn's Button. Every button
 * on the screen is this component; a place that draws its buttons smaller or
 * larger passes the difference in `className`. A button's face (FACE: its height,
 * padding, hover fill and words) belongs to every variant but `ref`. Its words
 * are text-sm wherever it stands (a button's words are one step under
 * the body they act on, the same in a dialog, a form and a card); a small
 * control beside text-xs notes passes `text-xs`.
 *
 * variant — mock class
 * - default: `.primary` (filled with the ink colour; the main action)
 * - outline: `.outline`
 * - ghost:   a bare `button` (background only on hover)
 * - quiet:  small view and utility actions
 * - ref:    an inline reference that opens content: no face, a link in the sentence (`inline-link`), so its words take
 *           the sentence's size and fold as the sentence's do
 * size — mock class
 * - default: a bare `button`
 * - icon:    `.icon-button` (32px square)
 * - bar:     a head's icon button (the list's ⚙): the 32px square on a computer, 44px on a phone (the reader's head uses HEAD_MARK)
 */
const BASE = "inline-flex cursor-pointer touch-manipulation items-center justify-center rounded-sm disabled:cursor-default disabled:opacity-38";
const FACE = "min-h-control-sm gap-1.5 text-sm whitespace-nowrap";

const VARIANT_BASE = {
  default: `${BASE} ${FACE} border border-solid border-ink bg-ink text-bg hover:border-muted hover:bg-muted hover:text-bg`,
  outline: `${BASE} ${FACE} border border-solid border-line bg-lit hover:bg-hover`,
  ghost: `${BASE} border-0 bg-transparent ${FACE} hover:bg-hover`,
  quiet: `${BASE} border-0 bg-transparent ${FACE} text-muted hover:bg-hover hover:text-ink`,
  ref: `${BASE} border-0 bg-transparent inline-link text-left`,
} as const;

type ButtonVariant = keyof typeof VARIANT_BASE;
type ButtonSize = "default" | "icon" | "touch" | "bar";

const BUTTON_CLASSES: Record<ButtonVariant, Record<ButtonSize, string>> = {
  default: {
    default: `${VARIANT_BASE.default} px-2 py-1`,
    icon: `${VARIANT_BASE.default} w-8 p-0 narrow:min-h-8 narrow:w-8`,
    touch: `${VARIANT_BASE.default} px-2 py-1 min-h-11 min-w-11 narrow:min-h-11`,
    bar: `${VARIANT_BASE.default} w-8 p-0 narrow:size-11 narrow:min-h-11`,
  },
  outline: {
    default: `${VARIANT_BASE.outline} px-2 py-1`,
    icon: `${VARIANT_BASE.outline} w-8 p-0 narrow:min-h-8 narrow:w-8`,
    touch: `${VARIANT_BASE.outline} px-2 py-1 min-h-11 min-w-11 narrow:min-h-11`,
    bar: `${VARIANT_BASE.outline} w-8 p-0 narrow:size-11 narrow:min-h-11`,
  },
  ghost: {
    default: `${VARIANT_BASE.ghost} px-2 py-1`,
    icon: `${VARIANT_BASE.ghost} w-8 p-0 narrow:min-h-8 narrow:w-8`,
    touch: `${VARIANT_BASE.ghost} px-2 py-1 min-h-11 min-w-11 narrow:min-h-11`,
    bar: `${VARIANT_BASE.ghost} w-8 p-0 narrow:size-11 narrow:min-h-11`,
  },
  quiet: {
    default: `${VARIANT_BASE.quiet} px-1 py-1 narrow:min-h-8`,
    icon: `${VARIANT_BASE.quiet} w-8 p-0 narrow:min-h-8 narrow:w-8`,
    touch: `${VARIANT_BASE.quiet} px-1 py-1 min-h-11 min-w-11 narrow:min-h-11`,
    bar: `${VARIANT_BASE.quiet} w-8 p-0 narrow:size-11 narrow:min-h-11`,
  },
  ref: {
    default: VARIANT_BASE.ref,
    icon: `${VARIANT_BASE.ref} w-8 p-0 narrow:min-h-8 narrow:w-8`,
    touch: `${VARIANT_BASE.ref} min-h-11 min-w-11 narrow:min-h-11`,
    bar: `${VARIANT_BASE.ref} w-8 p-0 narrow:size-11 narrow:min-h-11`,
  },
};

/**
 * A head's icon button: the reader head's copy mark, its list steps, Expand and ×, a related list's ×, and the
 * marks over a table. One face everywhere: a 32px circle, centred on its icon. On a phone the face stays 32px and a
 * finger's 44px reaches 6px round it, so a press never paints a square larger than its neighbours'.
 */
export const HEAD_MARK = "relative size-8 min-h-8 flex-none rounded-full p-0 narrow:size-8 narrow:min-h-8 narrow:after:absolute narrow:after:-inset-1.5 narrow:after:content-[''] disabled:hover:bg-transparent";

/**
 * The room between a head's marks standing in a row: the reader head's (its copy, the list steps, Expand and ×) and
 * the marks over a table. 4px on a computer; 12px on a phone, the finger's reach round each 32px face (HEAD_MARK).
 */
export const HEAD_MARK_GAP = "gap-1 narrow:gap-3";

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> & {
  variant?: ButtonVariant | null;
  size?: ButtonSize | null;
  asChild?: boolean;
}) {
  const Comp = asChild ? Slot.Root : "button";
  const base = BUTTON_CLASSES[variant ?? "default"][size ?? "default"];

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={className ? cn(base, className) : base}
      {...props}
    />
  );
}

export { Button };
