import type { ComponentProps } from "react";
import { Button } from "./button";

/** Says that only one part is shown, with the way back to the rest at its end. */
export function ShownOnlyBand({ children, back, onBack, backProps, ...props }: Omit<ComponentProps<"div">, "className"> & {
  back: string;
  onBack: () => void;
  backProps?: Record<`data-${string}`, string>;
}) {
  return (
    <div {...props} className="flex flex-wrap items-center justify-between gap-2 rounded-box border border-line bg-well px-3 py-2 text-xs">
      <span className="min-w-0 wrap-anywhere text-ink">{children}</span>
      {/* The button's words stand on the band's lines, also under the words where it wraps: its ground reaches out past them by its side padding. */}
      <Button type="button" variant="quiet" size="note" className="touch-target-y -mx-(--hang) -my-1 [--hang:--spacing(2)]" {...backProps} onClick={onBack}>{back}</Button>
    </div>
  );
}
