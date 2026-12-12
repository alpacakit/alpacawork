import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { useCloseOnBack } from "@/lib/close-on-back";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { sizeObserver, useSurfaceDocument } from "@/lib/surface";
import { growBack, growOut, shapeOf } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useImageViewer } from "@/features/reader/ImageSlider";
import { useConversation } from "./coordinator";
import { useWaiting, WaitingRows, type Waiting } from "./CoordinatorQueue";
import { useFoldOnPressAway } from "./fold-on-press-away";
import { conversationTool, useToolsHere } from "./task-action-slot";
import { useShownConversation } from './shown';

/* Hallmark · component: the conversation's queue · genre: modern-minimal · theme: the app's own tokens (the panel's paper)
 * states: none waiting (nothing) · waiting (its button, N queued) · open (over the conversation, grown out of the button)
 */

const FIRST = ":is(button, [tabindex='0']):not(:disabled)";

/** The folded conversation's queue disclosure. An empty queue has no control. */
export function ThreadQueue({ area }: { area?: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation("ui");
  const queue = useWaiting();
  const { closing } = useShownConversation();
  const visible = useToolsHere(true);
  const button = useRef<HTMLButtonElement>(null);
  // A disclosure belongs to a nonempty queue at this place. Losing either ends that disclosure, so a later queue
  // starts closed. Reconcile during render: no empty dialog (or stale open state) reaches the screen.
  const [open, setOpen] = useState<{ byKey: boolean } | null>(null);
  const available = visible && queue.count > 0;
  if (!available && open) setOpen(null);
  const close = () => setOpen(null);
  if (!available) return null;
  const label = t("coordinatorCard.waitingCount", { count: queue.count });
  const control = (
      <button ref={button} type="button" data-coordinator-queue-button disabled={closing} aria-expanded={!!open} aria-haspopup="dialog" aria-label={label}
        onPointerDown={event => event.preventDefault()} onClick={event => open ? close() : setOpen({ byKey: event.detail === 0 })}
        style={open ? { visibility: "hidden" } : undefined}
        className={cn(conversationTool, "pointer-events-auto whitespace-nowrap")}>
        {label}<Icon name="up" className="size-3" />
      </button>);
  const over = open && <QueueOver queue={queue} from={button} area={area?.current ? area : undefined} byKey={open.byKey} close={close} />;
  return <>
    {control}
    {over && (area?.current ? createPortal(over, area.current) : over)}
  </>;
}

/**
 * Align its fold with the button, within the room above the folded row.
 * Measure the actual position, never an accumulated correction that can grow when a smaller area clips the rows.
 */
function place(over: HTMLElement, button: HTMLElement, content: HTMLElement, area: Element | null) {
  const fold = over.querySelector<HTMLElement>("[data-coordinator-queue-fold]");
  if (!fold || !area) return;
  const rows = content.firstElementChild;
  over.style.setProperty("--queue-min-bottom", "0px");
  over.style.setProperty("--queue-fold-left", `${Math.max(0, button.getBoundingClientRect().left - over.getBoundingClientRect().left - 2)}px`);
  const bottom = area.getBoundingClientRect().top + area.clientTop + area.clientHeight - over.getBoundingClientRect().bottom;
  const anchor = bottom + fold.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom;
  over.style.setProperty("--queue-anchor", `${anchor}px`);
  over.style.setProperty("--queue-height", `${(rows?.scrollHeight ?? 0) + fold.parentElement!.offsetHeight}px`);
}

/**
 * Opens above the input from the folded row. Esc, Back, a tap outside, or the fold button close it.
 */
function QueueOver({ queue, from, area, byKey, close }: { queue: Waiting; from: RefObject<HTMLButtonElement | null>; area?: RefObject<HTMLDivElement | null>; byKey: boolean; close: () => void }) {
  const { t } = useTranslation("ui");
  const { closing } = useShownConversation();
  const viewer = useImageViewer();
  const root = useRef<HTMLDivElement>(null), surface = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null);
  // The fold back is played once it is gone, not when React only tries the effect again (StrictMode).
  const leaving = useRef<object | null>(null);
  useEscapeLayer(true, ESCAPE_LAYER.popup, close);
  useCloseOnBack(true, close);
  // A tap away closes it as a tap away takes the coordinator one step down (only a tap; what is open over it keeps it).
  // The document it is drawn in: the app's, or the conversation's own window, which it moves to open.
  const at = useSurfaceDocument();
  useFoldOnPressAway(true, node => !!root.current?.contains(node), close, { layer: ESCAPE_LAYER.popup, at });
  useLayoutEffect(() => {
    const button = from.current, shown = surface.current!, at = root.current!.ownerDocument;
    if (!button) return;
    leaving.current = null;
    place(root.current!, button, content.current!, area?.current ?? root.current!.offsetParent);
    growOut(shown, content.current!, button);
    if (byKey) content.current!.querySelector<HTMLElement>(FIRST)?.focus();
    return () => {
      const was = shapeOf(button, shown), token = {}, focused = root.current?.contains(at.activeElement);
      leaving.current = token;
      queueMicrotask(() => {
        if (leaving.current !== token) return;
        growBack(was, shown, button);
        if (focused) button.focus({ preventScroll: true });
      });
    };
  }, []);
  // Stay aligned with the button as the entrance or the waiting rows resize.
  useEffect(() => {
    const element = root.current!, button = from.current, face = area?.current ?? element.offsetParent;
    if (!button || !face) return;
    const view = element.ownerDocument.defaultView ?? window;
    // Measured once what changed has been laid out (the input under the area may take its new height after it).
    let frame = 0;
    const soon = () => { view.cancelAnimationFrame(frame); frame = view.requestAnimationFrame(() => place(element, button, content.current!, face)); };
    const watch = sizeObserver(element, soon);
    watch.observe(face); watch.observe(button);
    // In the folded row the entrance can change width (new last words, or Done appearing) without resizing the face.
    if (area && button.previousElementSibling) watch.observe(button.previousElementSibling);
    watch.observe(content.current!);
    view.addEventListener("resize", soon);
    return () => { watch.disconnect(); view.removeEventListener("resize", soon); view.cancelAnimationFrame(frame); };
  }, [from, area, at]);
  return <div ref={root} inert={closing} aria-busy={closing || undefined} data-coordinator-queue-over role="dialog" aria-label={t("coordinatorCard.waitingMessages")}
    style={{ "--queue-top": "0px" } as CSSProperties}
    className="pointer-events-auto absolute inset-x-0 [--queue-bottom:clamp(var(--queue-min-bottom,0.375rem),var(--queue-anchor,0.375rem),calc(100%-var(--queue-top)-var(--queue-height,0px)))] bottom-(--queue-bottom) z-20 isolate flex max-h-[calc(100%-var(--queue-top)-var(--queue-bottom))] flex-col">
    <div ref={surface} aria-hidden className="absolute -inset-px -z-10 rounded-pane border border-lit-line bg-raised shadow-float" />
    <div ref={content} className="flex min-h-0 flex-col justify-end">
      <WaitingRows queue={queue} open={viewer.open} className="min-h-0 overflow-y-auto overscroll-contain py-1 [&>li:first-child]:border-t-0" />
      <div className="flex flex-none items-center border-t border-rule px-0.5 py-0.5 pointer-coarse:py-0">
        <button type="button" data-coordinator-queue-fold aria-expanded onPointerDown={event => event.preventDefault()} onClick={close}
          style={{ marginLeft: "var(--queue-fold-left, 0px)" }}
          className={cn(conversationTool, "border-transparent")}>
          {t("coordinatorCard.waitingCount", { count: queue.count })}<Icon name="down" className="size-3" />
        </button>
      </div>
    </div>
    {viewer.viewer}
  </div>;
}
