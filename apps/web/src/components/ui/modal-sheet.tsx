import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useTranslation } from "react-i18next";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { giveFocusBack } from "@/lib/focus-return";
import { useCloseOnBack } from "@/lib/close-on-back";
import { closeLocalStep, currentLocalStep, openLocalStep, subscribeLocalStep } from "@/lib/history";
import { BottomSheetFrame, SheetGrip, SheetScrollRoom, useBottomSheet } from "./bottom-sheet";
import { cn } from "@/lib/utils";
import { Button, HEAD_MARK } from "./button";
import { Icon } from "./icon";

/** A popup's or a sheet's heading: a head's weight at its rows' size, as a menu's group names lead their rows (tokens.css). */
export const SHEET_HEADING = "mb-2 text-base font-semibold [overflow-wrap:anywhere]";

/**
 * A surface that comes up from the bottom of the screen and stands over what it covers: the shared frame's grip, height
 * and motion (bottom-sheet), and the behavior a dialog owes — a scrim over the page, the focus kept inside it, Esc and
 * Back closing it, a press outside it closing it, and the focus given back to what opened it when it goes.
 *
 * What it holds is the caller's: a heading naming it (and the × that closes it, drawn here), an optional subhead that
 * stays under the heading, the body that scrolls, and an overlay drawn over the body for a page of the caller's own
 * (a list of checks opened from the body). `height` opens it at a share of the screen and reports each height it comes
 * to rest at; without one it takes its content's height, up to most of the screen.
 */
export function ModalSheet({
  open, onOpenChange, label, heading, returnTo, takeFocus, initialFocus = "first", back = "page", height, headingClassName,
  subhead, scrollRef, scrollProps, scrollClassName, overlay, children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The sheet's name for a reader, when `heading` draws no words of its own. */
  label: string;
  heading?: React.ReactNode;
  /** What had the focus when the sheet opened, given it back when the sheet closes. */
  returnTo: React.RefObject<readonly Element[]>;
  /** Takes the opening focus itself (returning true), as a sheet that opens on a chosen row does. */
  takeFocus?: (event: Event) => boolean;
  initialFocus?: "first" | "title";
  /**
   * How a person's Back closes it: `page`, with the step the page stands on (a menu opened over a place); `step`, at the
   * page's own address, so what the sheet stands over keeps its place (a sheet a person opens to look something up).
   */
  back?: "page" | "step";
  height?: SheetHeight;
  headingClassName?: string;
  /** What stands under the heading and does not scroll with the body (a sheet's counts). */
  subhead?: React.ReactNode;
  /** The body's scrollport, when the caller holds the rows it keeps in place itself. */
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  scrollProps?: React.ComponentProps<"div"> & { [key: `data-${string}`]: string | boolean | undefined };
  scrollClassName?: string;
  /** A page drawn over the body, filling it (a list of checks opened from it). */
  overlay?: React.ReactNode;
  children: React.ReactNode;
}) {
  const close = React.useCallback(() => onOpenChange(false), [onOpenChange]);
  useEscapeLayer(open, ESCAPE_LAYER.popup, close);
  useCloseOnBack(open && back === "page", close);
  // Back at the page's address: the sheet keeps one entry of this address while it is open, so Back closes it and the
  // place behind it stays as it was (lib/history.ts, openLocalStep).
  const local = React.useSyncExternalStore(subscribeLocalStep, currentLocalStep);
  const step = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (back !== "step" || !open || step.current === null || local === step.current) return;
    close();
  }, [back, open, local, close]);
  React.useEffect(() => {
    if (back !== "step" || !open) return;
    let opened: string | null = null;
    openLocalStep(id => { step.current = opened = id; });
    return () => {
      const id = opened ?? step.current;
      step.current = null;
      if (id && currentLocalStep() === id) closeLocalStep(id);
    };
  }, [back, open]);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {open && <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-(--layer-dialog) animate-fade bg-dim" />
        <SheetContent onOpenChange={onOpenChange} label={label} heading={heading} returnTo={returnTo} takeFocus={takeFocus}
          initialFocus={initialFocus} height={height} headingClassName={headingClassName} subhead={subhead} scrollRef={scrollRef}
          scrollProps={scrollProps} scrollClassName={scrollClassName} overlay={overlay}>{children}</SheetContent>
      </DialogPrimitive.Portal>}
    </DialogPrimitive.Root>
  );
}

export type SheetHeight = {
  /** The share of the screen it opens at; absent, its content decides (up to most of the screen). */
  startShare?: number | null;
  /** Each height it comes to rest at, for a caller that keeps it as the opening height next time. */
  onRest?: (share: number) => void;
};

/**
 * Closed, the focus goes back to what opened the sheet, unless the reader has already moved on: an input opened
 * elsewhere takes the focus itself, and is not robbed of it. Decided a frame later, once the closed surface is gone.
 */
function returnFocus(event: Event, returnTo: React.RefObject<readonly Element[]>) {
  event.preventDefault();
  const chain = returnTo.current;
  requestAnimationFrame(() => giveFocusBack(chain));
}

/** The sheet's modal behavior and the shared frame's height and motion. The caller's parts stand inside its frame. */
function SheetContent({ onOpenChange, label, heading, returnTo, takeFocus, initialFocus, height, headingClassName, subhead, scrollRef,
  scrollProps, scrollClassName, overlay, children }: {
  onOpenChange: (open: boolean) => void;
  label: string;
  heading?: React.ReactNode;
  returnTo: React.RefObject<readonly Element[]>;
  takeFocus?: (event: Event) => boolean;
  initialFocus: "first" | "title";
  height?: SheetHeight;
  headingClassName?: string;
  subhead?: React.ReactNode;
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  scrollProps?: React.ComponentProps<"div"> & { [key: `data-${string}`]: string | boolean | undefined };
  scrollClassName?: string;
  overlay?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [share, setShare] = React.useState<number | null>(height?.startShare ?? null);
  const [whole, setWhole] = React.useState(false);
  const rest = (next: number) => { setShare(next); height?.onRest?.(next); };
  const control = useBottomSheet({ share, whole, onRest: rest, onWhole: setWhole, onAway: () => onOpenChange(false), rising: true });
  return (
    <DialogPrimitive.Content asChild aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        if (takeFocus?.(event)) return;
        if (initialFocus !== "title" || !(event.currentTarget instanceof HTMLElement)) return;
        const title = event.currentTarget.querySelector<HTMLElement>("[data-sheet-title]");
        if (!title) return;
        event.preventDefault();
        title.focus({ preventScroll: true });
      }}
      onCloseAutoFocus={(event) => returnFocus(event, returnTo)}>
      <BottomSheetFrame ref={control.frame} whole={whole} data-slot="sheet"
        data-sheet-fit={control.height === null || undefined}
        className="z-(--layer-dialog) flex flex-col border-t border-lit-line bg-raised pb-(--screen-foot) text-ink outline-none
          [&[data-sheet-fit]:not([data-sheet-held])]:max-h-[80dvh] data-whole:border-transparent data-whole:pt-(--screen-top)">
        <SheetGrip title={t("reader:sheet.grip")} />
        <div {...control.grip} data-sheet-handle className={cn("flex min-h-11 flex-none items-center gap-2 px-4", headingClassName)}>
          <DialogPrimitive.Title data-sheet-title tabIndex={-1}
            className={heading ? cn(SHEET_HEADING, "mb-0 min-w-0 flex-1 outline-none") : "sr-only"}>{heading ?? label}</DialogPrimitive.Title>
          <DialogPrimitive.Close asChild>
            <Button variant="ghost" size="icon" aria-label={t("popup.close")} title={t("popup.close")}
              className={cn(HEAD_MARK, "-mr-1.5 ml-auto text-muted")}><Icon name="close" /></Button>
          </DialogPrimitive.Close>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          {subhead && <div className="flex-none px-4 py-2 text-xs">{subhead}</div>}
          <div ref={scrollRef} data-sheet-scroll {...scrollProps}
            className={cn("min-h-0 overflow-auto overscroll-contain px-4 pb-6", scrollClassName)}>
            {children}<SheetScrollRoom />
          </div>
          {overlay}
        </div>
      </BottomSheetFrame>
    </DialogPrimitive.Content>
  );
}
