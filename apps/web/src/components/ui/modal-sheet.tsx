import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useTranslation } from "react-i18next";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { giveFocusBackLater } from "@/lib/focus-return";
import { useCloseOnBack } from "@/lib/close-on-back";
import { BottomSheetFrame, SheetGrip, SheetScrollRoom, useBottomSheet } from "./bottom-sheet";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Icon } from "./icon";
import { keepFocusInSurface, ModalSurface, SurfaceScrim, useIsolatedSurface } from "./surface-scrim";

/** A popup's or a sheet's heading: a head's weight at its rows' size, as a menu's group names lead their rows (tokens.css). */
export const SHEET_HEADING = "mb-2 text-base font-semibold [overflow-wrap:anywhere]";

/**
 * A modal surface that comes up from the bottom of the screen for phone popups and menus: the shared frame's grip,
 * height and motion (bottom-sheet), a lightweight scrim over the page that catches outside clicks and backdrop
 * scrolling, modal assistive-technology hiding and focus containment (`ModalSurface`) without locking
 * `document.body` or toggling `body.style.pointerEvents`, Esc and Back closing it, a press outside closing it, and
 * focus returning to what opened it when it goes.
 *
 * It takes its content's height, up to most of the screen.
 */
export function ModalSheet({ open, onOpenChange, label, heading, returnTo, takeFocus, onInteractOutside, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The sheet's name for a reader, when `heading` draws no words of its own. */
  label: string;
  heading?: React.ReactNode;
  /** What had the focus when the sheet opened, given it back when the sheet closes. */
  returnTo: React.RefObject<readonly Element[]>;
  /** Takes the opening focus itself (returning true), as a sheet that opens on a chosen row does. */
  takeFocus?: (event: Event) => boolean;
  onInteractOutside?: React.ComponentProps<typeof DialogPrimitive.Content>["onInteractOutside"];
  children: React.ReactNode;
}) {
  const close = React.useCallback(() => onOpenChange(false), [onOpenChange]);
  useEscapeLayer(open, ESCAPE_LAYER.popup, close);
  useCloseOnBack(open, close);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange} modal={false}>
      {open && <DialogPrimitive.Portal>
        <SurfaceScrim slot="sheet-overlay" className="bg-dim" />
        <SheetContent onOpenChange={onOpenChange} label={label} heading={heading} returnTo={returnTo} takeFocus={takeFocus}
          onInteractOutside={onInteractOutside}>{children}</SheetContent>
      </DialogPrimitive.Portal>}
    </DialogPrimitive.Root>
  );
}

const preventAutoFocus = (event: Event) => { event.preventDefault(); };

/** The sheet's surface behavior and the shared frame's height and motion. The caller's parts stand inside its frame. */
function SheetContent({ onOpenChange, label, heading, returnTo, takeFocus, onInteractOutside, children }: {
  onOpenChange: (open: boolean) => void;
  label: string;
  heading?: React.ReactNode;
  returnTo: React.RefObject<readonly Element[]>;
  takeFocus?: (event: Event) => boolean;
  onInteractOutside?: React.ComponentProps<typeof DialogPrimitive.Content>["onInteractOutside"];
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [share, setShare] = React.useState<number | null>(null);
  const [whole, setWhole] = React.useState(false);
  const control = useBottomSheet({ share, whole, onRest: setShare, onWhole: setWhole, onAway: () => onOpenChange(false), rising: true });
  const isolated = useIsolatedSurface(control.frame);
  return (
    <ModalSurface
      onOpenAutoFocus={(event) => { takeFocus?.(event); }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        giveFocusBackLater(returnTo.current);
      }}
    >
      <DialogPrimitive.Content asChild aria-describedby={undefined} aria-modal="true"
        onInteractOutside={onInteractOutside}
        onFocusOutside={keepFocusInSurface}
        onOpenAutoFocus={preventAutoFocus}
        onCloseAutoFocus={preventAutoFocus}>
        <BottomSheetFrame {...isolated} whole={whole} data-slot="sheet"
          data-sheet-fit={control.height === null || undefined}
          className="pane-sheet z-(--layer-dialog) flex flex-col border-t border-lit-line surface-raised pb-(--screen-foot) text-ink outline-none
            [&[data-sheet-fit]:not([data-sheet-held])]:max-h-[80dvh] data-whole:border-transparent data-whole:pt-(--screen-top)">
          <SheetGrip title={t("reader:sheet.grip")} />
          <div {...control.grip} data-sheet-handle className="flex min-h-11 flex-none items-center gap-2 px-pane">
            <DialogPrimitive.Title
              className={heading ? cn(SHEET_HEADING, "mb-0 min-w-0 flex-1 outline-none") : "sr-only"}>{heading ?? label}</DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <Button variant="quiet" size="icon" aria-label={t("popup.close")} title={t("popup.close")}
                className="-mr-1.5 ml-auto"><Icon name="close" /></Button>
            </DialogPrimitive.Close>
          </div>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div ref={measureScrollGutter} data-sheet-scroll className="min-h-0 overflow-auto overscroll-contain pb-6 scroll-gutter [--menu-hang:var(--hang)]">
              {children}<SheetScrollRoom />
            </div>
          </div>
        </BottomSheetFrame>
      </DialogPrimitive.Content>
    </ModalSurface>
  );
}
