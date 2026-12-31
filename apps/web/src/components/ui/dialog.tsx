import * as React from "react";
import { cn } from "@/lib/utils";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useTranslation } from "react-i18next";
import { BackButton } from "@/components/ui/back-button";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { giveFocusBack, openerChain, rememberOpener } from "@/lib/focus-return";
import { useCloseOnPhoneBack, useStayWhileSending } from "@/lib/close-on-back";
import { useLeaveMotion } from "@/lib/leave-motion";
import { notify } from "@/lib/notify";
import { ScrollEdgeBox } from "@/lib/scroll-edge";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { useComposedRefs } from "radix-ui/internal";
import { keepFocusInSurface, ModalSurface, SurfaceScrim, useIsolatedSurface } from "./surface-scrim";

/**
 * shadcn's Dialog (Radix): a flat
 * box with no shadow, rising into place over a dark scrim that fades in, 460px wide (`size="large"`:
 * 790px), with a title row, description, body and footer. The head stays where it is: only the body scrolls, inside
 * the box, so the close button is in reach at any place in a long body.
 * Centred as the native modal `<dialog>` is (inset 0, margin auto, fit-content
 * height), not with a translate: a half-pixel translate moves the text off
 * the pixel grid.
 *
 *   <Dialog open onOpenChange={...}>
 *     <DialogContent size="large">
 *       <DialogHeading title="Usage data history" description="..." />
 *       <DialogBody>... <DialogFooter>...</DialogFooter></DialogBody>
 *     </DialogContent>
 *   </Dialog>
 */
function Dialog({ addressed, sending, onOpenChange, ...props }: Omit<React.ComponentProps<typeof DialogPrimitive.Root>, "modal"> & Sends & {
  /** When the URL controls the dialog, Back already restores its open state. */
  addressed?: boolean;
}) {
  const change = openUnlessSending(sending, onOpenChange), dismiss = () => change(false);
  useEscapeLayer(!!props.open, ESCAPE_LAYER.dialog, dismiss);
  // Open for a moment only: on a phone Back closes it along with the page's step.
  useCloseOnPhoneBack(!!props.open && !addressed, dismiss);
  useStayWhileSending(!!props.open && !!sending);
  return <DialogPrimitive.Root data-slot="dialog" {...props} onOpenChange={change} modal />;
}

type Sends = {
  /**
   * What was confirmed in it is being sent, or waits for a connection being opened to be: it no longer closes, nor
   * does Back leave its screen, since either would look like taking that back. Its own Cancel is the caller's to disable meanwhile.
   */
  sending?: boolean;
};
const openUnlessSending = (sending: boolean | undefined, change: ((open: boolean) => void) | undefined) =>
  (open: boolean) => { if (open || !sending) change?.(open); };

/**
 * Side drawer for navigation and selection menus (for example the phone bar menu).
 * Modal for assistive technology and focus (`ModalSurface`) with `SurfaceScrim` catching outside presses,
 * without locking `document.body` or toggling `body.style.pointerEvents`.
 */
function Drawer({ children, sending, onOpenChange, ...props }: Omit<React.ComponentProps<typeof DialogPrimitive.Root>, "modal"> & Sends) {
  const change = openUnlessSending(sending, onOpenChange), dismiss = () => change(false);
  useEscapeLayer(!!props.open, ESCAPE_LAYER.popup, dismiss);
  useCloseOnPhoneBack(!!props.open, dismiss);
  useStayWhileSending(!!props.open && !!sending);
  return <DialogPrimitive.Root data-slot="drawer" {...props} onOpenChange={change} modal={false}>{children}</DialogPrimitive.Root>;
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

/** The dialog's backdrop: a third of black over the screen. */
function DialogOverlay({ ref, className, children, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  const leaving = useLeaveMotion("dialog-scrim");
  return (
    <DialogPrimitive.Overlay
      // The portal hands the backdrop a ref of its own.
      ref={useComposedRefs(ref, leaving.ref)}
      data-slot="dialog-overlay"
      className={cn("fixed inset-0 z-(--layer-dialog) animate-fade bg-dim-dialog", className)}
      {...props}
    >
      {leaving.departure}
      {children}
    </DialogPrimitive.Overlay>
  );
}

/** The close icon button in the title row. */
function DialogCloseButton() {
  const { t } = useTranslation();
  return (
    <DialogPrimitive.Close asChild>
      <Button
        variant="quiet"
        size="icon"
        aria-label={t("dialog.close")}
        className="press-end [--edge-press:var(--control)]"
      >
        <Icon name="close" />
      </Button>
    </DialogPrimitive.Close>
  );
}

/**
 * On open, focus goes to the title,
 * not to the first button as in Radix. A dialog that starts in a field focuses
 * it in its own `onOpenAutoFocus` and calls `preventDefault()`, so a form's
 * focus moves to its first field right after opening.
 *
 * On close, focus goes back to what had it when the dialog opened, without
 * scrolling, unless something opened since has taken it. Radix gives it to a `DialogTrigger`, and the
 * screen's dialogs have none: they are opened through `useDialogStore`.
 */
const preventAutoFocus = (event: Event) => { event.preventDefault(); };

function DialogSurface({
  ref,
  surfaceSlot,
  overlay,
  scrimModal = false,
  className,
  children,
  onClick,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onInteractOutside,
  onFocusOutside,
  onFocus,
  onPointerDownCapture,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  surfaceSlot: "dialog-content" | "drawer-content";
  overlay: React.ReactNode;
  scrimModal?: boolean;
}) {
  // Read on the first render, before Radix moves the focus into the surface.
  const [opener] = React.useState(() => openerChain(document.activeElement));
  const attachRef = React.useCallback((content: HTMLDivElement | null) => {
    rememberOpener(content, opener);
  }, [opener]);
  const leaving = useLeaveMotion(surfaceSlot === "drawer-content" ? "drawer" : "dialog");
  const isolated = useIsolatedSurface(useComposedRefs(ref, attachRef, leaving.ref), onClick);
  // Only which staying toasts are shown is affected by a covering surface, never its position.
  React.useLayoutEffect(() => notify.cover(), []);
  // A press inside the surface may put the focus on its box (starting to select its words): that one stays there.
  const pressing = React.useRef(false);
  React.useEffect(() => {
    const release = () => { pressing.current = false; };
    document.addEventListener("pointerup", release, true); document.addEventListener("pointercancel", release, true);
    return () => { document.removeEventListener("pointerup", release, true); document.removeEventListener("pointercancel", release, true); };
  }, []);
  const handleOpenAutoFocus = (event: Event) => {
    onOpenAutoFocus?.(event);
    if (event.defaultPrevented || !(event.currentTarget instanceof HTMLElement)) return;
    const title = event.currentTarget.querySelector<HTMLElement>('[data-slot="dialog-title"]');
    if (!title) return;
    event.preventDefault();
    title.focus();
  };
  const handleCloseAutoFocus = (event: Event) => {
    onCloseAutoFocus?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    // Radix calls this a task after the surface is gone. Whatever was opened since (a click is handled ahead
    // of that task) keeps the focus, as a closed surface leaves it (lib/focus-return.ts).
    giveFocusBack(opener);
  };
  const focusTitleOnShell = (event: React.FocusEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || pressing.current) return;
    event.currentTarget.querySelector<HTMLElement>('[data-slot="dialog-title"]')?.focus({ preventScroll: true });
  };
  return (
    <DialogPortal>
      {overlay}
      <ModalSurface enabled={scrimModal} onOpenAutoFocus={handleOpenAutoFocus} onCloseAutoFocus={handleCloseAutoFocus} onFocus={focusTitleOnShell}>
        <DialogPrimitive.Content
          data-slot={surfaceSlot}
          aria-modal={scrimModal || undefined}
          className={className}
          // When what had the focus went away and Radix catches the focus on the surface's own box, its title takes it, as
          // when the surface opened, so the focus is still seen and read. A press on the box (selecting words) keeps it.
          onPointerDownCapture={(event) => { onPointerDownCapture?.(event); pressing.current = true; }}
          onFocus={(event) => {
            onFocus?.(event);
            focusTitleOnShell(event);
          }}
          onOpenAutoFocus={scrimModal ? preventAutoFocus : handleOpenAutoFocus}
          // A toast stands over the surface (lib/notify.ts); pressing it or moving the focus to it (its Undo, its ×) is
          // not leaving the surface. Radix judges a press when its click has ended, and a toast's × has taken the toast
          // away by then: a press on what is no longer there was on a toast.
          onFocusOutside={(event) => {
            onFocusOutside?.(event);
            if (scrimModal) keepFocusInSurface(event);
          }}
          onInteractOutside={(event) => {
            onInteractOutside?.(event);
            const target = event.target;
            if (target instanceof Element && (!target.isConnected || target.closest("[data-toaster]"))) event.preventDefault();
          }}
          onCloseAutoFocus={scrimModal ? preventAutoFocus : handleCloseAutoFocus}
          {...props}
          {...isolated}
        >
          {leaving.departure}
          {children}
        </DialogPrimitive.Content>
      </ModalSurface>
    </DialogPortal>
  );
}

function DialogContent({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  size?: "default" | "large";
}) {
  return (
    <DialogSurface
      surfaceSlot="dialog-content"
      overlay={<DialogOverlay />}
      data-size={size}
      className={cn(
        "pane-dialog fixed inset-x-0 top-(--screen-top) bottom-(--screen-foot) z-(--layer-dialog) m-auto flex h-fit animate-rise max-h-[calc(var(--screen-height)-56px)] w-dialog max-w-[calc(var(--screen-width)-32px)] flex-col overflow-hidden rounded-surface border border-lit-line surface-raised p-0 text-ink outline-none",
        // A large one keeps one height whatever it holds, so moving among its pages or tabs never moves its edges.
        "data-[size=large]:h-[min(50rem,calc(var(--screen-height)-56px))] data-[size=large]:w-dialog-wide narrow:data-[size=large]:h-[calc(var(--screen-height)-28px)]",
        // The pages one moves among (the large ones, and any opened from another,
        // with Back) stand at one height from the top, so a head stays where it was whatever the page below holds.
        "data-[size=large]:mt-7 narrow:data-[size=large]:mt-3.5 has-[[data-dialog-back]]:mt-7 narrow:has-[[data-dialog-back]]:mt-3.5",
        "narrow:max-h-[calc(var(--screen-height)-28px)] narrow:max-w-[calc(var(--screen-width)-24px)]",
        className,
      )}
      {...props}
    />
  );
}

function DrawerContent({
  className,
  side = "start",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  side?: "start" | "end";
}) {
  return (
    <DialogSurface
      surfaceSlot="drawer-content"
      overlay={<SurfaceScrim slot="drawer-overlay" className="bg-dim-dialog" leaving />}
      scrimModal
      aria-describedby={undefined}
      className={cn(
        "pane-dialog fixed inset-y-0 z-(--layer-dialog) m-0 flex h-dvh flex-col overflow-hidden rounded-none surface-raised p-0 pt-(--screen-top) pb-(--screen-foot) text-ink outline-none",
        side === "end"
          ? "end-0 w-[min(32rem,100vw)] animate-drawer-end border-s border-lit-line pr-(--screen-right)"
          : "start-0 w-[min(22rem,88vw)] animate-drawer border-e border-lit-line pl-(--screen-left)",
        className,
      )}
      {...props}
    />
  );
}

/** The dialog's header row. */
function DialogHeader({ className, ...props }: React.ComponentProps<"header">) {
  return (
    <header
      data-slot="dialog-header"
      // A body that opens with its buttons takes 4px of the head's foot as room for their focus rings (DialogFooter).
      className={cn("flex-none px-pane pt-6 pb-4 narrow:pt-4 narrow:pb-3 has-[+[data-slot=dialog-body]>[data-slot=dialog-footer]:first-child]:pb-3 narrow:has-[+[data-slot=dialog-body]>[data-slot=dialog-footer]:first-child]:pb-2", className)}
      {...props}
    />
  );
}

/**
 * The title takes the focus when the dialog opens, and it stands outside the body that scrolls: the keys that scroll a
 * page are passed on to that body while the focus is still here, so a long dialog is read by keyboard from its opening.
 */
function scrollBodyByKey(event: React.KeyboardEvent<HTMLElement>) {
  // Shift with a key other than Space selects the title's words (caret browsing): the browser keeps those.
  if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey && event.key !== " ") return;
  const body = event.currentTarget.closest('[data-slot="dialog-content"], [data-slot="drawer-content"]')?.querySelector<HTMLElement>('[data-slot="dialog-body"]');
  if (!body) return;
  const page = body.clientHeight * 0.9, line = 40;
  const to = event.key === "Home" ? 0 : event.key === "End" ? body.scrollHeight
    : body.scrollTop + (event.key === "PageDown" || event.key === " " && !event.shiftKey ? page : event.key === "PageUp" || event.key === " " ? -page
      : event.key === "ArrowDown" ? line : event.key === "ArrowUp" ? -line : NaN);
  if (Number.isNaN(to)) return;
  event.preventDefault();
  body.scrollTop = to;
}

function DialogTitle({ className, onKeyDown, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      tabIndex={-1}
      className={cn("min-w-0 text-balance text-lg outline-none wrap-anywhere", className)}
      onKeyDown={(event) => { onKeyDown?.(event); if (!event.defaultPrevented) scrollBodyByKey(event); }}
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("mt-type-close text-base [overflow-wrap:anywhere] [word-break:auto-phrase] text-muted", className)}
      {...props}
    />
  );
}

/**
 * Title, close button and optional description: the whole `.dialog-head` of every dialog.
 * A dialog opened from another (`back`) stands as the reader does: Back at the head's left end and × at its right, on
 * one row above the title, so the title keeps the whole width.
 */
function DialogHeading({ title, help, description, back }: {
  title: React.ReactNode; /** An info mark beside the title, saying what the dialog is for. */ help?: React.ReactNode; description?: React.ReactNode; back?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <DialogHeader>
      {/* × stays where a dialog without Back has it, so moving between them it does not move. */}
      {back && <div data-dialog-back-row className="mb-1.5 flex items-center justify-between gap-2">
        {/* Its chevron, not its face, lines up with the title's left edge. */}
        <BackButton data-dialog-back label={t("dialog.back")} onClick={back} className="-ml-1.5 narrow:-ml-0.5" />
        <DialogCloseButton />
      </div>}
      <div className="flex items-center justify-between gap-2">
        {help ? <div className="flex min-w-0 items-center gap-2"><DialogTitle>{title}</DialogTitle>{help}</div> : <DialogTitle>{title}</DialogTitle>}
        {!back && <DialogCloseButton />}
      </div>
      {description ? <DialogDescription>{description}</DialogDescription> : null}
    </DialogHeader>
  );
}

/**
 * What the dialog holds under its head, and the one part of it that scrolls. Its scrollbar is thin, in the box's own
 * greys, and stands inside the box: the room it takes comes out of the body's own side room (`--scroll-gutter`, measured
 * here, since a bar that lies over the text takes none), so the words keep the head's margins with or without it. A line
 * parts the head from a body scrolled under it, and the body's last lines fade into the box's foot.
 */
function DialogBody({ className, ref, ...props }: React.ComponentProps<"div">) {
  const measure = useComposedRefs(ref, measureScrollGutter);
  return (
    <ScrollEdgeBox
      ref={measure}
      data-slot="dialog-body"
      className={cn("scroll-body min-h-0 flex-1 border-t border-transparent pb-3 data-scrolled:border-line", className)}
      {...props}
    />
  );
}

/** The buttons row under a rule, inside the body. */
function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "mt-6 flex items-center justify-end gap-2 border-t border-line pt-4 narrow:mt-4.5",
        // Opening a body, it has no words above to stand apart from.
        "[[data-slot=dialog-body]>&:first-child]:mt-0 [[data-slot=dialog-body]>&:first-child]:border-t-0 [[data-slot=dialog-body]>&:first-child]:pt-1",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogCloseButton,
  DialogContent,
  DialogFooter,
  DialogHeading,
  DialogTitle,
  Drawer,
  DrawerContent,
};
